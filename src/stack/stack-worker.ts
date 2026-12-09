/// <reference lib="webworker" />

import type { Orientation } from '../io/exif'
import { applyOrientationTransform } from '../io/orient'
import { luminance } from './align'
import { IDENTITY3, isIdentity3, multiply, scaleMat3, scaling, translation, type Mat3 } from './homography'
import { registerFrames } from './register'
import { commonRect, sourceWindow, warpRgba, type Rect } from './warp'
import {
  blendBase,
  combineStrip,
  exposureWeights,
  focusEnergy,
  fuseStrip,
  normaliseWeights,
  selectSharpest,
  type HalfFrame,
} from './fuse'
import type { StackMode } from './modes'

/**
 * Stacking, off the main thread.
 *
 * The frames arrive as bitmaps and stay bitmaps: the browser holds their
 * pixels, and this worker only ever reads a strip of each at a time, through
 * a 2D canvas. A frame that has to be moved to sit over the reference is
 * resampled as it is read (`warp.ts`) — the part of it the strip needs, put
 * through the matrix registration found — so what `fuse.ts` is handed is
 * already in place, and its arithmetic never has to know a frame moved.
 */

export interface StackRequest {
  id: string
  mode: StackMode
  align: boolean
  frames: { bitmap: ImageBitmap; orientation: Orientation }[]
}

export type StackStage = 'aligning' | 'merging' | 'encoding'

export type StackReply =
  | { id: string; stage: StackStage; fraction: number }
  | { id: string; ok: true; blob: Blob; width: number; height: number; unaligned: number }
  | { id: string; ok: false; error: string }

/** Long edge of the copies the frames are registered on. */
const ALIGN_EDGE = 1600
/** Pixels of every frame read per strip. */
const STRIP_PIXELS = 3_000_000

function context(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('this browser cannot stack photos')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return ctx
}

/** Bake the EXIF turn in, so every later step works on the picture upright. */
function upright(bitmap: ImageBitmap, orientation: Orientation): ImageBitmap {
  if (orientation === 1) return bitmap
  const swap = orientation >= 5
  const width = swap ? bitmap.height : bitmap.width
  const height = swap ? bitmap.width : bitmap.height
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('this browser cannot stack photos')
  applyOrientationTransform(ctx, orientation, width, height)
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.transferToImageBitmap()
}

/** Luma of each frame on a small copy, for registration and for ranking by brightness. */
function smallLuma(frames: ImageBitmap[], width: number, height: number): Uint8Array[] {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = context(canvas)
  return frames.map((frame) => {
    ctx.drawImage(frame, 0, 0, width, height)
    return luminance(ctx.getImageData(0, 0, width, height).data, width, height)
  })
}

/**
 * The frame the others are moved onto. For an exposure bracket that is the
 * middle exposure, which shares the most unclipped picture with both ends;
 * otherwise the first, which is the one the photographer framed.
 */
function referenceIndex(mode: StackMode, lumas: Uint8Array[]): number {
  if (mode !== 'exposure') return 0
  const means = lumas.map((luma, index) => {
    let sum = 0
    for (let i = 0; i < luma.length; i += 7) sum += luma[i]
    return { index, mean: sum / luma.length }
  })
  means.sort((a, b) => a.mean - b.mean)
  return means[means.length >> 1].index
}

/** A canvas to read part of a frame through, grown when a larger part is asked for. */
function reader(): (frame: CanvasImageSource, from: Rect, width: number, height: number) => Uint8ClampedArray {
  const canvas = new OffscreenCanvas(1, 1)
  let ctx = context(canvas)
  return (frame, from, width, height) => {
    if (canvas.width < width || canvas.height < height) {
      canvas.width = Math.max(canvas.width, width)
      canvas.height = Math.max(canvas.height, height)
      ctx = context(canvas)
    }
    // No blending with what the last read left behind.
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(frame, from.x, from.y, from.width, from.height, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height).data
  }
}

async function run(request: StackRequest): Promise<void> {
  const { id, mode } = request
  const report = (stage: StackStage, fraction: number) => {
    self.postMessage({ id, stage, fraction } satisfies StackReply)
  }

  const frames = request.frames.map((f) => upright(f.bitmap, f.orientation))
  try {
    const { width, height } = frames[0]
    if (frames.some((f) => f.width !== width || f.height !== height)) {
      throw new Error('These photos are different sizes. A stack is made of frames from one camera, shot the same way.')
    }

    /* ── register ── */
    // Reference → frame, one to a frame, in the pixels of the full picture.
    let transforms: Mat3[] = frames.map(() => IDENTITY3)
    let unaligned = 0
    if (request.align) {
      report('aligning', 0)
      const k = Math.min(1, ALIGN_EDGE / Math.max(width, height))
      const sw = Math.max(1, Math.round(width * k))
      const sh = Math.max(1, Math.round(height * k))
      const lumas = smallLuma(frames, sw, sh)
      const reference = referenceIndex(mode, lumas)
      const fit = (from: number, to: number): Mat3 => {
        const { transform, ok } = registerFrames(lumas[from], lumas[to], sw, sh)
        if (!ok) unaligned++
        return transform
      }

      const small: Mat3[] = []
      for (let index = 0; index < lumas.length; index++) {
        if (index === reference) small.push(IDENTITY3)
        // A focus bracket is registered frame to frame and the steps chained.
        // Its first and last frames are sharp in different places and have
        // little to agree on; neighbours differ by one small step of the lens.
        else if (mode === 'focus') small.push(multiply(fit(index - 1, index), small[index - 1]))
        else small.push(fit(reference, index))
        report('aligning', (index + 1) / lumas.length)
      }
      transforms = small.map((s) => scaleMat3(s, width / sw))
    }

    const rect: Rect = commonRect(transforms, width, height)
    if (rect.width < 16 || rect.height < 16) {
      throw new Error('These photos overlap too little to stack.')
    }
    const w = rect.width
    const h = rect.height

    /* ── half size: weights, and every band but the finest ── */
    const fusing = mode === 'exposure' || mode === 'focus'
    const hw = (w + 1) >> 1
    const hh = (h + 1) >> 1
    let halves: HalfFrame[] = []
    let base: Float32Array[] = []
    if (fusing) {
      report('merging', 0)
      // Each frame whole at half size, then put in place from that: the
      // canvas does the halving, which it does well, and the matrix is
      // carried to the smaller picture on either side.
      const readHalf = reader()
      const fw = (width + 1) >> 1
      const fh = (height + 1) >> 1
      const whole = { x: 0, y: 0, width, height }
      const toHalf = scaling(fw / width, fh / height)
      const fromHalf = multiply(translation(rect.x, rect.y), scaling(2))
      halves = frames.map((frame, index) => {
        const half = readHalf(frame, whole, fw, fh)
        const rgba = new Uint8ClampedArray(hw * hh * 4)
        warpRgba(rgba, hw, hh, half, fw, fh, multiply(toHalf, multiply(transforms[index], fromHalf)))
        const weight = mode === 'exposure' ? exposureWeights(rgba, hw, hh) : focusEnergy(rgba, hw, hh)
        report('merging', (0.15 * (index + 1)) / frames.length)
        return { rgba, weight }
      })
      const weights = halves.map((f) => f.weight)
      if (mode === 'exposure') normaliseWeights(weights)
      else selectSharpest(weights)
      base = blendBase(halves, hw, hh)
      report('merging', 0.3)
    }

    /* ── full size, a strip at a time ── */
    const startAt = fusing ? 0.3 : 0
    const rows = Math.max(2, Math.min(h, Math.floor(STRIP_PIXELS / w) & ~1))
    const read = reader()
    const output = new OffscreenCanvas(w, h)
    const outputCtx = output.getContext('2d')
    if (!outputCtx) throw new Error('this browser cannot stack photos')
    const geometry = { width: w, height: h, halfWidth: hw, halfHeight: hh }

    for (let y0 = 0; y0 < h; y0 += rows) {
      const count = Math.min(rows, h - y0)
      const window = { x: rect.x, y: rect.y + y0, width: w, height: count }
      const strips = frames.map((frame, index) => {
        const transform = transforms[index]
        // A frame that did not move is read straight off.
        if (isIdentity3(transform)) return read(frame, window, w, count)
        // Otherwise: the part of it this strip comes from, and the strip
        // resampled out of that.
        const from = sourceWindow(transform, window, width, height)
        const source = read(frame, from, from.width, from.height)
        const strip = new Uint8ClampedArray(w * count * 4)
        const place = multiply(translation(-from.x, -from.y), multiply(transform, translation(window.x, window.y)))
        warpRgba(strip, w, count, source, from.width, from.height, place)
        return strip
      })

      const out = new ImageData(w, count)
      if (mode === 'exposure' || mode === 'focus') {
        fuseStrip(out.data, strips, halves, base, geometry, y0, count)
      } else {
        combineStrip(mode, out.data, strips)
      }
      outputCtx.putImageData(out, 0, y0)
      report('merging', startAt + ((1 - startAt) * (y0 + count)) / h)
    }

    /* ── encode ── */
    report('encoding', 0)
    // PNG, for the reason the develop cache gives: this is the picture someone
    // will grade, and it should not arrive with a compressor's opinion in it.
    const blob = await output.convertToBlob({ type: 'image/png' })
    self.postMessage({ id, ok: true, blob, width: w, height: h, unaligned } satisfies StackReply)
  } finally {
    for (const frame of frames) frame.close()
  }
}

self.addEventListener('message', (event: MessageEvent<StackRequest>) => {
  run(event.data).catch((err) => {
    self.postMessage({
      id: event.data.id,
      ok: false,
      error: err instanceof Error ? err.message : 'could not stack those photos',
    } satisfies StackReply)
  })
})
