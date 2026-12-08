import type { DenoiseReply, DenoiseRequest, DenoiseTiming } from './denoise-worker'

/**
 * The main-thread side of AI denoise: hand a picture to the worker, get the
 * same picture back with the noise gone. How much of it is used is decided
 * afterwards — see `inline.ts` — so the model runs once per picture and the
 * strength slider costs a blend.
 */

export function denoiseModelUrl(): string {
  return new URL('models/nafnet-w32-hiso-fp16.onnx', new URL(import.meta.env.BASE_URL, self.location.href)).href
}

/** Whether this browser has WebGPU at all; the worker checks the rest. */
export function canDenoise(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator
}

let worker: Worker | null = null

function getWorker(): Worker {
  if (!worker) worker = new Worker(new URL('./denoise-worker.ts', import.meta.url), { type: 'module' })
  return worker
}

export function disposeDenoiser(): void {
  worker?.terminate()
  worker = null
}

/** A tile is under a second on a GPU; two minutes of nothing is a hang. */
const SILENCE_TIMEOUT_MS = 120_000

export interface DenoiseResult {
  /** The picture, denoised in full: the same size and the same way up as it went in. */
  bitmap: ImageBitmap
  timing: DenoiseTiming
}

/** `bitmap` is consumed. */
export function denoiseBitmap(
  bitmap: ImageBitmap,
  onProgress?: (stage: 'loading' | 'denoising', fraction: number) => void,
): Promise<DenoiseResult> {
  const active = getWorker()
  const id = crypto.randomUUID()

  return new Promise<DenoiseResult>((resolve, reject) => {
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
        onProgress?.(data.stage, data.fraction)
        return
      }
      stop()
      if (data.ok) resolve({ bitmap: data.bitmap, timing: data.timing })
      else reject(new Error(data.error))
    }

    arm()
    active.addEventListener('message', onMessage)
    const request: DenoiseRequest = { id, modelUrl: denoiseModelUrl(), bitmap }
    active.postMessage(request, [bitmap])
  })
}
