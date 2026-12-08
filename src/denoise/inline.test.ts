import { describe, expect, it } from 'vitest'
import { defaultEdits } from '../editor/edit-stack/defaults'
import { buildStack, hasDetailEdits, withHidden } from '../editor/edit-stack/summary'
import { applySyncScope } from '../editor/edit-stack/sync'
import { upscaleSignature } from '../upscale/region'
import { supportFrom, supportMessage } from './denoise'
import { DEFAULT_STRENGTH, denoiseFrameKey, denoiseMix, denoisedSource, type DenoisedView } from './inline'

/** Stand-ins: at the two ends of the slider nothing is drawn, only lent. */
const original = { width: 4, height: 2 } as ImageBitmap
const view = { clean: { width: 4, height: 2 }, preview: { width: 4, height: 2 } } as DenoisedView

describe('AI denoise as an edit', () => {
  it('is off in a fresh stack', () => {
    expect(defaultEdits().aiDenoise).toBe(0)
    expect(hasDetailEdits(defaultEdits())).toBe(false)
  })

  it('reads the slider as a mix between 0 and 1', () => {
    expect(denoiseMix({ aiDenoise: 0 })).toBe(0)
    expect(denoiseMix({ aiDenoise: 35 })).toBeCloseTo(0.35)
    expect(denoiseMix({ aiDenoise: 100 })).toBe(1)
    expect(denoiseMix({ aiDenoise: 140 })).toBe(1)
    expect(denoiseMix({ aiDenoise: -5 })).toBe(0)
    // A record written before the slider existed has no number here.
    expect(denoiseMix({ aiDenoise: undefined as unknown as number })).toBe(0)
  })

  it('lends the original when off, or when the model has not run', () => {
    expect(denoisedSource(original, view, { aiDenoise: 0 }).bitmap).toBe(original)
    expect(denoisedSource(original, null, { aiDenoise: 80 }).bitmap).toBe(original)
  })

  it('lends the model’s picture at full strength, without a copy to close', () => {
    const borrowed = denoisedSource(original, view, { aiDenoise: 100 })
    expect(borrowed.bitmap).toBe(view.clean)
    // Nothing to throw: releasing a lent picture must not close it.
    expect(() => borrowed.release()).not.toThrow()
  })

  it('caches heals apart for each mix, and under the plain name when off', () => {
    expect(denoiseFrameKey('frame-1', { aiDenoise: 0 })).toBe('frame-1')
    const half = denoiseFrameKey('frame-1', { aiDenoise: 50 })
    const full = denoiseFrameKey('frame-1', { aiDenoise: 100 })
    expect(half).not.toBe('frame-1')
    expect(full).not.toBe(half)
    expect(denoiseFrameKey('frame-2', { aiDenoise: 50 })).not.toBe(half)
  })

  it('counts as a detail edit, with a chip that names it', () => {
    const edits = { ...defaultEdits(), aiDenoise: 70 }
    expect(hasDetailEdits(edits)).toBe(true)
    const chip = buildStack(edits, null).find((c) => c.id === 'detail')
    expect(chip?.value).toBe('AI denoise 70')
    expect(chip?.off?.(edits)).toMatchObject({ aiDenoise: 0 })
  })

  it('goes with the detail chip when its eye is shut', () => {
    const edits = { ...defaultEdits(), aiDenoise: 70, sharpen: 20 }
    expect(withHidden(edits, ['detail'], null).aiDenoise).toBe(0)
  })

  it('syncs with the detail group and not without it', () => {
    const source = { ...defaultEdits(), aiDenoise: 45 }
    expect(applySyncScope(defaultEdits(), source, ['detail']).aiDenoise).toBe(45)
    expect(applySyncScope(defaultEdits(), source, ['light']).aiDenoise).toBe(0)
  })

  it('rebuilds the upscaled view when the mix changes, since the model reads the denoised picture', () => {
    const edits = { ...defaultEdits(), upscale: 2 as const }
    expect(upscaleSignature({ ...edits, aiDenoise: 40 })).not.toBe(upscaleSignature(edits))
  })
})

describe('whether this machine can denoise', () => {
  const adapter = (features: string[]) => ({ features: { has: (name: string) => features.includes(name) } })

  it('needs an adapter, and half-float shaders on it', () => {
    expect(supportFrom(null)).toBe('no-webgpu')
    expect(supportFrom(undefined)).toBe('no-webgpu')
    expect(supportFrom(adapter([]))).toBe('no-f16')
    expect(supportFrom(adapter(['shader-f16']))).toBe('ready')
  })

  it('says which of the two is missing, and nothing when neither is', () => {
    expect(supportMessage('ready')).toBeNull()
    expect(supportMessage('no-webgpu')).toMatch(/WebGPU/)
    expect(supportMessage('no-f16')).toMatch(/half-float/)
  })

  it('starts the strength short of everything the model gives', () => {
    expect(DEFAULT_STRENGTH).toBeGreaterThan(0)
    expect(DEFAULT_STRENGTH).toBeLessThan(100)
  })
})
