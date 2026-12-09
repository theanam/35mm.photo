import { alignFrames, buildLevels, rankLevel, type Level } from './align'
import {
  IDENTITY3,
  applyMat3,
  consensus,
  fromSimilarity,
  type Consensus,
  type Mat3,
} from './homography'
import { roughMove } from './match'
import { trackCorners } from './track'

/**
 * Lining one frame up with another, properly.
 *
 * Three steps, each covering for what the one before cannot do:
 *
 *   1. A rough answer, good to a pixel or two: corners of the two frames
 *      paired by what they look like (`roughMove`), or failing that the whole
 *      picture fitted at once (`alignFrames`).
 *   2. A few hundred corners, each followed from the reference into the frame
 *      from that starting point, and kept only if it can be followed back.
 *   3. The move most of those corners agree on (`consensus`). With enough of
 *      them, spread over the frame, that is a homography — the camera tipped
 *      as well as slid. With fewer, or bunched, it is an affine move or a
 *      similarity: fewer numbers, for less evidence. The corners that do not
 *      agree are the things that moved, and they get no say.
 *
 * No model, in the machine-learning sense, is involved. Learned matchers earn
 * their size on frames taken apart in time and place; frames of one burst are
 * a few pixels apart and look alike, and for those this is both the more
 * exact method and the one whose failures can be told from its successes.
 */

export type RegistrationModel = 'homography' | 'affine' | 'similarity' | 'matched' | 'whole-frame' | 'none'

export interface Registration {
  /** Reference → frame, in continuous pixels of the size registered at. */
  transform: Mat3
  /** False when no trustworthy fit was found and the frame is used as shot. */
  ok: boolean
  model: RegistrationModel
  /** Corners followed there and back, and how many of them agree with the fit. */
  tracked: number
  inliers: number
}

/** Corners must agree with the fit to within this, in pixels at the registered size. */
const AGREE_WITHIN = 1

/** Below this many agreeing corners a similarity is all that is trusted. */
const HOMOGRAPHY_NEEDS = 20
const AFFINE_NEEDS = 15
const SIMILARITY_NEEDS = 10
/** The agreeing corners must be at least this share of all that were followed. */
const MIN_SHARE = 0.2
/** A rough answer is only used on its own when this many matched corners back it. */
const ROUGH_NEEDS = 20

/** How much of each axis the agreeing corners must span before perspective is believed. */
const SPREAD_NEEDED = 0.45
/** The least they may span for perspective to be considered at all. */
const BUNCHED_SPREAD = 0.3
/** And before a stretch or a lean is. */
const AFFINE_SPREAD = 0.2

function spread(found: Consensus, pairs: Float64Array, width: number, height: number): { x: number; y: number } {
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (let i = 0; i < found.inliers.length; i++) {
    if (!found.inliers[i]) continue
    const x = pairs[i * 4]
    const y = pairs[i * 4 + 1]
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  return { x: Math.max(0, x1 - x0) / width, y: Math.max(0, y1 - y0) / height }
}

/**
 * Whether a matrix describes something a hand does to a camera between two
 * frames: every corner near where it started, and the frame still a frame.
 */
export function plausible(m: Mat3, width: number, height: number): boolean {
  if (!m.every(Number.isFinite)) return false
  const limit = Math.max(width, height) * 0.3
  const corners: [number, number][] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ]
  const moved: [number, number][] = []
  for (const [x, y] of corners) {
    // A corner sent behind the camera is not a picture any more.
    if (m[6] * x + m[7] * y + m[8] <= 0.5) return false
    const [u, v] = applyMat3(m, x, y)
    if (Math.hypot(u - x, v - y) > limit) return false
    moved.push([u, v])
  }
  // Still convex and the same way round, with sides near their own length.
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = moved[i]
    const [bx, by] = moved[(i + 1) % 4]
    const [cx, cy] = moved[(i + 2) % 4]
    if ((bx - ax) * (cy - by) - (by - ay) * (cx - bx) <= 0) return false
    const side = Math.hypot(bx - ax, by - ay) / (i % 2 === 0 ? width : height)
    if (side < 0.75 || side > 1.33) return false
  }
  return true
}

/** The furthest two moves put any corner of the frame from each other, in pixels. */
function cornersApart(a: Mat3, b: Mat3, width: number, height: number): number {
  let worst = 0
  for (const [x, y] of [[0, 0], [width, 0], [width, height], [0, height]]) {
    const [ax, ay] = applyMat3(a, x, y)
    const [bx, by] = applyMat3(b, x, y)
    worst = Math.max(worst, Math.hypot(ax - bx, ay - by))
  }
  return worst
}

/** Mean robust disagreement of the two frames under a move. Lower is better. */
function disagreement(ref: Level, mov: Level, m: Mat3): number {
  const { width: w, height: h } = ref
  let sum = 0
  let count = 0
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = y * w + x
      if (!ref.valid[i]) continue
      const d = m[6] * (x + 0.5) + m[7] * (y + 0.5) + m[8]
      const mx = Math.floor((m[0] * (x + 0.5) + m[1] * (y + 0.5) + m[2]) / d)
      const my = Math.floor((m[3] * (x + 0.5) + m[4] * (y + 0.5) + m[5]) / d)
      if (mx < 0 || my < 0 || mx >= w || my >= h) continue
      const j = my * w + mx
      if (!mov.valid[j]) continue
      sum += Math.min(Math.abs(ref.rank[i] - mov.rank[j]), 0.2)
      count++
    }
  }
  return count > w * h * 0.05 ? sum / count : Infinity
}

/**
 * Find where `mov` sits relative to `ref`. Both are luma planes of the same
 * size; the answer is in their pixels and scales with `scaleMat3`.
 */
export function registerFrames(ref: Uint8Array, mov: Uint8Array, width: number, height: number): Registration {
  const refLevels = buildLevels(rankLevel(ref, width, height))
  const movLevels = buildLevels(rankLevel(mov, width, height))

  const whole = alignFrames(ref, mov, width, height)
  const wholeMove = fromSimilarity(whole.transform, width, height)
  // Where to start following points from: the matched corners' answer when
  // there is one, since it ignores whatever moved; the whole frame's if not.
  const rough = roughMove(refLevels, movLevels)
  const start = rough && plausible(rough.transform, width, height) ? rough.transform : wholeMove

  const pairs = trackCorners(refLevels, movLevels, start)
  const tracked = pairs.length >> 2

  const similar = consensus(pairs, 'similarity', AGREE_WITHIN, 300)
  const similarOk = similar && similar.count >= SIMILARITY_NEEDS && plausible(similar.transform, width, height) ? similar : null
  // An affine move sits between the two: a stretch and a lean, but nothing
  // that converges. Its six numbers carry on in straight lines past the last
  // corner, so it can be trusted on less of the frame than perspective can.
  const affine = consensus(pairs, 'affine', AGREE_WITHIN, 500)
  let affineOk: Consensus | null = null
  if (affine && affine.count >= AFFINE_NEEDS && plausible(affine.transform, width, height)) {
    const reach = spread(affine, pairs, width, height)
    const earned = !similarOk || affine.count >= similarOk.count * 1.15
    if (reach.x >= AFFINE_SPREAD && reach.y >= AFFINE_SPREAD && earned) affineOk = affine
  }

  const projective = consensus(pairs, 'homography', AGREE_WITHIN, 800)
  let projectiveOk: Consensus | null = null
  if (projective && projective.count >= HOMOGRAPHY_NEEDS && plausible(projective.transform, width, height)) {
    const reach = spread(projective, pairs, width, height)
    const simpler = affineOk ?? similarOk
    // Perspective is two small numbers read off the far corners, and it has
    // to earn them: more corners agreeing, or the same ones agreeing better.
    const earned =
      !simpler ||
      projective.count >= simpler.count * 1.05 ||
      (projective.count >= simpler.count && projective.rms < simpler.rms * 0.85)
    const wide = reach.x >= SPREAD_NEEDED && reach.y >= SPREAD_NEEDED
    // Corners bunched in part of the frame — a beach under an empty sky —
    // fix those two numbers less well. Then perspective is believed only if
    // many more corners agree on it, and only if what it does to the empty
    // part of the frame stays close to what the simpler move does there.
    const bunched =
      reach.x >= BUNCHED_SPREAD &&
      reach.y >= BUNCHED_SPREAD &&
      simpler !== null &&
      projective.count >= simpler.count * 1.3 &&
      cornersApart(projective.transform, simpler.transform, width, height) < Math.max(width, height) * 0.04
    if (earned && (wide || bunched)) projectiveOk = projective
  }

  // Corners that were followed there and back, and agree with one another to
  // a pixel, are their own evidence. They are not asked to make the whole
  // frames agree as well: when someone has walked across the picture, the
  // right answer leaves the frames disagreeing about them, and a wrong one
  // that lines the walker up would score better.
  const chosen = projectiveOk ?? affineOk ?? similarOk
  if (chosen && chosen.count >= tracked * MIN_SHARE) {
    return {
      transform: chosen.transform,
      ok: true,
      model: chosen === projectiveOk ? 'homography' : chosen === affineOk ? 'affine' : 'similarity',
      tracked,
      inliers: chosen.count,
    }
  }

  // No such evidence: fall back on a rough answer, which does have to show
  // that the frames agree better with it than they did as shot.
  const fallbacks: { model: RegistrationModel; transform: Mat3; inliers: number }[] = []
  if (rough && start === rough.transform && rough.agreeing >= ROUGH_NEEDS) {
    fallbacks.push({ model: 'matched', transform: start, inliers: rough.agreeing })
  }
  if (whole.ok) fallbacks.push({ model: 'whole-frame', transform: wholeMove, inliers: 0 })

  const check = Math.min(refLevels.length - 1, 1)
  const k = 1 / 2 ** check
  const shrink = (m: Mat3): Mat3 => [m[0], m[1], m[2] * k, m[3], m[4], m[5] * k, m[6] / k, m[7] / k, m[8]]
  const asShot = disagreement(refLevels[check], movLevels[check], IDENTITY3)
  for (const candidate of fallbacks) {
    const fitted = disagreement(refLevels[check], movLevels[check], shrink(candidate.transform))
    // A move that changes nothing needs no proof. One that does has to make
    // the frames agree clearly better: two unrelated frames disagree about as
    // much wherever one is put, and "no worse" would wave any move through.
    const still = cornersApart(candidate.transform, IDENTITY3, width, height) < 1
    if (still ? fitted <= asShot * 1.02 : fitted <= asShot * 0.97) {
      return { transform: candidate.transform, ok: true, model: candidate.model, tracked, inliers: candidate.inliers }
    }
  }
  return { transform: [...IDENTITY3], ok: false, model: 'none', tracked, inliers: 0 }
}
