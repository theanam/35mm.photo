import { describe, expect, it } from 'vitest'
import { buildLevels, rankLevel } from './align'
import {
  IDENTITY3,
  applyMat3,
  consensus,
  fitAffinePoints,
  fitHomography,
  fitSimilarityPoints,
  fromSimilarity,
  invert,
  multiply,
  residuals,
  scaleMat3,
  translation,
  type Mat3,
} from './homography'
import { matchCorners, roughMove } from './match'
import { plausible, registerFrames } from './register'
import { findCorners, trackCorners } from './track'
import { commonRect, sourceWindow, warpRgba } from './warp'

/* ───────────────────────── a scene to photograph ───────────────────────── */

/** A deterministic 0..1 random number from an integer. */
function hash(n: number): number {
  let v = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  v ^= v >>> 13
  v = Math.imul(v, 0xc2b2ae35)
  v ^= v >>> 16
  return (v >>> 0) / 0xffffffff
}

interface Block {
  x: number
  y: number
  w: number
  h: number
  tone: number
}

/** A few hundred overlapping blocks: corners everywhere, none like the next. */
const BLOCKS: Block[] = Array.from({ length: 420 }, (_, i) => ({
  x: -60 + hash(i * 5 + 1) * 760,
  y: -60 + hash(i * 5 + 2) * 560,
  w: 14 + hash(i * 5 + 3) * 70,
  h: 14 + hash(i * 5 + 4) * 70,
  tone: 0.12 + hash(i * 5 + 5) * 0.76,
}))

/** The scene at a point: the tone of the last block that covers it. */
function scene(x: number, y: number): number {
  let tone = 0.5
  for (const b of BLOCKS) {
    if (x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h) tone = b.tone
  }
  return tone
}

/** Something that is in the scene but not part of it: it goes where it likes. */
interface Walker {
  x: number
  y: number
  size: number
}

function walker(x: number, y: number, at: Walker): number | null {
  if (x < at.x || y < at.y || x >= at.x + at.size || y >= at.y + at.size) return null
  // Textured, so it has corners of its own to be followed by.
  const cell = (Math.floor((x - at.x) / 9) * 7 + Math.floor((y - at.y) / 9) * 13) % 5
  return 0.15 + cell * 0.18
}

/**
 * Luma of the scene as a camera moved by `m` records it. `m` takes a point of
 * the reference to the frame, so the frame's pixel shows the reference's point
 * m⁻¹(pixel). Four samples a pixel, since a real sensor does not point-sample.
 */
function shoot(
  width: number,
  height: number,
  m: Mat3,
  options: { tone?: (v: number) => number; walker?: Walker; noise?: number } = {},
): Uint8Array {
  const back = invert(m)!
  const out = new Uint8Array(width * height)
  const tone = options.tone ?? ((v: number) => v)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const moving = options.walker ? walker(x + ox, y + oy, options.walker) : null
        if (moving !== null) {
          sum += moving
          continue
        }
        const [rx, ry] = applyMat3(back, x + ox, y + oy)
        sum += scene(rx, ry)
      }
      const jitter = options.noise ? (hash(y * width + x + 77) - 0.5) * options.noise : 0
      out[y * width + x] = Math.round(255 * Math.min(1, Math.max(0, tone(sum / 4) + jitter)))
    }
  }
  return out
}

const W = 640
const H = 440

/** A hand between two frames: slid, turned a little, and tipped. */
const TIPPED: Mat3 = [1.012, -0.014, 7.4, 0.011, 1.009, -5.2, 0.000021, -0.000016, 1]

/** The furthest the two matrices put any point of a grid over the frame from each other. */
function worstDifference(a: Mat3, b: Mat3): number {
  let worst = 0
  for (let y = 0; y <= H; y += H / 4) {
    for (let x = 0; x <= W; x += W / 4) {
      const [ax, ay] = applyMat3(a, x, y)
      const [bx, by] = applyMat3(b, x, y)
      worst = Math.max(worst, Math.hypot(ax - bx, ay - by))
    }
  }
  return worst
}

/* ───────────────────────────── the matrices ───────────────────────────── */

describe('3×3 moves', () => {
  it('undoes itself through its inverse', () => {
    const [x, y] = applyMat3(TIPPED, 123, 45)
    const [bx, by] = applyMat3(invert(TIPPED)!, x, y)
    expect(bx).toBeCloseTo(123, 8)
    expect(by).toBeCloseTo(45, 8)
  })

  it('chains two steps into the one that does both', () => {
    const then: Mat3 = [0.99, 0.01, -2, -0.01, 0.99, 7, 0.00001, 0, 1]
    const both = applyMat3(multiply(then, TIPPED), 310, 40)
    const stepwise = applyMat3(then, ...applyMat3(TIPPED, 310, 40))
    expect(both[0]).toBeCloseTo(stepwise[0], 9)
    expect(both[1]).toBeCloseTo(stepwise[1], 9)
  })

  it('writes a similarity about the centre as a matrix', () => {
    const s = { a: 1.02, b: 0.03, tx: 12, ty: -7 }
    const [x, y] = applyMat3(fromSimilarity(s, 400, 300), 123, 45)
    expect(x).toBeCloseTo(s.a * (123 - 200) - s.b * (45 - 150) + 200 + s.tx, 9)
    expect(y).toBeCloseTo(s.b * (123 - 200) + s.a * (45 - 150) + 150 + s.ty, 9)
  })

  it('means the same move on a picture of another size', () => {
    // A point at three times the size goes where the small one went, times three.
    const [x, y] = applyMat3(TIPPED, 200, 90)
    const [bx, by] = applyMat3(scaleMat3(TIPPED, 3), 600, 270)
    expect(bx).toBeCloseTo(x * 3, 8)
    expect(by).toBeCloseTo(y * 3, 8)
  })
})

/** Points over the frame, each with where `m` sends it. */
function pairsUnder(m: Mat3, count: number, noise = 0): Float64Array {
  const out = new Float64Array(count * 4)
  for (let i = 0; i < count; i++) {
    const x = 20 + hash(i * 2 + 900) * (W - 40)
    const y = 20 + hash(i * 2 + 901) * (H - 40)
    const [u, v] = applyMat3(m, x, y)
    out.set([x, y, u + (hash(i + 5000) - 0.5) * noise, v + (hash(i + 6000) - 0.5) * noise], i * 4)
  }
  return out
}

describe('fitting a move to matched points', () => {
  it('recovers a homography exactly from clean points', () => {
    const fitted = fitHomography(pairsUnder(TIPPED, 30))!
    expect(worstDifference(fitted, TIPPED)).toBeLessThan(1e-6)
  })

  it('needs four points for a homography, three for an affine move and two for a similarity', () => {
    expect(fitHomography(pairsUnder(TIPPED, 3))).toBeNull()
    expect(fitAffinePoints(pairsUnder(TIPPED, 2))).toBeNull()
    expect(fitSimilarityPoints(pairsUnder(TIPPED, 1))).toBeNull()
  })

  it('recovers a similarity and an affine move exactly', () => {
    const similar = fromSimilarity({ a: 1.02 * Math.cos(0.01), b: 1.02 * Math.sin(0.01), tx: 6, ty: -3 }, W, H)
    expect(worstDifference(fitSimilarityPoints(pairsUnder(similar, 12))!, similar)).toBeLessThan(1e-8)
    const leaning: Mat3 = [1.01, 0.03, 4, -0.02, 0.98, -6, 0, 0, 1]
    expect(worstDifference(fitAffinePoints(pairsUnder(leaning, 12))!, leaning)).toBeLessThan(1e-8)
  })

  it('leaves out the pairs with no weight', () => {
    const pairs = pairsUnder(TIPPED, 20)
    pairs[2] += 80 // the first pair is wrong
    const weights = new Uint8Array(20).fill(1)
    weights[0] = 0
    expect(worstDifference(fitHomography(pairs, weights)!, TIPPED)).toBeLessThan(1e-6)
  })

  it('finds the move most pairs agree on when a third of them are wrong', () => {
    const pairs = pairsUnder(TIPPED, 90, 0.3)
    // Thirty of them belong to something that went its own way.
    for (let i = 0; i < 30; i++) {
      pairs[i * 12 + 2] += 14
      pairs[i * 12 + 3] -= 9
    }
    const found = consensus(pairs, 'homography', 1)!
    expect(found.count).toBe(60)
    expect(found.inliers[0]).toBe(0)
    expect(found.inliers[1]).toBe(1)
    expect(worstDifference(found.transform, TIPPED)).toBeLessThan(0.5)
    expect(found.rms).toBeLessThan(0.3)
  })

  it('gives the same answer every time', () => {
    const pairs = pairsUnder(TIPPED, 60, 0.4)
    expect(consensus(pairs, 'homography', 1)!.transform).toEqual(consensus(pairs, 'homography', 1)!.transform)
  })

  it('has nothing to say about too few pairs', () => {
    expect(consensus(pairsUnder(TIPPED, 3), 'homography', 1)).toBeNull()
  })

  it('measures how far each pair is from a move', () => {
    const pairs = pairsUnder(IDENTITY3, 4)
    pairs[2] += 3
    pairs[3] += 4
    const distance = residuals(IDENTITY3, pairs)
    expect(distance[0]).toBeCloseTo(5, 9)
    expect(distance[1]).toBeCloseTo(0, 9)
  })
})

/* ─────────────────────── corners, matched and followed ─────────────────────── */

describe('corners', () => {
  const levels = (luma: Uint8Array) => buildLevels(rankLevel(luma, W, H))

  it('finds them across the frame, and none in a flat one', () => {
    const corners = findCorners(levels(shoot(W, H, IDENTITY3))[0])
    expect(corners.length / 2).toBeGreaterThan(150)
    const xs = Array.from(corners).filter((_, i) => i % 2 === 0)
    expect(Math.min(...xs)).toBeLessThan(W * 0.2)
    expect(Math.max(...xs)).toBeGreaterThan(W * 0.8)
    expect(findCorners(levels(new Uint8Array(W * H).fill(128))[0]).length).toBe(0)
  })

  it('follows them into a moved frame to a fraction of a pixel', () => {
    const ref = levels(shoot(W, H, IDENTITY3))
    const mov = levels(shoot(W, H, TIPPED))
    // Started a few pixels out, as a rough answer would leave it.
    const pairs = trackCorners(ref, mov, multiply(translation(2.5, -2), TIPPED))
    expect(pairs.length / 4).toBeGreaterThan(80)
    const distance = Array.from(residuals(TIPPED, pairs)).sort((a, b) => a - b)
    expect(distance[distance.length >> 1]).toBeLessThan(0.3)
  })

  it('pairs them by what they look like across a move too large to follow', () => {
    const far = multiply(translation(46, -31), TIPPED)
    const ref = levels(shoot(W, H, IDENTITY3))
    const mov = levels(shoot(W, H, far))
    const pairs = matchCorners(ref, mov, 0)
    expect(pairs.length / 4).toBeGreaterThan(40)
    const right = Array.from(residuals(far, pairs)).filter((d) => d < 3).length
    expect(right / (pairs.length / 4)).toBeGreaterThan(0.8)
    expect(worstDifference(roughMove(ref, mov)!.transform, far)).toBeLessThan(6)
  })
})

/* ───────────────────────────── registration ───────────────────────────── */

describe('registerFrames', () => {
  const ref = shoot(W, H, IDENTITY3)

  it('finds nothing to do for the same frame twice', () => {
    const { transform, ok } = registerFrames(ref, ref, W, H)
    expect(ok).toBe(true)
    expect(worstDifference(transform, IDENTITY3)).toBeLessThan(0.05)
  })

  it('recovers a camera that was tipped as well as slid, to a tenth of a pixel or so', () => {
    const found = registerFrames(ref, shoot(W, H, TIPPED), W, H)
    expect(found.ok).toBe(true)
    expect(found.model).toBe('homography')
    expect(worstDifference(found.transform, TIPPED)).toBeLessThan(0.3)
  })

  it('does what a similarity alone cannot', () => {
    // The best shift, turn and scale for this move still leaves the corners out.
    const similar = fitSimilarityPoints(pairsUnder(TIPPED, 200))!
    expect(worstDifference(similar, TIPPED)).toBeGreaterThan(2)
  })

  it('recovers a move of a twentieth of the frame', () => {
    const far = multiply(translation(34, -22), TIPPED)
    const found = registerFrames(ref, shoot(W, H, far), W, H)
    expect(found.ok).toBe(true)
    expect(worstDifference(found.transform, far)).toBeLessThan(0.4)
  })

  it('lines up the scene, not the thing that walked across it', () => {
    const before = shoot(W, H, IDENTITY3, { walker: { x: 150, y: 120, size: 170 } })
    const after = shoot(W, H, TIPPED, { walker: { x: 215, y: 150, size: 170 } })
    const found = registerFrames(before, after, W, H)
    expect(found.ok).toBe(true)
    expect(worstDifference(found.transform, TIPPED)).toBeLessThan(0.5)
    expect(found.inliers).toBeLessThan(found.tracked + 1)
  })

  it('lines up frames two stops apart, with sensor noise in both', () => {
    const dark = shoot(W, H, IDENTITY3, { tone: (v) => v * 0.4, noise: 0.02 })
    const bright = shoot(W, H, TIPPED, { tone: (v) => Math.pow(v, 0.6) * 1.3, noise: 0.02 })
    const found = registerFrames(dark, bright, W, H)
    expect(found.ok).toBe(true)
    expect(worstDifference(found.transform, TIPPED)).toBeLessThan(0.8)
  })

  it('gives up on a frame of something else, and says so', () => {
    const noise = new Uint8Array(W * H)
    for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(hash(i + 31337) * 256)
    const found = registerFrames(ref, noise, W, H)
    expect(found.ok).toBe(false)
    expect(found.transform).toEqual(IDENTITY3)
  })

  it('gives up on a frame with nothing in it', () => {
    const flat = new Uint8Array(W * H).fill(120)
    expect(registerFrames(flat, flat, W, H).transform.every(Number.isFinite)).toBe(true)
  })
})

describe('what a hand can do to a camera', () => {
  it('accepts a small move', () => {
    expect(plausible(TIPPED, W, H)).toBe(true)
    expect(plausible(IDENTITY3, W, H)).toBe(true)
  })

  it('refuses a frame thrown across the picture, turned over, or folded', () => {
    expect(plausible(translation(W * 0.4, 0), W, H)).toBe(false)
    expect(plausible([-1, 0, W, 0, 1, 0, 0, 0, 1], W, H)).toBe(false)
    expect(plausible([1, 0, 0, 0, 1, 0, 0.004, 0, 1], W, H)).toBe(false)
    expect(plausible([1, 0, 0, 0, 1, 0, Number.NaN, 0, 1], W, H)).toBe(false)
  })
})

/* ───────────────────────────── resampling ───────────────────────────── */

describe('drawing a frame in place', () => {
  /** A 6×4 frame whose red is its column and green its row, times ten. */
  const frame = new Uint8ClampedArray(6 * 4 * 4)
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 6; x++) frame.set([x * 10, y * 10, 7, 255], (y * 6 + x) * 4)
  }

  it('copies a frame that did not move', () => {
    const out = new Uint8ClampedArray(frame.length)
    warpRgba(out, 6, 4, frame, 6, 4, IDENTITY3)
    expect(Array.from(out)).toEqual(Array.from(frame))
  })

  it('reads a whole-pixel shift exactly', () => {
    const out = new Uint8ClampedArray(3 * 2 * 4)
    warpRgba(out, 3, 2, frame, 6, 4, translation(2, 1))
    expect(Array.from(out.subarray(0, 4))).toEqual([20, 10, 7, 255])
    expect(Array.from(out.subarray(20, 24))).toEqual([40, 20, 7, 255])
  })

  it('takes neighbours in proportion for a part-pixel shift', () => {
    const out = new Uint8ClampedArray(4)
    warpRgba(out, 1, 1, frame, 6, 4, translation(1.5, 0.3))
    expect(out[0]).toBe(15)
    expect(out[1]).toBe(3)
    expect(out[3]).toBe(255)
  })

  it('holds the edge for samples that fall outside', () => {
    const out = new Uint8ClampedArray(4)
    warpRgba(out, 1, 1, frame, 6, 4, translation(-9, 50))
    expect(Array.from(out)).toEqual([0, 30, 7, 255])
  })

  it('follows a homography to where it says each pixel comes from', () => {
    // A wide ramp, so the value read back is the position sampled.
    const width = 200
    const ramp = new Uint8ClampedArray(width * 100 * 4)
    for (let y = 0; y < 100; y++) for (let x = 0; x < width; x++) ramp.set([x, y, 0, 255], (y * width + x) * 4)
    const m: Mat3 = [1.01, 0.02, 3, -0.015, 0.99, 2, 0.0004, -0.0002, 1]
    const out = new Uint8ClampedArray(120 * 60 * 4)
    warpRgba(out, 120, 60, ramp, width, 100, m)
    for (const [x, y] of [[0, 0], [119, 0], [60, 30], [119, 59], [10, 50]]) {
      const [u, v] = applyMat3(m, x + 0.5, y + 0.5)
      expect(Math.abs(out[(y * 120 + x) * 4] - (u - 0.5))).toBeLessThan(0.6)
      expect(Math.abs(out[(y * 120 + x) * 4 + 1] - (v - 0.5))).toBeLessThan(0.6)
    }
  })
})

describe('the part of a frame a strip is read from', () => {
  it('is the strip itself, with room to sample, for a frame that did not move', () => {
    expect(sourceWindow(IDENTITY3, { x: 100, y: 50, width: 200, height: 20 }, 1000, 800)).toEqual({
      x: 98,
      y: 48,
      width: 204,
      height: 24,
    })
  })

  it('covers every pixel the strip reads under a homography', () => {
    const window = { x: 40, y: 200, width: 500, height: 16 }
    const from = sourceWindow(TIPPED, window, W, H)
    for (let x = window.x; x <= window.x + window.width; x += 25) {
      for (const y of [window.y, window.y + window.height]) {
        const [u, v] = applyMat3(TIPPED, x, y)
        expect(u).toBeGreaterThanOrEqual(from.x)
        expect(u).toBeLessThanOrEqual(from.x + from.width)
        expect(v).toBeGreaterThanOrEqual(from.y)
        expect(v).toBeLessThanOrEqual(from.y + from.height)
      }
    }
  })

  it('stays inside the frame', () => {
    const from = sourceWindow(translation(-30, 500), { x: 0, y: 0, width: 100, height: 100 }, 400, 300)
    expect(from.x).toBeGreaterThanOrEqual(0)
    expect(from.y + from.height).toBeLessThanOrEqual(300)
    expect(from.width).toBeGreaterThan(0)
    expect(from.height).toBeGreaterThan(0)
  })
})

describe('what every frame covers', () => {
  it('is the whole frame when nothing moved', () => {
    expect(commonRect([IDENTITY3, IDENTITY3], 400, 300)).toEqual({ x: 0, y: 0, width: 400, height: 300 })
  })

  it('loses what a shifted frame does not cover', () => {
    // The frame sees the reference's content 10 px right and 4 px up of where
    // the reference has it, so drawn in place it sits 10 px left and 4 px down.
    const rect = commonRect([IDENTITY3, translation(10, -4)], 400, 300)
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(5)
    expect(rect.x + rect.width).toBe(389)
    expect(rect.y + rect.height).toBe(300)
  })

  it('holds only pixels every tipped frame can supply', () => {
    const other: Mat3 = [0.99, 0.012, -6, -0.009, 1.006, 4, -0.00002, 0.00001, 1]
    const rect = commonRect([IDENTITY3, TIPPED, other], W, H)
    expect(rect.width).toBeGreaterThan(W * 0.9)
    expect(rect.height).toBeGreaterThan(H * 0.9)
    for (const m of [TIPPED, other]) {
      for (const [x, y] of [
        [rect.x, rect.y],
        [rect.x + rect.width, rect.y],
        [rect.x, rect.y + rect.height],
        [rect.x + rect.width, rect.y + rect.height],
      ]) {
        const [u, v] = applyMat3(m, x, y)
        expect(u).toBeGreaterThanOrEqual(0)
        expect(u).toBeLessThanOrEqual(W)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(H)
      }
    }
  })
})
