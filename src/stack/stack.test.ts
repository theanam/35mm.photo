import { describe, expect, it } from 'vitest'
import { IDENTITY, alignFrames, commonRect, composeSimilarity, drawMatrix, type Similarity } from './align'
import {
  blendBase,
  boxBlur,
  combineStrip,
  exposureWeights,
  focusEnergy,
  fuseStrip,
  normaliseWeights,
  selectSharpest,
  type HalfFrame,
} from './fuse'
import { collapse, downsample, laplacianPyramid, pyramidDepth, upsample } from './pyramid'
import { stackLimit, stackName } from './modes'

/** A deterministic scene with structure at several scales, 0–1. */
function scene(x: number, y: number): number {
  return (
    0.5 +
    0.2 * Math.sin(x * 0.045 + 1) * Math.cos(y * 0.06) +
    0.15 * Math.sin((x + y) * 0.11) +
    0.1 * Math.cos(x * 0.21 - y * 0.17) +
    (Math.hypot(x - 140, y - 90) < 30 ? 0.12 : 0)
  )
}

/** Luma of the scene as a frame displaced by `s` would record it, through a tone curve. */
function shoot(width: number, height: number, s: Similarity, tone: (v: number) => number): Uint8Array {
  const out = new Uint8Array(width * height)
  const cx = width / 2
  const cy = height / 2
  const det = s.a * s.a + s.b * s.b
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // The frame's pixel m shows the reference's point r, where m = S(r − c) + c + t.
      const mx = x + 0.5 - cx - s.tx
      const my = y + 0.5 - cy - s.ty
      const rx = (s.a * mx + s.b * my) / det + cx
      const ry = (-s.b * mx + s.a * my) / det + cy
      out[y * width + x] = Math.round(255 * Math.min(1, Math.max(0, tone(scene(rx, ry)))))
    }
  }
  return out
}

describe('alignFrames', () => {
  const W = 320
  const H = 220
  const same = (v: number) => v

  it('finds nothing to do for the same frame twice', () => {
    const ref = shoot(W, H, IDENTITY, same)
    const { transform, ok } = alignFrames(ref, ref, W, H)
    expect(ok).toBe(true)
    expect(Math.abs(transform.tx)).toBeLessThan(0.05)
    expect(Math.abs(transform.ty)).toBeLessThan(0.05)
    expect(transform.a).toBeCloseTo(1, 3)
  })

  it('recovers a shift, a turn and a change of scale', () => {
    const truth: Similarity = { a: 1.015 * Math.cos(0.012), b: 1.015 * Math.sin(0.012), tx: 9.3, ty: -5.6 }
    const { transform, ok } = alignFrames(shoot(W, H, IDENTITY, same), shoot(W, H, truth, same), W, H)
    expect(ok).toBe(true)
    expect(transform.tx).toBeCloseTo(truth.tx, 0)
    expect(transform.ty).toBeCloseTo(truth.ty, 0)
    expect(Math.abs(transform.tx - truth.tx)).toBeLessThan(0.25)
    expect(Math.abs(transform.ty - truth.ty)).toBeLessThan(0.25)
    expect(Math.abs(transform.a - truth.a)).toBeLessThan(0.002)
    expect(Math.abs(transform.b - truth.b)).toBeLessThan(0.002)
  })

  it('aligns across two stops of exposure, clipping included', () => {
    const truth: Similarity = { a: 1, b: 0, tx: -6.5, ty: 4.25 }
    const dark = shoot(W, H, IDENTITY, (v) => v * 0.35)
    const bright = shoot(W, H, truth, (v) => Math.pow(v, 0.6) * 1.5)
    const { transform, ok } = alignFrames(dark, bright, W, H)
    expect(ok).toBe(true)
    expect(Math.abs(transform.tx - truth.tx)).toBeLessThan(0.4)
    expect(Math.abs(transform.ty - truth.ty)).toBeLessThan(0.4)
  })

  it('gives up on a frame of something else', () => {
    const ref = shoot(W, H, IDENTITY, same)
    const noise = new Uint8Array(W * H)
    let seed = 7
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      noise[i] = seed % 256
    }
    const { transform } = alignFrames(ref, noise, W, H)
    // Whatever it decided, it must not be a wild transform.
    expect(Math.hypot(transform.a, transform.b)).toBeGreaterThan(0.8)
    expect(Math.hypot(transform.a, transform.b)).toBeLessThan(1.25)
  })
})

describe('drawMatrix and commonRect', () => {
  it('inverts the similarity', () => {
    const s: Similarity = { a: 1.02, b: 0.03, tx: 12, ty: -7 }
    const [a, b, c, d, e, f] = drawMatrix(s, 400, 300)
    // A reference point, sent to the frame and drawn back.
    const r = { x: 123, y: 45 }
    const m = {
      x: s.a * (r.x - 200) - s.b * (r.y - 150) + 200 + s.tx,
      y: s.b * (r.x - 200) + s.a * (r.y - 150) + 150 + s.ty,
    }
    expect(a * m.x + c * m.y + e).toBeCloseTo(r.x, 6)
    expect(b * m.x + d * m.y + f).toBeCloseTo(r.y, 6)
  })

  it('chains two steps into the one that does both', () => {
    const first: Similarity = { a: 1.01, b: 0.02, tx: 5, ty: -3 }
    const then: Similarity = { a: 0.99, b: -0.01, tx: -2, ty: 7 }
    const apply = (s: Similarity, p: { x: number; y: number }) => ({
      x: s.a * (p.x - 200) - s.b * (p.y - 150) + 200 + s.tx,
      y: s.b * (p.x - 200) + s.a * (p.y - 150) + 150 + s.ty,
    })
    const p = { x: 310, y: 40 }
    const both = apply(composeSimilarity(first, then), p)
    const stepwise = apply(then, apply(first, p))
    expect(both.x).toBeCloseTo(stepwise.x, 9)
    expect(both.y).toBeCloseTo(stepwise.y, 9)
  })

  it('keeps the whole frame when nothing moved', () => {
    expect(commonRect([IDENTITY, IDENTITY], 400, 300)).toEqual({ x: 0, y: 0, width: 400, height: 300 })
  })

  it('trims what a shifted frame does not cover', () => {
    // The frame sees the reference's content 10 px right and 4 px up of where
    // the reference has it, so drawn in place it sits 10 px left and 4 px down.
    const rect = commonRect([IDENTITY, { a: 1, b: 0, tx: 10, ty: -4 }], 400, 300)
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(5)
    expect(rect.x + rect.width).toBe(389)
    expect(rect.y + rect.height).toBe(300)
  })
})

describe('pyramid', () => {
  it('rebuilds a plane from its Laplacian pyramid', () => {
    const w = 37
    const h = 23
    const data = new Float32Array(w * h)
    for (let i = 0; i < data.length; i++) data[i] = scene(i % w, Math.floor(i / w)) * 255
    const rebuilt = collapse(laplacianPyramid({ data, width: w, height: h }, pyramidDepth(w, h)))
    for (let i = 0; i < data.length; i++) expect(rebuilt.data[i]).toBeCloseTo(data[i], 3)
  })

  it('keeps a flat plane flat through a round trip', () => {
    const plane = { data: new Float32Array(15 * 9).fill(0.4), width: 15, height: 9 }
    const small = downsample(plane)
    expect(small.width).toBe(8)
    expect(small.height).toBe(5)
    for (const v of upsample(small, 15, 9).data) expect(v).toBeCloseTo(0.4, 6)
  })
})

function rgbaOf(width: number, height: number, value: (x: number, y: number) => [number, number, number]) {
  const out = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = value(x, y)
      out.set([r, g, b, 255], (y * width + x) * 4)
    }
  }
  return out
}

/** A 2×2 box reduction, standing in for the canvas the worker uses. */
function halfOf(rgba: Uint8ClampedArray, width: number, height: number) {
  const hw = width / 2
  const hh = height / 2
  const out = new Uint8ClampedArray(hw * hh * 4)
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < hw; x++) {
      for (let c = 0; c < 4; c++) {
        const at = (yy: number, xx: number) => rgba[((y * 2 + yy) * width + x * 2 + xx) * 4 + c]
        out[(y * hw + x) * 4 + c] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4
      }
    }
  }
  return out
}

describe('fusion', () => {
  const W = 64
  const H = 48
  const geometry = { width: W, height: H, halfWidth: W / 2, halfHeight: H / 2 }

  const fuse = (fulls: Uint8ClampedArray[], weigh: (rgba: Uint8ClampedArray) => Float32Array, pick?: boolean) => {
    const frames: HalfFrame[] = fulls.map((full) => {
      const rgba = halfOf(full, W, H)
      return { rgba, weight: weigh(rgba) }
    })
    if (pick) selectSharpest(frames.map((f) => f.weight))
    else normaliseWeights(frames.map((f) => f.weight))
    const base = blendBase(frames, W / 2, H / 2)
    const out = new Uint8ClampedArray(W * H * 4)
    // In two strips, as the worker does it, to check the seam is not one.
    fuseStrip(out, fulls.map((f) => f.subarray(0, W * 20 * 4)), frames, base, geometry, 0, 20)
    fuseStrip(out.subarray(W * 20 * 4), fulls.map((f) => f.subarray(W * 20 * 4)), frames, base, geometry, 20, H - 20)
    return out
  }

  it('returns a frame fused with itself, to the pixel', () => {
    const frame = rgbaOf(W, H, (x, y) => [scene(x * 4, y * 4) * 255, (x * 4) % 256, (y * 5) % 256])
    const out = fuse([frame, frame, frame], (rgba) => exposureWeights(rgba, W / 2, H / 2))
    let worst = 0
    for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i] - frame[i]))
    expect(worst).toBeLessThanOrEqual(1)
  })

  it('takes shadows from the bright frame and highlights from the dark one', () => {
    // Left half of the scene is deep shadow, right half is bright.
    const lit = (x: number) => (x < W / 2 ? 0.04 : 0.6)
    const exposed = (gain: number) =>
      rgbaOf(W, H, (x, y) => {
        const v = Math.min(255, lit(x) * gain * 255 * (0.9 + 0.1 * Math.sin(y)))
        return [v, v, v]
      })
    const dark = exposed(0.8)
    const bright = exposed(6)
    const out = fuse([dark, bright], (rgba) => exposureWeights(rgba, W / 2, H / 2))

    const at = (buffer: Uint8ClampedArray, x: number, y: number) => buffer[(y * W + x) * 4]
    // In the shadows the result is far nearer the bright frame than the dark.
    expect(at(out, 8, 24)).toBeGreaterThan((at(dark, 8, 24) + at(bright, 8, 24)) / 2)
    // In the highlights, where the bright frame clipped, it is nearer the dark one.
    expect(at(bright, 56, 24)).toBe(255)
    expect(at(out, 56, 24)).toBeLessThan((at(dark, 56, 24) + at(bright, 56, 24)) / 2)
  })

  it('takes each side of a focus bracket from the frame that has it sharp', () => {
    const texture = (x: number, y: number) => ((x + y) % 2 ? 200 : 60)
    const near = rgbaOf(W, H, (x, y) => {
      const v = x < W / 2 ? texture(x >> 1, y >> 1) : 130
      return [v, v, v]
    })
    const far = rgbaOf(W, H, (x, y) => {
      const v = x >= W / 2 ? texture(x >> 1, y >> 1) : 130
      return [v, v, v]
    })
    const out = fuse([near, far], (rgba) => focusEnergy(rgba, W / 2, H / 2), true)

    // Away from the join, both halves carry their texture at nearly full swing.
    const swing = (x0: number) => {
      let lo = 255
      let hi = 0
      for (let x = x0; x < x0 + 8; x++) {
        for (let y = 16; y < 32; y++) {
          const v = out[(y * W + x) * 4]
          lo = Math.min(lo, v)
          hi = Math.max(hi, v)
        }
      }
      return hi - lo
    }
    expect(swing(6)).toBeGreaterThan(120)
    expect(swing(50)).toBeGreaterThan(120)
  })

  it('blurs with a box of the size asked for', () => {
    const src = new Float32Array(9 * 9)
    src[4 * 9 + 4] = 81
    const out = boxBlur(src, 9, 9, 1)
    expect(out[4 * 9 + 4]).toBeCloseTo(9, 5)
    expect(out[3 * 9 + 3]).toBeCloseTo(9, 5)
    expect(out[2 * 9 + 2]).toBeCloseTo(0, 5)
  })
})

describe('combineStrip', () => {
  const px = (...values: number[]) => values.map((v) => new Uint8ClampedArray([v, v, v, 255]))

  it('averages', () => {
    const out = new Uint8ClampedArray(4)
    combineStrip('mean', out, px(10, 20, 60))
    expect([...out]).toEqual([30, 30, 30, 255])
  })

  it('keeps the brightest', () => {
    const out = new Uint8ClampedArray(4)
    combineStrip('lighten', out, px(10, 200, 60))
    expect(out[0]).toBe(200)
  })

  it('takes the median, so one frame with a passer-by is outvoted', () => {
    const out = new Uint8ClampedArray(4)
    combineStrip('median', out, px(100, 102, 12, 101, 99))
    expect(out[0]).toBe(100)
    combineStrip('median', out, px(100, 104, 12, 250))
    expect(out[0]).toBe(102)
  })
})

describe('modes', () => {
  it('names the result after the first frame', () => {
    expect(stackName('IMG_0412.CR3', 'exposure')).toBe('IMG_0412-hdr.png')
    expect(stackName('scan', 'median')).toBe('scan-median.png')
  })

  it('numbers a result whose name is already in the filmstrip', () => {
    const strip = ['IMG_0412.CR3', 'IMG_0412.JPG', 'IMG_0412-hdr.png']
    expect(stackName('IMG_0412.JPG', 'exposure', strip)).toBe('IMG_0412-hdr-2.png')
    expect(stackName('IMG_0412.JPG', 'exposure', [...strip, 'IMG_0412-hdr-2.png'])).toBe('IMG_0412-hdr-3.png')
    // Another mode's result, or another photo's, is not in the way.
    expect(stackName('IMG_0412.JPG', 'focus', strip)).toBe('IMG_0412-focus.png')
    expect(stackName('IMG_0413.JPG', 'exposure', strip)).toBe('IMG_0413-hdr.png')
  })

  it('compares names without case, as a file system would', () => {
    expect(stackName('P1080490.RW2', 'mean', ['p1080490-AVERAGE.PNG'])).toBe('P1080490-average-2.png')
  })

  it('refuses a stack that would not fit', () => {
    expect(stackLimit(1, 6000, 4000)).toMatch(/at least two/)
    expect(stackLimit(5, 6000, 4000)).toBeNull()
    expect(stackLimit(20, 6000, 4000)).toMatch(/up to 13/)
  })
})
