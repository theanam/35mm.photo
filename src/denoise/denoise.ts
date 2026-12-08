import type { DenoiseCancel, DenoiseReply, DenoiseRequest, DenoiseStage, DenoiseTiming } from './denoise-worker'

export type { DenoiseStage }

/**
 * The main-thread side of AI denoise: hand a picture to the worker, get the
 * same picture back with the noise gone. How much of it is used is decided
 * afterwards — see `inline.ts` — so the model runs once per picture and the
 * strength slider costs a blend.
 */

export function denoiseModelUrl(): string {
  return new URL('models/nafnet-w32-hiso-fp16.onnx', new URL(import.meta.env.BASE_URL, self.location.href)).href
}

/**
 * Whether this machine can run the model, and if not, which of the two things
 * it needs is missing: WebGPU itself, or the GPU's half-float shaders, which
 * the fp16 weights are computed in.
 */
export type DenoiseSupport = 'ready' | 'no-webgpu' | 'no-f16'

/** The one WebGPU call made here, typed locally: the DOM lib has no WebGPU types. */
type GpuNavigator = Navigator & {
  gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> }
}

/** What an adapter, or the lack of one, says about support. Apart so it can be tested. */
export function supportFrom(adapter: { features: { has(name: string): boolean } } | null | undefined): DenoiseSupport {
  if (!adapter) return 'no-webgpu'
  return adapter.features.has('shader-f16') ? 'ready' : 'no-f16'
}

let probed: DenoiseSupport | undefined
let probing: Promise<DenoiseSupport> | null = null

/**
 * The guess, before the GPU has been asked: `navigator.gpu` is there with
 * WebGPU switched off, so its presence is only grounds for optimism.
 */
export function denoiseSupport(): DenoiseSupport {
  if (probed) return probed
  return typeof navigator !== 'undefined' && (navigator as GpuNavigator).gpu ? 'ready' : 'no-webgpu'
}

/** The answer, asked of the GPU once. The worker checks again for itself. */
export function probeDenoiseSupport(): Promise<DenoiseSupport> {
  if (probed) return Promise.resolve(probed)
  if (!probing) {
    probing = (async () => {
      try {
        probed = supportFrom(await (navigator as GpuNavigator).gpu?.requestAdapter())
      } catch {
        probed = 'no-webgpu'
      }
      return probed
    })()
  }
  return probing
}

/** A sentence for each way a machine can fall short, for wherever the control would be. */
export function supportMessage(support: DenoiseSupport): string | null {
  if (support === 'no-webgpu') return 'AI denoise runs on WebGPU, which this browser does not have.'
  if (support === 'no-f16') return 'AI denoise needs half-float shaders, which this GPU does not have.'
  return null
}

let warm = false

/** Whether the weights are already on this machine, so the control can say what the first run costs. */
export async function isDenoiseModelCached(): Promise<boolean> {
  if (warm) return true
  if (typeof caches === 'undefined') return false
  try {
    return Boolean(await caches.match(denoiseModelUrl()))
  } catch {
    return false
  }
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

/**
 * A tile is under a second on a GPU, and a download reports as it arrives;
 * two minutes of nothing from either is a hang.
 */
const SILENCE_TIMEOUT_MS = 120_000

export interface DenoiseResult {
  /** The picture, denoised in full: the same size and the same way up as it went in. */
  bitmap: ImageBitmap
  timing: DenoiseTiming
}

/** The run was called off through its signal: not a failure, and nothing to report. */
export class DenoiseCancelled extends Error {
  constructor() {
    super('the denoise was cancelled')
    this.name = 'DenoiseCancelled'
  }
}

/**
 * `bitmap` is consumed. Aborting `signal` stops the run at the next tile and
 * rejects with `DenoiseCancelled` at once, without waiting for the worker.
 */
export function denoiseBitmap(
  bitmap: ImageBitmap,
  onProgress?: (stage: DenoiseStage, fraction: number | null) => void,
  signal?: AbortSignal,
): Promise<DenoiseResult> {
  const active = getWorker()
  const id = crypto.randomUUID()

  return new Promise<DenoiseResult>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      active.removeEventListener('message', onMessage)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      stop()
      active.postMessage({ cancel: id } satisfies DenoiseCancel)
      reject(new DenoiseCancelled())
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
      if (data.ok) {
        warm = true
        resolve({ bitmap: data.bitmap, timing: data.timing })
      }
      else reject(new Error(data.error))
    }

    if (signal?.aborted) {
      bitmap.close()
      reject(new DenoiseCancelled())
      return
    }
    signal?.addEventListener('abort', onAbort)
    arm()
    active.addEventListener('message', onMessage)
    const request: DenoiseRequest = { id, modelUrl: denoiseModelUrl(), bitmap }
    active.postMessage(request, [bitmap])
  })
}
