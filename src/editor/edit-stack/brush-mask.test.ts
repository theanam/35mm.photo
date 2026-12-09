import { beforeEach, describe, expect, it } from 'vitest'
import {
  MASK_BRUSH_DEFAULTS,
  brushMapFor,
  brushMapSize,
  brushMapsFor,
  forgetBrushMaps,
  isBrush,
  maskBrushToSlider,
  paintStroke,
  rasterizeBrush,
  sanitizeBrushStrokes,
  sliderToMaskBrush,
  stepMaskBrush,
  strokeFrom,
} from './brush-mask'
import { createMask, maskKindHint } from './masks'
import type { BrushMask, BrushStroke } from './types'
import { packMasks } from '../gpu/mask-uniforms'
import { GLSL_MASK } from '../shaders/mask.glsl'

const stroke = (points: number[], over: Partial<BrushStroke> = {}): BrushStroke => ({
  points,
  size: 0.1,
  feather: 0,
  flow: 100,
  ...over,
})

const brushMask = (strokes: BrushStroke[], id = 'b1'): BrushMask => ({
  ...(createMask('brush', 1.5) as BrushMask),
  id,
  strokes,
})

/** Coverage at a uv, 0..255. */
const at = (map: { data: Uint8ClampedArray; width: number; height: number }, u: number, v: number) =>
  map.data[Math.min(map.height - 1, Math.floor(v * map.height)) * map.width + Math.min(map.width - 1, Math.floor(u * map.width))]

beforeEach(() => forgetBrushMaps())

describe('a new brush mask', () => {
  it('starts with nothing painted', () => {
    const mask = createMask('brush', 1.5)
    expect(mask.kind).toBe('brush')
    expect(isBrush(mask) && mask.strokes).toEqual([])
    expect(mask.name).toBe('Brush')
    expect(maskKindHint('brush')).toContain('paint')
  })

  it('is numbered after the ones already there', () => {
    expect(createMask('brush', 1, [createMask('brush', 1)]).name).toBe('Brush 2')
  })
})

describe('the brush size slider', () => {
  it('goes there and back', () => {
    for (const v of [0, 25, 50, 100]) expect(maskBrushToSlider(sliderToMaskBrush(v))).toBeCloseTo(v, 6)
  })

  it('steps with the bracket keys and stops at the ends', () => {
    const size = MASK_BRUSH_DEFAULTS.size
    expect(stepMaskBrush(size, 1)).toBeGreaterThan(size)
    expect(stepMaskBrush(size, -1)).toBeLessThan(size)
    expect(stepMaskBrush(sliderToMaskBrush(100), 1)).toBeCloseTo(sliderToMaskBrush(100), 9)
    expect(stepMaskBrush(sliderToMaskBrush(0), -1)).toBeCloseTo(sliderToMaskBrush(0), 9)
  })
})

describe('a stroke from the brush in the hand', () => {
  it('takes the brush settings and rounds its points', () => {
    const s = strokeFrom({ size: 0.05, feather: 40, flow: 70, erase: false }, [0.123456789, 0.5])
    expect(s).toEqual({ points: [0.1235, 0.5], size: 0.05, feather: 40, flow: 70 })
  })

  it('erases when the brush does, or when told to for this stroke', () => {
    expect(strokeFrom({ ...MASK_BRUSH_DEFAULTS, erase: true }, [0.5, 0.5]).erase).toBe(true)
    expect(strokeFrom(MASK_BRUSH_DEFAULTS, [0.5, 0.5], true).erase).toBe(true)
    expect(strokeFrom({ ...MASK_BRUSH_DEFAULTS, erase: true }, [0.5, 0.5], false).erase).toBeUndefined()
  })
})

describe('painting', () => {
  it('covers under the brush and nothing away from it', () => {
    const map = rasterizeBrush([stroke([0.5, 0.5])], 1)
    expect(at(map, 0.5, 0.5)).toBe(255)
    expect(at(map, 0.5, 0.57)).toBe(255)
    expect(at(map, 0.5, 0.65)).toBe(0)
    expect(at(map, 0.1, 0.1)).toBe(0)
  })

  it('keeps a round brush round on a picture that is not square', () => {
    // Radius is a share of the shorter edge, so on a 2:1 picture it reaches
    // half as far across in uv as it does down.
    const map = rasterizeBrush([stroke([0.5, 0.5], { size: 0.2 })], 2)
    expect(brushMapSize(2)).toEqual({ width: 1024, height: 512 })
    expect(at(map, 0.5, 0.5 + 0.18)).toBe(255)
    expect(at(map, 0.5 + 0.09, 0.5)).toBe(255)
    expect(at(map, 0.5 + 0.12, 0.5)).toBe(0)
  })

  it('covers the whole of a dragged stroke without gaps', () => {
    const map = rasterizeBrush([stroke([0.2, 0.5, 0.8, 0.5], { size: 0.03 })], 1)
    for (let u = 0.2; u <= 0.8; u += 0.05) expect(at(map, u, 0.5)).toBe(255)
    expect(at(map, 0.5, 0.56)).toBe(0)
  })

  it('fades across the feathered part of the radius', () => {
    const map = rasterizeBrush([stroke([0.5, 0.5], { feather: 100 })], 1)
    const centre = at(map, 0.5, 0.5)
    const mid = at(map, 0.55, 0.5)
    const edge = at(map, 0.595, 0.5)
    expect(centre).toBeGreaterThan(250)
    expect(mid).toBeGreaterThan(90)
    expect(mid).toBeLessThan(165)
    expect(edge).toBeLessThan(12)
  })

  it('does not double up where one stroke crosses itself', () => {
    const map = rasterizeBrush([stroke([0.3, 0.5, 0.7, 0.5, 0.3, 0.5], { flow: 50 })], 1)
    expect(at(map, 0.5, 0.5)).toBe(128)
  })

  it('builds up over separate passes at low flow', () => {
    const pass = stroke([0.5, 0.5], { flow: 50 })
    expect(at(rasterizeBrush([pass], 1), 0.5, 0.5)).toBe(128)
    expect(at(rasterizeBrush([pass, pass], 1), 0.5, 0.5)).toBeGreaterThan(185)
    expect(at(rasterizeBrush([pass, pass, pass, pass, pass, pass, pass, pass], 1), 0.5, 0.5)).toBeGreaterThan(250)
  })

  it('takes away where an erasing stroke goes, and only there', () => {
    const map = rasterizeBrush(
      [stroke([0.3, 0.5, 0.7, 0.5]), stroke([0.5, 0.5], { size: 0.03, erase: true })],
      1,
    )
    expect(at(map, 0.5, 0.5)).toBe(0)
    expect(at(map, 0.35, 0.5)).toBe(255)
  })

  it('goes in the order painted: paint over an erasure covers it again', () => {
    const map = rasterizeBrush(
      [stroke([0.5, 0.5]), stroke([0.5, 0.5], { erase: true }), stroke([0.5, 0.5], { size: 0.02 })],
      1,
    )
    expect(at(map, 0.5, 0.5)).toBe(255)
    expect(at(map, 0.5, 0.56)).toBe(0)
  })

  it('ignores a stroke that is off the picture', () => {
    const data = new Uint8ClampedArray(64 * 64)
    paintStroke(data, 64, 64, stroke([3, 3]))
    paintStroke(data, 64, 64, stroke([]))
    expect(data.some((v) => v > 0)).toBe(false)
  })
})

describe('strokes from outside', () => {
  it('keeps what is sound and fills in what is missing', () => {
    const out = sanitizeBrushStrokes([{ points: [0.2, 0.3], size: 0.05 }, { points: [0.1, 0.1], size: 0.05, feather: 500, flow: 0, erase: true }])
    expect(out).toEqual([
      { points: [0.2, 0.3], size: 0.05, feather: 50, flow: 100 },
      { points: [0.1, 0.1], size: 0.05, feather: 100, flow: 1, erase: true },
    ])
  })

  it('drops what could not be painted', () => {
    expect(sanitizeBrushStrokes(undefined)).toEqual([])
    expect(sanitizeBrushStrokes('nope')).toEqual([])
    expect(
      sanitizeBrushStrokes([
        null,
        { points: [], size: 0.1 },
        { points: [0.5], size: 0.1 },
        { points: [0.5, Number.NaN], size: 0.1 },
        { points: [0.5, 0.5], size: 0 },
        { points: [0.5, 0.5] },
      ]),
    ).toEqual([])
  })
})

describe('the kept maps', () => {
  it('has no map for a mask with nothing painted', () => {
    expect(brushMapFor(brushMask([]), 1.5)).toBeNull()
    expect(brushMapsFor([brushMask([]), createMask('radial', 1.5)], 1.5)).toEqual([null])
  })

  it('hands back the same map for the same strokes', () => {
    const strokes = [stroke([0.5, 0.5])]
    const first = brushMapFor(brushMask(strokes), 1.5)
    expect(brushMapFor(brushMask(strokes), 1.5)).toBe(first)
    // A mask rebuilt around the same strokes — an adjustment moved — is the same paint.
    expect(brushMapFor(brushMask([...strokes]), 1.5)).toBe(first)
  })

  it('draws the same thing a stroke at a time as all at once', () => {
    const a = stroke([0.2, 0.2, 0.6, 0.3], { feather: 60 })
    const b = stroke([0.5, 0.5, 0.5, 0.8], { flow: 40 })
    const growing = stroke([0.3, 0.25], { erase: true, size: 0.04 })
    const grown = stroke([0.3, 0.25, 0.45, 0.3, 0.6, 0.28], { erase: true, size: 0.04 })

    brushMapFor(brushMask([a]), 1.5)
    brushMapFor(brushMask([a, b]), 1.5)
    brushMapFor(brushMask([a, b, growing]), 1.5)
    const live = brushMapFor(brushMask([a, b, grown]), 1.5)!
    const whole = rasterizeBrush([a, b, grown], 1.5)
    expect(Array.from(live.data)).toEqual(Array.from(whole.data))
  })

  it('starts again when an earlier stroke is gone, as after an undo', () => {
    const a = stroke([0.2, 0.2])
    const b = stroke([0.7, 0.7])
    brushMapFor(brushMask([a, b]), 1.5)
    const after = brushMapFor(brushMask([b]), 1.5)!
    expect(at(after, 0.2, 0.2)).toBe(0)
    expect(at(after, 0.7, 0.7)).toBe(255)
  })

  it('keeps each mask its own', () => {
    const one = brushMapFor(brushMask([stroke([0.2, 0.2])], 'one'), 1)!
    const two = brushMapFor(brushMask([stroke([0.8, 0.8])], 'two'), 1)!
    expect(at(one, 0.2, 0.2)).toBe(255)
    expect(at(one, 0.8, 0.8)).toBe(0)
    expect(at(two, 0.8, 0.8)).toBe(255)
  })
})

describe('a brush mask in the shader', () => {
  it('reads its own channel of the painted texture', () => {
    const masks = [brushMask([stroke([0.5, 0.5])], 'a'), createMask('radial', 1.5), brushMask([stroke([0.5, 0.5])], 'b')]
    const packed = packMasks(masks, [], [true, true])
    expect(packed.kind[0]).toBe(5)
    expect(packed.kind[2]).toBe(5)
    expect(packed.geom[0]).toBe(0)
    expect(packed.geom[8]).toBe(1)
    expect(packed.shape[3]).toBe(1)
    expect(GLSL_MASK).toContain('kind == 5')
    expect(GLSL_MASK).toContain('uBrush')
  })

  it('does nothing until something is painted, inverted or not', () => {
    const empty = { ...brushMask([]), invert: true }
    expect(packMasks([empty], [], [false]).shape[3]).toBe(0)
    expect(packMasks([empty], [], []).shape[3]).toBe(0)
  })

  it('does nothing past the fourth, which has no channel', () => {
    const masks = ['a', 'b', 'c', 'd', 'e'].map((id) => brushMask([stroke([0.5, 0.5])], id))
    const packed = packMasks(masks, [], [true, true, true, true, true])
    expect(packed.shape[3 * 4 + 3]).toBe(1)
    expect(packed.shape[4 * 4 + 3]).toBe(0)
  })

  it('leaves subject masks their own channels', () => {
    const masks = [createMask('subject', 1.5), brushMask([stroke([0.5, 0.5])])]
    const packed = packMasks(masks, [true], [true])
    expect(packed.geom[0]).toBe(0)
    expect(packed.geom[4]).toBe(0)
    expect(packed.shape[3]).toBe(1)
    expect(packed.shape[7]).toBe(1)
  })
})
