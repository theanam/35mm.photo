/**
 * The ways a set of frames can become one picture. Each is what a camera's
 * bracketing mode, or a burst, was shot *for*.
 */
export type StackMode = 'exposure' | 'focus' | 'mean' | 'median' | 'lighten'

export interface StackModeInfo {
  id: StackMode
  label: string
  /** What goes in. */
  input: string
  /** What comes out, and why you would want it. */
  blurb: string
  /** Appended to the first frame's name to name the result. */
  suffix: string
  /** Whether frames are registered against each other unless told otherwise. */
  alignByDefault: boolean
}

export const STACK_MODES: StackModeInfo[] = [
  {
    id: 'exposure',
    label: 'Exposure',
    input: 'An exposure bracket',
    blurb: 'Takes each part of the scene from the frame that exposed it best, so the sky and the shadows both hold.',
    suffix: 'hdr',
    alignByDefault: true,
  },
  {
    id: 'focus',
    label: 'Focus',
    input: 'A focus bracket',
    blurb: 'Takes each part of the scene from the frame where it is sharpest, for depth no single aperture gives.',
    suffix: 'focus',
    alignByDefault: true,
  },
  {
    id: 'mean',
    label: 'Average',
    input: 'A burst of one scene',
    blurb: 'Averages the frames: noise falls away, and moving water or cloud smooths as a long exposure would.',
    suffix: 'average',
    alignByDefault: true,
  },
  {
    id: 'median',
    label: 'Median',
    input: 'A burst with things passing through',
    blurb: 'Keeps what most frames agree on, so people and cars that crossed the scene are gone. Best with five or more.',
    suffix: 'median',
    alignByDefault: true,
  },
  {
    id: 'lighten',
    label: 'Lighten',
    input: 'A sequence from a tripod',
    blurb: 'Keeps the brightest each pixel ever was: star trails, light trails, fireworks.',
    suffix: 'lighten',
    // The whole point is what moved; lining the frames up would undo it.
    alignByDefault: false,
  },
]

export function stackModeInfo(mode: StackMode): StackModeInfo {
  return STACK_MODES.find((m) => m.id === mode) ?? STACK_MODES[0]
}

/**
 * `IMG_0412.CR3` stacked for exposure is `IMG_0412-hdr.png`.
 *
 * `taken` is the names already in the filmstrip. A bracket shot as raw and
 * JPEG, or stacked twice in one mode, would otherwise make two photos with
 * one name, and the second export would land on the first: the later one is
 * numbered instead, `IMG_0412-hdr-2.png`. Names are compared without case,
 * as the file systems they are headed for compare them.
 */
export function stackName(firstName: string, mode: StackMode, taken: Iterable<string> = []): string {
  const dot = firstName.lastIndexOf('.')
  const stem = dot > 0 ? firstName.slice(0, dot) : firstName
  const base = `${stem}-${stackModeInfo(mode).suffix}`
  const used = new Set<string>()
  for (const name of taken) used.add(name.toLowerCase())
  let name = `${base}.png`
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.png`
  return name
}

/**
 * How much picture a stack may hold at once, across all its frames. Every
 * frame is decoded and kept for the whole run, at four bytes a pixel, in a
 * browser tab: 320 MP is thirteen 24 MP frames, or five from a 60 MP body.
 */
export const MAX_STACK_PIXELS = 320_000_000
export const MAX_STACK_FRAMES = 40

/** A sentence saying why these frames cannot be stacked, or null if they can. */
export function stackLimit(count: number, width: number, height: number): string | null {
  if (count < 2) return 'A stack needs at least two photos.'
  if (count > MAX_STACK_FRAMES) return `A stack can hold up to ${MAX_STACK_FRAMES} photos at once.`
  const most = Math.floor(MAX_STACK_PIXELS / (width * height))
  if (count > most) {
    const megapixels = Math.round((width * height) / 1e6)
    return `At ${megapixels} MP a stack can hold up to ${Math.max(most, 1)} photos — select fewer and stack again.`
  }
  return null
}
