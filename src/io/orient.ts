import type { Orientation } from './exif'

/** Set up a 2D context so that drawing at the origin lands upright. */
export function applyOrientationTransform(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  orientation: Orientation,
  w: number,
  h: number,
) {
  switch (orientation) {
    case 2: ctx.transform(-1, 0, 0, 1, w, 0); break
    case 3: ctx.transform(-1, 0, 0, -1, w, h); break
    case 4: ctx.transform(1, 0, 0, -1, 0, h); break
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break
    case 6: ctx.transform(0, 1, -1, 0, w, 0); break
    case 7: ctx.transform(0, -1, -1, 0, w, h); break
    case 8: ctx.transform(0, -1, 1, 0, 0, h); break
    default: break
  }
}
