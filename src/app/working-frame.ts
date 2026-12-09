/**
 * Which photo in the filmstrip has something long-running being done to it,
 * so its thumbnail can say so.
 *
 * The card over the viewport says what is happening and how far along it is,
 * but only for the photo that is open and only while the viewport is being
 * looked at. The strip is where the photos are told apart, and a wait of a
 * quarter of a minute should be visible there too — most of all for a denoise,
 * which carries on for the photo it was asked of.
 */
export interface WorkingState {
  /** A develop, an upscale or a denoise of the open photo. */
  loading: boolean
  /** The open photo's heals or subject maps being made good after an open. */
  restoring: { key: string } | null
  /** The denoising model at work, and on which photo. */
  denoiseRun: { frameId: string } | null
  /** A retouch stroke being planned, or its pixels being healed. */
  retouchPlanning?: boolean
  retouchBusy?: boolean
  activeFrameId: string | null
}

/** The retouch brush has work in hand: finding a source, or healing from it. */
export function retouchWorking(state: { retouchPlanning?: boolean; retouchBusy?: boolean }): boolean {
  return Boolean(state.retouchPlanning || state.retouchBusy)
}

export function workingFrameId(state: WorkingState): string | null {
  // The denoise names its photo; everything else is about the open one.
  if (state.denoiseRun) return state.denoiseRun.frameId
  if (state.loading || state.restoring || retouchWorking(state)) return state.activeFrameId
  return null
}
