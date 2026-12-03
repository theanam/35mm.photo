import { describe, expect, it } from 'vitest'
import { OVERLAP, TILE, denoisedName, padTo16, ramp, tileStarts } from './tiles'

describe('denoise tiles', () => {
  it('covers the picture end to end with at least the overlap between neighbours', () => {
    for (const size of [100, 512, 513, 1000, 4000, 6000]) {
      const starts = tileStarts(size)
      expect(starts[0]).toBe(0)
      if (size > TILE) expect(starts[starts.length - 1]).toBe(size - TILE)
      for (let i = 1; i < starts.length; i++) {
        expect(starts[i - 1] + TILE - starts[i]).toBeGreaterThanOrEqual(OVERLAP)
      }
    }
  })

  it('weights neighbouring tiles so that every pixel is covered', () => {
    const size = 1400
    const starts = tileStarts(size)
    const total = new Float32Array(size)
    starts.forEach((start, i) => {
      const weights = ramp(TILE, i === 0, i === starts.length - 1)
      for (let t = 0; t < TILE; t++) total[start + t] += weights[t]
    })
    for (const w of total) expect(w).toBeGreaterThan(0.99)
  })

  it('pads to what the network can halve four times', () => {
    expect(padTo16(512)).toBe(512)
    expect(padTo16(500)).toBe(512)
    expect(padTo16(17)).toBe(32)
  })

  it('names the result after the photo', () => {
    expect(denoisedName('IMG_0412.CR3')).toBe('IMG_0412-denoised.png')
  })
})
