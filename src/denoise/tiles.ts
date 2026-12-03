/**
 * How a picture is cut up for the denoiser, kept apart from the model so it
 * can be tested without one.
 *
 * NAFNet's memory grows with the picture, so it sees a tile at a time. Tiles
 * overlap, and where two cover the same pixel the result is a weighted mix
 * that ramps from one to the other across the overlap. A denoiser, unlike an
 * upscaler, is asked to remove what the tiles do not share — noise — so two
 * tiles disagree only slightly about a pixel, and a crossfade hides it.
 */

/** Long enough to give the network context; small enough for a laptop GPU. */
export const TILE = 512
export const OVERLAP = 64

/** The network halves the picture four times, so each side must divide by 16. */
export function padTo16(n: number): number {
  return Math.ceil(n / 16) * 16
}

/** Where each tile starts along one axis: evenly spread, first at 0, last flush with the end. */
export function tileStarts(size: number, tile = TILE, overlap = OVERLAP): number[] {
  if (size <= tile) return [0]
  const count = Math.ceil((size - overlap) / (tile - overlap))
  return Array.from({ length: count }, (_, i) => Math.round((i * (size - tile)) / (count - 1)))
}

/**
 * A tile's weight along one axis: a ramp up over the overlap at an edge that
 * meets another tile, full weight at an edge that is the picture's own.
 */
export function ramp(length: number, first: boolean, last: boolean, overlap = OVERLAP): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const rise = first ? 1 : (i + 0.5) / overlap
    const fall = last ? 1 : (length - i - 0.5) / overlap
    out[i] = Math.min(1, rise, fall)
  }
  return out
}

/** `IMG_0412.CR3` denoised is `IMG_0412-denoised.png`. */
export function denoisedName(name: string): string {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}-denoised.png`
}
