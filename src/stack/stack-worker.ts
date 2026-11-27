/// <reference lib="webworker" />

import type { Orientation } from '../io/exif'
import { applyOrientationTransform } from '../io/orient'
import {
  IDENTITY,
  alignFrames,
  commonRect,
  composeSimilarity,
  drawMatrix,
  luminance,
  scaleSimilarity,
  type Rect,
  type Similarity,
} from './align'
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
 * pixels, and this worker only ever reads a strip of each at a time, drawn
 * through a 2D canvas. The canvas does the resampling too — a frame that has
 * to be shifted, turned or scaled to sit over the reference is drawn through
 * that transform — so what comes back from `getImageData` is already in
 * place, and the arithmetic in `fuse.ts` never has to know a frame moved.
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

/** Point a canvas at one window of the reference, at a scale, for one frame. */
function place(
  ctx: OffscreenCanvasRenderingContext2D,
  transform: Similarity,
  width: number,
  height: number,
  originX: number,
  originY: number,
  scale: number,
): void {
  const [a, b, c, d, e, f] = drawMatrix(transform, width, height)
  ctx.setTransform(scale * a, scale * b, scale * c, scale * d, scale * (e - originX), scale * (f - originY))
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
    let transforms: Similarity[] = frames.map(() => IDENTITY)
    let unaligned = 0
    if (request.align) {
      report('aligning', 0)
      const k = Math.min(1, ALIGN_EDGE / Math.max(width, height))
      const sw = Math.max(1, Math.round(width * k))
      const sh = Math.max(1, Math.round(height * k))
      const lumas = smallLuma(frames, sw, sh)
      const reference = referenceIndex(mode, lumas)
      const fit = (from: number, to: number): Similarity => {
        const { transform, ok } = alignFrames(lumas[from], lumas[to], sw, sh)
        if (!ok) unaligned++
        return transform
      }

      const small: Similarity[] = []
      for (let index = 0; index < lumas.length; index++) {
        if (index === reference) small.push(IDENTITY)
        // A focus bracket is registered frame to frame and the steps chained.
        // Its first and last frames are sharp in different places and have
        // little to agree on; neighbours differ by one small step of the lens.
        else if (mode === 'focus') small.push(composeSimilarity(small[index - 1], fit(index - 1, index)))
        else small.push(fit(reference, index))
        report('aligning', (index + 1) / lumas.length)
      }
      transforms = small.map((s) => scaleSimilarity(s, width / sw))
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
      const canvas = new OffscreenCanvas(hw, hh)
      const ctx = context(canvas)
      halves = frames.map((frame, index) => {
        place(ctx, transforms[index], width, height, rect.x, rect.y, 0.5)
        ctx.drawImage(frame, 0, 0)
        const rgba = ctx.getImageData(0, 0, hw, hh).data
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
    const stripCanvas = new OffscreenCanvas(w, rows)
    const stripCtx = context(stripCanvas)
    const output = new OffscreenCanvas(w, h)
    const outputCtx = output.getContext('2d')
    if (!outputCtx) throw new Error('this browser cannot stack photos')
    const geometry = { width: w, height: h, halfWidth: hw, halfHeight: hh }

    for (let y0 = 0; y0 < h; y0 += rows) {
      const count = Math.min(rows, h - y0)
      const strips = frames.map((frame, index) => {
        place(stripCtx, transforms[index], width, height, rect.x, rect.y + y0, 1)
        stripCtx.drawImage(frame, 0, 0)
        return stripCtx.getImageData(0, 0, w, count).data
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
