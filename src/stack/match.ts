import type { Level } from './align'
import { consensus, type Mat3, type Pairs } from './homography'
import { findCorners } from './track'

/**
 * A first guess at the move between two frames, from what is in them rather
 * than from where it is.
 *
 * Following a point (see `track.ts`) needs to start within a patch or so of
 * the answer, and a hand can move a camera a twentieth of the frame between
 * two shots. Fitting the whole picture at once covers that distance, but it
 * listens to everything in the frame, and when the largest thing in it is a
 * person who moved, that is what it lines up.
 *
 * So each corner is given a description — which of a few hundred pairs of
 * spots around it is the brighter (BRIEF) — and corners of the two frames are
 * paired by description alone, wherever they are. The move most pairs agree on
 * is the camera's; a figure that walked is a handful of pairs agreeing only
 * with each other.
 *
 * The descriptions do not turn or scale with the picture, and do not need to:
 * frames of one burst differ by a degree or two and a per cent or two.
 */

/** Comparisons per corner; a multiple of 32. */
const BITS = 256
const WORDS = BITS / 32
/** How far from the corner the compared spots fall, in pixels of the level described. */
const REACH = 15

/** The same spots for every corner of every frame: fixed, from a seeded draw. */
const SPOTS = (() => {
  const out = new Float32Array(BITS * 4)
  let seed = 0x9e3779b9
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    return (seed >>> 8) / 0x1000000
  }
  // Roughly Gaussian about the corner, by summing uniforms: the comparisons
  // that tell corners apart are mostly the near ones.
  const spot = () => ((next() + next() + next()) / 1.5 - 1) * REACH
  for (let i = 0; i < out.length; i++) out[i] = spot()
  return out
})()

function bilinear(data: Float32Array, width: number, height: number, x: number, y: number): number {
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

/**
 * Describe each corner. Read from the level above the one the corners are on,
 * at half the coordinates: a comparison of two single pixels is a comparison
 * of their noise, and the coarser level is the same picture averaged.
 */
function describe(corners: Float64Array, smooth: Level): Uint32Array {
  const out = new Uint32Array((corners.length >> 1) * WORDS)
  const { rank, width, height } = smooth
  for (let c = 0; c < corners.length; c += 2) {
    const x = corners[c] * 0.5
    const y = corners[c + 1] * 0.5
    const at = (c >> 1) * WORDS
    for (let bit = 0; bit < BITS; bit++) {
      const s = bit * 4
      const a = bilinear(rank, width, height, x + SPOTS[s] * 0.5, y + SPOTS[s + 1] * 0.5)
      const b = bilinear(rank, width, height, x + SPOTS[s + 2] * 0.5, y + SPOTS[s + 3] * 0.5)
      if (a < b) out[at + (bit >> 5)] |= 1 << (bit & 31)
    }
  }
  return out
}

function popcount(v: number): number {
  v = v - ((v >>> 1) & 0x55555555)
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
}

function nearest(
  from: Uint32Array,
  index: number,
  to: Uint32Array,
  fromAt: Float64Array,
  toAt: Float64Array,
  maxMove: number,
): { best: number; distance: number; second: number } {
  const a = index * WORDS
  const ax = fromAt[index * 2]
  const ay = fromAt[index * 2 + 1]
  let best = -1
  let distance = Infinity
  let second = Infinity
  const count = to.length / WORDS
  for (let j = 0; j < count; j++) {
    if (Math.abs(toAt[j * 2] - ax) > maxMove || Math.abs(toAt[j * 2 + 1] - ay) > maxMove) continue
    const b = j * WORDS
    let d = 0
    for (let k = 0; k < WORDS; k++) d += popcount(from[a + k] ^ to[b + k])
    if (d < distance) {
      second = distance
      distance = d
      best = j
    } else if (d < second) {
      second = d
    }
  }
  return { best, distance, second }
}

/** A pair is believed when it differs in fewer than this many of its comparisons… */
const MAX_DIFFERENT = BITS * 0.25
/** …and when the runner-up is this much worse, so a repeated pattern is not paired at random. */
const CLEAR_OF_SECOND = 0.8

/**
 * Corners of `ref` paired with corners of `mov` by what they look like, on
 * one level of each pyramid. In the pixels of that level.
 */
export function matchCorners(ref: Level[], mov: Level[], level: number): Pairs {
  if (level + 1 >= ref.length || level + 1 >= mov.length) return new Float64Array(0)
  const refAt = findCorners(ref[level], 44)
  const movAt = findCorners(mov[level], 44)
  if (refAt.length < 8 || movAt.length < 8) return new Float64Array(0)
  const refIs = describe(refAt, ref[level + 1])
  const movIs = describe(movAt, mov[level + 1])
  const maxMove = Math.max(ref[level].width, ref[level].height) * 0.3

  const out: number[] = []
  for (let i = 0; i < refAt.length >> 1; i++) {
    const there = nearest(refIs, i, movIs, refAt, movAt, maxMove)
    if (there.best < 0 || there.distance > MAX_DIFFERENT || there.distance > there.second * CLEAR_OF_SECOND) continue
    // Each must be the other's first choice.
    const back = nearest(movIs, there.best, refIs, movAt, refAt, maxMove)
    if (back.best !== i) continue
    out.push(refAt[i * 2], refAt[i * 2 + 1], movAt[there.best * 2], movAt[there.best * 2 + 1])
  }
  return Float64Array.from(out)
}

/**
 * The camera's move as the matched corners have it, good to a pixel or two:
 * a place to start following points from. Null when too few corners agree.
 * In the pixels of level 0.
 */
export function roughMove(ref: Level[], mov: Level[]): { transform: Mat3; agreeing: number } | null {
  // The level about 800 pixels on its long edge: enough picture to describe a
  // corner by, small enough that every corner can be tried against every other.
  let level = 0
  while (level + 2 < ref.length && Math.max(ref[level].width, ref[level].height) > 1000) level++
  const pairs = matchCorners(ref, mov, level)
  const found = consensus(pairs, 'similarity', 2.5, 400)
  if (!found || found.count < 8) return null
  const k = 2 ** level
  const m = found.transform
  // The same move for a picture k times the size.
  return { transform: [m[0], m[1], m[2] * k, m[3], m[4], m[5] * k, m[6] / k, m[7] / k, m[8]], agreeing: found.count }
}
