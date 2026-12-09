import type { Similarity } from './align'

/**
 * The move between two frames, as a 3×3 matrix on continuous pixel
 * coordinates: a pixel's centre is at (x + ½, y + ½), and a matrix takes a
 * point of the reference to where the same thing is in the other frame.
 *
 * Eight numbers rather than a similarity's four, because a hand does more
 * than slide and turn a camera. It tips it — a degree of pitch between two
 * frames moves the corners of a wide picture by several pixels that no
 * shift, turn or scale can follow — and that is a homography: exact for a
 * camera turning about itself, and for any flat or far-off scene.
 */
export type Mat3 = [number, number, number, number, number, number, number, number, number]

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

export function isIdentity3(m: Mat3): boolean {
  return m.every((v, i) => v === IDENTITY3[i])
}

export function applyMat3(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8]
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]
}

/** `a · b`: the matrix that does `b` and then `a`. */
export function multiply(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9) as Mat3
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
    }
  }
  return out
}

export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = f * g - d * i
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const k = 1 / det
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k]
}

/** Scaled so the last entry is 1, which is how a homography is compared and stored. */
export function normalised(m: Mat3): Mat3 {
  const k = m[8]
  if (!k || !Number.isFinite(k)) return m
  return m.map((v) => v / k) as Mat3
}

export function translation(tx: number, ty: number): Mat3 {
  return [1, 0, tx, 0, 1, ty, 0, 0, 1]
}

export function scaling(sx: number, sy: number = sx): Mat3 {
  return [sx, 0, 0, 0, sy, 0, 0, 0, 1]
}

/** A similarity about the centre of a `width` × `height` picture, as a matrix. */
export function fromSimilarity(s: Similarity, width: number, height: number): Mat3 {
  const cx = width / 2
  const cy = height / 2
  return [s.a, -s.b, cx - s.a * cx + s.b * cy + s.tx, s.b, s.a, cy - s.b * cx - s.a * cy + s.ty, 0, 0, 1]
}

/**
 * The same move for a picture `factor` times the size: found on a small copy,
 * applied to the full frame.
 */
export function scaleMat3(m: Mat3, factor: number): Mat3 {
  return [m[0], m[1], m[2] * factor, m[3], m[4], m[5] * factor, m[6] / factor, m[7] / factor, m[8]]
}

/** Solve `A x = b` in place, by Gaussian elimination with pivoting; null when singular. */
export function solveLinear(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row * n + col]) > Math.abs(A[pivot * n + col])) pivot = row
    }
    if (Math.abs(A[pivot * n + col]) < 1e-12) return null
    if (pivot !== col) {
      for (let k = 0; k < n; k++) {
        const t = A[col * n + k]
        A[col * n + k] = A[pivot * n + k]
        A[pivot * n + k] = t
      }
      const t = b[col]
      b[col] = b[pivot]
      b[pivot] = t
    }
    for (let row = col + 1; row < n; row++) {
      const f = A[row * n + col] / A[col * n + col]
      if (f === 0) continue
      for (let k = col; k < n; k++) A[row * n + k] -= f * A[col * n + k]
      b[row] -= f * b[col]
    }
  }
  const x = new Float64Array(n)
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row]
    for (let k = row + 1; k < n; k++) sum -= A[row * n + k] * x[k]
    x[row] = sum / A[row * n + row]
  }
  return x
}

/**
 * Matched points: `[px, py, qx, qy, …]`, a point of the reference and where
 * it was found in the other frame.
 */
export type Pairs = Float64Array

/** Centre a set of points and scale it to a mean distance of √2 (Hartley). */
function conditioner(pairs: Pairs, offset: 0 | 2, use: ArrayLike<number> | null): { cx: number; cy: number; k: number } {
  let cx = 0
  let cy = 0
  let n = 0
  for (let i = 0; i < pairs.length; i += 4) {
    if (use && !use[i >> 2]) continue
    cx += pairs[i + offset]
    cy += pairs[i + offset + 1]
    n++
  }
  if (!n) return { cx: 0, cy: 0, k: 1 }
  cx /= n
  cy /= n
  let spread = 0
  for (let i = 0; i < pairs.length; i += 4) {
    if (use && !use[i >> 2]) continue
    spread += Math.hypot(pairs[i + offset] - cx, pairs[i + offset + 1] - cy)
  }
  spread /= n
  return { cx, cy, k: spread > 1e-9 ? Math.SQRT2 / spread : 1 }
}

/**
 * The homography that best takes each point to its match, by weighted least
 * squares. `weights` is one number per pair; a zero leaves the pair out.
 *
 * Solved with the last entry fixed at 1, on points centred and scaled first.
 * Unconditioned, the system mixes terms in pixels squared with terms of one,
 * and what comes out of it is noise in the two perspective entries — the two
 * that matter most at the corners.
 */
export function fitHomography(pairs: Pairs, weights: ArrayLike<number> | null = null): Mat3 | null {
  const P = conditioner(pairs, 0, weights)
  const Q = conditioner(pairs, 2, weights)
  const A = new Float64Array(64)
  const b = new Float64Array(8)
  const row = new Float64Array(8)
  let used = 0

  const add = (target: number, w: number) => {
    for (let i = 0; i < 8; i++) {
      if (row[i] === 0) continue
      const wi = w * row[i]
      b[i] += wi * target
      for (let j = 0; j < 8; j++) A[i * 8 + j] += wi * row[j]
    }
  }

  for (let i = 0; i < pairs.length; i += 4) {
    const w = weights ? weights[i >> 2] : 1
    if (!(w > 0)) continue
    used++
    const x = (pairs[i] - P.cx) * P.k
    const y = (pairs[i + 1] - P.cy) * P.k
    const u = (pairs[i + 2] - Q.cx) * Q.k
    const v = (pairs[i + 3] - Q.cy) * Q.k
    // u·(g x + h y + 1) = a x + b y + c
    row.fill(0)
    row[0] = x
    row[1] = y
    row[2] = 1
    row[6] = -x * u
    row[7] = -y * u
    add(u, w)
    // v·(g x + h y + 1) = d x + e y + f
    row.fill(0)
    row[3] = x
    row[4] = y
    row[5] = 1
    row[6] = -x * v
    row[7] = -y * v
    add(v, w)
  }
  if (used < 4) return null

  const h = solveLinear(A, b, 8)
  if (!h) return null
  const fitted: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]
  // Out of the conditioned frames: H = Tq⁻¹ · H̃ · Tp.
  const Tp: Mat3 = [P.k, 0, -P.cx * P.k, 0, P.k, -P.cy * P.k, 0, 0, 1]
  const TqInverse: Mat3 = [1 / Q.k, 0, Q.cx, 0, 1 / Q.k, Q.cy, 0, 0, 1]
  const out = normalised(multiply(TqInverse, multiply(fitted, Tp)))
  return out.every(Number.isFinite) ? out : null
}

/** The shift, turn and scale that best take each point to its match. Closed form. */
export function fitSimilarityPoints(pairs: Pairs, weights: ArrayLike<number> | null = null): Mat3 | null {
  let sw = 0
  let px = 0
  let py = 0
  let qx = 0
  let qy = 0
  for (let i = 0; i < pairs.length; i += 4) {
    const w = weights ? weights[i >> 2] : 1
    if (!(w > 0)) continue
    sw += w
    px += w * pairs[i]
    py += w * pairs[i + 1]
    qx += w * pairs[i + 2]
    qy += w * pairs[i + 3]
  }
  if (!(sw > 0)) return null
  px /= sw
  py /= sw
  qx /= sw
  qy /= sw

  let dot = 0
  let cross = 0
  let norm = 0
  let used = 0
  for (let i = 0; i < pairs.length; i += 4) {
    const w = weights ? weights[i >> 2] : 1
    if (!(w > 0)) continue
    used++
    const x = pairs[i] - px
    const y = pairs[i + 1] - py
    const u = pairs[i + 2] - qx
    const v = pairs[i + 3] - qy
    dot += w * (x * u + y * v)
    cross += w * (x * v - y * u)
    norm += w * (x * x + y * y)
  }
  if (used < 2 || norm < 1e-9) return null
  const a = dot / norm
  const b = cross / norm
  return [a, -b, qx - a * px + b * py, b, a, qy - b * px - a * py, 0, 0, 1]
}

/**
 * The best affine move: a similarity that may also stretch and lean, but not
 * converge. What a homography is given up for when the matched points cover
 * too little of the frame to say what the far corners did — its six numbers
 * carry on in straight lines past the last point, where a homography's eight
 * would bend on a guess.
 */
export function fitAffinePoints(pairs: Pairs, weights: ArrayLike<number> | null = null): Mat3 | null {
  const P = conditioner(pairs, 0, weights)
  const A = new Float64Array(9)
  const bu = new Float64Array(3)
  const bv = new Float64Array(3)
  let used = 0
  for (let i = 0; i < pairs.length; i += 4) {
    const w = weights ? weights[i >> 2] : 1
    if (!(w > 0)) continue
    used++
    const row = [(pairs[i] - P.cx) * P.k, (pairs[i + 1] - P.cy) * P.k, 1]
    for (let r = 0; r < 3; r++) {
      bu[r] += w * row[r] * pairs[i + 2]
      bv[r] += w * row[r] * pairs[i + 3]
      for (let c = 0; c < 3; c++) A[r * 3 + c] += w * row[r] * row[c]
    }
  }
  if (used < 3) return null
  const top = solveLinear(Float64Array.from(A), bu, 3)
  const bottom = solveLinear(Float64Array.from(A), bv, 3)
  if (!top || !bottom) return null
  const conditioned: Mat3 = [top[0], top[1], top[2], bottom[0], bottom[1], bottom[2], 0, 0, 1]
  const out = multiply(conditioned, [P.k, 0, -P.cx * P.k, 0, P.k, -P.cy * P.k, 0, 0, 1])
  return out.every(Number.isFinite) ? out : null
}

/** How far each pair is from where `m` puts it, in pixels. */
export function residuals(m: Mat3, pairs: Pairs): Float64Array {
  const out = new Float64Array(pairs.length >> 2)
  for (let i = 0; i < pairs.length; i += 4) {
    const [u, v] = applyMat3(m, pairs[i], pairs[i + 1])
    out[i >> 2] = Math.hypot(u - pairs[i + 2], v - pairs[i + 3])
  }
  return out
}

export interface Consensus {
  transform: Mat3
  /** One per pair: 1 if the pair agrees with the transform, else 0. */
  inliers: Uint8Array
  count: number
  /** Root mean square distance of the agreeing pairs, in pixels. */
  rms: number
}

/**
 * The move most of the pairs agree on, whatever the rest say.
 *
 * Least squares over every pair would be pulled about by the ones that are
 * simply wrong — a point on a walking figure, on a wave, on a leaf — and in a
 * photograph those are never few. So candidate moves are made from the
 * fewest pairs that define one, drawn at random; the candidate the most
 * pairs agree with is kept, and only those pairs are fitted.
 *
 * The draws are seeded: the same frames give the same stack every time.
 */
export function consensus(
  pairs: Pairs,
  model: 'homography' | 'affine' | 'similarity',
  threshold: number,
  iterations = 600,
): Consensus | null {
  const n = pairs.length >> 2
  const need = model === 'homography' ? 4 : model === 'affine' ? 3 : 2
  if (n < need) return null
  const fit = model === 'homography' ? fitHomography : model === 'affine' ? fitAffinePoints : fitSimilarityPoints

  let seed = 0x2545f491
  const random = (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    return ((seed >>> 8) % below + below) % below
  }

  const sample = new Float64Array(need * 4)
  const picked = new Int32Array(need)
  let best: Mat3 | null = null
  let bestCount = 0
  let bestError = Infinity

  for (let iteration = 0; iteration < iterations; iteration++) {
    for (let k = 0; k < need; k++) {
      let index = random(n)
      for (let tries = 0; tries < 8 && picked.subarray(0, k).includes(index); tries++) index = random(n)
      picked[k] = index
      sample.set(pairs.subarray(index * 4, index * 4 + 4), k * 4)
    }
    const candidate = fit(sample)
    if (!candidate) continue

    let count = 0
    let error = 0
    for (let i = 0; i < pairs.length; i += 4) {
      const w = candidate[6] * pairs[i] + candidate[7] * pairs[i + 1] + candidate[8]
      const u = (candidate[0] * pairs[i] + candidate[1] * pairs[i + 1] + candidate[2]) / w
      const v = (candidate[3] * pairs[i] + candidate[4] * pairs[i + 1] + candidate[5]) / w
      const d = Math.hypot(u - pairs[i + 2], v - pairs[i + 3])
      if (d < threshold) {
        count++
        error += d
      }
    }
    if (count > bestCount || (count === bestCount && error < bestError)) {
      best = candidate
      bestCount = count
      bestError = error
    }
  }
  if (!best || bestCount < need) return null

  // Fit to everything that agrees, then ask again who agrees: twice is enough
  // for the set to stop changing.
  let transform = best
  let inliers = new Uint8Array(n)
  let count = 0
  let rms = 0
  for (let pass = 0; pass < 3; pass++) {
    const distance = residuals(transform, pairs)
    const next = new Uint8Array(n)
    count = 0
    let sum = 0
    for (let i = 0; i < n; i++) {
      if (distance[i] < threshold) {
        next[i] = 1
        count++
        sum += distance[i] * distance[i]
      }
    }
    inliers = next
    rms = count ? Math.sqrt(sum / count) : Infinity
    if (count < need) return null
    const refit = fit(pairs, inliers)
    if (!refit) break
    transform = refit
  }
  return { transform, inliers, count, rms }
}
