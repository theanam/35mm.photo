import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { storedSize } from '../lens/resolve'
import { IDENTITY_LENS, lensUniforms } from '../lens/uniforms'
import { useEditor, useRenderEdits } from '../editor/edit-stack/store'
import { neutralFrame } from '../editor/edit-stack/defaults'
import { parseAspectRatio } from '../editor/edit-stack/aspect'
import { Renderer } from '../editor/gpu/renderer'
import { effectiveCrop, frameLayout, outputSize } from '../editor/gpu/transform'
import { getLut, peekLut } from '../editor/presets/lutCache'
import { getLook } from '../editor/presets/catalogue'
import { subjectMapsFor } from '../subject/detect'
import { brushMapsFor, isBrush } from '../editor/edit-stack/brush-mask'
import { BrushMaskOverlay } from './BrushMaskOverlay'
import { HistogramClient } from '../editor/histogram'
import { detectCapabilities } from '../editor/gpu/caps'
import { CropOverlay } from './CropOverlay'
import { MaskOverlay } from './MaskOverlay'
import { RetouchOverlay } from './RetouchOverlay'
import { UpscaleBanner } from './UpscaleBanner'
import { onFillFallback, retouchPatches } from '../retouch/retouch'
import { blurCoverage, withLiveStroke } from '../retouch/coverage'
import { blendDenoised, denoiseFrameKey, denoiseMix } from '../denoise/inline'
import { GridOverlay } from './GridOverlay'
import { WhitePickerOverlay } from './WhitePickerOverlay'
import { isMiddleButton, stageGesture } from './stage-gesture'

/** Histogram readback size — enough bins to be representative, cheap to read. */
const HISTOGRAM_EDGE = 192
const HISTOGRAM_THROTTLE_MS = 140
/** Cap on the drawing buffer's longest edge, so a 400% zoom cannot exhaust VRAM. */
const MAX_BUFFER_EDGE = 4096
/** Furthest the wheel will take you in. */
const MAX_ZOOM = 8
/** How much of the stage a crop box is given, leaving the rest for context. */
const CROP_FIT_MARGIN = 0.82

/** Ceiling on the crop-driven zoom, as a multiple of the whole-frame fit. */
const MAX_CROP_ZOOM = 12
/** Share of the visible area a crop opened on a zoomed photo takes, leaving the handles room. */
const VISIBLE_CROP_INSET = 0.92

/** Wheel delta → zoom factor. Exponential so each notch feels the same. */
const WHEEL_SENSITIVITY = 0.0015
/** Trackpad pinch arrives as ctrl+wheel with small deltas; it needs more gain. */
const PINCH_GAIN = 4
/** Wheel events closer together than this count as one continuous gesture. */
const GESTURE_IDLE_MS = 350
/** Moving the cursor further than this starts a new gesture. */
const GESTURE_SLOP_PX = 24

export function Viewport() {
  const photo = useEditor((s) => s.photo)
  // The stack with every shut eye taken out — what is drawn, not what is set.
  const edits = useRenderEdits()
  const zoom = useEditor((s) => s.zoom)
  const splitCompare = useEditor((s) => s.splitCompare)
  const splitAt = useEditor((s) => s.splitAt)
  const setSplitAt = useEditor((s) => s.setSplitAt)
  const cropping = useEditor((s) => s.cropping)
  const masking = useEditor((s) => s.activeTool === 'masks')
  const retouching = useEditor((s) => s.activeTool === 'retouch')
  const smartFill = useEditor((s) => s.smartFill && s.fillReady)
  const activeMaskId = useEditor((s) => s.activeMaskId)
  const maskOverlay = useEditor((s) => s.maskOverlay)
  const clipWarning = useEditor((s) => s.clipWarning)
  /** The painted mask in hand, if that is what is selected: it takes the brush. */
  const activeBrushMask = useEditor((s) => {
    const m = s.activeMaskId ? s.edits.masks.find((x) => x.id === s.activeMaskId) : null
    return m && isBrush(m) ? m : null
  })
  const cropDragging = useEditor((s) => s.cropDragging)
  // The upscaled view stands in for the picture, except while a tool that
  // works on the picture as shot is open.
  const upscaled = photo?.upscaled ?? null
  const showUpscaled = Boolean(upscaled) && !cropping && !retouching
  const viewMeta = useMemo(() => {
    if (!photo) return null
    if (!showUpscaled || !upscaled) return photo.meta
    return { ...photo.meta, width: photo.meta.width * upscaled.factor, height: photo.meta.height * upscaled.factor }
  }, [photo, showUpscaled, upscaled])
  const sheetDragging = useEditor((s) => s.sheetDragging)

  /*
   * The AI denoise is the first stage: what the renderer is handed as "the
   * picture" is the original mixed with the model's, by the slider. A mix
   * between the two is a bitmap made here and closed when it is replaced —
   * tagged with what it was made from, so that a render between the slider
   * moving and the new mix landing never reaches for one already closed.
   */
  const denoised = photo?.denoised ?? null
  const denoiseAmount = denoiseMix(edits)
  const [mixed, setMixed] = useState<{
    bitmap: ImageBitmap
    of: ImageBitmap
    clean: ImageBitmap
    amount: number
  } | null>(null)
  useEffect(() => {
    if (!photo || !denoised || denoiseAmount === 0 || denoiseAmount === 1) {
      setMixed(null)
      return
    }
    let bitmap: ImageBitmap
    try {
      bitmap = blendDenoised(photo.preview, denoised.preview, denoiseAmount)
    } catch {
      setMixed(null)
      return
    }
    setMixed({ bitmap, of: photo.preview, clean: denoised.preview, amount: denoiseAmount })
    return () => bitmap.close()
  }, [photo, denoised, denoiseAmount])
  /** The picture every stage after the denoise reads, at preview size; null while a mix is being made. */
  const basePreview = !photo
    ? null
    : !denoised || denoiseAmount === 0
      ? photo.preview
      : denoiseAmount === 1
        ? denoised.preview
        : mixed && mixed.of === photo.preview && mixed.clean === denoised.preview && mixed.amount === denoiseAmount
          ? mixed.bitmap
          : null
  const activeFrameId = useEditor((s) => s.activeFrameId)
  // Derived coverage maps change without the edit stack changing, so the draw
  // has to be told separately that there is something new to upload.
  const maskMapsAt = useEditor((s) => s.maskMapsAt)
  const setHistogram = useEditor((s) => s.setHistogram)
  const setViewScale = useEditor((s) => s.setViewScale)
  const setZoom = useEditor((s) => s.setZoom)
  const updateCrop = useEditor((s) => s.updateCrop)
  const toast = useEditor((s) => s.toast)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const frameElRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<Renderer | null>(null)
  const histogramRef = useRef<HistogramClient | null>(null)
  const frameRef = useRef<number | null>(null)
  const histogramTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [stage, setStage] = useState({ width: 0, height: 0 })
  const [glError, setGlError] = useState<string | null>(null)
  const [lutReady, setLutReady] = useState(0)
  /** Bumped when new retouch patches reach the GPU, which the edit stack cannot say. */
  const [retouchAt, setRetouchAt] = useState(0)
  /** Bumped when the image texture is replaced, so the frame is drawn again. */
  const [imageAt, setImageAt] = useState(0)
  const [panning, setPanning] = useState(false)
  /** Space held while cropping: the stage pans and the overlay steps aside, as in Lightroom. */
  const [spaceHeld, setSpaceHeld] = useState(false)

  /** Live pointers on the stage, so one finger pans and two pinch. */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ distance: number; midX: number; midY: number } | null>(null)
  const panRef = useRef<
    { pointerId: number; startX: number; startY: number; startLeft: number; startTop: number } | null
  >(null)

  /**
   * The image point the wheel is zooming around, held for the whole gesture.
   *
   * It deliberately survives across notches rather than being re-derived each
   * time. While the picture still fits the stage there is no scroll range to
   * correct with, so those first notches cannot hold the point; re-deriving
   * would bake that error in permanently. Keeping the original target means the
   * moment scrolling becomes possible, it snaps back to the point you aimed at.
   */
  const anchorRef = useRef<
    { u: number; v: number; clientX: number; clientY: number; at: number } | null
  >(null)
  /** Set when a zoom is waiting for its scroll correction. */
  const correctionDueRef = useRef(false)
  /** Read inside the native wheel listener, which is attached once. */
  const fitScaleRef = useRef(1)

  /* ── renderer lifecycle ── */

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    try {
      rendererRef.current = new Renderer(canvas)
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'WebGL2 is unavailable')
      return
    }

    histogramRef.current = new HistogramClient()
    histogramRef.current.onResult(setHistogram)

    // A lost context (GPU reset, tab suspended) would otherwise leave a blank
    // canvas with no explanation.
    const onLost = (event: Event) => {
      event.preventDefault()
      setGlError('The graphics context was lost. Reload the tab to keep editing.')
    }
    canvas.addEventListener('webglcontextlost', onLost)

    return () => {
      canvas.removeEventListener('webglcontextlost', onLost)
      const renderer = rendererRef.current
      rendererRef.current = null
      histogramRef.current?.dispose()
      histogramRef.current = null

      /*
       * Hand the context back, but only once we know the canvas is going with
       * it.
       *
       * `dispose()` on its own releases this renderer's GPU objects and leaves
       * the context itself alive until the canvas is collected, which browsers
       * are in no hurry to do — and they cap how many contexts may live at
       * once. That was survivable while the viewport only unmounted when a
       * photo was closed. It is not survivable now that crossing the phone
       * breakpoint swaps the whole tree: every crossing stranded a context, and
       * a few resizes exhausted the budget.
       *
       * `loseContext` cannot simply be turned on, for the reason `dispose`
       * documents: when the effect merely re-runs — a dependency change, a fast
       * refresh — the canvas stays and the next renderer would inherit a dead
       * context, where shaders fail to compile with a null info log. So the
       * question is not "is this cleanup running" but "is this canvas still in
       * the document afterwards", and React detaches the node *after* running
       * cleanups, so the answer is only true a microtask later.
       */
      queueMicrotask(() => renderer?.dispose({ loseContext: !canvas.isConnected }))
    }
  }, [setHistogram])

  /* ── source image ── */

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || !photo) return
    try {
      if (showUpscaled && upscaled && viewMeta) {
        renderer.setImage(upscaled.preview, photo.meta.orientation, {
          region: upscaled.region,
          upright: { width: viewMeta.width, height: viewMeta.height },
        })
      } else if (basePreview) {
        renderer.setImage(basePreview, photo.meta.orientation)
        // The denoise is an edit: the before view shows the picture without it.
        if (basePreview !== photo.preview) renderer.setBefore(photo.preview)
      } else {
        // A mix is on its way; what is on screen stays until it lands.
        return
      }
      setImageAt((n) => n + 1)
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'Could not upload the photo to the GPU')
    }
  }, [photo, showUpscaled, upscaled, viewMeta, basePreview])

  /* ── look LUT ── */

  useEffect(() => {
    let cancelled = false
    const id = edits.look.id

    if (!id) {
      rendererRef.current?.setLut(null)
      setLutReady((n) => n + 1)
      return
    }

    // A parametric preset is slider values, not a cube: it lands on the edit
    // stack and sets `look.id` only to mark the grid, so resolving to no LUT is
    // the right answer for it. Only a look that should have had one has failed.
    const look = getLook(id)
    const expectsLut = look?.custom?.kind !== 'parametric'

    void getLut(id).then((lut) => {
      if (cancelled || !rendererRef.current) return
      rendererRef.current.setLut(lut)
      if (!lut && expectsLut) {
        toast(`Could not build the ${look?.name ?? id} look`, 'error')
      }
      setLutReady((n) => n + 1)
    })

    return () => {
      cancelled = true
    }
  }, [edits.look.id, toast])

  /* ── layout ── */

  /*
   * The stage's own box is the only thing fit, pan limits and the crop box's
   * centring are derived from.
   *
   * It is held still while the phone's sheet is being dragged. The sheet takes
   * real layout height — which is what keeps all of those correct — so every
   * frame of a drag would resize the stage, and every resize reallocates the
   * drawing buffer. The size is re-read on the falling edge instead, which is
   * the same bargain `settledCropFit` strikes a few lines below.
   */
  const sheetDraggingRef = useRef(false)
  sheetDraggingRef.current = sheetDragging

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (sheetDraggingRef.current) return
      const { width, height } = entry.contentRect
      setStage({ width, height })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The falling edge: whatever the drag settled on is the size to fit to.
  useEffect(() => {
    if (sheetDragging) return
    const el = stageRef.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const px = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    const py = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    setStage({ width: width - px, height: height - py })
  }, [sheetDragging])

  /*
   * While cropping, the viewport shows the whole frame with the box on top —
   * you cannot drag a crop you cannot see outside of.
   *
   * The mat comes off for both crop and masks. Not a dodge around the overlays'
   * coordinates, though it spares them: you cannot judge where to cut a picture
   * that is already sitting inside a border, and you cannot place a mask on one
   * either. It returns the moment the tool closes.
   */
  // The lens profile the store resolved for this photo, as shader numbers.
  // Recomputed only when the profile or the optics settings change.
  const lensProfile = useEditor((s) => s.lensProfile)
  const lensU = useMemo(() => {
    if (!photo) return IDENTITY_LENS
    return lensUniforms(lensProfile, edits.lens, photo.meta.isRaw, ...storedSize(photo.meta))
  }, [photo, lensProfile, edits.lens])

  const renderEdits = useMemo(() => {
    if (!cropping && !masking && !retouching) return edits
    return {
      ...edits,
      crop: cropping ? { ...edits.crop, x: 0, y: 0, w: 1, h: 1 } : edits.crop,
      frame: neutralFrame(),
    }
  }, [cropping, masking, retouching, edits])

  /* ── retouch ── */

  /*
   * Healed in a worker and uploaded when it lands, so a slider never waits on
   * a heal. A stroke's patch is cached against everything under it, so an
   * edit that is not to the strokes costs a lookup and nothing else.
   */
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || !photo || !activeFrameId) return
    const strokes = renderEdits.retouch.filter((s) => s.enabled)
    // The open waits on this: the photo is drawn without its heals until they
    // land, and the card says so meanwhile.
    const settle = () => useEditor.getState().settleRestore('retouch', photo.frameId)
    // The upscaled view has its heals baked in; see `prepareUpscale`.
    if (!strokes.length || showUpscaled) {
      renderer.setRetouch(null, '')
      setRetouchAt((n) => n + 1)
      settle()
      return
    }

    let live = true
    // Healed from the pixels in front of the strokes, which the denoise changes.
    if (!basePreview) return
    retouchPatches(basePreview, photo.meta.orientation, strokes, denoiseFrameKey(activeFrameId, edits), smartFill)
      .then((result) => {
        if (!live || rendererRef.current !== renderer) return
        renderer.setRetouch(result.patches, result.key)
        setRetouchAt((n) => n + 1)
        settle()
      })
      .catch((err) => {
        if (live) toast(err instanceof Error ? `Could not heal — ${err.message}` : 'Could not heal', 'error')
        settle()
      })
    return () => {
      live = false
    }
  }, [photo, activeFrameId, renderEdits.retouch, smartFill, toast, showUpscaled, basePreview, edits.aiDenoise])

  // The blur brush, rasterised for the detail pass. Only the strokes decide it,
  // so a slider elsewhere never redraws the map.
  const committedBlur = useMemo(
    () => (photo ? blurCoverage(renderEdits.retouch, photo.meta.width / photo.meta.height) : null),
    [photo, renderEdits.retouch],
  )
  // With the stroke being painted laid over it, so a blur shows under the brush.
  const retouchLive = useEditor((s) => s.retouchLive)
  const blurMap = useMemo(
    () =>
      photo && retouchLive
        ? withLiveStroke(committedBlur, retouchLive, photo.meta.width / photo.meta.height)
        : committedBlur,
    [committedBlur, retouchLive, photo],
  )
  const grid = useEditor((s) => s.grid)
  const wbPicking = useEditor((s) => s.wbPicking)

  useEffect(() => {
    onFillFallback(() => toast('Smart fill could not run, so that spot was healed instead', 'error'))
  }, [toast])

  const output = useMemo(() => {
    if (!viewMeta) return { width: 0, height: 0 }
    return outputSize(viewMeta.width, viewMeta.height, renderEdits.crop)
  }, [viewMeta, renderEdits.crop])

  /**
   * The picture plus its mat — what the stage has to find room for, what the
   * canvas is sized to, and what an export writes.
   *
   * Always derived outwards from the photo, never solved back from a framed
   * size, so the sides and the middle are whole pixels that add up exactly.
   */
  const fullFrame = useMemo(
    () => frameLayout(output.width, output.height, renderEdits.frame),
    [output, renderEdits.frame],
  )

  const wholeFit = useMemo(() => {
    if (!fullFrame.width || !stage.width) return 1
    return Math.min(stage.width / fullFrame.width, stage.height / fullFrame.height)
  }, [fullFrame, stage])

  /**
   * While cropping, "fit" means fit the *crop box*, not the frame.
   *
   * The viewport shows the whole picture with the box drawn over it, so a crop
   * down to a tenth of the frame is a tenth of the screen to work on, and the
   * handles land within a few pixels of each other. Scaling to the box instead
   * gives a small crop the room a small crop needs, and the rest of the picture
   * keeps going past the edges where it can still be seen and dragged into.
   *
   * Never below the whole-frame fit — a crop that already fits needs no help —
   * and capped, because at some point the limit on precision is the pointer and
   * not the pixels.
   */
  const cropFit = useMemo(() => {
    if (!cropping || !output.width || !stage.width) return wholeFit
    const box = edits.crop
    const w = Math.max(box.w, 0.02) * output.width
    const h = Math.max(box.h, 0.02) * output.height
    const toBox = Math.min(stage.width / w, stage.height / h) * CROP_FIT_MARGIN
    return Math.min(Math.max(wholeFit, toBox), wholeFit * MAX_CROP_ZOOM)
  }, [cropping, output, stage, edits.crop, wholeFit])

  /**
   * Held still for the duration of a drag. Rescaling while a handle is under
   * the pointer moves the picture the pointer is aiming at, which turns a
   * steady drag into a chase; this settles a frame after the release instead.
   */
  const [settledCropFit, setSettledCropFit] = useState(1)
  useEffect(() => {
    if (!cropDragging) setSettledCropFit(cropFit)
  }, [cropFit, cropDragging])

  const fitScale = cropping ? settledCropFit : wholeFit

  const scale = zoom === 'fit' ? fitScale : zoom
  // The photo's own size on screen, and then the mat measured around it. Going
  // in this order is what keeps `cssWidth === photo + left + right`.
  const cssPhotoWidth = Math.max(1, Math.round(output.width * scale))
  const cssPhotoHeight = Math.max(1, Math.round(output.height * scale))
  // Scaled against the full-resolution picture, so a border given in pixels is
  // drawn at the share of the preview it will occupy in the file.
  const cssFrame = frameLayout(
    cssPhotoWidth,
    cssPhotoHeight,
    renderEdits.frame,
    output.width ? cssPhotoWidth / output.width : 1,
  )
  const cssWidth = cssFrame.width
  const cssHeight = cssFrame.height

  // The bottom bar shows the zoom level, and only the viewport can measure it.
  useEffect(() => {
    setViewScale(scale, fitScale)
  }, [scale, fitScale, setViewScale])

  useEffect(() => {
    fitScaleRef.current = fitScale
  }, [fitScale])


  /**
   * The part of the photo on screen, in normalised photo coordinates, kept up
   * to date while not cropping. It has to be taken before the crop opens: by
   * the time the crop's first render lands the mat has gone and the frame has
   * been resized under the scroll position, so the stage no longer shows it.
   */
  const visibleRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const measureVisible = useCallback(() => {
    const el = stageRef.current
    const frameEl = frameElRef.current
    if (!el || !frameEl || cropping) return
    const stageRect = el.getBoundingClientRect()
    const frameRect = frameEl.getBoundingClientRect()
    const left = frameRect.left + cssFrame.inset.left
    const top = frameRect.top + cssFrame.inset.top
    const viewLeft = stageRect.left + el.clientLeft
    const viewTop = stageRect.top + el.clientTop
    visibleRef.current = {
      x0: clamp01((viewLeft - left) / cssPhotoWidth),
      y0: clamp01((viewTop - top) / cssPhotoHeight),
      x1: clamp01((viewLeft + el.clientWidth - left) / cssPhotoWidth),
      y1: clamp01((viewTop + el.clientHeight - top) / cssPhotoHeight),
    }
  }, [cropping, cssFrame.inset.left, cssFrame.inset.top, cssPhotoWidth, cssPhotoHeight])

  useLayoutEffect(() => {
    measureVisible()
    const el = stageRef.current
    if (!el) return
    el.addEventListener('scroll', measureVisible, { passive: true })
    return () => el.removeEventListener('scroll', measureVisible)
  }, [measureVisible, stage])

  /**
   * Opening the crop leaves the zoom where it is and makes sure the box can be
   * seen at it. An uncropped photo zoomed in to a detail starts its crop on that
   * detail — what is on screen is what is being looked at, and a box around
   * the whole frame would have its handles far off the edges. A photo that is
   * already cropped keeps its box, and zooms out only as far as it takes to
   * get all of it on screen.
   */
  const wasCroppingRef = useRef(cropping)
  useLayoutEffect(() => {
    const opened = cropping && !wasCroppingRef.current
    const closed = !cropping && wasCroppingRef.current
    wasCroppingRef.current = cropping

    if (closed) {
      // A zoom-out to show the box can leave the cropped photo smaller than
      // its own fit, which is just fit by another name.
      const z = useEditor.getState().zoom
      if (z !== 'fit' && z <= wholeFit * 1.01) setZoom('fit')
      return
    }
    if (!opened || zoom === 'fit' || !output.width || !stage.width) return

    const box = useEditor.getState().edits.crop
    const uncropped = box.x <= 0.001 && box.y <= 0.001 && box.w >= 0.999 && box.h >= 0.999

    if (!uncropped) {
      const w = box.w * output.width * zoom
      const h = box.h * output.height * zoom
      if (w <= stage.width && h <= stage.height) return
      const toBox =
        Math.min(stage.width / (box.w * output.width), stage.height / (box.h * output.height)) *
        CROP_FIT_MARGIN
      setZoom(toBox)
      return
    }

    const seen = visibleRef.current
    if (!seen) return
    let w = (seen.x1 - seen.x0) * VISIBLE_CROP_INSET
    let h = (seen.y1 - seen.y0) * VISIBLE_CROP_INSET
    // Nothing is out of view, so there is nothing to narrow the box to.
    if (seen.x1 - seen.x0 >= 0.999 && seen.y1 - seen.y0 >= 0.999) return

    // An aspect lock holds: the largest box of that shape inside what is seen.
    const ratio = parseAspectRatio(box.aspect)
    if (ratio) {
      const normalised = ratio / (output.width / output.height)
      if (w / h > normalised) w = h * normalised
      else h = w / normalised
    }
    const cx = (seen.x0 + seen.x1) / 2
    const cy = (seen.y0 + seen.y1) / 2
    updateCrop({
      x: Math.min(Math.max(cx - w / 2, 0), 1 - w),
      y: Math.min(Math.max(cy - h / 2, 0), 1 - h),
      w,
      h,
    }, 'crop-visible')
  }, [cropping, zoom, output, stage, wholeFit, setZoom, updateCrop])

  /**
   * How the stage scrolls while cropping. Three rules, one per thing that can
   * change:
   *
   * A move holds the frame still on screen and slides the picture under it —
   * the box's screen position is noted as the drag begins and restored after
   * every change, which, since the box moved against the picture, is the
   * picture moving with the pointer. A resize or a turn leaves the scroll
   * alone: the picture holds still and the handle follows the pointer.
   *
   * When the crop opens, or the scale changes under it (the fit re-settling
   * after a resize), the box is centred. Otherwise — a handle let go, an
   * aspect chosen, a nudge — the stage scrolls only as far as it takes to show
   * the whole box, and a box larger than the view is centred instead. A wheel
   * zoom keeps its own anchor under the cursor and is left to it.
   *
   * The crop is read live rather than from the render, so that the opening
   * effect above, which can set a fresh box, is centred on that box and not on
   * the one it replaced.
   */
  const cropViewRef = useRef<{ width: number; height: number } | null>(null)
  const holdRef = useRef<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!cropping) {
      cropViewRef.current = null
      holdRef.current = null
      return
    }
    const el = stageRef.current
    const frameEl = frameElRef.current
    if (!el || !frameEl) return

    const live = useEditor.getState().edits.crop
    const box = photo ? effectiveCrop(photo.meta.width, photo.meta.height, live) : live
    const stageRect = el.getBoundingClientRect()
    const frameRect = frameEl.getBoundingClientRect()
    // The box on screen, measured from the stage's scrolling viewport.
    const left = frameRect.left - stageRect.left - el.clientLeft + box.x * cssWidth
    const top = frameRect.top - stageRect.top - el.clientTop + box.y * cssHeight
    const bw = box.w * cssWidth
    const bh = box.h * cssHeight

    const last = cropViewRef.current
    const rescaled = !last || last.width !== cssWidth || last.height !== cssHeight
    cropViewRef.current = { width: cssWidth, height: cssHeight }

    if (cropDragging === 'move') {
      const hold = holdRef.current ?? (holdRef.current = { left, top })
      el.scrollLeft += left - hold.left
      el.scrollTop += top - hold.top
      return
    }
    holdRef.current = null
    if (cropDragging) return

    if (rescaled) {
      if (correctionDueRef.current) return
      el.scrollLeft += left + bw / 2 - el.clientWidth / 2
      el.scrollTop += top + bh / 2 - el.clientHeight / 2
      return
    }
    el.scrollLeft += reveal(left, left + bw, el.clientWidth)
    el.scrollTop += reveal(top, top + bh, el.clientHeight)
  }, [cropping, cropDragging, edits.crop, cssWidth, cssHeight, photo])

  /* ── space: pan the zoomed view while cropping ── */

  useEffect(() => {
    if (!cropping) {
      setSpaceHeld(false)
      return
    }
    const typing = (target: EventTarget | null) =>
      target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.repeat || typing(e.target)) return
      e.preventDefault()
      setSpaceHeld(true)
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpaceHeld(false)
    }
    const blur = () => setSpaceHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [cropping])

  /* ── zoom plumbing ── */

  /**
   * Record the image point to keep still. `sample` is where to read it from in
   * the frame as it stands now; `target` is where it should end up once the new
   * size is laid out. For a wheel notch the two are the same point; for a pinch
   * the target follows the moving midpoint, which is what makes a pinch pan and
   * zoom at once.
   */
  const setAnchor = useCallback(
    (sampleX: number, sampleY: number, targetX: number, targetY: number) => {
      const rect = frameElRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        anchorRef.current = null
        return
      }
      anchorRef.current = {
        u: clamp01((sampleX - rect.left) / rect.width),
        v: clamp01((sampleY - rect.top) / rect.height),
        clientX: targetX,
        clientY: targetY,
        at: performance.now(),
      }
    },
    [],
  )

  const applyZoom = useCallback(
    (factor: number) => {
      const fit = fitScaleRef.current
      const current = useEditor.getState().zoom
      const from = current === 'fit' ? fit : current
      const next = from * factor

      // Zooming out stops at fit: there is nothing to see past the whole frame,
      // and landing back on 'fit' keeps it responsive to window resizes.
      if (next <= fit * 1.01) {
        anchorRef.current = null
        correctionDueRef.current = false
        setZoom('fit')
        return
      }

      correctionDueRef.current = true
      setZoom(Math.min(next, MAX_ZOOM))
    },
    [setZoom],
  )

  /* ── wheel: ctrl/cmd zooms, plain scroll pans ── */

  useEffect(() => {
    const el = stageRef.current
    if (!el) return

    const onWheel = (event: WheelEvent) => {
      if (!useEditor.getState().photo) return

      // Plain scroll is left to the browser so it pans the stage, which is what
      // every other editor does. Trackpad pinch arrives here as ctrl+wheel, so
      // gating on the modifier covers the pinch gesture on a laptop too.
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()

      // deltaMode 1 is lines and 2 is pages; normalise both to pixels.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1
      const delta = event.deltaY * unit * (event.ctrlKey ? PINCH_GAIN : 1)
      if (!delta) return

      // Hold the anchor across the gesture: while the picture still fits there
      // is no scroll range to correct with, and re-deriving each notch would
      // bake that error in for good.
      const now = performance.now()
      const previous = anchorRef.current
      const continuing =
        previous !== null &&
        now - previous.at < GESTURE_IDLE_MS &&
        Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY) < GESTURE_SLOP_PX

      if (continuing) {
        anchorRef.current = { ...previous, clientX: event.clientX, clientY: event.clientY, at: now }
      } else {
        setAnchor(event.clientX, event.clientY, event.clientX, event.clientY)
      }

      applyZoom(Math.exp(-delta * WHEEL_SENSITIVITY))
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyZoom, setAnchor])

  /**
   * Put the anchor back under the cursor. This has to run after layout and
   * before paint, or the image visibly jumps on every notch of the wheel.
   */
  useLayoutEffect(() => {
    if (!correctionDueRef.current) return
    correctionDueRef.current = false

    const anchor = anchorRef.current
    const el = stageRef.current
    const frameEl = frameElRef.current
    if (!anchor || !el || !frameEl) return

    // Where the axis does not overflow the browser clamps this to zero and the
    // frame stays centred; the anchor is kept so the next notch can finish it.
    const rect = frameEl.getBoundingClientRect()
    el.scrollLeft += rect.left - (anchor.clientX - anchor.u * rect.width)
    el.scrollTop += rect.top - (anchor.clientY - anchor.v * rect.height)
  })

  /* ── pointer gestures: one finger pans, two pinch ── */

  // While cropping the frame carries a margin of half the stage on every side,
  // so it always overflows: that is what gives the scroll room for the crop
  // box to hold its place on screen wherever on the picture it sits.
  const overflows =
    cropping || cssWidth > Math.ceil(stage.width) + 1 || cssHeight > Math.ceil(stage.height) + 1
  const pannable = overflows && (!cropping || spaceHeld)

  /*
   * Swipe to the next photo, in the slot the pan gesture leaves empty.
   *
   * One finger only pans when `pannable`, and `pannable` is false whenever the
   * picture already fits — which is the ordinary case. So a horizontal drag
   * across a fitted photo did nothing at all, and there was no touch route to
   * the next frame: the arrow keys were the only one. Living inside the stage's
   * own handlers rather than in a wrapper matters, because the stage sets
   * `touch-action: none` and captures the pointer, and anything layered over it
   * would be fighting both.
   */
  const swipeRef = useRef<{ x: number; y: number; at: number } | null>(null)

  const stepFrame = useCallback((direction: -1 | 1) => {
    const s = useEditor.getState()
    const index = s.frames.findIndex((f) => f.id === s.activeFrameId)
    if (index === -1) return
    const next = index + direction
    if (next < 0 || next >= s.frames.length) return
    void s.selectFrame(s.frames[next].id)
  }, [])

  const endGesture = useCallback(() => {
    pointersRef.current.clear()
    pinchRef.current = null
    panRef.current = null
    setPanning(false)
  }, [])

  const onStagePointerDown = (event: React.PointerEvent) => {
    const el = stageRef.current
    if (!el || !useEditor.getState().photo) return

    // The split handle owns its own drag — with the left button; the middle
    // one pans from there as from anywhere.
    const target = event.target as Element
    if (target.closest('.viewport__split-handle') && !isMiddleButton(event)) return

    // What this press is, decided in one place (see stage-gesture.ts). The
    // crop overlay owns a mouse on it entirely; a touch there is still counted
    // — without taking it over, which would pull the capture out from under
    // the overlay — so that a second finger makes a pinch.
    const gesture = stageGesture({
      pointerType: event.pointerType,
      button: event.button,
      onCrop: Boolean(target.closest('.crop')),
      spaceHeld,
      pannable,
      cropping,
      pointers: pointersRef.current.size + (pointersRef.current.has(event.pointerId) ? 0 : 1),
    })
    if (gesture === 'ignore') return

    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (gesture !== 'crop') {
      try {
        el.setPointerCapture(event.pointerId)
      } catch {
        // Capture is best-effort; the pointer map still tracks the gesture.
      }
    }

    const points = [...pointersRef.current.values()]

    if (points.length === 2) {
      // Second finger down: stop panning and start pinching.
      panRef.current = null
      setPanning(false)
      pinchRef.current = {
        distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
        midX: (points[0].x + points[1].x) / 2,
        midY: (points[0].y + points[1].y) / 2,
      }
      anchorRef.current = null
      event.preventDefault()
      return
    }

    if (gesture === 'crop') {
      swipeRef.current = null
      return
    }

    swipeRef.current =
      gesture === 'swipe' ? { x: event.clientX, y: event.clientY, at: performance.now() } : null

    if (gesture === 'pan') {
      anchorRef.current = null
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: el.scrollLeft,
        startTop: el.scrollTop,
      }
      setPanning(true)
      event.preventDefault()
    }
  }

  const onStagePointerMove = (event: React.PointerEvent) => {
    const el = stageRef.current
    if (!el) return
    if (!pointersRef.current.has(event.pointerId)) return

    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const points = [...pointersRef.current.values()]

    const pinch = pinchRef.current
    if (points.length >= 2 && pinch) {
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
      const midX = (points[0].x + points[1].x) / 2
      const midY = (points[0].y + points[1].y) / 2

      // Moving both fingers together pans; scroll it directly so the gesture
      // still works at a zoom level the scale clamp refuses to change.
      el.scrollLeft -= midX - pinch.midX
      el.scrollTop -= midY - pinch.midY

      const ratio = distance > 0 && pinch.distance > 0 ? distance / pinch.distance : 1
      pinchRef.current = { distance, midX, midY }

      if (Math.abs(ratio - 1) > 0.002) {
        // Sampled after the pan above, so the anchor reflects where the image
        // actually sits right now.
        setAnchor(midX, midY, midX, midY)
        applyZoom(ratio)
      }
      return
    }

    const pan = panRef.current
    if (pan && pan.pointerId === event.pointerId) {
      el.scrollLeft = pan.startLeft - (event.clientX - pan.startX)
      el.scrollTop = pan.startTop - (event.clientY - pan.startY)
    }
  }

  const onStagePointerUp = (event: React.PointerEvent) => {
    const el = stageRef.current
    pointersRef.current.delete(event.pointerId)
    try {
      el?.releasePointerCapture(event.pointerId)
    } catch {
      // Already released, e.g. the pointer left the window mid-gesture.
    }

    const points = [...pointersRef.current.entries()]
    if (points.length < 2) pinchRef.current = null

    /*
     * Deliberately strict. A photo is a thing people put a finger on to look
     * at, so anything that could be a tap, a slow drag or a two-finger gesture
     * must not change what they are looking at: it has to be mostly sideways,
     * far enough to be meant, and quick enough to be a flick.
     */
    const swipe = swipeRef.current
    swipeRef.current = null
    if (swipe && points.length === 0) {
      const dx = event.clientX - swipe.x
      const dy = event.clientY - swipe.y
      const quick = performance.now() - swipe.at < 600
      if (quick && Math.abs(dx) > 64 && Math.abs(dy) < 44 && Math.abs(dx) > Math.abs(dy) * 1.8) {
        // Drag left to bring the next photo in from the right, like a stack of
        // prints being pushed along.
        stepFrame(dx < 0 ? 1 : -1)
        endGesture()
        return
      }
    }

    if (points.length === 1 && el && (pannable || cropping)) {
      // Lifting one finger of a pinch hands the gesture to the other.
      const [pointerId, point] = points[0]
      panRef.current = {
        pointerId,
        startX: point.x,
        startY: point.y,
        startLeft: el.scrollLeft,
        startTop: el.scrollTop,
      }
      setPanning(true)
      return
    }

    if (points.length === 0) endGesture()
  }

  /* ── draw ── */

  const draw = useCallback(() => {
    const renderer = rendererRef.current
    const canvas = canvasRef.current
    if (!renderer || !canvas || !renderer.hasImage || !cssWidth || !cssHeight) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const longest = Math.max(cssWidth, cssHeight) * dpr
    const budget = longest > MAX_BUFFER_EDGE ? MAX_BUFFER_EDGE / Math.max(cssWidth, cssHeight) : dpr

    /*
     * Measure the picture first, then lay the mat around it — the same order
     * every other size in this feature is worked out in, and for the same
     * reason. The frame pass copies the photo into the middle one texel to one
     * pixel, which only holds while the buffer is exactly the picture plus the
     * two sides. Scaling the framed size and then splitting it back up would
     * disagree by a pixel on some crops and put a soft seam down all four edges.
     */
    const bufferPhotoW = Math.round(cssPhotoWidth * budget)
    const bufferPhotoH = Math.round(cssPhotoHeight * budget)
    const bufferFrame = frameLayout(
      bufferPhotoW,
      bufferPhotoH,
      renderEdits.frame,
      output.width ? bufferPhotoW / output.width : 1,
    )
    const bufferW = bufferFrame.width
    const bufferH = bufferFrame.height
    if (canvas.width !== bufferW) canvas.width = bufferW
    if (canvas.height !== bufferH) canvas.height = bufferH

    // Subject coverage is derived rather than edited, so it is uploaded here
    // from the session cache rather than read off the edit stack. The order is
    // the order the masks appear in, which is the order `packMasks` assigns
    // channels in — the two must not drift apart.
    renderer.setSubjectMaps(subjectMapsFor(renderEdits.masks, activeFrameId))
    renderer.setBrushMaps(
      brushMapsFor(renderEdits.masks, photo ? photo.meta.width / photo.meta.height : 1),
    )
    renderer.setRetouchBlur(blurMap)

    const look = getLook(renderEdits.look.id)
    // The overlay is a tool affordance, so it only exists while the tool is
    // open — an export or a histogram readback never sees it.
    const overlay =
      masking && maskOverlay ? renderEdits.masks.findIndex((m) => m.id === activeMaskId) : -1

    renderer.setLens(lensU)
    renderer.render(bufferW, bufferH, {
      frame: bufferFrame,
      edits: renderEdits,
      look: peekLut(renderEdits.look.id) ? look : null,
      splitAt: splitCompare && !cropping ? splitAt : null,
      maskOverlay: overlay >= 0 ? overlay : null,
      // Not while cropping: the crop shows the photo as shot, to be framed,
      // and paint over it would be in the way of that.
      clipWarning: cropping ? null : clipWarning,
    })
  }, [
    cssWidth, cssHeight, cssPhotoWidth, cssPhotoHeight, output.width,
    renderEdits, splitCompare, splitAt, cropping,
    masking, maskOverlay, clipWarning, activeMaskId, activeFrameId, maskMapsAt, lensU, retouchAt, imageAt, blurMap,
  ])

  useEffect(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      draw()
    })
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [draw, lutReady])

  /* ── histogram, throttled behind the preview ── */

  useEffect(() => {
    const renderer = rendererRef.current
    const client = histogramRef.current
    if (!renderer || !client || !renderer.hasImage || !output.width) return

    if (histogramTimer.current) clearTimeout(histogramTimer.current)
    histogramTimer.current = setTimeout(() => {
      const aspect = output.width / output.height
      const w = Math.max(16, Math.round(aspect >= 1 ? HISTOGRAM_EDGE : HISTOGRAM_EDGE * aspect))
      const h = Math.max(16, Math.round(aspect >= 1 ? HISTOGRAM_EDGE / aspect : HISTOGRAM_EDGE))

      // Always measure the edited result, never the split view.
      renderer.setLens(lensU)
      const pixels = renderer.renderToPixels(w, h, edits, getLook(edits.look.id))
      client.compute(pixels)
      // The readback bound another framebuffer; put the canvas back on screen.
      draw()
    }, HISTOGRAM_THROTTLE_MS)

    return () => {
      if (histogramTimer.current) clearTimeout(histogramTimer.current)
    }
  }, [edits, lensU, output.width, output.height, draw, lutReady])

  /* ── split handle ── */

  const onSplitPointerDown = (event: React.PointerEvent) => {
    const rect = event.currentTarget.parentElement?.getBoundingClientRect()
    if (!rect) return
    const el = event.currentTarget
    el.setPointerCapture(event.pointerId)

    const move = (e: PointerEvent) => setSplitAt((e.clientX - rect.left) / rect.width)
    // `pointercancel` and a lost capture are the two touch exits that are not
    // `pointerup`; without them the move listener outlives the gesture and the
    // split line follows every later touch.
    const up = () => {
      try {
        el.releasePointerCapture(event.pointerId)
      } catch {
        // Already released — the capture was lost rather than given up.
      }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      el.removeEventListener('lostpointercapture', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    el.addEventListener('lostpointercapture', up)
  }

  if (glError) {
    const caps = detectCapabilities()
    return (
      <div className="viewport">
        <div className="viewport__stage">
          <div className="viewport__error">
            <h2>{caps.webgl2 ? 'The GPU pipeline stopped' : '35mm needs WebGL2'}</h2>
            <p>{glError}</p>
            <dl className="facts">
              <div>
                <dt>WebGL2</dt>
                <dd className="mono">{caps.webgl2 ? 'available' : 'unavailable'}</dd>
              </div>
              <div>
                <dt>WebGPU</dt>
                <dd className="mono">{caps.webgpu ? 'available' : 'unavailable'}</dd>
              </div>
              {caps.renderer && (
                <div>
                  <dt>Renderer</dt>
                  <dd className="mono">{caps.renderer}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="viewport">
      {/* `data-zoomed` follows whether the frame overflows, not whether the
          user asked to zoom. Cropping scales to the box while the zoom setting
          is still "fit", so keying it on the setting left the stage
          overflow:hidden and hard-centred — which pushes whatever does not fit
          out past the edges with no way to scroll to it, and slides the crop
          box up under the toolbar. */}
      <div
        ref={stageRef}
        className="viewport__stage"
        data-zoomed={overflows || undefined}
        data-cropping={cropping || undefined}
        data-pannable={pannable || undefined}
        data-panning={panning || undefined}
        data-space={(cropping && spaceHeld) || undefined}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerUp}
      >
        <div
          ref={frameElRef}
          className="viewport__frame"
          style={{
            width: cssWidth,
            height: cssHeight,
            margin: cropping ? `${stage.height / 2}px ${stage.width / 2}px` : undefined,
          }}
        >
          <canvas ref={canvasRef} className="viewport__canvas" />

          {/* Over the picture, not the mat; off while cropping, which has guides of its own. */}
          {grid.on && !cropping && photo && (
            <GridOverlay
              width={cssPhotoWidth}
              height={cssPhotoHeight}
              left={cssFrame.inset.left}
              top={cssFrame.inset.top}
              density={grid.density}
            />
          )}

          {splitCompare && !cropping && (
            <>
              <span className="viewport__tag viewport__tag--before">BEFORE</span>
              <span
                className="viewport__tag viewport__tag--after"
                style={{ left: `calc(${splitAt * 100}% + 14px)` }}
              >
                AFTER
              </span>
              <div className="viewport__split-line" style={{ left: `${splitAt * 100}%` }} />
              <div
                className="viewport__split-handle"
                style={{ left: `${splitAt * 100}%` }}
                onPointerDown={onSplitPointerDown}
                role="slider"
                tabIndex={0}
                aria-label="Before / after split"
                aria-valuenow={Math.round(splitAt * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setSplitAt(splitAt - 0.02)
                  if (e.key === 'ArrowRight') setSplitAt(splitAt + 0.02)
                }}
              />
            </>
          )}

          {cropping && <CropOverlay width={cssWidth} height={cssHeight} />}
          {masking && !cropping && <MaskOverlay width={cssWidth} height={cssHeight} />}
          {masking && !cropping && activeBrushMask && (
            <BrushMaskOverlay width={cssWidth} height={cssHeight} lens={lensU} mask={activeBrushMask} />
          )}
          {retouching && !cropping && (
            <RetouchOverlay width={cssWidth} height={cssHeight} lens={lensU} />
          )}
          {wbPicking && !cropping && <WhitePickerOverlay width={cssWidth} height={cssHeight} lens={lensU} />}
        </div>
      </div>

      {!cropping && !masking && !retouching && <UpscaleBanner />}
    </div>
  )
}

function clamp01(v: number) {
  return Math.min(1, Math.max(0, v))
}

/**
 * How far to scroll along one axis so that [start, end] (measured from the
 * viewport's edge) is in view: not at all if it already is, just enough if it
 * is not, and to the middle if it is bigger than the view.
 */
function reveal(start: number, end: number, view: number): number {
  if (end - start > view) return (start + end) / 2 - view / 2
  if (start < 0) return start
  if (end > view) return end - view
  return 0
}
