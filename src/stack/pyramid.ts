/**
 * Gaussian and Laplacian pyramids, and the multiresolution blend built on
 * them (Burt & Adelson, 1983).
 *
 * Blending frames pixel by pixel with a weight map leaves the map's own
 * edges in the picture: a hard step in the weights is a hard step in the
 * result. Splitting each frame into bands and blending every band with the
 * weights blurred to that band's scale puts the seam of the broad tones over
 * a broad distance and the seam of fine detail over a fine one, which is the
 * only place either is invisible.
 */

export interface Plane {
  data: Float32Array
  width: number
  height: number
}

/** Halve a plane through the 5-tap binomial [1 4 6 4 1] / 16, edges clamped. */
export function downsample(src: Plane): Plane {
  const { data, width: w, height: h } = src
  const dw = (w + 1) >> 1
  const dh = (h + 1) >> 1

  const rows = new Float32Array(dw * h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    const out = y * dw
    for (let i = 0; i < dw; i++) {
      const x = i * 2
      const a = data[row + (x >= 2 ? x - 2 : 0)]
      const b = data[row + (x >= 1 ? x - 1 : 0)]
      const c = data[row + x]
      const d = data[row + (x + 1 < w ? x + 1 : w - 1)]
      const e = data[row + (x + 2 < w ? x + 2 : w - 1)]
      rows[out + i] = (a + e + 4 * (b + d) + 6 * c) * 0.0625
    }
  }

  const result = new Float32Array(dw * dh)
  for (let j = 0; j < dh; j++) {
    const y = j * 2
    const a = (y >= 2 ? y - 2 : 0) * dw
    const b = (y >= 1 ? y - 1 : 0) * dw
    const c = y * dw
    const d = (y + 1 < h ? y + 1 : h - 1) * dw
    const e = (y + 2 < h ? y + 2 : h - 1) * dw
    const out = j * dw
    for (let i = 0; i < dw; i++) {
      result[out + i] = (rows[a + i] + rows[e + i] + 4 * (rows[b + i] + rows[d + i]) + 6 * rows[c + i]) * 0.0625
    }
  }
  return { data: result, width: dw, height: dh }
}

/** The inverse step: a plane back up to `width` × `height`, same kernel. */
export function upsample(src: Plane, width: number, height: number): Plane {
  const { data, width: sw, height: sh } = src

  const rows = new Float32Array(width * sh)
  for (let y = 0; y < sh; y++) {
    const row = y * sw
    const out = y * width
    for (let x = 0; x < width; x++) {
      const i = x >> 1
      const here = data[row + (i < sw ? i : sw - 1)]
      const next = data[row + (i + 1 < sw ? i + 1 : sw - 1)]
      if (x & 1) {
        rows[out + x] = (here + next) * 0.5
      } else {
        const prev = data[row + (i >= 1 ? i - 1 : 0)]
        rows[out + x] = (prev + 6 * here + next) * 0.125
      }
    }
  }

  const result = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const j = y >> 1
    const here = (j < sh ? j : sh - 1) * width
    const next = (j + 1 < sh ? j + 1 : sh - 1) * width
    const out = y * width
    if (y & 1) {
      for (let x = 0; x < width; x++) result[out + x] = (rows[here + x] + rows[next + x]) * 0.5
    } else {
      const prev = (j >= 1 ? j - 1 : 0) * width
      for (let x = 0; x < width; x++) {
        result[out + x] = (rows[prev + x] + 6 * rows[here + x] + rows[next + x]) * 0.125
      }
    }
  }
  return { data: result, width, height }
}

/** Levels down to a coarsest plane a few pixels across. */
export function pyramidDepth(width: number, height: number): number {
  let levels = 1
  let edge = Math.min(width, height)
  while (edge >= 8) {
    edge = (edge + 1) >> 1
    levels++
  }
  return levels
}

export function gaussianPyramid(plane: Plane, levels: number): Plane[] {
  const out = [plane]
  for (let l = 1; l < levels; l++) out.push(downsample(out[l - 1]))
  return out
}

/** Each level is what the next one down cannot say; the last is what is left. */
export function laplacianPyramid(plane: Plane, levels: number): Plane[] {
  const gauss = gaussianPyramid(plane, levels)
  const out: Plane[] = []
  for (let l = 0; l < levels - 1; l++) {
    const { width, height, data } = gauss[l]
    const up = upsample(gauss[l + 1], width, height).data
    const band = new Float32Array(data.length)
    for (let i = 0; i < band.length; i++) band[i] = data[i] - up[i]
    out.push({ data: band, width, height })
  }
  out.push(gauss[levels - 1])
  return out
}

export function collapse(pyramid: Plane[]): Plane {
  let current = pyramid[pyramid.length - 1]
  for (let l = pyramid.length - 2; l >= 0; l--) {
    const band = pyramid[l]
    const up = upsample(current, band.width, band.height)
    for (let i = 0; i < up.data.length; i++) up.data[i] += band.data[i]
    current = up
  }
  return current
}

/**
 * A blend fed one frame at a time, so that only the running total is ever
 * held rather than a pyramid per frame. The weights given across all frames
 * must sum to one at every pixel.
 */
export class PyramidBlend {
  private readonly levels: number
  private readonly sums: Plane[][]

  constructor(
    private readonly width: number,
    private readonly height: number,
    channels: number,
  ) {
    this.levels = pyramidDepth(width, height)
    this.sums = []
    for (let c = 0; c < channels; c++) {
      const pyramid: Plane[] = []
      let w = width
      let h = height
      for (let l = 0; l < this.levels; l++) {
        pyramid.push({ data: new Float32Array(w * h), width: w, height: h })
        w = (w + 1) >> 1
        h = (h + 1) >> 1
      }
      this.sums.push(pyramid)
    }
  }

  add(channels: Float32Array[], weight: Float32Array): void {
    const { width, height } = this
    const weights = gaussianPyramid({ data: weight, width, height }, this.levels)
    for (let c = 0; c < channels.length; c++) {
      const bands = laplacianPyramid({ data: channels[c], width, height }, this.levels)
      for (let l = 0; l < this.levels; l++) {
        const sum = this.sums[c][l].data
        const band = bands[l].data
        const w = weights[l].data
        for (let i = 0; i < sum.length; i++) sum[i] += w[i] * band[i]
      }
    }
  }

  finish(): Float32Array[] {
    return this.sums.map((pyramid) => collapse(pyramid).data)
  }
}
