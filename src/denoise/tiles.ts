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

/** The weights, and the WebGPU build of the runtime they share with the upscaler. */
export const MODEL_MB = 59
export const RUNTIME_MB = 27

/**
 * Roughly how long the model takes over a picture, for saying so before it
 * is run. Measured on an Apple M-series laptop: 14 s for 16 MP, which is a
 * little under a second per megapixel and scales with the count of tiles.
 */
export function estimateSeconds(width: number, height: number): number {
  return Math.max(1, (width * height) / 1e6 * 0.9)
}

/** "about 14 s", "about 1 min", "about 2 min": no more exact than the estimate is. */
export function describeSeconds(seconds: number): string {
  if (seconds < 50) return `about ${Math.max(1, Math.round(seconds))} s`
  return `about ${Math.max(1, Math.round(seconds / 60))} min`
}

/**
 * Requests that have been called off. A run is tiles through a GPU, one at a
 * time, and a photo that has been closed or developed again has no use for
 * the rest of them — nor has the next photo, waiting behind it in the queue.
 * A cancellation can arrive before its request has started, so it is kept
 * until that request asks.
 */
export class Cancellations {
  private ids = new Set<string>()

  cancel(id: string): void {
    this.ids.add(id)
  }

  /** Whether `id` was called off. */
  has(id: string): boolean {
    return this.ids.has(id)
  }

  /** The request is over, one way or the other: forget it. */
  settle(id: string): void {
    this.ids.delete(id)
  }
}

/** What each stage of the wait is called, wherever the wait is shown. */
export const STAGE_LABELS = {
  downloading: 'Downloading the denoiser',
  starting: 'Starting the denoiser',
  denoising: 'Denoising',
} as const

/** A stage and how far through it, as one line: "Denoising 43%", "Starting the denoiser…". */
export function describeStage(stage: keyof typeof STAGE_LABELS, fraction: number | null): string {
  const label = STAGE_LABELS[stage]
  return fraction === null ? `${label}…` : `${label} ${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`
}

/**
 * What switching the denoise on will cost, said before it is switched on:
 * how long the model takes over this picture, and what has to be downloaded
 * first. `download` is megabytes still to fetch, or null while that is not
 * yet known — in which case nothing is claimed about it.
 */
export function costLine(width: number, height: number, download: number | null, done: boolean): string {
  if (done) return 'Already made for this photo, so switching it back on is instant.'
  const megapixels = (width * height) / 1e6
  const size = megapixels >= 10 ? Math.round(megapixels) : Math.round(megapixels * 10) / 10
  const wait = `Takes ${describeSeconds(estimateSeconds(width, height))} for this ${size} MP photo, on your GPU.`
  return download ? `${wait} Downloads ${download} MB the first time.` : wait
}
