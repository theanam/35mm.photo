import type { EditState } from '../editor/edit-stack/types'
import { denoiseBitmap, type DenoiseStage } from './denoise'

/**
 * AI denoise as a stage of the stack — the first one: the picture is cleaned
 * as it came off the sensor, and the heals, the grade and the upscale all
 * work on the cleaned pixels.
 *
 * The model is run once, at full strength, and its picture kept beside the
 * original. The slider mixes the two, so moving it never runs the model
 * again, and the before view still has the original to show.
 */
export interface DenoisedView {
  /** The whole picture through the model, full resolution, as stored. */
  clean: ImageBitmap
  /** The same, scaled for the viewport. */
  preview: ImageBitmap
}

/**
 * Where the strength starts when the denoise is switched on. Not all of it:
 * the model's own picture is clean to the point of smooth, and most of the
 * way there keeps a little of the photo's texture. The slider goes either way.
 */
export const DEFAULT_STRENGTH = 70

/** 0..1: how much of the model's picture replaces the original. */
export function denoiseMix(edits: Pick<EditState, 'aiDenoise'>): number {
  const value = Number.isFinite(edits.aiDenoise) ? edits.aiDenoise : 0
  return Math.min(1, Math.max(0, value / 100))
}

/**
 * The name the heals are cached under. They are healed from the pixels in
 * front of them, so a heal made over the noisy picture must not be reused
 * over the clean one, or over a different mix of the two.
 */
export function denoiseFrameKey(frameKey: string, edits: Pick<EditState, 'aiDenoise'>): string {
  const mix = denoiseMix(edits)
  return mix > 0 ? `${frameKey}#ai${Math.round(mix * 100)}` : frameKey
}

/**
 * `original` with `mix` of `clean` laid over it. Both are left as they were;
 * the result is the caller's to close.
 */
export function blendDenoised(original: ImageBitmap, clean: ImageBitmap, mix: number): ImageBitmap {
  const { width, height } = original
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2D context to blend the denoised picture')
  ctx.drawImage(original, 0, 0)
  ctx.globalAlpha = Math.min(1, Math.max(0, mix))
  ctx.drawImage(clean, 0, 0, width, height)
  return canvas.transferToImageBitmap()
}

/** A picture to draw from, and what to do with it afterwards. */
export interface Borrowed {
  bitmap: ImageBitmap
  /** Closes the picture if it was made for this call; a no-op if it was lent. */
  release: () => void
}

/**
 * The picture every later stage should read: `original` when the denoise is
 * off, the model's when it is fully on, a mix between.
 */
export function denoisedSource(original: ImageBitmap, view: DenoisedView | null, edits: Pick<EditState, 'aiDenoise'>): Borrowed {
  const mix = denoiseMix(edits)
  if (!view || mix === 0) return { bitmap: original, release: () => {} }
  if (mix === 1) return { bitmap: view.clean, release: () => {} }
  const bitmap = blendDenoised(original, view.clean, mix)
  return { bitmap, release: () => bitmap.close() }
}

/**
 * For a batch, where there is no open photo to keep a view beside: run the
 * model on `original` and hand back the mix. `original` is left as it was.
 */
export async function denoiseForExport(
  original: ImageBitmap,
  edits: Pick<EditState, 'aiDenoise'>,
  onProgress?: (stage: DenoiseStage, fraction: number | null) => void,
): Promise<ImageBitmap> {
  const { bitmap: clean } = await denoiseBitmap(await createImageBitmap(original), onProgress)
  const mix = denoiseMix(edits)
  if (mix === 1) return clean
  try {
    return blendDenoised(original, clean, mix)
  } finally {
    clean.close()
  }
}
