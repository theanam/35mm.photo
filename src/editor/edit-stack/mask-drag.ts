/**
 * Shift-drag on a linear mask's end snaps the line to a multiple of this, in
 * degrees — every 15°, which takes in the level, the vertical and the
 * diagonals without making the in-betweens unreachable.
 */
export const ANGLE_SNAP_STEP = 15

/**
 * The end of a linear mask being dragged, snapped so the line from `fixed`
 * runs at a multiple of `step` degrees *as the picture is seen*. Masks live in
 * upright uv, where a square picture's 45° and a wide one's are different
 * vectors, so `aspect` (upright width ÷ height) corrects the measurement and
 * is undone on the way back. The length is kept: only the direction snaps.
 */
export function snapLinearEnd(
  fixed: [number, number],
  dragged: [number, number],
  aspect: number,
  step = ANGLE_SNAP_STEP,
): [number, number] {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1
  const vx = (dragged[0] - fixed[0]) * a
  const vy = dragged[1] - fixed[1]
  const length = Math.hypot(vx, vy)
  if (length < 1e-6 || !(step > 0)) return dragged

  const stepRad = (step * Math.PI) / 180
  const angle = Math.round(Math.atan2(vy, vx) / stepRad) * stepRad
  return [fixed[0] + (length * Math.cos(angle)) / a, fixed[1] + length * Math.sin(angle)]
}

type Point = [number, number]

/**
 * The same snap, measured on the picture *as it is shown*.
 *
 * A mask's points are in upright uv, which is the photo before it was
 * straightened, cropped or keystoned. Snapping there gives a line that is
 * level with the horizon the camera saw, not with the one on the screen — and
 * once a photo has been straightened those are different lines. So the two
 * ends go to the screen, the angle is snapped there, and the answer comes back.
 *
 * `toScreen` and `toUpright` are each other's inverse; screen units must be
 * square (pixels, not uv), or 45° would not be 45°.
 */
export function snapLinearEndOnScreen(
  fixed: Point,
  dragged: Point,
  toScreen: (u: number, v: number) => Point,
  toUpright: (x: number, y: number) => Point,
  step = ANGLE_SNAP_STEP,
): Point {
  const a = toScreen(fixed[0], fixed[1])
  const b = toScreen(dragged[0], dragged[1])
  const snapped = snapLinearEnd(a, b, 1, step)
  if (snapped === b) return dragged
  const back = toUpright(snapped[0], snapped[1])
  return Number.isFinite(back[0]) && Number.isFinite(back[1]) ? back : dragged
}

/**
 * One end of a linear mask slid along the mask's own direction: the gradient
 * starts or stops somewhere else, and runs at the angle it had. `delta` is how
 * far the pointer moved, in upright uv; only the part of it along the line
 * counts. The end stops short of the other one, so the gradient cannot be
 * turned inside out by dragging a line through its twin.
 */
export function slideLinearEnd(
  end: Point,
  other: Point,
  delta: Point,
  aspect: number,
  minLength = 0.004,
): Point {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1
  // From the other end to this one, in the square space the picture is seen in.
  const ax = (end[0] - other[0]) * a
  const ay = end[1] - other[1]
  const length = Math.hypot(ax, ay)
  if (length < 1e-9) return end
  const ux = ax / length
  const uy = ay / length
  const along = delta[0] * a * ux + delta[1] * uy
  const next = Math.max(minLength, length + along)
  return [other[0] + (ux * next) / a, other[1] + uy * next]
}
