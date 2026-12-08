import { describe, expect, it } from 'vitest'
import { Cancellations, OVERLAP, TILE, costLine, describeSeconds, describeStage, estimateSeconds, padTo16, ramp, tileStarts } from './tiles'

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
})

describe('saying what a denoise costs', () => {
  it('estimates a little under a second per megapixel, and never less than one', () => {
    expect(estimateSeconds(4592, 3448)).toBeCloseTo(14.2, 0)
    expect(estimateSeconds(200, 200)).toBe(1)
    expect(estimateSeconds(9504, 6336)).toBeGreaterThan(50)
  })

  it('rounds a wait to what the estimate is good for', () => {
    expect(describeSeconds(0.2)).toBe('about 1 s')
    expect(describeSeconds(14.2)).toBe('about 14 s')
    expect(describeSeconds(54)).toBe('about 1 min')
    expect(describeSeconds(130)).toBe('about 2 min')
  })

  it('says how long, and what is downloaded only when something is', () => {
    expect(costLine(4592, 3448, 86, false)).toBe(
      'Takes about 14 s for this 16 MP photo, on your GPU. Downloads 86 MB the first time.',
    )
    expect(costLine(4592, 3448, 0, false)).toBe('Takes about 14 s for this 16 MP photo, on your GPU.')
    // Not yet known is not the same as nothing: no claim either way.
    expect(costLine(4592, 3448, null, false)).not.toMatch(/Downloads/)
    expect(costLine(2000, 1500, 0, false)).toMatch(/this 3 MP photo/)
    expect(costLine(1600, 1100, 0, false)).toMatch(/this 1\.8 MP photo/)
  })

  it('promises no wait once the model has run on the photo', () => {
    expect(costLine(4592, 3448, 59, true)).toMatch(/instant/)
    expect(costLine(4592, 3448, 59, true)).not.toMatch(/Downloads|Takes/)
  })

  it('names each stage of the wait, with a figure only where one is known', () => {
    expect(describeStage('downloading', 0.4)).toBe('Downloading the denoiser 40%')
    expect(describeStage('downloading', null)).toBe('Downloading the denoiser…')
    expect(describeStage('starting', null)).toBe('Starting the denoiser…')
    expect(describeStage('denoising', 0.426)).toBe('Denoising 43%')
    expect(describeStage('denoising', 1.2)).toBe('Denoising 100%')
  })
})

describe('calling a run off', () => {
  it('remembers a cancellation that arrives before its request has started', () => {
    const cancellations = new Cancellations()
    expect(cancellations.has('a')).toBe(false)
    cancellations.cancel('a')
    expect(cancellations.has('a')).toBe(true)
    expect(cancellations.has('b')).toBe(false)
  })

  it('forgets a request once it is over, so the set does not grow with every photo', () => {
    const cancellations = new Cancellations()
    cancellations.cancel('a')
    cancellations.settle('a')
    expect(cancellations.has('a')).toBe(false)
    cancellations.settle('never-cancelled')
  })
})
