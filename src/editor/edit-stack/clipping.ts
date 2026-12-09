/**
 * The clipping warning: paint the pixels that have run out of range, on the
 * picture, so it can be seen *where* a highlight blew or a shadow blocked up
 * and not only that some did.
 *
 * Lightroom's, to the key: J turns both on or off, and each has a marker of
 * its own on the histogram. Highlights show red and shadows blue. It is a way
 * of looking at the photo and not an edit to it, so it is never in an export,
 * a thumbnail or the histogram's own reading.
 */
export interface ClipWarning {
  shadows: boolean
  highlights: boolean
}

export const CLIP_OFF: ClipWarning = { shadows: false, highlights: false }

export function clipWarningOn(warning: ClipWarning): boolean {
  return warning.shadows || warning.highlights
}

/** What J does: both off if either is showing, otherwise both on. */
export function toggleClipWarning(warning: ClipWarning): ClipWarning {
  const on = !clipWarningOn(warning)
  return { shadows: on, highlights: on }
}

/**
 * Whether an 8-bit pixel counts as clipped. The histogram's numbers and the
 * shader's paint both follow this: a shadow is clipped when all three channels
 * are at nought, a highlight when any one channel is at the top — the first
 * channel to clip is where colour starts to go wrong.
 */
export function clippedShadow(r: number, g: number, b: number): boolean {
  return r === 0 && g === 0 && b === 0
}

export function clippedHighlight(r: number, g: number, b: number): boolean {
  return r === 255 || g === 255 || b === 255
}

const KEY = '35mm.clipWarning.v1'

export function loadClipWarning(): ClipWarning {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<ClipWarning>) : null
    if (!parsed) return CLIP_OFF
    return { shadows: parsed.shadows === true, highlights: parsed.highlights === true }
  } catch {
    return CLIP_OFF
  }
}

export function saveClipWarning(warning: ClipWarning): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(warning))
  } catch {
    // It holds for this session.
  }
}
