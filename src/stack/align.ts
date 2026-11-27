/**
 * Registering one frame of a bracket against another.
 *
 * A bracket shot from the hand moves between frames — a few pixels across, a
 * fraction of a degree round — and a focus bracket changes magnification as
 * the lens racks, tripod or not. Both are a similarity: scale, rotation and a
 * shift. That is four numbers, found here by Lucas–Kanade over a pyramid,
 * coarse to fine, after a brute-force search for the shift at the top.
 *
 * Frames of an exposure bracket cannot be compared by value: the same wall is
 * a different grey in each. They are compared by *rank* instead — every pixel
 * replaced by where it falls in its own frame's histogram — which no change
 * of exposure moves, short of clipping. It is Ward's median threshold bitmap
 * with all the thresholds kept rather than one.
 */

/**
 * Where a point of the reference lands in the frame:
 * `m = [a −b; b a] · (r − c) + c + (tx, ty)`, with `c` the centre of the
 * picture and everything in continuous pixels.
 */
export interface Similarity {
  a: number
  b: number
  tx: number
  ty: number
}

export const IDENTITY: Similarity = { a: 1, b: 0, tx: 0, ty: 0 }

export function isIdentity(s: Similarity): boolean {
  return s.a === 1 && s.b === 0 && s.tx === 0 && s.ty === 0
}

/** Rec. 709 luma of an RGBA buffer, 0–255. */
export function luminance(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = (rgba[p] * 54 + rgba[p + 1] * 183 + rgba[p + 2] * 19 + 128) >> 8
  }
  return out
}

interface Level {
  rank: Float32Array
  /** 1 where the pixel says something, 0 where the frame is clipped. */
  valid: Float32Array
  width: number
  height: number
}

/**
 * Each pixel as the fraction of the frame darker than it. Clipped pixels are
 * marked unusable: a blown sky is one flat rank in the bright frame and full
 * of cloud in the dark one, and agreeing about it is not possible.
 */
export function rankLevel(lum: Uint8Array, width: number, height: number): Level {
  const histogram = new Float64Array(256)
  for (let i = 0; i < lum.length; i++) histogram[lum[i]]++

  const map = new Float32Array(256)
  let below = 0
  for (let v = 0; v < 256; v++) {
    map[v] = (below + histogram[v] * 0.5) / lum.length
    below += histogram[v]
  }

  const rank = new Float32Array(lum.length)
  const valid = new Float32Array(lum.length)
  for (let i = 0; i < lum.length; i++) {
    const v = lum[i]
    rank[i] = map[v]
    valid[i] = v > 2 && v < 253 ? 1 : 0
  }
  return { rank: soften(rank, width, height), valid, width, height }
}

/**
 * A [1 2 1] blur each way. Sensor noise is the one thing in a frame that is
 * certain not to be in the next, and at the finest level it is most of what
 * a gradient sees; this takes the edge off it and costs the fit nothing a
 * four-parameter transform could have used.
 */
function soften(src: Float32Array, width: number, height: number): Float32Array {
  const rows = new Float32Array(src.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const left = src[row + (x > 0 ? x - 1 : x)]
      const right = src[row + (x < width - 1 ? x + 1 : x)]
      rows[row + x] = (left + 2 * src[row + x] + right) * 0.25
    }
  }
  const out = new Float32Array(src.length)
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * width
    const down = (y < height - 1 ? y + 1 : y) * width
    const row = y * width
    for (let x = 0; x < width; x++) {
      out[row + x] = (rows[up + x] + 2 * rows[row + x] + rows[down + x]) * 0.25
    }
  }
  return out
}

function halve(level: Level): Level {
  const w = level.width >> 1
  const h = level.height >> 1
  const rank = new Float32Array(w * h)
  const valid = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const top = y * 2 * level.width
    const bottom = top + level.width
    for (let x = 0; x < w; x++) {
      const a = top + x * 2
      const b = bottom + x * 2
      rank[y * w + x] = (level.rank[a] + level.rank[a + 1] + level.rank[b] + level.rank[b + 1]) * 0.25
      // One clipped pixel in four does not spoil the average; three do.
      valid[y * w + x] =
        level.valid[a] + level.valid[a + 1] + level.valid[b] + level.valid[b + 1] >= 3 ? 1 : 0
    }
  }
  return { rank, valid, width: w, height: h }
}

/** The coarsest level keeps this much on its long edge. */
const TOP_EDGE = 48

function buildLevels(base: Level): Level[] {
  const levels = [base]
  while (Math.max(levels[levels.length - 1].width, levels[levels.length - 1].height) >= TOP_EDGE * 2) {
    levels.push(halve(levels[levels.length - 1]))
  }
  return levels
}

/** How far apart two ranks can be before the pair stops counting as a match. */
const ROBUST_SIGMA = 0.1

/**
 * Best whole-pixel shift at the top of the pyramid. Lucas–Kanade only finds
 * a minimum it is already standing near, and a frame that moved a twentieth
 * of its width is not near at any level worth iterating on.
 */
function searchShift(ref: Level, mov: Level): { dx: number; dy: number } {
  const { width: w, height: h } = ref
  const range = Math.max(2, Math.round(Math.min(w, h) * 0.25))
  let best = { dx: 0, dy: 0 }
  let bestCost = Infinity

  for (let dy = -range; dy <= range; dy++) {
    for (let dx = -range; dx <= range; dx++) {
      let sum = 0
      let count = 0
      const y0 = Math.max(0, -dy)
      const y1 = Math.min(h, h - dy)
      const x0 = Math.max(0, -dx)
      const x1 = Math.min(w, w - dx)
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * w + x
          const j = i + dy * w + dx
          if (!ref.valid[i] || !mov.valid[j]) continue
          sum += Math.abs(ref.rank[i] - mov.rank[j])
          count++
        }
      }
      if (count < w * h * 0.3) continue
      // A shade in favour of staying put, so a featureless frame does not wander.
      const cost = (sum / count) * (1 + 0.002 * (Math.abs(dx) + Math.abs(dy)))
      if (cost < bestCost) {
        bestCost = cost
        best = { dx, dy }
      }
    }
  }
  return best
}

/** Solve a 4×4 system in place by Gaussian elimination; null when singular. */
function solve4(m: Float64Array, v: Float64Array): Float64Array | null {
  const n = 4
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(m[row * n + col]) > Math.abs(m[pivot * n + col])) pivot = row
    }
    if (Math.abs(m[pivot * n + col]) < 1e-12) return null
    if (pivot !== col) {
      for (let k = 0; k < n; k++) {
        const t = m[col * n + k]
        m[col * n + k] = m[pivot * n + k]
        m[pivot * n + k] = t
      }
      const t = v[col]
      v[col] = v[pivot]
      v[pivot] = t
    }
    for (let row = col + 1; row < n; row++) {
      const f = m[row * n + col] / m[col * n + col]
      for (let k = col; k < n; k++) m[row * n + k] -= f * m[col * n + k]
      v[row] -= f * v[col]
    }
  }
  const out = new Float64Array(n)
  for (let row = n - 1; row >= 0; row--) {
    let sum = v[row]
    for (let k = row + 1; k < n; k++) sum -= m[row * n + k] * out[k]
    out[row] = sum / m[row * n + row]
  }
  return out
}

/** Gauss–Newton on one level, from `start`, in that level's own pixels. */
function refine(ref: Level, mov: Level, start: Similarity, cx: number, cy: number): Similarity {
  const { width: w, height: h } = ref
  // Scale and rotation move a pixel by its distance from the centre, so their
  // columns of the Jacobian are hundreds of times the shift's. Measuring that
  // distance in half-diagonals keeps the system well conditioned.
  const reach = Math.hypot(w, h) / 2
  // The finest levels have far more pixels than four unknowns need.
  const step = w * h > 500_000 ? 2 : 1
  let { a, b, tx, ty } = start

  const H = new Float64Array(16)
  const g = new Float64Array(4)
  const J = new Float64Array(4)

  for (let iteration = 0; iteration < 30; iteration++) {
    H.fill(0)
    g.fill(0)

    for (let y = 1; y < h - 1; y += step) {
      const v = y + 0.5 - cy
      for (let x = 1; x < w - 1; x += step) {
        const i = y * w + x
        if (!ref.valid[i]) continue
        const u = x + 0.5 - cx

        const mx = a * u - b * v + cx + tx - 0.5
        const my = b * u + a * v + cy + ty - 0.5
        if (mx < 1 || my < 1 || mx >= w - 2 || my >= h - 2) continue
        const x0 = mx | 0
        const y0 = my | 0
        const j = y0 * w + x0
        if (!mov.valid[j]) continue
        const fx = mx - x0
        const fy = my - y0

        const r = mov.rank
        const p00 = r[j]
        const p10 = r[j + 1]
        const p01 = r[j + w]
        const p11 = r[j + w + 1]
        const top = p00 + (p10 - p00) * fx
        const bottom = p01 + (p11 - p01) * fx
        const value = top + (bottom - top) * fy

        // Central differences at the four corners, interpolated like the value.
        const gx00 = (p10 - r[j - 1]) * 0.5
        const gx10 = (r[j + 2] - p00) * 0.5
        const gx01 = (p11 - r[j + w - 1]) * 0.5
        const gx11 = (r[j + w + 2] - p01) * 0.5
        const gxTop = gx00 + (gx10 - gx00) * fx
        const gx = gxTop + (gx01 + (gx11 - gx01) * fx - gxTop) * fy

        const gy00 = (p01 - r[j - w]) * 0.5
        const gy10 = (p11 - r[j - w + 1]) * 0.5
        const gy01 = (r[j + 2 * w] - p00) * 0.5
        const gy11 = (r[j + 2 * w + 1] - p10) * 0.5
        const gyTop = gy00 + (gy10 - gy00) * fx
        const gy = gyTop + (gy01 + (gy11 - gy01) * fx - gyTop) * fy

        const error = ref.rank[i] - value
        const scaled = error / ROBUST_SIGMA
        const weight = 1 / (1 + scaled * scaled)

        J[0] = (gx * u + gy * v) / reach
        J[1] = (gy * u - gx * v) / reach
        J[2] = gx
        J[3] = gy
        for (let p = 0; p < 4; p++) {
          const wj = weight * J[p]
          g[p] += wj * error
          for (let q = p; q < 4; q++) H[p * 4 + q] += wj * J[q]
        }
      }
    }

    for (let p = 0; p < 4; p++) {
      for (let q = 0; q < p; q++) H[p * 4 + q] = H[q * 4 + p]
      H[p * 4 + p] *= 1 + 1e-6
    }
    const delta = solve4(H, g)
    if (!delta) break

    a += delta[0] / reach
    b += delta[1] / reach
    tx += delta[2]
    ty += delta[3]

    // Movement at the corner of the frame, which is where it is largest.
    const moved = Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]) + Math.abs(delta[3])
    if (moved < 0.005) break
  }
  return { a, b, tx, ty }
}

/** Mean robust disagreement between the frames under a transform. Lower is better. */
function disagreement(ref: Level, mov: Level, s: Similarity, cx: number, cy: number): number {
  const { width: w, height: h } = ref
  let sum = 0
  let count = 0
  for (let y = 0; y < h; y++) {
    const v = y + 0.5 - cy
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!ref.valid[i]) continue
      const u = x + 0.5 - cx
      const mx = Math.round(s.a * u - s.b * v + cx + s.tx - 0.5)
      const my = Math.round(s.b * u + s.a * v + cy + s.ty - 0.5)
      if (mx < 0 || my < 0 || mx >= w || my >= h) continue
      const j = my * w + mx
      if (!mov.valid[j]) continue
      const e = Math.abs(ref.rank[i] - mov.rank[j])
      sum += Math.min(e, 2 * ROBUST_SIGMA)
      count++
    }
  }
  return count > w * h * 0.2 ? sum / count : Infinity
}

export interface Alignment {
  transform: Similarity
  /** False when no trustworthy fit was found and the frame is used as shot. */
  ok: boolean
}

/**
 * Find where `mov` sits relative to `ref`. Both are luma planes of the same
 * size; the answer is in their pixels and scales with `scaleSimilarity`.
 */
export function alignFrames(ref: Uint8Array, mov: Uint8Array, width: number, height: number): Alignment {
  const refLevels = buildLevels(rankLevel(ref, width, height))
  const movLevels = buildLevels(rankLevel(mov, width, height))
  const top = refLevels.length - 1

  const shift = searchShift(refLevels[top], movLevels[top])
  let s: Similarity = { a: 1, b: 0, tx: shift.dx, ty: shift.dy }

  for (let l = top; l >= 0; l--) {
    const scale = 2 ** l
    s = refine(refLevels[l], movLevels[l], s, width / 2 / scale, height / 2 / scale)
    if (l > 0) s = { ...s, tx: s.tx * 2, ty: s.ty * 2 }
  }

  // A fit is only worth applying if the frames agree better with it than
  // without, and if it describes something a camera does between two frames.
  const check = Math.min(top, 1)
  const scale = 2 ** check
  const atCheck = { ...s, tx: s.tx / scale, ty: s.ty / scale }
  const cx = width / 2 / scale
  const cy = height / 2 / scale
  const fitted = disagreement(refLevels[check], movLevels[check], atCheck, cx, cy)
  const asShot = disagreement(refLevels[check], movLevels[check], IDENTITY, cx, cy)

  const zoom = Math.hypot(s.a, s.b)
  const turn = Math.abs(Math.atan2(s.b, s.a))
  const plausible =
    Number.isFinite(zoom) &&
    zoom > 0.8 &&
    zoom < 1.25 &&
    turn < (10 * Math.PI) / 180 &&
    Math.hypot(s.tx, s.ty) < Math.max(width, height) * 0.3

  if (!plausible || !(fitted <= asShot * 1.02)) return { transform: IDENTITY, ok: false }
  return { transform: s, ok: true }
}

/** The same transform for a picture `factor` times the size. */
export function scaleSimilarity(s: Similarity, factor: number): Similarity {
  return { a: s.a, b: s.b, tx: s.tx * factor, ty: s.ty * factor }
}

/**
 * Two steps as one: `first` takes the reference to a frame, `then` takes that
 * frame to the next. A similarity about a shared centre is a complex number
 * and a shift, so this is one multiplication.
 */
export function composeSimilarity(first: Similarity, then: Similarity): Similarity {
  return {
    a: then.a * first.a - then.b * first.b,
    b: then.a * first.b + then.b * first.a,
    tx: then.a * first.tx - then.b * first.ty + then.tx,
    ty: then.b * first.tx + then.a * first.ty + then.ty,
  }
}

/**
 * The matrix that draws a frame where the reference has it — the inverse of
 * the similarity — as the six numbers `setTransform` takes.
 */
export function drawMatrix(
  s: Similarity,
  width: number,
  height: number,
): [number, number, number, number, number, number] {
  const cx = width / 2
  const cy = height / 2
  const det = s.a * s.a + s.b * s.b
  const ia = s.a / det
  const ib = s.b / det
  // r = S⁻¹·(m − c − t) + c, with S⁻¹ = [ia ib; −ib ia].
  const ox = cx + s.tx
  const oy = cy + s.ty
  return [ia, -ib, ib, ia, cx - (ia * ox + ib * oy), cy - (-ib * ox + ia * oy)]
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The largest upright rectangle every frame covers once drawn in place. A
 * frame that was shifted leaves a strip the others have and it does not, and
 * a stack is only made of what every frame saw.
 */
export function commonRect(transforms: Similarity[], width: number, height: number): Rect {
  let left = 0
  let top = 0
  let right = width
  let bottom = height

  for (const s of transforms) {
    if (isIdentity(s)) continue
    const [a, b, c, d, e, f] = drawMatrix(s, width, height)
    const at = (x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f })
    const tl = at(0, 0)
    const tr = at(width, 0)
    const bl = at(0, height)
    const br = at(width, height)
    // A pixel of margin: the resampling at the very edge reaches outside the frame.
    left = Math.max(left, Math.max(tl.x, bl.x) + 1)
    right = Math.min(right, Math.min(tr.x, br.x) - 1)
    top = Math.max(top, Math.max(tl.y, tr.y) + 1)
    bottom = Math.min(bottom, Math.min(bl.y, br.y) - 1)
  }

  const x = Math.ceil(left)
  const y = Math.ceil(top)
  return {
    x,
    y,
    width: Math.max(0, Math.floor(right) - x),
    height: Math.max(0, Math.floor(bottom) - y),
  }
}
