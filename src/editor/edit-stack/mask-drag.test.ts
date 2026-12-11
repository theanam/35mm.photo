import { describe, expect, it } from 'vitest'
import { slideLinearEnd, snapLinearEnd, snapLinearEndOnScreen } from './mask-drag'

const deg = (d: number) => (d * Math.PI) / 180
const angleOf = (fixed: [number, number], end: [number, number], aspect: number) =>
  (Math.atan2(end[1] - fixed[1], (end[0] - fixed[0]) * aspect) * 180) / Math.PI

describe('snapLinearEnd', () => {
  const fixed: [number, number] = [0.5, 0.5]

  it('snaps to the nearest 15° on a square picture, keeping the length', () => {
    const end: [number, number] = [0.5 + 0.3 * Math.cos(deg(41)), 0.5 + 0.3 * Math.sin(deg(41))]
    const snapped = snapLinearEnd(fixed, end, 1)
    expect(angleOf(fixed, snapped, 1)).toBeCloseTo(45, 6)
    expect(Math.hypot(snapped[0] - fixed[0], snapped[1] - fixed[1])).toBeCloseTo(0.3, 6)
  })

  it('reaches the level and the vertical', () => {
    expect(angleOf(fixed, snapLinearEnd(fixed, [0.9, 0.52], 1), 1)).toBeCloseTo(0, 6)
    expect(angleOf(fixed, snapLinearEnd(fixed, [0.48, 0.1], 1), 1)).toBeCloseTo(-90, 6)
  })

  it('measures the angle as the picture is seen, not in uv', () => {
    // On a 2:1 picture a line that *looks* 45° climbs half as far in u as in v.
    const snapped = snapLinearEnd(fixed, [0.5 + 0.1, 0.5 + 0.17], 2)
    expect(angleOf(fixed, snapped, 2)).toBeCloseTo(45, 6)
    expect((snapped[0] - fixed[0]) * 2).toBeCloseTo(snapped[1] - fixed[1], 6)
  })

  it('leaves a zero-length drag, and a bad step, alone', () => {
    expect(snapLinearEnd(fixed, fixed, 1)).toEqual(fixed)
    expect(snapLinearEnd(fixed, [0.7, 0.61], 1, 0)).toEqual([0.7, 0.61])
  })

  it('takes a finer step when asked', () => {
    const end: [number, number] = [0.5 + 0.3 * Math.cos(deg(43)), 0.5 + 0.3 * Math.sin(deg(43))]
    expect(angleOf(fixed, snapLinearEnd(fixed, end, 1, 5), 1)).toBeCloseTo(45, 6)
    expect(angleOf(fixed, snapLinearEnd(fixed, end, 1, 1), 1)).toBeCloseTo(43, 6)
  })
})

describe('snapLinearEndOnScreen', () => {
  // A 600×400 picture, straightened by 10°: upright uv is turned about the
  // centre on its way to the screen.
  const W = 600
  const H = 400
  const turn = deg(10)
  const toScreen = (u: number, v: number): [number, number] => {
    const x = (u - 0.5) * W
    const y = (v - 0.5) * H
    return [W / 2 + x * Math.cos(turn) - y * Math.sin(turn), H / 2 + x * Math.sin(turn) + y * Math.cos(turn)]
  }
  const toUpright = (px: number, py: number): [number, number] => {
    const x = px - W / 2
    const y = py - H / 2
    return [0.5 + (x * Math.cos(turn) + y * Math.sin(turn)) / W, 0.5 + (-x * Math.sin(turn) + y * Math.cos(turn)) / H]
  }
  const screenAngle = (a: [number, number], b: [number, number]) => {
    const p = toScreen(a[0], a[1])
    const q = toScreen(b[0], b[1])
    return (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI
  }
  const fixed: [number, number] = [0.5, 0.3]

  it('snaps to what is level on the screen, not what was level in the camera', () => {
    const snapped = snapLinearEndOnScreen(fixed, [0.8, 0.33], toScreen, toUpright)
    expect(screenAngle(fixed, snapped)).toBeCloseTo(15, 5)
    // Level on screen would be the other candidate; in upright uv it is neither.
    const upright = (Math.atan2((snapped[1] - fixed[1]) * H, (snapped[0] - fixed[0]) * W) * 180) / Math.PI
    expect(upright).toBeCloseTo(5, 5)
  })

  it('reaches the vertical as shown', () => {
    const snapped = snapLinearEndOnScreen(fixed, [0.546, 0.795], toScreen, toUpright)
    expect(Math.abs(screenAngle(fixed, snapped))).toBeCloseTo(90, 5)
  })

  it('keeps the length the drag had on screen', () => {
    const dragged: [number, number] = [0.8, 0.33]
    const snapped = snapLinearEndOnScreen(fixed, dragged, toScreen, toUpright)
    const len = (a: [number, number], b: [number, number]) => {
      const p = toScreen(a[0], a[1])
      const q = toScreen(b[0], b[1])
      return Math.hypot(q[0] - p[0], q[1] - p[1])
    }
    expect(len(fixed, snapped)).toBeCloseTo(len(fixed, dragged), 5)
  })

  it('is the plain snap when the picture is shown as shot', () => {
    const plain = (u: number, v: number): [number, number] => [u * W, v * H]
    const back = (x: number, y: number): [number, number] => [x / W, y / H]
    const snapped = snapLinearEndOnScreen(fixed, [0.8, 0.33], plain, back)
    const expected = snapLinearEnd(fixed, [0.8, 0.33], W / H)
    expect(snapped[0]).toBeCloseTo(expected[0], 9)
    expect(snapped[1]).toBeCloseTo(expected[1], 9)
  })

  it('leaves the drag alone when the way back is not a number', () => {
    expect(snapLinearEndOnScreen(fixed, [0.8, 0.33], toScreen, () => [Number.NaN, 0])).toEqual([0.8, 0.33])
  })
})

describe('slideLinearEnd', () => {
  it('moves the stop along the gradient and keeps its angle', () => {
    // A top-down gradient: dragging down and sideways only counts the down.
    const end = slideLinearEnd([0.5, 0.45], [0.5, 0.08], [0.2, 0.1], 1.5)
    expect(end[0]).toBeCloseTo(0.5, 9)
    expect(end[1]).toBeCloseTo(0.55, 9)
  })

  it('works on a slanted gradient on a picture that is not square', () => {
    const other: [number, number] = [0.2, 0.2]
    const start: [number, number] = [0.5, 0.6]
    const end = slideLinearEnd(start, other, [0.05, 0.02], 1.5)
    const angle = (p: [number, number]) => Math.atan2(p[1] - other[1], (p[0] - other[0]) * 1.5)
    expect(angle(end)).toBeCloseTo(angle(start), 9)
    expect(Math.hypot((end[0] - other[0]) * 1.5, end[1] - other[1])).toBeGreaterThan(
      Math.hypot((start[0] - other[0]) * 1.5, start[1] - other[1]),
    )
  })

  it('ignores a drag straight across the gradient', () => {
    const end = slideLinearEnd([0.5, 0.45], [0.5, 0.08], [0.3, 0], 1)
    expect(end).toEqual([0.5, 0.45])
  })

  it('stops short of the other end, so the gradient cannot turn inside out', () => {
    const end = slideLinearEnd([0.5, 0.45], [0.5, 0.08], [0, -2], 1)
    expect(end[0]).toBeCloseTo(0.5, 9)
    expect(end[1]).toBeCloseTo(0.084, 9)
  })
})
