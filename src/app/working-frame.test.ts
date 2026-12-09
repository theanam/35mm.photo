import { describe, expect, it } from 'vitest'
import { retouchWorking, workingFrameId, type WorkingState } from './working-frame'

const idle: WorkingState = { loading: false, restoring: null, denoiseRun: null, activeFrameId: 'a' }

describe('which thumbnail shows a loader', () => {
  it('shows none when nothing is running', () => {
    expect(workingFrameId(idle)).toBeNull()
  })

  it('marks the open photo while it is developing, upscaling or having its edits applied', () => {
    expect(workingFrameId({ ...idle, loading: true })).toBe('a')
    expect(workingFrameId({ ...idle, restoring: { key: 'a' } })).toBe('a')
  })

  it('marks the photo the denoise is running on, which it names itself', () => {
    expect(workingFrameId({ ...idle, denoiseRun: { frameId: 'a' } })).toBe('a')
    expect(workingFrameId({ ...idle, loading: true, denoiseRun: { frameId: 'b' } })).toBe('b')
  })

  it('marks the open photo while a retouch stroke is planned or healed', () => {
    expect(workingFrameId({ ...idle, retouchPlanning: true })).toBe('a')
    expect(workingFrameId({ ...idle, retouchBusy: true })).toBe('a')
    expect(workingFrameId({ ...idle, retouchPlanning: false, retouchBusy: false })).toBeNull()
  })

  it('counts either half of a heal as the brush working', () => {
    expect(retouchWorking({})).toBe(false)
    expect(retouchWorking({ retouchPlanning: true })).toBe(true)
    expect(retouchWorking({ retouchBusy: true })).toBe(true)
  })

  it('marks nothing when no photo is open', () => {
    expect(workingFrameId({ ...idle, loading: true, activeFrameId: null })).toBeNull()
  })
})
