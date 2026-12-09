import { describe, expect, it } from 'vitest'
import { CLIP_OFF, clipWarningOn, clippedHighlight, clippedShadow, toggleClipWarning } from './clipping'
import { FINISH_FRAG } from '../shaders/finish.glsl'

describe('the clipping warning', () => {
  it('is off until asked for', () => {
    expect(clipWarningOn(CLIP_OFF)).toBe(false)
  })

  it('turns both on from off, as J does', () => {
    expect(toggleClipWarning(CLIP_OFF)).toEqual({ shadows: true, highlights: true })
  })

  it('turns both off when either is showing', () => {
    expect(toggleClipWarning({ shadows: true, highlights: true })).toEqual(CLIP_OFF)
    expect(toggleClipWarning({ shadows: true, highlights: false })).toEqual(CLIP_OFF)
    expect(toggleClipWarning({ shadows: false, highlights: true })).toEqual(CLIP_OFF)
  })

  it('counts as on with only one of the two showing', () => {
    expect(clipWarningOn({ shadows: false, highlights: true })).toBe(true)
    expect(clipWarningOn({ shadows: true, highlights: false })).toBe(true)
  })
})

describe('what counts as clipped', () => {
  it('is a shadow only when every channel is at nought', () => {
    expect(clippedShadow(0, 0, 0)).toBe(true)
    expect(clippedShadow(0, 0, 1)).toBe(false)
    expect(clippedShadow(3, 0, 0)).toBe(false)
  })

  it('is a highlight as soon as one channel is at the top', () => {
    expect(clippedHighlight(255, 255, 255)).toBe(true)
    expect(clippedHighlight(255, 10, 40)).toBe(true)
    expect(clippedHighlight(254, 254, 254)).toBe(false)
  })

  it('is painted by the shader on the same terms', () => {
    // The paint is decided on the float before it is written as a byte, so the
    // thresholds are the half-steps either side of 0 and 255.
    expect(FINISH_FRAG).toContain('uClipShadows')
    expect(FINISH_FRAG).toContain('uClipHighlights')
    expect(FINISH_FRAG).toContain('0.5 / 255.0')
    expect(FINISH_FRAG).toContain('254.5 / 255.0')
  })
})
