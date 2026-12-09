import { describe, expect, it } from 'vitest'
import {
  NO_MARK_FILTER,
  applyMark,
  clampRating,
  countFlag,
  describeMarks,
  describeRating,
  flagForClick,
  isMarkFiltering,
  isMarked,
  markForKey,
  markTargets,
  nextInStrip,
  passesMarks,
  ratingForClick,
  stepInStrip,
  toggleFlagFilter,
} from './marks'

const key = (key: string, code = '', shiftKey = false) => ({ key, code, shiftKey })

describe('applying a mark', () => {
  it('sets stars and leaves the flag alone, and the other way round', () => {
    expect(applyMark({ flag: 'pick' }, { rating: 3 })).toEqual({ rating: 3, flag: 'pick' })
    expect(applyMark({ rating: 4 }, { flag: 'reject' })).toEqual({ rating: 4, flag: 'reject' })
  })

  it('stores nothing for no stars and no flag', () => {
    expect(applyMark({ rating: 4, flag: 'pick' }, { rating: 0 })).toEqual({ flag: 'pick' })
    expect(applyMark({ rating: 4, flag: 'pick' }, { flag: null })).toEqual({ rating: 4 })
    expect(applyMark({ rating: 2 }, { rating: 0 })).toEqual({})
  })

  it('keeps a rating inside one to five', () => {
    expect(clampRating(9)).toBe(5)
    expect(clampRating(-2)).toBe(0)
    expect(clampRating(2.6)).toBe(3)
    expect(clampRating(Number.NaN)).toBe(0)
    expect(applyMark({}, { rating: 12 })).toEqual({ rating: 5 })
  })

  it('knows a marked photo from an unmarked one', () => {
    expect(isMarked({})).toBe(false)
    expect(isMarked({ rating: 0 })).toBe(false)
    expect(isMarked({ rating: 1 })).toBe(true)
    expect(isMarked({ flag: 'reject' })).toBe(true)
  })
})

describe('what a mark applies to', () => {
  it('is the selection when there is one', () => {
    expect(markTargets(['a', 'b'], 'c')).toEqual(['a', 'b'])
  })

  it('is the open photo otherwise, and nothing with no photo open', () => {
    expect(markTargets([], 'c')).toEqual(['c'])
    expect(markTargets([], null)).toEqual([])
  })
})

describe('clicking the controls', () => {
  it('clears the rating when its own last star is clicked', () => {
    expect(ratingForClick(3, 3)).toBe(0)
    expect(ratingForClick(3, 2)).toBe(2)
    expect(ratingForClick(undefined, 5)).toBe(5)
  })

  it('turns a flag off when its own button is pressed', () => {
    expect(flagForClick('pick', 'pick')).toBeNull()
    expect(flagForClick('pick', 'reject')).toBe('reject')
    expect(flagForClick(undefined, 'pick')).toBe('pick')
  })
})

describe("Lightroom's marking keys", () => {
  it('rates on one to five and clears on zero', () => {
    expect(markForKey(key('3', 'Digit3'))).toEqual({ change: { rating: 3 }, advance: false })
    expect(markForKey(key('0', 'Digit0'))).toEqual({ change: { rating: 0 }, advance: false })
    expect(markForKey(key('5', 'Numpad5'))).toEqual({ change: { rating: 5 }, advance: false })
  })

  it('leaves six to nine alone', () => {
    expect(markForKey(key('6', 'Digit6'))).toBeNull()
    expect(markForKey(key('9', 'Numpad9'))).toBeNull()
  })

  it('reads a shifted digit by where the key is, and moves on', () => {
    expect(markForKey(key('!', 'Digit1', true))).toEqual({ change: { rating: 1 }, advance: true })
    expect(markForKey(key('$', 'Digit4', true))).toEqual({ change: { rating: 4 }, advance: true })
  })

  it('picks on P, rejects on X and unflags on U, in either case', () => {
    expect(markForKey(key('p', 'KeyP'))).toEqual({ change: { flag: 'pick' }, advance: false })
    expect(markForKey(key('x', 'KeyX'))).toEqual({ change: { flag: 'reject' }, advance: false })
    expect(markForKey(key('u', 'KeyU'))).toEqual({ change: { flag: null }, advance: false })
    expect(markForKey(key('P', 'KeyP', true))).toEqual({ change: { flag: 'pick' }, advance: true })
  })

  it('is not interested in any other key', () => {
    expect(markForKey(key('c', 'KeyC'))).toBeNull()
    expect(markForKey(key('ArrowRight', 'ArrowRight'))).toBeNull()
    expect(markForKey(key('[', 'BracketLeft'))).toBeNull()
  })
})

describe('moving along the strip', () => {
  const order = ['a', 'b', 'c']

  it('goes to the next photo as drawn', () => {
    expect(nextInStrip(order, 'a')).toBe('b')
    expect(stepInStrip(order, 'b', 1)).toBe('c')
    expect(stepInStrip(order, 'b', -1)).toBe('a')
  })

  it('stops at either end', () => {
    expect(nextInStrip(order, 'c')).toBeNull()
    expect(stepInStrip(order, 'a', -1)).toBeNull()
    expect(stepInStrip(order, 'c', 1)).toBeNull()
  })

  it('goes nowhere from a photo that is not in the strip', () => {
    expect(nextInStrip(order, 'z')).toBeNull()
    expect(nextInStrip(order, null)).toBeNull()
    expect(stepInStrip(order, 'z', 1)).toBeNull()
  })
})

describe('filtering by marks', () => {
  it('shows everything with no filter', () => {
    expect(isMarkFiltering(NO_MARK_FILTER)).toBe(false)
    expect(passesMarks({}, NO_MARK_FILTER)).toBe(true)
    expect(passesMarks({ flag: 'reject' }, NO_MARK_FILTER)).toBe(true)
  })

  it('shows a rating and everything above it', () => {
    const three = { minRating: 3, flags: [] }
    expect(isMarkFiltering(three)).toBe(true)
    expect(passesMarks({ rating: 3 }, three)).toBe(true)
    expect(passesMarks({ rating: 5 }, three)).toBe(true)
    expect(passesMarks({ rating: 2 }, three)).toBe(false)
    expect(passesMarks({}, three)).toBe(false)
  })

  it('shows any of the flag states asked for', () => {
    const keepers = { minRating: 0, flags: ['pick' as const, 'none' as const] }
    expect(passesMarks({ flag: 'pick' }, keepers)).toBe(true)
    expect(passesMarks({}, keepers)).toBe(true)
    expect(passesMarks({ flag: 'reject' }, keepers)).toBe(false)
  })

  it('asks for both when both are set', () => {
    const best = { minRating: 4, flags: ['pick' as const] }
    expect(passesMarks({ rating: 5, flag: 'pick' }, best)).toBe(true)
    expect(passesMarks({ rating: 5 }, best)).toBe(false)
    expect(passesMarks({ rating: 3, flag: 'pick' }, best)).toBe(false)
  })

  it('toggles a flag state in and out of the filter', () => {
    const on = toggleFlagFilter(NO_MARK_FILTER, 'pick')
    expect(on.flags).toEqual(['pick'])
    expect(toggleFlagFilter(on, 'reject').flags).toEqual(['pick', 'reject'])
    expect(toggleFlagFilter(on, 'pick').flags).toEqual([])
    expect(NO_MARK_FILTER.flags).toEqual([])
  })

  it('counts photos in each flag state', () => {
    const frames = [{ flag: 'pick' as const }, {}, {}, { flag: 'reject' as const }]
    expect(countFlag(frames, 'pick')).toBe(1)
    expect(countFlag(frames, 'none')).toBe(2)
    expect(countFlag(frames, 'reject')).toBe(1)
  })
})

describe('saying a mark in words', () => {
  it('counts stars', () => {
    expect(describeRating(undefined)).toBe('No stars')
    expect(describeRating(1)).toBe('1 star')
    expect(describeRating(4)).toBe('4 stars')
  })

  it('names the flag and the stars together', () => {
    expect(describeMarks({ flag: 'pick', rating: 3 })).toBe('picked, 3 stars')
    expect(describeMarks({ flag: 'reject' })).toBe('rejected')
    expect(describeMarks({})).toBe('')
  })
})
