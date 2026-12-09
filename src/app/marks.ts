import type { Frame, FrameFlag } from '../editor/edit-stack/types'

/**
 * Stars and flags: what a photographer says about a photo before editing it.
 * They are Lightroom's, key for key — 1 to 5 for stars and 0 to clear them,
 * P to pick, X to reject, U to unflag, and Shift with any of them to move on
 * to the next photo — because culling is done by hand memory, and a hand that
 * has learned those keys should not have to learn others.
 *
 * A mark is a fact about the photo, not an edit to it: it is not in the edit
 * stack, not on the undo list, and it does not make a photo "edited".
 */

export const MAX_RATING = 5

export interface Marks {
  /** 1..5; absent for no stars. */
  rating?: number
  flag?: FrameFlag
}

/** A change to make: `rating: 0` and `flag: null` clear. */
export interface MarkChange {
  rating?: number
  flag?: FrameFlag | null
}

export function clampRating(rating: number): number {
  if (!Number.isFinite(rating)) return 0
  return Math.min(MAX_RATING, Math.max(0, Math.round(rating)))
}

/** The marks a photo carries after a change, with nothing stored for "none". */
export function applyMark(marks: Marks, change: MarkChange): Marks {
  const next: Marks = {}
  const rating = change.rating === undefined ? (marks.rating ?? 0) : clampRating(change.rating)
  const flag = change.flag === undefined ? marks.flag : (change.flag ?? undefined)
  if (rating > 0) next.rating = rating
  if (flag) next.flag = flag
  return next
}

export function isMarked(marks: Marks): boolean {
  return (marks.rating ?? 0) > 0 || marks.flag !== undefined
}

/**
 * Which photos a key or a click on the marks applies to: the selection when
 * there is one, otherwise the photo that is open.
 */
export function markTargets(selection: string[], activeFrameId: string | null): string[] {
  if (selection.length) return selection
  return activeFrameId ? [activeFrameId] : []
}

/**
 * What a click on a star asks for. The star already lit as the last one takes
 * the rating off, as it does in Lightroom: there is no "zero" star to click.
 */
export function ratingForClick(current: number | undefined, star: number): number {
  return (current ?? 0) === star ? 0 : star
}

/** The same for a flag button: pressing the one that is on turns it off. */
export function flagForClick(current: FrameFlag | undefined, flag: FrameFlag): FrameFlag | null {
  return current === flag ? null : flag
}

export interface MarkKey {
  change: MarkChange
  /** Shift was held: move to the next photo once the mark is made. */
  advance: boolean
}

/**
 * The mark a key press asks for, or null if it is not one of the marking keys.
 *
 * Digits are read from `code`, not `key`: with Shift held a "1" arrives as "!"
 * on one keyboard and as something else on the next, and Shift is exactly when
 * these keys are most used.
 */
export function markForKey(event: { key: string; code: string; shiftKey: boolean }): MarkKey | null {
  const advance = event.shiftKey
  const digit = /^(?:Digit|Numpad)([0-5])$/.exec(event.code)
  if (digit) return { change: { rating: Number(digit[1]) }, advance }
  switch (event.key.toLowerCase()) {
    case 'p':
      return { change: { flag: 'pick' }, advance }
    case 'x':
      return { change: { flag: 'reject' }, advance }
    case 'u':
      return { change: { flag: null }, advance }
    default:
      return null
  }
}

/** The photo after `id` in the strip as drawn, or null at the end of it. */
export function nextInStrip(order: string[], id: string | null): string | null {
  const at = id ? order.indexOf(id) : -1
  if (at === -1 || at + 1 >= order.length) return null
  return order[at + 1]
}

/** One step along the strip as drawn; null when there is nowhere to go. */
export function stepInStrip(order: string[], id: string | null, direction: 1 | -1): string | null {
  const at = id ? order.indexOf(id) : -1
  if (at === -1) return null
  return order[at + direction] ?? null
}

export type FlagFilter = 'pick' | 'none' | 'reject'

export interface MarkFilter {
  /** Show photos with at least this many stars; 0 shows all. */
  minRating: number
  /** The flag states to show. Empty means no filtering by flag. */
  flags: FlagFilter[]
}

export const NO_MARK_FILTER: MarkFilter = { minRating: 0, flags: [] }

export const FLAG_FILTER_LABEL: Record<FlagFilter, string> = {
  pick: 'Picked',
  none: 'Unflagged',
  reject: 'Rejected',
}

export function isMarkFiltering(filter: MarkFilter): boolean {
  return filter.minRating > 0 || filter.flags.length > 0
}

export function passesMarks(frame: Marks, filter: MarkFilter): boolean {
  if ((frame.rating ?? 0) < filter.minRating) return false
  if (!filter.flags.length) return true
  return filter.flags.includes(frame.flag ?? 'none')
}

export function toggleFlagFilter(filter: MarkFilter, flag: FlagFilter): MarkFilter {
  const flags = filter.flags.includes(flag) ? filter.flags.filter((f) => f !== flag) : [...filter.flags, flag]
  return { ...filter, flags }
}

/** "3 stars", "1 star", "No stars" — for labels a screen reader is given. */
export function describeRating(rating: number | undefined): string {
  const n = rating ?? 0
  if (n === 0) return 'No stars'
  return n === 1 ? '1 star' : `${n} stars`
}

export function describeMarks(marks: Marks): string {
  const parts: string[] = []
  if (marks.flag === 'pick') parts.push('picked')
  if (marks.flag === 'reject') parts.push('rejected')
  if ((marks.rating ?? 0) > 0) parts.push(describeRating(marks.rating).toLowerCase())
  return parts.join(', ')
}

export function countFlag(frames: Pick<Frame, 'flag'>[], flag: FlagFilter): number {
  return frames.filter((f) => (f.flag ?? 'none') === flag).length
}
