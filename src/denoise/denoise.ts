import { attachExif } from '../io/exif-write'
import type { Orientation } from '../io/exif'
import type { DenoiseReply, DenoiseRequest, DenoiseTiming } from './denoise-worker'
import { denoisedName } from './tiles'

/**
 * PROTOTYPE — the main-thread side of AI denoise: hand a photo to the worker,
 * get back a file. Like a stack, the result is a new photo rather than a
 * stage of this one's edits; that is the cheapest shape in which the model's
 * speed and quality can be judged, not a decision about where it belongs.
 */

export function denoiseModelUrl(): string {
  return new URL('models/nafnet-w32-hiso-fp16.onnx', new URL(import.meta.env.BASE_URL, self.location.href)).href
}

/** Whether this browser has WebGPU at all; the worker checks the rest. */
export function canDenoise(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator
}

let worker: Worker | null = null
/** The picture the worker is holding, denoised, ready to be blended again. */
let heldKey: string | null = null

function getWorker(): Worker {
  if (!worker) worker = new Worker(new URL('./denoise-worker.ts', import.meta.url), { type: 'module' })
  return worker
}

export function disposeDenoiser(): void {
  worker?.terminate()
  worker = null
  heldKey = null
}

/** A tile is under a second on a GPU; a minute of nothing is a hang. */
const SILENCE_TIMEOUT_MS = 120_000

export interface DenoiseResult {
  file: File
  timing: DenoiseTiming
}

export interface DenoiseInput {
  /** Identifies the photo; a repeat with the same key only re-blends. */
  key: string
  /** The original file, for its name and EXIF. */
  file: File
  /** A bitmap this call may consume. */
  bitmap: () => Promise<ImageBitmap>
  orientation: Orientation
  strength: number
}

export async function denoisePhoto(
  input: DenoiseInput,
  onProgress: (stage: 'loading' | 'denoising' | 'encoding', fraction: number) => void,
): Promise<DenoiseResult> {
  const active = getWorker()
  const id = crypto.randomUUID()
  const bitmap = heldKey === input.key ? undefined : await input.bitmap()

  const reply = await new Promise<Extract<DenoiseReply, { ok: true }>>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      active.removeEventListener('message', onMessage)
    }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        disposeDenoiser()
        reject(new Error('the denoiser stopped responding'))
      }, SILENCE_TIMEOUT_MS)
    }
    const onMessage = (event: MessageEvent<DenoiseReply>) => {
      const data = event.data
      if (data.id !== id) return
      if ('stage' in data) {
        arm()
        onProgress(data.stage, data.fraction)
        return
      }
      stop()
      if (data.ok) resolve(data)
      else {
        heldKey = null
        reject(new Error(data.error))
      }
    }

    arm()
    active.addEventListener('message', onMessage)
    const request: DenoiseRequest = {
      id,
      key: input.key,
      modelUrl: denoiseModelUrl(),
      bitmap,
      orientation: input.orientation,
      strength: input.strength,
    }
    active.postMessage(request, bitmap ? [bitmap] : [])
  })
  heldKey = input.key

  const { width, height } = reply.timing
  const tagged = await attachExif(reply.blob, 'png', input.file, { width, height })
  const file = new File([tagged], denoisedName(input.file.name), { type: 'image/png', lastModified: Date.now() })
  return { file, timing: reply.timing }
}
