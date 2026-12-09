import type { Level } from './align'
import { applyMat3, type Mat3, type Pairs } from './homography'

/**
 * Following points of one frame into another.
 *
 * Registration by the whole picture at once asks every pixel to vote, and in a
 * photograph the voters are not all honest: a figure walks, water moves, a
 * near thing slides against a far one. Points can be judged one at a time —
 * followed there and back, kept only if they return to where they started —
 * and the move is then fitted to the ones that agree (see `consensus`).
 *
 * The points are corners in the Shi–Tomasi sense: places where the picture
 * changes in two directions, which is the only kind of place whose position
 * is known in both.
 */

/** Half the side of the patch that is followed, in pixels of its level. */
const RADIUS = 7
const SIDE = RADIUS * 2 + 1

/** A point must come back this close to where it left, in pixels, to be believed. */
const RETURN_WITHIN = 0.35

/** Mean disagreement of a patch with its match, in rank, above which it is no match. */
const MAX_MISMATCH = 0.06

/** How many points are looked for along the long edge, one to a cell. */
const CELLS_ALONG = 30

function sample(data: Float32Array, width: number, height: number, x: number, y: number): number {
  // Positions are continuous; the pixel at index i has its centre at i + ½.
  let fx = x - 0.5
  let fy = y - 0.5
  if (fx < 0) fx = 0
  else if (fx > width - 1.001) fx = width - 1.001
  if (fy < 0) fy = 0
  else if (fy > height - 1.001) fy = height - 1.001
  const x0 = fx | 0
  const y0 = fy | 0
  const ax = fx - x0
  const ay = fy - y0
  const i = y0 * width + x0
  const top = data[i] + (data[i + 1] - data[i]) * ax
  const bottom = data[i + width] + (data[i + width + 1] - data[i + width]) * ax
  return top + (bottom - top) * ay
}

/** A point, one to a cell of a grid over the frame, where the picture has a corner. */
export function findCorners(level: Level, cellsAlong = CELLS_ALONG): Float64Array {
  const { rank, valid, width: w, height: h } = level
  const cell = Math.max(8, Math.round(Math.max(w, h) / cellsAlong))
  const margin = RADIUS * 4 + 4
  if (w <= margin * 2 || h <= margin * 2) return new Float64Array(0)

  // The structure tensor, summed over a window by two running passes.
  const ixx = new Float32Array(w * h)
  const ixy = new Float32Array(w * h)
  const iyy = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = (rank[i + 1] - rank[i - 1]) * 0.5
      const gy = (rank[i + w] - rank[i - w]) * 0.5
      ixx[i] = gx * gx
      ixy[i] = gx * gy
      iyy[i] = gy * gy
    }
  }
  const window = 3
  const box = (src: Float32Array): Float32Array => {
    const rows = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
      let sum = 0
      const row = y * w
      for (let x = 0; x < w; x++) {
        sum += src[row + x]
        if (x >= window * 2 + 1) sum -= src[row + x - window * 2 - 1]
        if (x >= window) rows[row + x - window] = sum
      }
    }
    const out = new Float32Array(w * h)
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let y = 0; y < h; y++) {
        sum += rows[y * w + x]
        if (y >= window * 2 + 1) sum -= rows[(y - window * 2 - 1) * w + x]
        if (y >= window) out[(y - window) * w + x] = sum
      }
    }
    return out
  }
  const sxx = box(ixx)
  const sxy = box(ixy)
  const syy = box(iyy)

  const found: { x: number; y: number; score: number }[] = []
  let strongest = 0
  for (let cy = margin; cy < h - margin; cy += cell) {
    for (let cx = margin; cx < w - margin; cx += cell) {
      let best = 0
      let bx = -1
      let by = -1
      const y1 = Math.min(cy + cell, h - margin)
      const x1 = Math.min(cx + cell, w - margin)
      for (let y = cy; y < y1; y++) {
        for (let x = cx; x < x1; x++) {
          const i = y * w + x
          if (!valid[i]) continue
          const a = sxx[i]
          const c = syy[i]
          const b = sxy[i]
          // The smaller eigenvalue: large only where both directions change.
          const score = (a + c - Math.sqrt((a - c) * (a - c) + 4 * b * b)) * 0.5
          if (score > best) {
            best = score
            bx = x
            by = y
          }
        }
      }
      if (bx >= 0) {
        found.push({ x: bx + 0.5, y: by + 0.5, score: best })
        if (best > strongest) strongest = best
      }
    }
  }

  // A cell of sky or still water has a "best" point that is only noise.
  const floor = strongest * 0.002
  const kept = found.filter((p) => p.score > floor)
  const out = new Float64Array(kept.length * 2)
  kept.forEach((p, i) => {
    out[i * 2] = p.x
    out[i * 2 + 1] = p.y
  })
  return out
}

const template = new Float32Array(SIDE * SIDE)
const gradX = new Float32Array(SIDE * SIDE)
const gradY = new Float32Array(SIDE * SIDE)

/**
 * Follow the patch at (ax, ay) of `from` into `to`, starting the search at
 * (bx, by). Lucas–Kanade for a shift alone, with the gradients taken once on
 * the patch being followed. Null when it cannot be found.
 */
function follow(
  from: Level,
  to: Level,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { x: number; y: number; mismatch: number } | null {
  const { width: w, height: h } = from
  if (ax < RADIUS + 2 || ay < RADIUS + 2 || ax > w - RADIUS - 2 || ay > h - RADIUS - 2) return null

  let hxx = 0
  let hxy = 0
  let hyy = 0
  for (let j = 0; j < SIDE; j++) {
    for (let i = 0; i < SIDE; i++) {
      const x = ax + i - RADIUS
      const y = ay + j - RADIUS
      const k = j * SIDE + i
      template[k] = sample(from.rank, w, h, x, y)
      const gx = (sample(from.rank, w, h, x + 1, y) - sample(from.rank, w, h, x - 1, y)) * 0.5
      const gy = (sample(from.rank, w, h, x, y + 1) - sample(from.rank, w, h, x, y - 1)) * 0.5
      gradX[k] = gx
      gradY[k] = gy
      hxx += gx * gx
      hxy += gx * gy
      hyy += gy * gy
    }
  }
  const det = hxx * hyy - hxy * hxy
  // Flat, or an edge: the patch can slide along itself and say nothing.
  if (det < 1e-9 || det < 1e-4 * (hxx + hyy) * (hxx + hyy)) return null

  let x = bx
  let y = by
  let mismatch = Infinity
  for (let iteration = 0; iteration < 24; iteration++) {
    if (x < RADIUS + 1 || y < RADIUS + 1 || x > to.width - RADIUS - 1 || y > to.height - RADIUS - 1) return null
    let ex = 0
    let ey = 0
    let total = 0
    for (let j = 0; j < SIDE; j++) {
      for (let i = 0; i < SIDE; i++) {
        const k = j * SIDE + i
        const e = sample(to.rank, to.width, to.height, x + i - RADIUS, y + j - RADIUS) - template[k]
        ex += gradX[k] * e
        ey += gradY[k] * e
        total += Math.abs(e)
      }
    }
    mismatch = total / (SIDE * SIDE)
    const dx = (hyy * ex - hxy * ey) / det
    const dy = (hxx * ey - hxy * ex) / det
    x -= dx
    y -= dy
    if (dx * dx + dy * dy < 0.0004) break
    if (Math.abs(x - bx) > RADIUS * 3 || Math.abs(y - by) > RADIUS * 3) return null
  }
  return { x, y, mismatch }
}

/** The share of a patch that is unclipped, so a blown window is not followed. */
function usable(level: Level, x: number, y: number): boolean {
  const { valid, width: w, height: h } = level
  const x0 = Math.max(0, Math.round(x - 0.5) - RADIUS)
  const y0 = Math.max(0, Math.round(y - 0.5) - RADIUS)
  const x1 = Math.min(w - 1, x0 + SIDE - 1)
  const y1 = Math.min(h - 1, y0 + SIDE - 1)
  let good = 0
  let all = 0
  for (let yy = y0; yy <= y1; yy += 2) {
    for (let xx = x0; xx <= x1; xx += 2) {
      all++
      good += valid[yy * w + xx]
    }
  }
  return all > 0 && good >= all * 0.8
}

/**
 * Find each corner of the reference in the other frame.
 *
 * `start` is a first guess at the move (reference → frame) in the pixels of
 * level 0; it only has to be good to within a few patches. Each point is
 * followed coarse to fine, then followed back, and kept if it comes home.
 */
export function trackCorners(ref: Level[], mov: Level[], start: Mat3, levels = 3): Pairs {
  const corners = findCorners(ref[0])
  const top = Math.min(levels, ref.length, mov.length) - 1
  const out: number[] = []

  for (let c = 0; c < corners.length; c += 2) {
    const px = corners[c]
    const py = corners[c + 1]
    if (!usable(ref[0], px, py)) continue

    let [qx, qy] = applyMat3(start, px, py)
    let found: { x: number; y: number; mismatch: number } | null = null
    for (let l = top; l >= 0; l--) {
      const k = 1 / 2 ** l
      found = follow(ref[l], mov[l], px * k, py * k, qx * k, qy * k)
      if (!found) break
      qx = found.x / k
      qy = found.y / k
    }
    if (!found || found.mismatch > MAX_MISMATCH) continue
    if (!usable(mov[0], qx, qy)) continue

    // And home again. A point that was really followed returns to its start;
    // one that slid along an edge, or latched on to a repeat, does not.
    const back = follow(mov[0], ref[0], qx, qy, px, py)
    if (!back || Math.hypot(back.x - px, back.y - py) > RETURN_WITHIN) continue
    out.push(px, py, qx, qy)
  }
  return Float64Array.from(out)
}
