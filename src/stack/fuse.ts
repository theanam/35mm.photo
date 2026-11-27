import { PyramidBlend } from './pyramid'
import type { StackMode } from './modes'

/**
 * The arithmetic of a stack: what each frame is trusted for, and how the
 * frames are put together once that is known.
 *
 * Three of the modes are a rule applied to each pixel on its own — the mean,
 * the median, the brightest. The other two, exposure and focus, weigh the
 * frames against each other and blend through a pyramid, and they do it in
 * two parts so that no full-resolution pyramid ever has to be held:
 *
 *   1. At half size, everything in memory: weights are measured, and the
 *      frames are blended band by band (`blendBase`).
 *   2. At full size, a strip at a time: the finest band — each frame minus
 *      its own half-size self, enlarged — is blended with the same weights
 *      and laid over the enlarged result of step 1 (`fuseStrip`).
 *
 * Step 2 is exact, not an approximation of a deeper pyramid: it *is* the top
 * level of one whose first reduction is the half-size picture.
 */

/** A frame at half size, with what the blend thinks of each of its pixels. */
export interface HalfFrame {
  rgba: Uint8ClampedArray
  weight: Float32Array
}

/* ───────────────────────────── weights ───────────────────────────── */

/**
 * Mertens, Kautz & Van Reeth's measures for exposure fusion: a pixel counts
 * for more where it has local contrast, colour, and a value away from both
 * ends. Each has a floor, so that a flat grey wall — no contrast, no colour —
 * is still decided by which frame exposed it best rather than by noise.
 */
export function exposureWeights(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const grey = new Float32Array(width * height)
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) {
    grey[i] = (rgba[p] + rgba[p + 1] + rgba[p + 2]) / 765
  }

  // exp(−(v − ½)² / 2σ²) with σ = 0.2, by table.
  const exposed = new Float32Array(256)
  for (let v = 0; v < 256; v++) exposed[v] = Math.exp(-((v / 255 - 0.5) ** 2) / 0.08)

  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * width
    const down = (y < height - 1 ? y + 1 : y) * width
    const row = y * width
    for (let x = 0; x < width; x++) {
      const i = row + x
      const left = x > 0 ? x - 1 : x
      const right = x < width - 1 ? x + 1 : x
      const contrast = Math.abs(
        4 * grey[i] - grey[row + left] - grey[row + right] - grey[up + x] - grey[down + x],
      )

      const p = i * 4
      const r = rgba[p]
      const g = rgba[p + 1]
      const b = rgba[p + 2]
      const mean = (r + g + b) / 3
      const saturation =
        Math.sqrt(((r - mean) ** 2 + (g - mean) ** 2 + (b - mean) ** 2) / 3) / 255

      out[i] = (contrast + 0.02) * (saturation + 0.05) * exposed[r] * exposed[g] * exposed[b] + 1e-12
    }
  }
  return out
}

/**
 * Sharpness, as the energy of the Laplacian gathered over a neighbourhood.
 * The sum-modified form (Nayar) takes the two axes separately, so a diagonal
 * edge — whose second derivatives cancel in the plain Laplacian — still counts.
 */
export function focusEnergy(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const grey = new Float32Array(width * height)
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) {
    grey[i] = (rgba[p] * 0.2126 + rgba[p + 1] * 0.7152 + rgba[p + 2] * 0.0722) / 255
  }

  const energy = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * width
    const down = (y < height - 1 ? y + 1 : y) * width
    const row = y * width
    for (let x = 0; x < width; x++) {
      const i = row + x
      const left = x > 0 ? x - 1 : x
      const right = x < width - 1 ? x + 1 : x
      const c = 2 * grey[i]
      energy[i] = Math.abs(c - grey[row + left] - grey[row + right]) + Math.abs(c - grey[up + x] - grey[down + x])
    }
  }

  // One pixel's Laplacian is mostly noise; a patch's is a measure of focus.
  const radius = Math.max(2, Math.round(Math.max(width, height) / 300))
  return boxBlur(energy, width, height, radius)
}

/** Mean over a (2r+1)² window, edges clamped, by running sums. */
export function boxBlur(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const rows = new Float32Array(src.length)
  const span = radius * 2 + 1

  for (let y = 0; y < height; y++) {
    const row = y * width
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += src[row + Math.min(width - 1, Math.max(0, k))]
    for (let x = 0; x < width; x++) {
      rows[row + x] = sum / span
      sum += src[row + Math.min(width - 1, x + radius + 1)] - src[row + Math.max(0, x - radius)]
    }
  }

  const out = new Float32Array(src.length)
  const sums = new Float32Array(width)
  for (let k = -radius; k <= radius; k++) {
    const row = Math.min(height - 1, Math.max(0, k)) * width
    for (let x = 0; x < width; x++) sums[x] += rows[row + x]
  }
  for (let y = 0; y < height; y++) {
    const row = y * width
    const add = Math.min(height - 1, y + radius + 1) * width
    const drop = Math.max(0, y - radius) * width
    for (let x = 0; x < width; x++) {
      out[row + x] = sums[x] / span
      sums[x] += rows[add + x] - rows[drop + x]
    }
  }
  return out
}

/** Scale the frames' weights so that they sum to one at every pixel. */
export function normaliseWeights(weights: Float32Array[]): void {
  const n = weights[0].length
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (const w of weights) sum += w[i]
    if (sum > 0) for (const w of weights) w[i] /= sum
    else for (const w of weights) w[i] = 1 / weights.length
  }
}

/**
 * Turn focus energies into weights that all but pick the sharpest frame.
 * Averaging two frames' detail, one sharp and one not, is just a softer
 * picture, so the weights are pushed hard towards a single winner — and left
 * even where no frame has anything to be sharp about.
 */
export function selectSharpest(energies: Float32Array[]): void {
  const n = energies[0].length
  for (let i = 0; i < n; i++) {
    let best = 0
    for (const e of energies) if (e[i] > best) best = e[i]
    if (best <= 1e-6) {
      for (const e of energies) e[i] = 1
      continue
    }
    for (const e of energies) {
      const ratio = e[i] / best
      const squared = ratio * ratio
      e[i] = squared * squared * squared * squared
    }
  }
  normaliseWeights(energies)
}

/* ───────────────────────────── half size ───────────────────────────── */

/**
 * Blend the half-size frames band by band. Returns the three channels of the
 * result, 0–255 but not clamped: the full-size pass adds to them first.
 */
export function blendBase(frames: HalfFrame[], width: number, height: number): Float32Array[] {
  const blend = new PyramidBlend(width, height, 3)
  const size = width * height
  for (const frame of frames) {
    const channels = [new Float32Array(size), new Float32Array(size), new Float32Array(size)]
    for (let i = 0, p = 0; i < size; i++, p += 4) {
      channels[0][i] = frame.rgba[p]
      channels[1][i] = frame.rgba[p + 1]
      channels[2][i] = frame.rgba[p + 2]
    }
    blend.add(channels, frame.weight)
  }
  return blend.finish()
}

/* ───────────────────────────── full size ───────────────────────────── */

/**
 * Where each full-size column or row reads from at half size. A half-size
 * pixel sits over two full-size ones, so the centres are a quarter of a
 * pixel off: every sample is three parts the nearer neighbour to one of the
 * farther.
 */
function taps(full: number, half: number): { lo: Int32Array; hi: Int32Array; t: Float32Array } {
  const lo = new Int32Array(full)
  const hi = new Int32Array(full)
  const t = new Float32Array(full)
  for (let i = 0; i < full; i++) {
    const at = i / 2 - 0.25
    const floor = Math.floor(at)
    lo[i] = Math.min(half - 1, Math.max(0, floor))
    hi[i] = Math.min(half - 1, Math.max(0, floor + 1))
    t[i] = at - floor
  }
  return { lo, hi, t }
}

export interface FuseGeometry {
  /** Full-size picture. */
  width: number
  height: number
  /** Half-size picture: each dimension halved and rounded up. */
  halfWidth: number
  halfHeight: number
}

/**
 * Rows `y0 … y0 + rows` of the fused picture, written into `out` as RGBA.
 * `strips` are those same rows of every frame; `base` is `blendBase`'s result.
 */
export function fuseStrip(
  out: Uint8ClampedArray,
  strips: Uint8ClampedArray[],
  frames: HalfFrame[],
  base: Float32Array[],
  geometry: FuseGeometry,
  y0: number,
  rows: number,
): void {
  const { width, height, halfWidth: hw, halfHeight: hh } = geometry
  const xs = taps(width, hw)
  const ys = taps(height, hh)
  const n = frames.length

  // Each half-size source, interpolated down to this one row: three channels
  // of the base, then weight and three channels for every frame.
  const baseRow = [new Float32Array(hw), new Float32Array(hw), new Float32Array(hw)]
  const frameRow = frames.map(() => new Float32Array(hw * 4))

  for (let row = 0; row < rows; row++) {
    const y = y0 + row
    const a = ys.lo[y] * hw
    const b = ys.hi[y] * hw
    const ty = ys.t[y]

    for (let c = 0; c < 3; c++) {
      const plane = base[c]
      const line = baseRow[c]
      for (let i = 0; i < hw; i++) line[i] = plane[a + i] + (plane[b + i] - plane[a + i]) * ty
    }
    for (let k = 0; k < n; k++) {
      const { rgba, weight } = frames[k]
      const line = frameRow[k]
      for (let i = 0; i < hw; i++) {
        const p = (a + i) * 4
        const q = (b + i) * 4
        const o = i * 4
        line[o] = weight[a + i] + (weight[b + i] - weight[a + i]) * ty
        line[o + 1] = rgba[p] + (rgba[q] - rgba[p]) * ty
        line[o + 2] = rgba[p + 1] + (rgba[q + 1] - rgba[p + 1]) * ty
        line[o + 3] = rgba[p + 2] + (rgba[q + 2] - rgba[p + 2]) * ty
      }
    }

    const at = row * width * 4
    for (let x = 0; x < width; x++) {
      const lo = xs.lo[x]
      const hi = xs.hi[x]
      const tx = xs.t[x]
      const o = at + x * 4

      let r = baseRow[0][lo] + (baseRow[0][hi] - baseRow[0][lo]) * tx
      let g = baseRow[1][lo] + (baseRow[1][hi] - baseRow[1][lo]) * tx
      let bl = baseRow[2][lo] + (baseRow[2][hi] - baseRow[2][lo]) * tx

      const l4 = lo * 4
      const h4 = hi * 4
      for (let k = 0; k < n; k++) {
        const line = frameRow[k]
        const w = line[l4] + (line[h4] - line[l4]) * tx
        if (w < 1e-4) continue
        const strip = strips[k]
        r += w * (strip[o] - (line[l4 + 1] + (line[h4 + 1] - line[l4 + 1]) * tx))
        g += w * (strip[o + 1] - (line[l4 + 2] + (line[h4 + 2] - line[l4 + 2]) * tx))
        bl += w * (strip[o + 2] - (line[l4 + 3] + (line[h4 + 3] - line[l4 + 3]) * tx))
      }

      out[o] = r + 0.5
      out[o + 1] = g + 0.5
      out[o + 2] = bl + 0.5
      out[o + 3] = 255
    }
  }
}

/**
 * The per-pixel modes, on one strip of every frame. `out` is RGBA and may be
 * one of nothing else: every frame is read before it is written.
 */
export function combineStrip(
  mode: Exclude<StackMode, 'exposure' | 'focus'>,
  out: Uint8ClampedArray,
  strips: Uint8ClampedArray[],
): void {
  const n = strips.length
  const length = out.length

  if (mode === 'mean') {
    for (let i = 0; i < length; i += 4) {
      let r = 0
      let g = 0
      let b = 0
      for (let k = 0; k < n; k++) {
        const s = strips[k]
        r += s[i]
        g += s[i + 1]
        b += s[i + 2]
      }
      out[i] = r / n + 0.5
      out[i + 1] = g / n + 0.5
      out[i + 2] = b / n + 0.5
      out[i + 3] = 255
    }
    return
  }

  if (mode === 'lighten') {
    for (let i = 0; i < length; i += 4) {
      let r = 0
      let g = 0
      let b = 0
      for (let k = 0; k < n; k++) {
        const s = strips[k]
        if (s[i] > r) r = s[i]
        if (s[i + 1] > g) g = s[i + 1]
        if (s[i + 2] > b) b = s[i + 2]
      }
      out[i] = r
      out[i + 1] = g
      out[i + 2] = b
      out[i + 3] = 255
    }
    return
  }

  // Median: an insertion sort of n values, per channel. n is a handful, and
  // nothing with better asymptotics is faster at that size.
  const values = new Uint8Array(n)
  const mid = n >> 1
  const even = n % 2 === 0
  for (let i = 0; i < length; i += 4) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < n; k++) {
        const v = strips[k][i + c]
        let j = k
        while (j > 0 && values[j - 1] > v) {
          values[j] = values[j - 1]
          j--
        }
        values[j] = v
      }
      out[i + c] = even ? (values[mid - 1] + values[mid] + 1) >> 1 : values[mid]
    }
    out[i + 3] = 255
  }
}
