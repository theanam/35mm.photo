import { describe, expect, it } from 'vitest'
import { defaultEdits } from '../edit-stack/defaults'
import { constrain, hueLabel, nudge, rimPoint, wheelBackground, wheelPoint, wheelValue, withoutGradeZone, zoneTouched } from './wheel-geometry'

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6)

describe('the colour wheel, laid out as Lightroom lays it out', () => {
  it('puts red at three o’clock and turns anticlockwise', () => {
    // y is down, as the screen counts.
    const red = wheelPoint({ hue: 0, sat: 100 })
    near(red.x, 1)
    near(red.y, 0)
    const yellowGreen = wheelPoint({ hue: 90, sat: 100 })
    near(yellowGreen.x, 0)
    near(yellowGreen.y, -1)
    const cyan = wheelPoint({ hue: 180, sat: 100 })
    near(cyan.x, -1)
    const violet = wheelPoint({ hue: 270, sat: 100 })
    near(violet.y, 1)
  })

  it('grows saturation from the centre to the rim', () => {
    expect(wheelPoint({ hue: 40, sat: 0 })).toEqual({ x: 0, y: -0 })
    const half = wheelPoint({ hue: 0, sat: 50 })
    near(half.x, 0.5)
    near(Math.hypot(rimPoint(123).x, rimPoint(123).y), 1)
  })

  it('reads a pointer back to the value that would put the point there', () => {
    for (const value of [
      { hue: 0, sat: 100 },
      { hue: 40, sat: 30 },
      { hue: 215, sat: 62 },
      { hue: 359, sat: 8 },
    ]) {
      const p = wheelPoint(value)
      const back = wheelValue(p.x * 200, p.y * 200, 200)
      expect(back.sat).toBe(value.sat)
      expect(Math.abs(back.hue - value.hue)).toBeLessThanOrEqual(1)
    }
  })

  it('stops at the rim', () => {
    expect(wheelValue(400, 0, 100)).toEqual({ hue: 0, sat: 100 })
    expect(wheelValue(0, -400, 100)).toEqual({ hue: 90, sat: 100 })
  })

  it('keeps the hue when the point is brought to the centre', () => {
    expect(wheelValue(0, 0, 100, 215)).toEqual({ hue: 215, sat: 0 })
  })

  it('never reports a hue of 360', () => {
    expect(wheelValue(100, 0.2, 100).hue).toBe(0)
  })
})

describe('holding a drag to one axis', () => {
  const current = { hue: 40, sat: 30 }
  const next = { hue: 200, sat: 80 }

  it('moves freely with no modifier', () => {
    expect(constrain(next, current, 'none')).toEqual(next)
  })

  it('moves only the saturation with Shift, only the hue with ⌘', () => {
    expect(constrain(next, current, 'sat')).toEqual({ hue: 40, sat: 80 })
    expect(constrain(next, current, 'hue')).toEqual({ hue: 200, sat: 30 })
  })
})

describe('the wheel from the keyboard', () => {
  const value = { hue: 0, sat: 99 }

  it('turns the hue with left and right, wrapping at the turn', () => {
    expect(nudge(value, 'ArrowLeft', false)).toEqual({ hue: 1, sat: 99 })
    expect(nudge(value, 'ArrowRight', false)).toEqual({ hue: 359, sat: 99 })
    expect(nudge({ hue: 355, sat: 10 }, 'ArrowLeft', true)).toEqual({ hue: 5, sat: 10 })
  })

  it('moves the saturation with up and down, inside its range', () => {
    expect(nudge(value, 'ArrowUp', true)).toEqual({ hue: 0, sat: 100 })
    expect(nudge({ hue: 0, sat: 3 }, 'ArrowDown', true)).toEqual({ hue: 0, sat: 0 })
  })

  it('leaves other keys alone', () => {
    expect(nudge(value, 'Enter', false)).toBeNull()
  })
})

describe('the wheel’s face', () => {
  it('starts at twelve o’clock on the hue that sits there, and closes the turn', () => {
    const face = wheelBackground()
    expect(face).toMatch(/conic-gradient\(hsl\(90 /)
    // Three o'clock is 90° round a conic gradient, and is red.
    expect(face).toMatch(/hsl\(0 [^)]*\) 90deg/)
    expect(face).toMatch(/hsl\(90 [^)]*\) 360deg\)$/)
  })
})

describe('looking at the photo without one zone', () => {
  const edits = defaultEdits()
  edits.colorGrade = {
    ...edits.colorGrade,
    shadows: { hue: 220, sat: 30, lum: -10 },
    highlights: { hue: 40, sat: 20, lum: 0 },
  }

  it('knows which zones are doing anything', () => {
    expect(zoneTouched(edits.colorGrade, 'shadows')).toBe(true)
    expect(zoneTouched(edits.colorGrade, 'midtones')).toBe(false)
  })

  it('takes that zone out and leaves the rest, and the edits themselves, alone', () => {
    const peek = withoutGradeZone(edits, 'shadows')
    expect(peek.colorGrade.shadows).toEqual({ hue: 220, sat: 0, lum: 0 })
    expect(peek.colorGrade.highlights).toEqual(edits.colorGrade.highlights)
    expect(edits.colorGrade.shadows.sat).toBe(30)
  })

  it('is the same edits when there is nothing to take out', () => {
    expect(withoutGradeZone(edits, null)).toBe(edits)
    expect(withoutGradeZone(edits, 'midtones')).toBe(edits)
  })
})

describe('the angle shown beside the rim marker', () => {
  it('reads the hue in whole degrees', () => {
    expect(hueLabel(221)).toBe('Hue 221°')
    expect(hueLabel(0)).toBe('Hue 0°')
    expect(hueLabel(30.6)).toBe('Hue 31°')
  })

  it('never reads 360, or a negative angle', () => {
    expect(hueLabel(360)).toBe('Hue 0°')
    expect(hueLabel(359.7)).toBe('Hue 0°')
    expect(hueLabel(-10)).toBe('Hue 350°')
  })
})
