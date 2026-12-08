import { developSource } from '../io/develop'
import { attachExif } from '../io/exif-write'
import type { RawDevelopState } from '../editor/edit-stack/types'
import { stackLimit, stackName, type StackMode } from './modes'
import type { StackReply, StackRequest, StackStage } from './stack-worker'

/**
 * The main-thread side of stacking: develop each frame as it would open,
 * hand the lot to the worker, and wrap what comes back as a file — which is
 * what makes the result a photo like any other, with its own edits, undo and
 * export, rather than a special case every other part of the app must know.
 */

export interface StackInput {
  file: File
  /** The develop settings this frame opens with, for a raw. */
  raw: RawDevelopState
}

export interface StackOptions {
  mode: StackMode
  align: boolean
  /** Names the result must not share: the photos already in the filmstrip. */
  taken?: string[]
}

export interface StackProgress {
  stage: 'developing' | StackStage
  /** 0–1 through the stage. */
  fraction: number
  /** Which frame, while developing. */
  frame?: number
  frames?: number
}

export interface StackResult {
  file: File
  width: number
  height: number
  /** Frames no trustworthy alignment was found for, used as shot. */
  unaligned: number
}

export class StackCancelled extends Error {
  constructor() {
    super('Stacking was stopped')
    this.name = 'StackCancelled'
  }
}

/** Minutes, on a large stack — but every strip reports, so silence this long is a hang. */
const SILENCE_TIMEOUT_MS = 180_000

export async function stackFiles(
  inputs: StackInput[],
  options: StackOptions,
  onProgress: (progress: StackProgress) => void,
  signal: AbortSignal,
): Promise<StackResult> {
  const cancelled = () => {
    if (signal.aborted) throw new StackCancelled()
  }

  const frames: StackRequest['frames'] = []
  const release = () => {
    for (const frame of frames) frame.bitmap.close()
  }

  try {
    for (const [index, input] of inputs.entries()) {
      cancelled()
      onProgress({ stage: 'developing', fraction: index / inputs.length, frame: index + 1, frames: inputs.length })
      const { bitmap, meta } = await developSource(input.file, input.raw)
      frames.push({ bitmap, orientation: meta.orientation })

      // Said after the first frame rather than the last: a stack that will not
      // fit should not cost a develop of every raw in it to find out.
      if (index === 0) {
        const limit = stackLimit(inputs.length, bitmap.width, bitmap.height)
        if (limit) throw new Error(limit)
      }
    }
    cancelled()
  } catch (err) {
    release()
    throw err
  }

  const worker = new Worker(new URL('./stack-worker.ts', import.meta.url), { type: 'module' })
  const id = crypto.randomUUID()

  try {
    const reply = await new Promise<Extract<StackReply, { ok: true }>>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const arm = () => {
        clearTimeout(timer)
        timer = setTimeout(() => reject(new Error('the stack stopped responding')), SILENCE_TIMEOUT_MS)
      }
      const settle = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        settle()
        reject(new StackCancelled())
      }

      worker.addEventListener('message', (event: MessageEvent<StackReply>) => {
        const data = event.data
        if (data.id !== id) return
        if ('stage' in data) {
          arm()
          onProgress({ stage: data.stage, fraction: data.fraction })
          return
        }
        settle()
        if (data.ok) resolve(data)
        else reject(new Error(data.error))
      })
      worker.addEventListener('error', (event) => {
        settle()
        // Almost always memory: the worker died rather than threw.
        reject(new Error(event.message || 'the stack ran out of memory — try fewer photos'))
      })
      signal.addEventListener('abort', onAbort)

      arm()
      const request: StackRequest = { id, mode: options.mode, align: options.align, frames }
      worker.postMessage(request, frames.map((f) => f.bitmap))
    })

    // The first frame's camera and lens travel with the result, so the lens
    // profile and the info panel still know what took the picture.
    const tagged = await attachExif(reply.blob, 'png', inputs[0].file, {
      width: reply.width,
      height: reply.height,
    })
    const file = new File([tagged], stackName(inputs[0].file.name, options.mode, options.taken), {
      type: 'image/png',
      lastModified: Date.now(),
    })
    return { file, width: reply.width, height: reply.height, unaligned: reply.unaligned }
  } finally {
    // Not kept warm: the worker is holding every frame of the stack, and
    // ending it is the one sure way to give all of that back.
    worker.terminate()
    release()
  }
}
