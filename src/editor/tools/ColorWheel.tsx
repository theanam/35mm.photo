import { useRef } from 'react'
import {
  constrain,
  hueLabel,
  nudge,
  rimPoint,
  wheelBackground,
  wheelColor,
  wheelPoint,
  wheelValue,
  type WheelConstraint,
  type WheelValue,
} from './wheel-geometry'

const FACE = wheelBackground()

interface Props {
  label: string
  value: WheelValue
  onChange: (value: WheelValue) => void
  /** Double-click: put the zone's colour back to none. */
  onReset: () => void
}

const constraintOf = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): WheelConstraint =>
  event.shiftKey ? 'sat' : event.metaKey || event.ctrlKey ? 'hue' : 'none'

/**
 * One colour wheel: hue round it, saturation out from the centre.
 *
 * It behaves as Lightroom's does, down to the modifiers, because the reason
 * to have a wheel at all is that people arrive already knowing how to use
 * one. Click or drag anywhere on the face to put the point there; hold Shift
 * to move only the saturation, ⌘ or Ctrl to turn only the hue; drag the
 * marker on the rim to turn the hue from outside; double-click to clear.
 * From the keyboard, left and right turn the hue and up and down move the
 * saturation, ten at a time with Shift.
 */
export function ColorWheel({ label, value, onChange, onReset }: Props) {
  const face = useRef<HTMLDivElement>(null)

  const read = (event: { clientX: number; clientY: number }): WheelValue | null => {
    const rect = face.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return null
    const radius = rect.width / 2
    return wheelValue(event.clientX - rect.left - radius, event.clientY - rect.top - radius, radius, value.hue)
  }

  const dragFace = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1) return
    const next = read(event)
    if (next) onChange(constrain(next, value, constraintOf(event)))
  }

  const dragRim = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (event.buttons !== 1) return
    const next = read(event)
    if (next && next.sat > 0) onChange({ hue: next.hue, sat: value.sat })
  }

  const point = wheelPoint(value)
  const rim = rimPoint(value.hue)
  // Fractions of the radius either side of the centre, as percentages of the box.
  const at = (p: { x: number; y: number }, reach = 1) => ({
    left: `${50 + p.x * 50 * reach}%`,
    top: `${50 + p.y * 50 * reach}%`,
  })

  return (
    <div className="wheel">
      <div
        ref={face}
        className="wheel__face"
        style={{ background: FACE }}
        role="slider"
        tabIndex={0}
        aria-label={`${label} colour`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value.sat}
        aria-valuetext={value.sat === 0 ? 'No tint' : `Hue ${value.hue}°, saturation ${value.sat}`}
        title="Drag to set the colour · Shift for saturation only · ⌘ for hue only · double-click to clear"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          dragFace(event)
        }}
        onPointerMove={dragFace}
        onDoubleClick={onReset}
        onKeyDown={(event) => {
          const next = nudge(value, event.key, event.shiftKey)
          if (!next) return
          event.preventDefault()
          onChange(next)
        }}
      >
        <span className="wheel__point" style={at(point)} aria-hidden />
      </div>
      {/* Outside the face, as Lightroom has it: the hue can be turned without
          touching the saturation, and shows which way the point is leaning
          even when it is too close to the centre to tell. */}
      <span
        className="wheel__rim"
        style={{ ...at(rim, 0.9), background: wheelColor({ hue: value.hue, sat: 100 }) }}
        data-idle={value.sat === 0 || undefined}
        // The angle, beside the marker while it is hovered or dragged. It
        // opens towards the wheel, so a marker at the panel's edge is not
        // answered by a label cut off by it.
        data-hue={hueLabel(value.hue)}
        data-side={rim.x < 0 ? 'left' : 'right'}
        aria-hidden
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={dragRim}
      />
    </div>
  )
}
