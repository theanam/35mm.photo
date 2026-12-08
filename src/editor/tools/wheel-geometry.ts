import type { ColorGrade, EditState, GradeZoneId } from '../edit-stack/types'

/**
 * The colour wheel's arithmetic, apart from the wheel so it can be tested
 * without one.
 *
 * The wheel is laid out as Lightroom's is, because the point of it is that
 * a hand trained there lands in the same place here: red at three o'clock,
 * hue increasing anticlockwise — yellow up and to the right, green up and to
 * the left, blue down and to the left, magenta down and to the right — and
 * saturation growing from nothing at the centre to all of it at the rim.
 */

export interface WheelValue {
  hue: number // 0..360
  sat: number // 0..100
}

/**
 * Where a value sits, as a fraction of the radius either side of the centre:
 * x to the right, y *down*, as the screen counts.
 */
export function wheelPoint({ hue, sat }: WheelValue): { x: number; y: number } {
  const angle = (hue * Math.PI) / 180
  const reach = Math.min(1, Math.max(0, sat / 100))
  return { x: Math.cos(angle) * reach, y: -Math.sin(angle) * reach }
}

/** Where the hue's marker sits on the rim, whatever the saturation. */
export function rimPoint(hue: number): { x: number; y: number } {
  return wheelPoint({ hue, sat: 100 })
}

/**
 * The value under a pointer `dx`, `dy` from the centre of a wheel of `radius`
 * (y down). Beyond the rim is the rim. At the dead centre there is no hue to
 * read, so `fallbackHue` — the hue the zone already had — is kept: taking the
 * saturation to nothing should not also turn the colour to red.
 */
export function wheelValue(dx: number, dy: number, radius: number, fallbackHue = 0): WheelValue {
  const distance = Math.hypot(dx, dy)
  const sat = Math.round(Math.min(1, distance / Math.max(1, radius)) * 100)
  if (distance < 0.5) return { hue: fallbackHue, sat: 0 }
  const degrees = (Math.atan2(-dy, dx) * 180) / Math.PI
  return { hue: Math.round((degrees + 360) % 360) % 360, sat }
}

/**
 * How a drag is held to one axis, as Lightroom holds it: Shift moves the
 * saturation along the hue already chosen, ⌘ or Ctrl turns the hue at the
 * saturation already chosen.
 */
export type WheelConstraint = 'none' | 'sat' | 'hue'

export function constrain(next: WheelValue, current: WheelValue, constraint: WheelConstraint): WheelValue {
  if (constraint === 'sat') return { hue: current.hue, sat: next.sat }
  if (constraint === 'hue') return { hue: next.hue, sat: current.sat }
  return next
}

/** One step from the keyboard: left and right turn the hue, up and down move the saturation. */
export function nudge(value: WheelValue, key: string, big: boolean): WheelValue | null {
  const step = big ? 10 : 1
  switch (key) {
    case 'ArrowLeft':
      return { ...value, hue: (value.hue + step) % 360 }
    case 'ArrowRight':
      return { ...value, hue: (value.hue - step + 360) % 360 }
    case 'ArrowUp':
      return { ...value, sat: Math.min(100, value.sat + step) }
    case 'ArrowDown':
      return { ...value, sat: Math.max(0, value.sat - step) }
    default:
      return null
  }
}

/**
 * The wheel's face as a CSS background. A conic gradient turns clockwise from
 * twelve o'clock and the wheel turns anticlockwise from three, so the hue at
 * CSS angle `a` is `90 − a`. Muted, as Lightroom's is: the wheel is a map of
 * where the tint will go, not a sample of how strong it will be.
 */
export function wheelBackground(): string {
  const stops: string[] = []
  for (let a = 0; a <= 360; a += 30) {
    stops.push(`hsl(${(((90 - a) % 360) + 360) % 360} 62% 46%) ${a}deg`)
  }
  return `radial-gradient(circle closest-side, rgb(128 128 128) 0%, rgb(128 128 128 / 0) 88%), conic-gradient(${stops.join(', ')})`
}

/** The angle the rim marker is at, as it is shown beside it: "Hue 221°". */
export function hueLabel(hue: number): string {
  return `Hue ${((Math.round(hue) % 360) + 360) % 360}°`
}

/** The colour a value names, for its marker. */
export function wheelColor({ hue, sat }: WheelValue): string {
  return `hsl(${hue} ${Math.round(35 + sat * 0.55)}% 52%)`
}

/** Whether a zone is doing anything to the picture. */
export function zoneTouched(grade: ColorGrade, zone: GradeZoneId): boolean {
  return grade[zone].sat !== 0 || grade[zone].lum !== 0
}

/**
 * The edits with one zone of the grade taken out, for the eye under each
 * wheel: held down, it shows the photo without that zone, and nothing about
 * the zone is changed by looking.
 */
export function withoutGradeZone(edits: EditState, zone: GradeZoneId | null): EditState {
  if (!zone) return edits
  const current = edits.colorGrade[zone]
  if (current.sat === 0 && current.lum === 0) return edits
  return { ...edits, colorGrade: { ...edits.colorGrade, [zone]: { ...current, sat: 0, lum: 0 } } }
}
