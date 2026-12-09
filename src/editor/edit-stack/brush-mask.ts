import type { BrushMask, BrushStroke, Mask } from './types'

/**
 * A mask painted by hand.
 *
 * What is stored is the strokes — where the brush went, how big and how soft it
 * was, whether it was adding or taking away — and the coverage is rasterised
 * from them whenever it is wanted. That keeps the edit stack a handful of
 * numbers, as it is for every other mask: a painted mask rides through a
 * sidecar, undo and a paste like any other, and it is the same mask at preview
 * size and at export size because both are drawn from the same strokes.
 *
 * Points are on the picture's *content*, as a retouch stroke's are, so the
 * paint stays on what it was painted on when a lens profile goes on or off.
 */

/** Long edge of the coverage map. A brush edge has no detail this would miss. */
export const BRUSH_MAP_EDGE = 1024

/** Brush masks ride four to a texture, one a channel, as subject masks do. */
export const MAX_BRUSH_MASKS = 4

export interface BrushMap {
  /** One byte of coverage per pixel, row-major. */
  data: Uint8ClampedArray
  width: number
  height: number
}

/** The brush in the hand: what the next stroke will be painted with. */
export interface MaskBrush {
  /** Radius as a share of the picture's shorter edge. */
  size: number
  /** How much of the radius fades out, 0..100. */
  feather: number
  /** How much one pass lays down, 1..100. Passes build up. */
  flow: number
  erase: boolean
}

export const MASK_BRUSH_DEFAULTS: MaskBrush = { size: 0.06, feather: 60, flow: 100, erase: false }

/*
 * Sizes run from a detail brush to one that does a sky in three passes, so the
 * slider is exponential across them, as the retouch brush's is.
 */
const SIZE_MIN = 0.004
const SIZE_MAX = 0.4

export function maskBrushToSlider(size: number): number {
  return (Math.log(size / SIZE_MIN) / Math.log(SIZE_MAX / SIZE_MIN)) * 100
}

export function sliderToMaskBrush(v: number): number {
  return SIZE_MIN * (SIZE_MAX / SIZE_MIN) ** (Math.min(100, Math.max(0, v)) / 100)
}

/** The bracket keys: one notch of the slider either way. */
export function stepMaskBrush(size: number, direction: 1 | -1): number {
  return sliderToMaskBrush(maskBrushToSlider(size) + direction * 6)
}

export const isBrush = (m: Mask): m is BrushMask => m.kind === 'brush'

/** A stroke from the brush in the hand. Points are rounded: a sidecar is text. */
export function strokeFrom(brush: MaskBrush, points: number[], erase = brush.erase): BrushStroke {
  const stroke: BrushStroke = {
    points: points.map((v) => Math.round(v * 1e4) / 1e4),
    size: brush.size,
    feather: brush.feather,
    flow: brush.flow,
  }
  if (erase) stroke.erase = true
  return stroke
}

/**
 * Strokes from outside — a sidecar, a paste — with anything malformed dropped
 * rather than repaired: a stroke with no points is nowhere, and a missing
 * number reaches the rasteriser as NaN.
 */
export function sanitizeBrushStrokes(strokes: unknown): BrushStroke[] {
  if (!Array.isArray(strokes)) return []
  const out: BrushStroke[] = []
  for (const s of strokes as Partial<BrushStroke>[]) {
    if (!s || !Array.isArray(s.points) || s.points.length < 2 || s.points.length % 2 !== 0) continue
    if (!s.points.every((v) => Number.isFinite(v))) continue
    if (!Number.isFinite(s.size) || (s.size as number) <= 0) continue
    const stroke: BrushStroke = {
      points: s.points,
      size: Math.min(1, s.size as number),
      feather: clamp(Number.isFinite(s.feather) ? (s.feather as number) : 50, 0, 100),
      flow: clamp(Number.isFinite(s.flow) ? (s.flow as number) : 100, 1, 100),
    }
    if (s.erase === true) stroke.erase = true
    out.push(stroke)
  }
  return out
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

export function brushMapSize(aspect: number, edge = BRUSH_MAP_EDGE): { width: number; height: number } {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1
  return {
    width: a >= 1 ? edge : Math.max(1, Math.round(edge * a)),
    height: a >= 1 ? Math.max(1, Math.round(edge / a)) : edge,
  }
}

/**
 * Lay one stroke into the map.
 *
 * Within a stroke, coverage is the distance to the nearest point of the centre
 * line, so a drag is a smooth capsule chain and going over the same place in
 * one pass does not double up. *Between* strokes it builds: a pass at half
 * flow covers half of what is left uncovered, which is what makes a low flow
 * something to build an edge up with. An erasing stroke takes the same share
 * away instead.
 *
 * Worked a segment at a time over that segment's own box, so a long stroke
 * costs its length and not its length times its area.
 */
export function paintStroke(data: Uint8ClampedArray, width: number, height: number, stroke: BrushStroke): void {
  const n = stroke.points.length >> 1
  if (n < 1) return
  const radius = Math.max(0.75, stroke.size * Math.min(width, height))
  const inner = Math.min(radius * (1 - clamp(stroke.feather, 0, 100) / 100), radius - 1)
  const flow = clamp(stroke.flow, 0, 100) / 100
  if (flow <= 0) return

  // The stroke's own box, and its coverage within it.
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const px = new Float64Array(n)
  const py = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    px[i] = stroke.points[i * 2] * width
    py[i] = stroke.points[i * 2 + 1] * height
    x0 = Math.min(x0, px[i])
    x1 = Math.max(x1, px[i])
    y0 = Math.min(y0, py[i])
    y1 = Math.max(y1, py[i])
  }
  const bx0 = Math.max(0, Math.floor(x0 - radius - 1))
  const by0 = Math.max(0, Math.floor(y0 - radius - 1))
  const bx1 = Math.min(width, Math.ceil(x1 + radius + 1))
  const by1 = Math.min(height, Math.ceil(y1 + radius + 1))
  if (bx1 <= bx0 || by1 <= by0) return
  const bw = bx1 - bx0
  const bh = by1 - by0
  // Squared distance to the centre line, nearest segment so far.
  const nearest = new Float32Array(bw * bh).fill(Infinity)
  const reach2 = radius * radius

  const segments = Math.max(1, n - 1)
  for (let s = 0; s < segments; s++) {
    const ax = px[s]
    const ay = py[s]
    const cx = n > 1 ? px[s + 1] : ax
    const cy = n > 1 ? py[s + 1] : ay
    const sx0 = Math.max(bx0, Math.floor(Math.min(ax, cx) - radius - 1))
    const sy0 = Math.max(by0, Math.floor(Math.min(ay, cy) - radius - 1))
    const sx1 = Math.min(bx1, Math.ceil(Math.max(ax, cx) + radius + 1))
    const sy1 = Math.min(by1, Math.ceil(Math.max(ay, cy) + radius + 1))
    const dx = cx - ax
    const dy = cy - ay
    const len2 = dx * dx + dy * dy
    for (let y = sy0; y < sy1; y++) {
      const qy = y + 0.5 - ay
      const row = (y - by0) * bw - bx0
      for (let x = sx0; x < sx1; x++) {
        const qx = x + 0.5 - ax
        const t = len2 > 0 ? clamp((qx * dx + qy * dy) / len2, 0, 1) : 0
        const ex = qx - t * dx
        const ey = qy - t * dy
        const d2 = ex * ex + ey * ey
        if (d2 < reach2 && d2 < nearest[row + x]) nearest[row + x] = d2
      }
    }
  }

  const erase = stroke.erase === true
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const d2 = nearest[y * bw + x]
      if (d2 >= reach2) continue
      const d = Math.sqrt(d2)
      let a = 1
      if (d > inner) {
        const t = (d - inner) / (radius - inner)
        a = 1 - t * t * (3 - 2 * t)
      }
      a *= flow
      const i = (y + by0) * width + x + bx0
      const have = data[i]
      data[i] = erase ? have * (1 - a) : have + (255 - have) * a
    }
  }
}

/** Every stroke, in the order they were painted. */
export function rasterizeBrush(strokes: BrushStroke[], aspect: number, edge = BRUSH_MAP_EDGE): BrushMap {
  const { width, height } = brushMapSize(aspect, edge)
  const data = new Uint8ClampedArray(width * height)
  for (const stroke of strokes) paintStroke(data, width, height, stroke)
  return { data, width, height }
}

/* ───────────────────────────── the maps, kept ───────────────────────────── */

interface Kept {
  aspect: number
  strokes: BrushStroke[]
  map: BrushMap
  /** The map as it stood before the last stroke, for when only that one changes. */
  before: Uint8ClampedArray | null
}

/** By mask id. A photo carries a few masks, so this is a few megabytes at most. */
const kept = new Map<string, Kept>()
const KEEP = 12

function sameUpTo(a: BrushStroke[], b: BrushStroke[], count: number): boolean {
  if (a.length < count || b.length < count) return false
  for (let i = 0; i < count; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * The coverage of one painted mask.
 *
 * Asked for on every redraw, and on every pointer move while painting, so the
 * work is kept: the same strokes give back the same map, and a stroke that is
 * still being drawn — the last one, replaced move by move — is painted onto a
 * copy of everything before it and nothing earlier is drawn again.
 */
export function brushMapFor(mask: BrushMask, aspect: number): BrushMap | null {
  const { strokes } = mask
  if (!strokes.length) {
    kept.delete(mask.id)
    return null
  }
  const had = kept.get(mask.id)
  if (had && had.aspect === aspect) {
    if (had.strokes === strokes || (had.strokes.length === strokes.length && sameUpTo(had.strokes, strokes, strokes.length))) {
      return had.map
    }
  }

  const last = strokes.length - 1
  const { width, height } = brushMapSize(aspect)
  let before: Uint8ClampedArray
  if (had && had.aspect === aspect && had.strokes.length === strokes.length && had.before && sameUpTo(had.strokes, strokes, last)) {
    // The stroke under the brush moved on.
    before = had.before
  } else if (had && had.aspect === aspect && had.strokes.length === last && sameUpTo(had.strokes, strokes, last)) {
    // A new stroke on top of what was there.
    before = had.map.data
  } else {
    before = new Uint8ClampedArray(width * height)
    for (let i = 0; i < last; i++) paintStroke(before, width, height, strokes[i])
  }
  const data = new Uint8ClampedArray(before)
  paintStroke(data, width, height, strokes[last])

  const map = { data, width, height }
  kept.delete(mask.id)
  kept.set(mask.id, { aspect, strokes, map, before })
  if (kept.size > KEEP) kept.delete(kept.keys().next().value as string)
  return map
}

/**
 * Coverage for every painted mask in a stack, in list order — the order
 * `packMasks` hands out channels in. Null for one with nothing painted yet.
 */
export function brushMapsFor(masks: Mask[], aspect: number): (BrushMap | null)[] {
  return masks.filter(isBrush).map((m) => brushMapFor(m, aspect))
}

/** For tests, and for a photo being closed. */
export function forgetBrushMaps(): void {
  kept.clear()
}
