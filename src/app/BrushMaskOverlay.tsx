import { useEffect, useMemo, useRef, useState } from 'react'
import { useEditor, useRenderEdits } from '../editor/edit-stack/store'
import { strokeFrom } from '../editor/edit-stack/brush-mask'
import type { BrushMask, BrushStroke } from '../editor/edit-stack/types'
import { applyMat3Point, buildUprightTransform, mat3Invert } from '../editor/gpu/transform'
import { storedSize } from '../lens/resolve'
import type { LensUniforms } from '../lens/uniforms'
import { contentToDrawn, drawnToContent, type Picture } from '../retouch/geometry'

/** A new point is taken once the pointer has moved this share of the brush radius. */
const POINT_SPACING = 0.2

type Point = [number, number]

/**
 * The mask brush, over the picture.
 *
 * A stroke is in the mask from the moment the brush touches down, and grows
 * with every move: what is painted shows as it is painted, through the same
 * render and the same red overlay as any other mask, so there is no second
 * picture of the stroke to disagree with the first. Every move of one stroke
 * replaces the last under one undo key, so a stroke is one step back.
 *
 * Alt held turns the brush over for that stroke, as it does in Lightroom:
 * erase while painting, paint while erasing.
 *
 * Points go through the lens model as a retouch stroke's do, so what is stored
 * is the spot on the picture's content.
 */
export function BrushMaskOverlay({
  width,
  height,
  lens,
  mask,
}: {
  width: number
  height: number
  lens: LensUniforms
  mask: BrushMask
}) {
  const drawn = useRenderEdits()
  const photo = useEditor((s) => s.photo)
  const brush = useEditor((s) => s.maskBrush)
  const updateMask = useEditor((s) => s.updateMask)

  const meta = photo?.meta
  const picture = useMemo<Picture | null>(() => {
    if (!meta) return null
    const [storedWidth, storedHeight] = storedSize(meta)
    return { orientation: meta.orientation, storedWidth, storedHeight }
  }, [meta])

  const { toUpright, toOutput } = useMemo(() => {
    const m = meta ? buildUprightTransform(meta.width, meta.height, drawn.crop, drawn.perspective) : null
    return { toUpright: m, toOutput: m ? mat3Invert(m) : null }
  }, [meta, drawn.crop, drawn.perspective])

  const [cursor, setCursor] = useState<Point | null>(null)
  const [alt, setAlt] = useState(false)
  const painting = useRef(false)

  // Alt is read off the keyboard and not only off the pointer, so the cursor
  // says which way the brush is turned before it touches down.
  useEffect(() => {
    const key = (e: KeyboardEvent) => setAlt(e.altKey)
    const blur = () => setAlt(false)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      window.removeEventListener('blur', blur)
    }
  }, [])

  if (!meta || !picture || !toUpright || !toOutput || !width || !height) return null

  const project = (u: number, v: number): Point => {
    const [du, dv] = contentToDrawn(u, v, lens, picture)
    const [x, y] = applyMat3Point(toOutput, du, dv)
    return [x * width, y * height]
  }

  const toContent = (event: { clientX: number; clientY: number }, rect: DOMRect): Point => {
    const [du, dv] = applyMat3Point(
      toUpright,
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    )
    return drawnToContent(du, dv, lens, picture)
  }

  const short = Math.min(meta.width, meta.height)
  const rx = (brush.size * short) / meta.width
  const ry = (brush.size * short) / meta.height

  const onDown = (event: React.PointerEvent<SVGRectElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const el = event.currentTarget
    const rectNow = () => (el.ownerSVGElement ?? el).getBoundingClientRect()
    try {
      el.setPointerCapture(event.pointerId)
    } catch {
      // Best-effort; the window listeners carry the gesture regardless.
    }

    // What was there before this stroke, and the stroke itself, which is
    // replaced whole on every move.
    const before: BrushStroke[] = mask.strokes
    const erase = brush.erase !== event.altKey
    const key = `mask-paint-${mask.id}-${Date.now()}`
    let points: Point[] = [toContent(event, rectNow())]
    painting.current = true

    const commit = () =>
      updateMask(mask.id, { strokes: [...before, strokeFrom(brush, points.flat(), erase)] }, key)
    // Once a frame, not once a move: a mouse reports far more often than the
    // screen can show, and each commit redraws the mask.
    let frame: number | null = null
    const commitSoon = () => {
      if (frame !== null) return
      frame = requestAnimationFrame(() => {
        frame = null
        commit()
      })
    }
    commit()

    const move = (e: PointerEvent) => {
      const next = toContent(e, rectNow())
      const last = points[points.length - 1]
      if (Math.hypot((next[0] - last[0]) / rx, (next[1] - last[1]) / ry) < POINT_SPACING) return
      points = [...points, next]
      commitSoon()
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      el.removeEventListener('lostpointercapture', up)
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      painting.current = false
      commit()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    el.addEventListener('lostpointercapture', up)
  }

  // The brush as the screen shows it: its reach, and inside that where it is
  // at full strength.
  let ring: { x: number; y: number; r: number } | null = null
  if (cursor) {
    const [x, y] = project(cursor[0], cursor[1])
    const [ex, ey] = project(cursor[0] + rx, cursor[1])
    ring = { x, y, r: Math.max(1.5, Math.hypot(ex - x, ey - y)) }
  }
  const erasing = brush.erase !== alt

  return (
    <svg
      className="mask-overlay brush-overlay"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
    >
      <rect
        className="brush-overlay__paint"
        width={width}
        height={height}
        onPointerDown={onDown}
        onPointerMove={(e) => setCursor(toContent(e, e.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setCursor(null)}
      />
      {ring && (
        <g className="brush-overlay__cursor" data-erase={erasing || undefined}>
          <circle className="brush-overlay__reach brush-overlay__reach--under" cx={ring.x} cy={ring.y} r={ring.r} />
          <circle className="brush-overlay__reach" cx={ring.x} cy={ring.y} r={ring.r} />
          {brush.feather > 0 && brush.feather < 100 && (
            <circle
              className="brush-overlay__core"
              cx={ring.x}
              cy={ring.y}
              r={ring.r * (1 - brush.feather / 100)}
            />
          )}
          {/* Which way the brush is turned, where the eye already is. */}
          <path
            className="brush-overlay__sign"
            d={
              erasing
                ? `M${ring.x - 4} ${ring.y} h8`
                : `M${ring.x - 4} ${ring.y} h8 M${ring.x} ${ring.y - 4} v8`
            }
          />
        </g>
      )}
    </svg>
  )
}
