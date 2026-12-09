import { applyMat3, invert, isIdentity3, type Mat3 } from './homography'

/**
 * Drawing a frame where the reference has it.
 *
 * A canvas can place a picture with six numbers — shift, turn, scale, shear —
 * and no more; a frame that was tipped needs eight. So the frame is resampled
 * here instead, pixel by pixel: each pixel of the output asks the matrix where
 * in the frame it comes from and takes the four pixels around that spot in
 * proportion (bilinear, which is what the canvas did for a move this small).
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Fill `out` (`outWidth` × `outHeight`, RGBA) from `src`. `m` takes the
 * centre of an output pixel, in continuous output coordinates, to continuous
 * coordinates of `src`. Samples that fall outside take the nearest edge.
 */
export function warpRgba(
  out: Uint8ClampedArray,
  outWidth: number,
  outHeight: number,
  src: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  m: Mat3,
): void {
  const maxX = srcWidth - 1
  const maxY = srcHeight - 1
  const affine = m[6] === 0 && m[7] === 0
  let o = 0
  for (let y = 0; y < outHeight; y++) {
    const py = y + 0.5
    // Along a row each of the three sums moves by a fixed step.
    let nx = m[0] * 0.5 + m[1] * py + m[2]
    let ny = m[3] * 0.5 + m[4] * py + m[5]
    let nw = m[6] * 0.5 + m[7] * py + m[8]
    for (let x = 0; x < outWidth; x++, o += 4, nx += m[0], ny += m[3], nw += m[6]) {
      // Continuous → index space: the pixel at index i is centred on i + ½.
      let sx = (affine ? nx / m[8] : nx / nw) - 0.5
      let sy = (affine ? ny / m[8] : ny / nw) - 0.5
      if (sx < 0) sx = 0
      else if (sx > maxX) sx = maxX
      if (sy < 0) sy = 0
      else if (sy > maxY) sy = maxY
      const x0 = sx | 0
      const y0 = sy | 0
      const fx = sx - x0
      const fy = sy - y0
      const i00 = (y0 * srcWidth + x0) * 4
      const i10 = x0 < maxX ? i00 + 4 : i00
      const i01 = y0 < maxY ? i00 + srcWidth * 4 : i00
      const i11 = i01 + (i10 - i00)
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy
      out[o] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11
      out[o + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11
      out[o + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11
      out[o + 3] = src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11
    }
  }
}

/**
 * The part of a frame a window of the output reads from: the box round where
 * the window's corners land, with room for the sampling, kept inside the
 * frame. A homography keeps straight lines straight, so the corners bound it.
 */
export function sourceWindow(m: Mat3, window: Rect, frameWidth: number, frameHeight: number): Rect {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const [x, y] of [
    [window.x, window.y],
    [window.x + window.width, window.y],
    [window.x, window.y + window.height],
    [window.x + window.width, window.y + window.height],
  ]) {
    const [u, v] = applyMat3(m, x, y)
    if (u < x0) x0 = u
    if (u > x1) x1 = u
    if (v < y0) y0 = v
    if (v > y1) y1 = v
  }
  const left = Math.max(0, Math.min(frameWidth - 1, Math.floor(x0) - 2))
  const top = Math.max(0, Math.min(frameHeight - 1, Math.floor(y0) - 2))
  const right = Math.max(left + 1, Math.min(frameWidth, Math.ceil(x1) + 2))
  const bottom = Math.max(top + 1, Math.min(frameHeight, Math.ceil(y1) + 2))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * The largest upright rectangle every frame covers once drawn in place. A
 * frame that was shifted leaves a strip the others have and it does not, and
 * a stack is only made of what every frame saw.
 *
 * Each matrix takes the reference to a frame, so the frame's own corners are
 * taken back through its inverse to see where they sit on the reference.
 */
export function commonRect(transforms: Mat3[], width: number, height: number): Rect {
  let left = 0
  let top = 0
  let right = width
  let bottom = height

  for (const m of transforms) {
    if (isIdentity3(m)) continue
    const back = invert(m)
    if (!back) return { x: 0, y: 0, width: 0, height: 0 }
    const tl = applyMat3(back, 0, 0)
    const tr = applyMat3(back, width, 0)
    const bl = applyMat3(back, 0, height)
    const br = applyMat3(back, width, height)
    // A pixel of margin: the resampling at the very edge reaches outside the frame.
    left = Math.max(left, Math.max(tl[0], bl[0]) + 1)
    right = Math.min(right, Math.min(tr[0], br[0]) - 1)
    top = Math.max(top, Math.max(tl[1], tr[1]) + 1)
    bottom = Math.min(bottom, Math.min(bl[1], br[1]) - 1)
  }

  const x = Math.ceil(left)
  const y = Math.ceil(top)
  return {
    x,
    y,
    width: Math.max(0, Math.floor(right) - x),
    height: Math.max(0, Math.floor(bottom) - y),
  }
}
