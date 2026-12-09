import { CURVE_LUT_SIZE, isIdentityCurve, sampleCurve } from '../presets/curve'
import { HSL_BANDS, type EditState } from '../edit-stack/types'
import { NEUTRAL_TEMPERATURE, identityCurves } from '../edit-stack/defaults'
import type { Lut3D } from '../presets/lut3d'
import type { LookConfig } from '../presets/types'
import { BLUR_FRAG } from '../shaders/blur.glsl'
import { COLOR_FRAG } from '../shaders/color.glsl'
import { DETAIL_FRAG } from '../shaders/detail.glsl'
import { FINISH_FRAG } from '../shaders/finish.glsl'
import { FRAME_FRAG } from '../shaders/frame.glsl'
import { LOCAL_FRAG } from '../shaders/local.glsl'
import { PASSTHROUGH_VERT, QUAD_VERT } from '../shaders/quad.glsl'
import { RenderTarget, SCRATCH_UNIT, Uniforms, createProgram, createQuad } from './gl'
import type { FrameLayout } from './transform'

/**
 * Where the subject coverage atlas is bound. The detail pass already holds
 * units 0–4 and `SCRATCH_UNIT` is borrowed by the upload helpers, so this is
 * the first one going spare.
 */
const SUBJECT_UNIT = 5
import {
  buildUprightTransform,
  buildUvTransform,
  mat3Identity,
  uprightSize,
} from './transform'
import { MAX_SUBJECT_MASKS, packMasks, type PackedMasks } from './mask-uniforms'
import { swapsAxes, type Orientation } from '../../io/exif'
import { IDENTITY_LENS, type LensUniforms } from '../../lens/uniforms'
import { whiteBalanceGain } from './whitebalance'
import type { RetouchPatch } from '../../retouch/retouch'
import type { BlurMap } from '../../retouch/coverage'
import { MAX_BRUSH_MASKS, type BrushMap } from '../edit-stack/brush-mask'
import type { Region } from '../../upscale/region'

/**
 * Where the defocused copy a mask's blur reads from is bound. The detail pass
 * holds 0–4, `SUBJECT_UNIT` takes 5 and `SCRATCH_UNIT` is 7, so this is the
 * last one going spare.
 */
const SOFT_UNIT = 6

/**
 * Where the nearer of the two defocused copies is bound. WebGL2 guarantees at
 * least 16 texture units to a fragment shader, so this is well inside the
 * budget even though it is past the scratch unit.
 */
const SOFT_NEAR_UNIT = 8

/** Where the blur brush's coverage is bound for the detail pass. */
const RETOUCH_BLUR_UNIT = 9

/** Where the painted masks' coverage is bound, for every pass that reads masks. */
const BRUSH_UNIT = 10

/**
 * Short edge, in pixels, of the reduced copy a mask's blur is computed at.
 *
 * Constant rather than a fraction of the frame, and that is the whole point.
 * The blur's reach in the finished picture is its reach at this level scaled
 * back up by however much the frame was reduced — so fixing the level's size
 * makes the reach a fixed *share of the photograph*, and a preview blurs what
 * the export will blur. A level that was itself a fraction of the frame would
 * instead give a fixed number of pixels, which is a preview that lies by the
 * ratio between it and the export.
 */
const SOFT_LEVEL_EDGE = 300

/** Blur passes at that level for the long throw. The short one is the first. */
const SOFT_FAR_PASSES = 9

export interface RenderOptions {
  edits: EditState
  look: LookConfig | null
  /** 0..1 — everything left of this shows the unedited original. */
  splitAt?: number | null
  /** Render the original only, ignoring every adjustment. */
  beforeOnly?: boolean
  /**
   * Index into `edits.masks` of a mask to paint over the picture, so you can
   * see where it falls. Nothing else about the render changes.
   */
  maskOverlay?: number | null
  /**
   * Paint clipped shadows and highlights over the picture. A way of looking,
   * for the viewport alone: a readback or an export never asks for it.
   */
  clipWarning?: { shadows: boolean; highlights: boolean } | null
  /**
   * Where the picture sits inside its mat, when there is one.
   *
   * Handed in rather than worked out here. The caller has to know the framed
   * size anyway — it is what sizes the canvas — and it derives that from the
   * picture outwards, so it already holds integers that add up exactly. Solving
   * back the other way, from the framed size to the picture inside it, is a
   * rounding argument nobody wins.
   */
  frame?: FrameLayout | null
}

type Canvas = HTMLCanvasElement | OffscreenCanvas

/**
 * The render graph of spec §6. One WebGL2 context drives both the live preview
 * and the full-resolution export; the only difference is the size of the
 * drawing buffer and whether the result is read back.
 */
export class Renderer {
  readonly gl: WebGL2RenderingContext

  private quad: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer }
  private colorProgram: WebGLProgram
  private localProgram: WebGLProgram
  private blurProgram: WebGLProgram
  private detailProgram: WebGLProgram
  private finishProgram: WebGLProgram
  private frameProgram: WebGLProgram
  private colorU: Uniforms
  private localU: Uniforms
  private blurU: Uniforms
  private detailU: Uniforms
  private finishU: Uniforms
  private frameU: Uniforms

  private rtColor: RenderTarget
  private rtLocal: RenderTarget
  private rtPing: RenderTarget
  private rtWide: RenderTarget
  private rtTone: RenderTarget
  private rtMid: RenderTarget
  private rtTight: RenderTarget
  private rtHalo: RenderTarget
  private rtGlow: RenderTarget
  private rtSoftNear: RenderTarget
  private rtSoft: RenderTarget
  private rtDetail: RenderTarget
  /** Where the finished picture lands when a mat has to be drawn around it. */
  private rtFramed: RenderTarget
  private rtRead: RenderTarget

  private imageTexture: WebGLTexture | null = null
  /**
   * What the before view draws when the image texture is not the picture as
   * it was shot — it holds the AI-denoised mix, which is an edit like any
   * other and has to be on the after side of a compare only. Null when the
   * image texture is the original, which is nearly always.
   */
  private beforeTexture: WebGLTexture | null = null
  private curveTexture: WebGLTexture
  private lutTexture: WebGLTexture | null = null
  private subjectTexture: WebGLTexture | null = null
  /** Per subject channel: is there a map in the texture to read? */
  private subjectReady: boolean[] = []
  /** The painted masks' coverage, and the maps it was made from, so a redraw skips the upload. */
  private brushTexture: WebGLTexture | null = null
  private brushReady: boolean[] = []
  private brushMaps: (BrushMap | null)[] = []
  /**
   * The source with the retouch strokes healed into it, or null when there are
   * none. A copy rather than an edit of `imageTexture`, because the before view
   * and every render with the retouch chip's eye shut still need the original.
   */
  private retouchTexture: WebGLTexture | null = null
  /** The blur brush's coverage, and the map it was uploaded from, so a redraw skips the upload. */
  private retouchBlurTexture: WebGLTexture | null = null
  private retouchBlurMap: BlurMap | null = null
  /** True while the before side of a split is being drawn, which shows no retouch at all. */
  private renderingBefore = false
  /** What `retouchTexture` currently holds, so a redraw does not re-upload it. */
  private retouchKey = ''
  private retouchSize = { w: 0, h: 0 }
  private lutSize = 0
  /** The image texture as stored, before the EXIF turn. */
  private storedWidth = 0
  private storedHeight = 0

  /** Dimensions of the image the right way up — what the transform works in. */
  private uprightWidth = 0
  private uprightHeight = 0
  /** Set when the image texture holds a region of the picture rather than all of it. */
  private region: Region | null = null
  private orientation: Orientation = 1
  private disposed = false

  /** The surface this renderer draws to, so a batch can size it per photo. */
  readonly canvas: Canvas

  constructor(canvas: Canvas) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null

    if (!gl) {
      throw new Error(
        'This browser has no WebGL2. 35mm needs it to process photos on your machine.',
      )
    }
    if (gl.isContextLost()) {
      throw new Error('The WebGL2 context for this canvas has been lost.')
    }
    this.gl = gl

    this.quad = createQuad(gl)
    this.colorProgram = createProgram(gl, QUAD_VERT, COLOR_FRAG)
    this.localProgram = createProgram(gl, PASSTHROUGH_VERT, LOCAL_FRAG)
    this.blurProgram = createProgram(gl, PASSTHROUGH_VERT, BLUR_FRAG)
    this.detailProgram = createProgram(gl, PASSTHROUGH_VERT, DETAIL_FRAG)
    this.finishProgram = createProgram(gl, PASSTHROUGH_VERT, FINISH_FRAG)
    this.frameProgram = createProgram(gl, PASSTHROUGH_VERT, FRAME_FRAG)
    this.colorU = new Uniforms(gl, this.colorProgram)
    this.localU = new Uniforms(gl, this.localProgram)
    this.blurU = new Uniforms(gl, this.blurProgram)
    this.detailU = new Uniforms(gl, this.detailProgram)
    this.finishU = new Uniforms(gl, this.finishProgram)
    this.frameU = new Uniforms(gl, this.frameProgram)

    const mk = () => new RenderTarget(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    this.rtColor = mk()
    this.rtLocal = mk()
    this.rtPing = mk()
    this.rtWide = mk()
    this.rtTone = mk()
    this.rtMid = mk()
    this.rtTight = mk()
    this.rtHalo = mk()
    this.rtGlow = mk()
    this.rtSoftNear = mk()
    this.rtSoft = mk()
    this.rtDetail = mk()
    this.rtFramed = mk()
    this.rtRead = mk()

    this.curveTexture = this.createCurveTexture()
  }

  /** Upright size, i.e. the photo as the user sees it. */
  get imageSize() {
    return { width: this.uprightWidth, height: this.uprightHeight }
  }

  get hasImage() {
    return this.imageTexture !== null
  }

  /* ─────────────────────────── resources ─────────────────────────── */

  /**
   * `view` says the texture is only a region of the picture — the upscaled
   * crop — and gives the picture's own upright size, which is what every
   * geometry uniform is measured against. Without it the texture is the
   * picture, and the size is read off it.
   */
  setImage(
    source: ImageBitmap | HTMLImageElement | HTMLCanvasElement,
    orientation: Orientation = 1,
    view?: { region: Region; upright: { width: number; height: number } },
  ) {
    const gl = this.gl
    if (this.imageTexture) gl.deleteTexture(this.imageTexture)

    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL: could not allocate the image texture')

    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    this.imageTexture = tex
    this.orientation = orientation
    this.storedWidth = source.width
    this.storedHeight = source.height
    // Healed against the pixels that were here before. Dropped rather than
    // merely marked stale: until the new photo's own patches arrive, drawing
    // it through the old one's would paint that photo's heals onto this one.
    if (this.retouchTexture) gl.deleteTexture(this.retouchTexture)
    this.retouchTexture = null
    this.retouchKey = ''

    // Described the picture that was here.
    if (this.beforeTexture) gl.deleteTexture(this.beforeTexture)
    this.beforeTexture = null

    const upright = view?.upright ?? uprightSize(source.width, source.height, orientation)
    this.uprightWidth = upright.width
    this.uprightHeight = upright.height
    this.region = view?.region ?? null
  }

  /**
   * The picture as shot, for the before view, when `setImage` was handed
   * something else. The same picture in the same orientation; its size is
   * free. Call after `setImage`, which clears it.
   */
  setBefore(source: ImageBitmap | HTMLImageElement | HTMLCanvasElement | null) {
    const gl = this.gl
    if (this.beforeTexture) gl.deleteTexture(this.beforeTexture)
    this.beforeTexture = null
    if (!source) return

    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL: could not allocate the before texture')
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.beforeTexture = tex
  }

  setLut(lut: Lut3D | null) {
    const gl = this.gl
    if (!lut) {
      if (this.lutTexture) {
        gl.deleteTexture(this.lutTexture)
        this.lutTexture = null
        this.lutSize = 0
      }
      return
    }

    if (!this.lutTexture) {
      this.lutTexture = gl.createTexture()
      if (!this.lutTexture) throw new Error('WebGL: could not allocate the LUT texture')
    }

    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_3D, this.lutTexture)
    // RGBA16F with LINEAR filtering gives hardware trilinear interpolation, so
    // the shader gets a smooth lookup for one fetch (spec §4.3).
    const rgba = new Float32Array(lut.size ** 3 * 4)
    for (let i = 0, j = 0; i < lut.data.length; i += 3, j += 4) {
      rgba[j] = lut.data[i]
      rgba[j + 1] = lut.data[i + 1]
      rgba[j + 2] = lut.data[i + 2]
      rgba[j + 3] = 1
    }
    gl.texImage3D(
      gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0,
      gl.RGBA, gl.FLOAT, rgba,
    )
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)

    this.lutSize = lut.size
  }

  private createCurveTexture(): WebGLTexture {
    const gl = this.gl
    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL: could not allocate the curve texture')

    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    // NEAREST: R32F is not linearly filterable without an extension, and 256
    // steps is finer than the 8-bit output can show anyway.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.R32F, CURVE_LUT_SIZE, 4, 0,
      gl.RED, gl.FLOAT, new Float32Array(CURVE_LUT_SIZE * 4),
    )
    return tex
  }

  private uploadCurves(edits: EditState): boolean {
    const gl = this.gl
    const { rgb, r, g, b } = edits.curves
    const identity =
      isIdentityCurve(rgb) && isIdentityCurve(r) && isIdentityCurve(g) && isIdentityCurve(b)
    if (identity) return false

    const data = new Float32Array(CURVE_LUT_SIZE * 4)
    data.set(sampleCurve(rgb), 0)
    data.set(sampleCurve(r), CURVE_LUT_SIZE)
    data.set(sampleCurve(g), CURVE_LUT_SIZE * 2)
    data.set(sampleCurve(b), CURVE_LUT_SIZE * 3)

    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture)
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, CURVE_LUT_SIZE, 4,
      gl.RED, gl.FLOAT, data,
    )
    return true
  }

  /**
   * Coverage maps for subject masks, four to an RGBA texture — one per channel.
   *
   * Uploaded here rather than derived here: finding a subject is a model in a
   * worker (see `subject/detect.ts`), and the render graph only ever samples
   * the answer. The maps arrive square, in stretched upright uv of the picture
   * as shot; the shader reads them through `maskContentUv`, which undoes the
   * lens correction the picture is drawn with.
   */
  /** The lens correction in force; see `lens/uniforms.ts`. */
  private lens: LensUniforms = IDENTITY_LENS

  /**
   * Set before a render, by whoever resolved the photo's lens. Kept here rather
   * than passed with each render because every path in — the preview, the
   * histogram readback, the export — must draw the same geometry, and a
   * parameter can be forgotten on one of them.
   */
  setLens(lens: LensUniforms | null) {
    this.lens = lens ?? IDENTITY_LENS
  }

  setSubjectMaps(maps: ({ data: Uint8ClampedArray; size: number } | null)[]) {
    const gl = this.gl
    const live = maps.slice(0, MAX_SUBJECT_MASKS)
    this.subjectReady = live.map((m) => m !== null)
    const size = live.find((m) => m)?.size ?? 0

    if (!size) {
      if (this.subjectTexture) gl.deleteTexture(this.subjectTexture)
      this.subjectTexture = null
      return
    }

    // One interleaved RGBA buffer, because four single-channel textures would
    // be four samplers and four binding points for what is one lookup.
    const rgba = new Uint8Array(size * size * 4)
    live.forEach((map, channel) => {
      if (!map || map.size !== size) return
      for (let i = 0; i < size * size; i++) rgba[i * 4 + channel] = map.data[i]
    })

    if (!this.subjectTexture) this.subjectTexture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.subjectTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    // LINEAR: the map is smaller than the frame, and its edges came from the
    // refinement rather than from its resolution, so smoothing between samples
    // is right where NEAREST would show the grid.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  /**
   * Coverage for the painted masks, one to a channel, in the order they appear
   * among the masks. The maps are kept by whoever draws them (`brush-mask.ts`),
   * so the same ones coming back means nothing to upload.
   */
  setBrushMaps(maps: (BrushMap | null)[]) {
    const gl = this.gl
    const live = maps.slice(0, MAX_BRUSH_MASKS)
    if (
      this.brushTexture &&
      live.length === this.brushMaps.length &&
      live.every((m, i) => m === this.brushMaps[i])
    ) {
      return
    }
    this.brushMaps = live
    this.brushReady = live.map((m) => m !== null)
    const first = live.find((m) => m)

    if (!first) {
      if (this.brushTexture) gl.deleteTexture(this.brushTexture)
      this.brushTexture = null
      return
    }

    const { width, height } = first
    const rgba = new Uint8Array(width * height * 4)
    live.forEach((map, channel) => {
      if (!map || map.width !== width || map.height !== height) return
      const { data } = map
      for (let i = 0, o = channel; i < data.length; i++, o += 4) rgba[o] = data[i]
    })

    if (!this.brushTexture) this.brushTexture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.brushTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  /**
   * Heal the retouch strokes into a copy of the source.
   *
   * Handed patches rather than strokes: finding the source of a heal and
   * running the fill model are a worker's business (see `retouch/retouch.ts`),
   * and the render graph only ever samples the answer. The patches are in the
   * stored texture's own pixels, so they drop in with no mapping at all, and
   * every later stage — lens correction, geometry, the grade — sees a picture
   * that simply never had the spots.
   */
  /**
   * Where the blur brush has been. Read by the detail pass, which defocuses
   * the graded picture there — the one retouch that sits on top of the edit
   * rather than under it. Always leaves a texture bound, if only a blank one,
   * because a sampler pointing at nothing is undefined in some drivers.
   */
  setRetouchBlur(map: BlurMap | null) {
    if (map === this.retouchBlurMap && this.retouchBlurTexture) return
    const gl = this.gl
    this.retouchBlurMap = map
    const upload = map ?? BLANK_BLUR
    if (!this.retouchBlurTexture) this.retouchBlurTexture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.retouchBlurTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, upload.width, upload.height, 0, gl.RED, gl.UNSIGNED_BYTE, upload.data)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  setRetouch(patches: RetouchPatch[] | null, key: string) {
    const gl = this.gl
    if (!patches?.length || !this.imageTexture) {
      if (this.retouchTexture) gl.deleteTexture(this.retouchTexture)
      this.retouchTexture = null
      this.retouchKey = ''
      return
    }
    if (key === this.retouchKey && this.retouchTexture) return

    const w = this.storedWidth
    const h = this.storedHeight
    if (!this.retouchTexture) {
      this.retouchTexture = gl.createTexture()
      if (!this.retouchTexture) throw new Error('WebGL: could not allocate the retouch texture')
      gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
      gl.bindTexture(gl.TEXTURE_2D, this.retouchTexture)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      this.retouchSize = { w, h }
    } else if (this.retouchSize.w !== w || this.retouchSize.h !== h) {
      // texStorage is immutable: a new picture of a different size needs a new texture.
      gl.deleteTexture(this.retouchTexture)
      this.retouchTexture = null
      this.setRetouch(patches, key)
      return
    }

    // Start from the original on the GPU, then lay the patches over it in
    // stroke order — a later stroke's patch already contains any earlier one
    // it overlaps, so plain overwriting is the right composite.
    const read = gl.createFramebuffer()
    const draw = gl.createFramebuffer()
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read)
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.imageTexture, 0)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw)
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.retouchTexture, 0)
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.deleteFramebuffer(read)
    gl.deleteFramebuffer(draw)

    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.retouchTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    for (const p of patches) {
      if (p.x < 0 || p.y < 0 || p.x + p.width > w || p.y + p.height > h) continue
      gl.texSubImage2D(gl.TEXTURE_2D, 0, p.x, p.y, p.width, p.height, gl.RGBA, gl.UNSIGNED_BYTE, p.data)
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    this.retouchKey = key
  }

  /* ─────────────────────────── drawing ─────────────────────────── */

  private draw() {
    const gl = this.gl
    gl.bindVertexArray(this.quad.vao)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.bindVertexArray(null)
  }

  private bindTexture(unit: number, target: number, texture: WebGLTexture | null) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, texture)
  }

  /** Colour pass — writes the geometry-corrected, graded image into `rtColor`. */
  private colorPass(width: number, height: number, edits: EditState, look: LookConfig | null) {
    const gl = this.gl
    const hasCurves = this.uploadCurves(edits)

    this.rtColor.resize(width, height)
    this.rtColor.bind()
    gl.useProgram(this.colorProgram)

    // The before view and a shut retouch eye both hand in no strokes, and see
    // the picture as it was shot.
    const retouched = edits.retouch.some((s) => s.enabled) && this.retouchTexture
    const before = this.renderingBefore ? this.beforeTexture : null
    this.bindTexture(0, gl.TEXTURE_2D, before ?? (retouched ? this.retouchTexture : this.imageTexture))
    this.bindTexture(1, gl.TEXTURE_2D, this.curveTexture)
    this.bindTexture(2, gl.TEXTURE_3D, this.lutTexture)
    this.colorU.i('uImage', 0)
    this.colorU.i('uCurves', 1)
    this.colorU.i('uLut', 2)
    const region = this.region
    this.colorU.v4('uRegion', region?.x ?? 0, region?.y ?? 0, region?.w ?? 1, region?.h ?? 1)

    this.colorU.mat3(
      'uUvTransform',
      this.uprightWidth
        ? buildUvTransform(
            this.uprightWidth,
            this.uprightHeight,
            edits.crop,
            this.orientation,
            edits.perspective,
          )
        : mat3Identity(),
    )

    // Lens correction works on the stored texture — the pixels as the sensor
    // made them, before the EXIF turn — because that is the frame the lens
    // drew. Its shorter side is the unit, whichever way the camera was held.
    const swap = swapsAxes(this.orientation)
    const storedW = swap ? this.uprightHeight : this.uprightWidth
    const storedH = swap ? this.uprightWidth : this.uprightHeight
    const short = Math.max(1, Math.min(storedW || 1, storedH || 1))
    const lens = this.lens
    this.colorU.v2('uLensNorm', (storedW || 1) / short, (storedH || 1) / short)
    this.colorU.v4('uDistK', ...lens.distK)
    this.colorU.f('uLensZoom', lens.zoom)
    this.colorU.v3('uTcaR', ...lens.tcaR)
    this.colorU.v3('uTcaB', ...lens.tcaB)
    this.colorU.v3('uVigK', ...lens.vigK)
    this.colorU.f('uVigAmount', lens.vigAmount)

    const [gr, gg, gb] = whiteBalanceGain(edits.temperature, edits.tint)
    this.colorU.v3('uWbGain', gr, gg, gb)
    this.colorU.f('uExposure', edits.exposure)
    this.colorU.f('uContrast', edits.contrast / 100)
    this.colorU.f('uHighlights', edits.highlights / 100)
    this.colorU.f('uShadows', edits.shadows / 100)
    this.colorU.f('uWhites', edits.whites / 100)
    this.colorU.f('uBlacks', edits.blacks / 100)
    this.colorU.f('uVibrance', edits.vibrance / 100)
    this.colorU.f('uSaturation', edits.saturation / 100)
    this.colorU.b('uHasCurves', hasCurves)

    const hue: number[] = []
    const sat: number[] = []
    const lum: number[] = []
    let hasHsl = false
    for (const band of HSL_BANDS) {
      const a = edits.hsl[band]
      hue.push(a.hue / 100)
      sat.push(a.sat / 100)
      lum.push(a.lum / 100)
      if (a.hue || a.sat || a.lum) hasHsl = true
    }
    this.colorU.fv('uHslH', hue)
    this.colorU.fv('uHslS', sat)
    this.colorU.fv('uHslL', lum)
    this.colorU.b('uHasHsl', hasHsl)

    const grade = edits.colorGrade
    let hasGrade = grade.global.sat > 0 || grade.global.lum !== 0
    for (const zone of ['shadows', 'midtones', 'highlights'] as const) {
      const z = grade[zone]
      // Hue alone paints nothing — a zone only bites once it has saturation.
      if (z.sat > 0 || z.lum !== 0) hasGrade = true
      this.colorU.v3(`uGrade${zone[0].toUpperCase()}${zone.slice(1)}`, z.hue / 360, z.sat / 100, z.lum / 100)
    }
    this.colorU.v3('uGradeGlobal', grade.global.hue / 360, grade.global.sat / 100, grade.global.lum / 100)
    this.colorU.f('uGradeBalance', grade.balance / 100)
    this.colorU.f('uGradeBlending', grade.blending / 100)
    this.colorU.b('uHasGrade', hasGrade)

    const lookActive = Boolean(look && this.lutTexture && this.lutSize > 0)
    this.colorU.b('uHasLut', lookActive)
    this.colorU.f('uLookStrength', lookActive ? edits.look.strength / 100 : 0)

    this.draw()
  }

  /**
   * Hand a program everything it needs to evaluate the masks. The geometry is
   * the same for all three that read masks; only the adjustments differ, so a
   * pass takes the parts it will actually use.
   */
  private setMaskUniforms(
    u: Uniforms,
    packed: PackedMasks,
    edits: EditState,
    parts: { tone?: boolean; detail?: boolean } = {},
  ) {
    u.i('uMaskCount', packed.count)
    // The transform goes in whatever the count: the blur brush reads the same
    // upright uv the masks do, and it can be there when no mask is.
    u.mat3(
      'uMaskTransform',
      this.uprightWidth
        ? buildUprightTransform(
            this.uprightWidth,
            this.uprightHeight,
            edits.crop,
            edits.perspective,
          )
        : mat3Identity(),
    )
    // The *upright* aspect, not the displayed one: a mask is anchored to the
    // picture, so a quarter turn must not reshape it.
    u.f('uMaskAspect', (this.uprightWidth || 1) / (this.uprightHeight || 1))
    // The lens model, for the maps: they were made from the pixels as shot,
    // and the picture is drawn with the correction on.
    u.v4('uMaskLensK', ...this.lens.distK)
    u.f('uMaskLensZoom', this.lens.zoom)
    if (packed.count === 0) return

    // Unit 5: the detail pass already holds 0–4, and 7 is the scratch unit the
    // upload helpers borrow. Bound for every mask-reading pass whether or not a
    // subject mask is present, because a sampler left pointing at nothing is
    // undefined behaviour in some drivers rather than simply unused.
    this.bindTexture(SUBJECT_UNIT, this.gl.TEXTURE_2D, this.subjectTexture)
    u.i('uSubject', SUBJECT_UNIT)
    this.bindTexture(BRUSH_UNIT, this.gl.TEXTURE_2D, this.brushTexture)
    u.i('uBrush', BRUSH_UNIT)

    u.iv('uMaskKind', packed.kind)
    u.v4v('uMaskGeom', packed.geom)
    u.v4v('uMaskShape', packed.shape)
    u.iv('uMaskWithin', packed.within)

    if (parts.tone) {
      u.v4v('uMaskToneA', packed.toneA)
      u.v4v('uMaskToneB', packed.toneB)
      u.v3v('uMaskWb', packed.wb)
    }
    if (parts.detail) u.v4v('uMaskDetail', packed.detail)
  }

  /**
   * Local adjustments. Skipped outright when no mask carries tone or colour —
   * a frame with masks that only sharpen never pays for this pass.
   */
  private localPass(
    width: number,
    height: number,
    edits: EditState,
    packed: PackedMasks,
  ): RenderTarget {
    if (!packed.hasTone) return this.rtColor

    const gl = this.gl
    this.rtLocal.resize(width, height)
    this.rtLocal.bind()
    gl.useProgram(this.localProgram)

    this.bindTexture(0, gl.TEXTURE_2D, this.rtColor.texture)
    this.localU.i('uImage', 0)
    this.setMaskUniforms(this.localU, packed, edits, { tone: true })
    this.draw()

    return this.rtLocal
  }

  private blurInto(
    dest: RenderTarget,
    source: WebGLTexture,
    width: number,
    height: number,
    radius: number,
  ) {
    const gl = this.gl
    gl.useProgram(this.blurProgram)
    this.blurU.i('uImage', 0)
    this.blurU.v2('uTexel', 1 / width, 1 / height)
    this.blurU.f('uRadius', radius)

    this.rtPing.resize(width, height)
    this.rtPing.bind()
    this.bindTexture(0, gl.TEXTURE_2D, source)
    this.blurU.v2('uDirection', 1, 0)
    this.draw()

    dest.resize(width, height)
    dest.bind()
    this.bindTexture(0, gl.TEXTURE_2D, this.rtPing.texture)
    this.blurU.v2('uDirection', 0, 1)
    this.draw()
  }

  private detailPass(
    source: RenderTarget,
    width: number,
    height: number,
    edits: EditState,
    packed: PackedMasks,
  ): RenderTarget {
    const masked = packed.hasDetail
      ? packed.detailNeeds
      : { wide: false, mid: false, tight: false, soft: false }
    const needsWide = edits.clarity !== 0 || edits.dehaze !== 0 || masked.wide
    const needsTone = edits.dynamicRange !== 0
    const needsMid = edits.texture !== 0 || masked.mid
    const needsTight =
      edits.sharpen > 0 || edits.denoiseLuma > 0 || edits.denoiseChroma > 0 || masked.tight
    // The blur brush wants the defocused copies too. The map is the gate — it
    // holds only enabled strokes, and the one still being painted, which is not
    // in `edits` yet — except on the before side, which shows no retouch.
    const brushBlur = this.retouchBlurMap !== null && !this.renderingBefore
    const needsSoft = masked.soft || brushBlur
    if (!needsWide && !needsMid && !needsTight && !needsTone && !needsSoft) return source

    const gl = this.gl
    // Clarity and the dehaze veil estimate both want a radius that scales with
    // the image; texture sits a few pixels out; sharpening and denoise want a
    // radius near one pixel whatever the size. Each blur is skipped unless
    // something downstream reads it — they are two passes apiece.
    const wideRadius = Math.max(3, Math.min(width, height) / 90)
    if (needsWide) this.blurInto(this.rtWide, source.texture, width, height, wideRadius)
    if (needsMid) this.blurInto(this.rtMid, source.texture, width, height, 3.2)
    if (needsTight) this.blurInto(this.rtTight, source.texture, width, height, 1.1)
    // Far wider than clarity's: this one is describing "the area around here",
    // and a tight neighbourhood is what puts a rim along every skyline.
    if (needsTone) {
      this.blurInto(this.rtTone, source.texture, width, height, Math.max(12, Math.min(width, height) / 14))
    }

    /*
     * The two defocused copies a mask's blur travels between.
     *
     * Built by shrinking the frame rather than by widening the kernel. A blur
     * pass is nine taps however far it reaches, so asking one for a defocus
     * radius spaces those taps tens of pixels apart and the nine copies show
     * as a grid over everything blurred — plainly visible at any strength
     * worth having. Every pass here keeps its taps about a pixel apart at its
     * own resolution and takes the reach from that resolution being low, which
     * is the only way nine taps cover that much ground smoothly. Sampling the
     * small copies back at full size costs nothing: the hardware's LINEAR
     * filter does it, and by then there is no detail left to lose.
     *
     * Two copies rather than one because the slider has to mean *more blur*,
     * not *more of the blur*. Fading the sharp frame into a single far copy is
     * the Orton glow — two pictures at once — for the whole of its first half.
     * The short throw gives the shader somewhere to pass through, so the low
     * half of the slider shortens the focal distance and only the high half
     * deepens it.
     */
    if (needsSoft) {
      // Down by halves while there is a long way to go: each step averages
      // where one long jump would point-sample, and aliasing the frame's own
      // noise into blotches is the one thing a blur cannot undo afterwards.
      let w = width
      let h = height
      let small = source.texture
      while (Math.min(w, h) > SOFT_LEVEL_EDGE * 2) {
        w = Math.max(1, Math.round(w / 2))
        h = Math.max(1, Math.round(h / 2))
        this.blurInto(this.rtSoftNear, small, w, h, 1)
        small = this.rtSoftNear.texture
      }

      // Then the rest of the way in one step, which is now short enough to take.
      const scale = Math.min(1, SOFT_LEVEL_EDGE / Math.max(1, Math.min(w, h)))
      const lw = Math.max(1, Math.round(w * scale))
      const lh = Math.max(1, Math.round(h * scale))

      this.blurInto(this.rtSoftNear, small, lw, lh, 1)
      // The long throw grows out of the short one, so the two sit on one axis
      // and the slider travels along it rather than crossfading between two
      // unrelated pictures.
      this.blurInto(this.rtSoft, this.rtSoftNear.texture, lw, lh, 1)
      for (let i = 2; i < SOFT_FAR_PASSES; i++) {
        this.blurInto(this.rtSoft, this.rtSoft.texture, lw, lh, 1)
      }
    }

    this.rtDetail.resize(width, height)
    this.rtDetail.bind()
    gl.useProgram(this.detailProgram)

    this.bindTexture(0, gl.TEXTURE_2D, source.texture)
    this.bindTexture(1, gl.TEXTURE_2D, this.rtWide.texture)
    this.bindTexture(2, gl.TEXTURE_2D, this.rtTight.texture)
    this.bindTexture(3, gl.TEXTURE_2D, this.rtMid.texture)
    this.bindTexture(4, gl.TEXTURE_2D, this.rtTone.texture)
    this.bindTexture(SOFT_UNIT, gl.TEXTURE_2D, this.rtSoft.texture)
    this.bindTexture(SOFT_NEAR_UNIT, gl.TEXTURE_2D, this.rtSoftNear.texture)
    if (!this.retouchBlurTexture) this.setRetouchBlur(null)
    this.bindTexture(RETOUCH_BLUR_UNIT, gl.TEXTURE_2D, this.retouchBlurTexture)
    this.detailU.i('uRetouchBlur', RETOUCH_BLUR_UNIT)
    this.detailU.i('uRetouchBlurOn', brushBlur ? 1 : 0)
    this.detailU.i('uImage', 0)
    this.detailU.i('uWideBlur', 1)
    this.detailU.i('uTightBlur', 2)
    this.detailU.i('uMidBlur', 3)
    this.detailU.i('uToneBlur', 4)
    this.detailU.i('uSoftBlur', SOFT_UNIT)
    this.detailU.i('uSoftNear', SOFT_NEAR_UNIT)
    this.detailU.f('uClarity', edits.clarity / 100)
    this.detailU.f('uTexture', edits.texture / 100)
    this.detailU.f('uDehaze', edits.dehaze / 100)
    this.detailU.f('uSharpen', edits.sharpen / 100)
    this.detailU.f('uDenoiseLuma', edits.denoiseLuma / 100)
    this.detailU.f('uDenoiseChroma', edits.denoiseChroma / 100)
    this.detailU.f('uDynamicRange', edits.dynamicRange / 100)
    this.setMaskUniforms(this.detailU, packed.hasDetail ? packed : EMPTY_MASKS, edits, {
      detail: true,
    })
    this.draw()

    return this.rtDetail
  }

  private finishPass(
    source: RenderTarget,
    width: number,
    height: number,
    edits: EditState,
    look: LookConfig | null,
    packed: PackedMasks,
    overlay: number | null,
    destFramebuffer: WebGLFramebuffer | null,
    scissor?: { x: number; y: number; width: number; height: number },
  ) {
    const gl = this.gl

    // The bloom that halation spreads is a wide blur of what finishing is about
    // to draw, so it has to be built before the destination is bound.
    if (edits.halation > 0) {
      this.blurInto(
        this.rtHalo,
        source.texture,
        width,
        height,
        Math.max(6, Math.min(width, height) / 45),
      )
    }
    // Glow wants a wider, smoother spread than halation: a second, finer pass
    // over the first fills in the gaps the widely spaced taps leave behind.
    if (edits.glow > 0) {
      const radius = Math.max(8, Math.min(width, height) / 40)
      this.blurInto(this.rtGlow, source.texture, width, height, radius)
      this.blurInto(this.rtGlow, this.rtGlow.texture, width, height, radius * 0.45)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, destFramebuffer)
    if (scissor) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(scissor.x, scissor.y, scissor.width, scissor.height)
    }
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.finishProgram)

    this.bindTexture(0, gl.TEXTURE_2D, source.texture)
    this.bindTexture(1, gl.TEXTURE_2D, this.rtHalo.texture)
    this.finishU.i('uImage', 0)
    this.finishU.i('uHaloBlur', 1)
    this.bindTexture(2, gl.TEXTURE_2D, this.rtGlow.texture)
    this.finishU.i('uGlowBlur', 2)
    this.finishU.f('uGlow', edits.glow / 100)
    this.finishU.v2('uResolution', width, height)
    this.finishU.f('uHalation', edits.halation / 100)
    this.finishU.f('uGrain', edits.grain / 100)
    // Grain size is in output pixels, scaled so 0..100 spans fine to chunky.
    this.finishU.f('uGrainSize', 1 + (edits.grainSize / 100) * 5)
    this.finishU.f('uGrainShadowBias', look?.grain.shadowBias ?? 0.5)
    this.finishU.f('uVignette', edits.vignette / 100)
    // Tie the noise field to the crop so panning the crop does not shimmer.
    this.finishU.f('uSeed', edits.crop.x * 31.7 + edits.crop.y * 17.3)

    // An overlay outside the packed range would index past the uniform arrays,
    // so an out-of-date selection simply shows nothing.
    const shown = overlay != null && overlay >= 0 && overlay < packed.count ? overlay : -1
    this.finishU.i('uMaskOverlay', shown)
    this.finishU.i('uClipShadows', this.clipWarning?.shadows ? 1 : 0)
    this.finishU.i('uClipHighlights', this.clipWarning?.highlights ? 1 : 0)
    if (shown >= 0) this.setMaskUniforms(this.finishU, packed, edits)
    else this.finishU.i('uMaskCount', 0)

    this.draw()

    if (scissor) gl.disable(gl.SCISSOR_TEST)
  }

  /**
   * The mat, drawn over the framed output with the finished picture copied into
   * the middle of it.
   *
   * `inner` is already in this shader's coordinates — y-up, bottom first — see
   * the note in runChain about who does the flip.
   */
  private framePass(
    source: RenderTarget,
    width: number,
    height: number,
    inner: { x0: number; y0: number; x1: number; y1: number },
    color: string,
    destFramebuffer: WebGLFramebuffer | null,
    scissor?: { x: number; y: number; width: number; height: number },
  ) {
    const gl = this.gl

    gl.bindFramebuffer(gl.FRAMEBUFFER, destFramebuffer)
    if (scissor) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(scissor.x, scissor.y, scissor.width, scissor.height)
    }
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.frameProgram)

    this.bindTexture(0, gl.TEXTURE_2D, source.texture)
    this.frameU.i('uImage', 0)
    this.frameU.v4('uInner', inner.x0, inner.y0, inner.x1, inner.y1)
    const [r, g, b] = parseHexColor(color)
    this.frameU.v3('uColor', r, g, b)

    this.draw()

    if (scissor) gl.disable(gl.SCISSOR_TEST)
  }

  /**
   * Run the whole chain once, landing in `destFramebuffer` (null = canvas). Any
   * scissor is applied to the final pass only: the intermediate targets have to
   * be written in full, or the blur taps beside the split would read stale
   * pixels from the previous pass.
   *
   * `width` and `height` are the *framed* output. Everything up to and including
   * the finish pass runs at the picture's own size, so `uResolution`, the grain
   * scale, the vignette and the halation and glow radii all keep meaning what they meant
   * before a mat could exist; only the last draw is larger.
   */
  private runChain(
    width: number,
    height: number,
    edits: EditState,
    look: LookConfig | null,
    destFramebuffer: WebGLFramebuffer | null,
    scissor?: { x: number; y: number; width: number; height: number },
    overlay: number | null = null,
    layout?: FrameLayout | null,
  ) {
    const packed = packMasks(edits.masks, this.subjectReady, this.brushReady)
    const framed = layout?.framed
      ? layout
      : { photo: { width, height }, width, height, inset: { top: 0, right: 0, bottom: 0, left: 0 }, framed: false }

    const w = framed.photo.width
    const h = framed.photo.height

    this.colorPass(w, h, edits, look)
    const local = this.localPass(w, h, edits, packed)
    const detail = this.detailPass(local, w, h, edits, packed)

    if (!framed.framed) {
      this.finishPass(detail, w, h, edits, look, packed, overlay, destFramebuffer, scissor)
      return
    }

    this.rtFramed.resize(w, h)
    this.finishPass(detail, w, h, edits, look, packed, overlay, this.rtFramed.framebuffer)

    /*
     * The one place the axis is flipped. The passthrough vertex shader the frame
     * pass runs on puts vUv.y == 0 at the bottom, while `inset` is named the way
     * CSS names it, from the top. Converting here keeps the flip beside this
     * comment instead of burying a second one in the shader.
     */
    this.framePass(
      this.rtFramed,
      width,
      height,
      {
        x0: framed.inset.left / width,
        y0: framed.inset.bottom / height,
        x1: (width - framed.inset.right) / width,
        y1: (height - framed.inset.top) / height,
      },
      edits.frame.color,
      destFramebuffer,
      scissor,
    )
  }

  /**
   * Render to the bound canvas. When `splitAt` is set, the chain runs twice and
   * the scissor box keeps the original on the left — the design's split compare.
   */
  render(width: number, height: number, options: RenderOptions) {
    if (!this.imageTexture || width <= 0 || height <= 0) return
    const gl = this.gl
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)

    const { edits, look, splitAt, beforeOnly, maskOverlay, frame } = options
    const original = originalEdits(edits)
    this.clipWarning = options.clipWarning ?? null
    try {
      this.renderOnScreen(width, height, edits, original, look, splitAt, beforeOnly, maskOverlay, frame)
    } finally {
      // Never left on for whatever renders next: a readback, an export.
      this.clipWarning = null
    }
  }

  private clipWarning: { shadows: boolean; highlights: boolean } | null = null

  private renderOnScreen(
    width: number,
    height: number,
    edits: EditState,
    original: EditState,
    look: LookConfig | null,
    splitAt: RenderOptions['splitAt'],
    beforeOnly: RenderOptions['beforeOnly'],
    maskOverlay: RenderOptions['maskOverlay'],
    frame: RenderOptions['frame'],
  ) {
    if (beforeOnly) {
      this.renderingBefore = true
      try {
        this.runChain(width, height, original, null, null, undefined, null, frame)
      } finally {
        this.renderingBefore = false
      }
      return
    }

    this.runChain(width, height, edits, look, null, undefined, maskOverlay ?? null, frame)

    if (splitAt != null && splitAt > 0) {
      /*
       * The cut travels across the picture, not across the mat.
       *
       * `splitAt` is the handle's position over the photograph, and the mat is
       * identical on both sides of it — `originalEdits` spreads the state before
       * zeroing the adjustments, so both runs draw the same border. Measuring
       * the cut against the framed width instead would spend the first and last
       * few percent of the handle's travel dragging a line through a border
       * where nothing can change, and the compare would never quite reach the
       * left edge of the photograph.
       */
      const inner = frame?.framed ? frame : null
      const photoLeft = inner ? inner.inset.left : 0
      const photoWidth = inner ? inner.photo.width : width
      const cut = photoLeft + Math.round(photoWidth * Math.min(splitAt, 1))
      this.renderingBefore = true
      try {
        this.runChain(
          width, height, original, null, null,
          { x: 0, y: 0, width: cut, height }, null, frame,
        )
      } finally {
        this.renderingBefore = false
      }
    }
  }

  /**
   * Render off-screen and read the pixels back. Used for the histogram at a
   * small size and for export at full resolution.
   */
  renderToPixels(
    width: number,
    height: number,
    edits: EditState,
    look: LookConfig | null,
  ): Uint8ClampedArray {
    // A dedicated target: the chain writes through rtColor/rtWide/rtDetail, so
    // reading back from any of those would alias a texture the chain samples.
    //
    // No frame layout is passed, so the mat is not drawn — deliberately. This is
    // where the histogram and the clipping indicators are measured, and a white
    // border would pile a spike onto one end of both and read as a photograph
    // that had blown its highlights.
    this.rtRead.resize(width, height)
    this.runChain(width, height, edits, look, this.rtRead.framebuffer)

    const gl = this.gl
    const pixels = new Uint8ClampedArray(width * height * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.rtRead.framebuffer)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return pixels
  }

  /**
   * Release this renderer's GPU objects.
   *
   * `loseContext` force-kills the whole WebGL context, which frees it
   * immediately instead of waiting for the canvas to be collected. That is what
   * a short-lived renderer on its own throwaway canvas wants — browsers cap the
   * number of live contexts, and an export that leaked one per run would
   * eventually push the viewport's context out.
   *
   * It must stay *off* by default: a renderer attached to a canvas that outlives
   * it (the viewport's, which React re-initialises on every StrictMode remount
   * and every fast refresh) would hand the next renderer a dead context, where
   * shaders silently fail to compile with a null info log.
   */
  dispose(options: { loseContext?: boolean } = {}) {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl

    for (const rt of [
      this.rtColor, this.rtLocal, this.rtPing, this.rtWide, this.rtTone, this.rtMid,
      this.rtTight, this.rtHalo, this.rtGlow, this.rtSoftNear, this.rtSoft, this.rtDetail, this.rtFramed,
      this.rtRead,
    ]) {
      rt.dispose()
    }
    for (const p of [
      this.colorProgram, this.localProgram, this.blurProgram, this.detailProgram,
      this.finishProgram, this.frameProgram,
    ]) {
      gl.deleteProgram(p)
    }
    if (this.imageTexture) gl.deleteTexture(this.imageTexture)
    if (this.beforeTexture) gl.deleteTexture(this.beforeTexture)
    if (this.lutTexture) gl.deleteTexture(this.lutTexture)
    if (this.brushTexture) gl.deleteTexture(this.brushTexture)
    if (this.subjectTexture) gl.deleteTexture(this.subjectTexture)
    if (this.retouchTexture) gl.deleteTexture(this.retouchTexture)
    if (this.retouchBlurTexture) gl.deleteTexture(this.retouchBlurTexture)
    gl.deleteTexture(this.curveTexture)
    gl.deleteVertexArray(this.quad.vao)
    gl.deleteBuffer(this.quad.buffer)

    if (options.loseContext) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/** Uploaded in place of the real masks when a pass must ignore them. */
const EMPTY_MASKS = packMasks([])

/** What the blur sampler reads when no stroke has been painted: nothing, everywhere. */
const BLANK_BLUR: BlurMap = { data: new Uint8ClampedArray(1), width: 1, height: 1 }

/**
 * The "before" state: geometry kept, every adjustment dropped. Comparing
 * against an uncropped frame would just look like a different photo.
 */
/**
 * '#rrggbb' to linear-ish 0..1 components.
 *
 * No sRGB decode: the rest of the finish pass writes display-referred values
 * straight out, so a mat asked for #ffffff has to land on the same white the
 * canvas would show for that hex, not a lightened one.
 */
function parseHexColor(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').trim())
  // White, not black, for anything unreadable: a mat is a mat, and a black one
  // on a dark photograph looks like the border simply failed to draw.
  if (!m) return [1, 1, 1]
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function originalEdits(edits: EditState): EditState {
  return {
    ...edits,
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    temperature: NEUTRAL_TEMPERATURE,
    tint: 0,
    vibrance: 0,
    saturation: 0,
    curves: identityCurves(),
    dynamicRange: 0,
    masks: [],
    retouch: [],
    hsl: Object.fromEntries(HSL_BANDS.map((b) => [b, { hue: 0, sat: 0, lum: 0 }])) as EditState['hsl'],
    look: { id: null, strength: 0 },
    clarity: 0,
    sharpen: 0,
    denoiseLuma: 0,
    denoiseChroma: 0,
    grain: 0,
    vignette: 0,
  }
}
