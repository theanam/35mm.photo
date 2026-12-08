/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu'
import { Cancellations, TILE, padTo16, ramp, tileStarts } from './tiles'

/**
 * Learned denoising, off the main thread.
 *
 * NAFNet (Chen et al., ECCV 2022) at width 32: a U-shaped stack of
 * convolutions with no activation functions, trained on pairs of noisy and
 * clean photographs. It takes RGB in 0..1 and returns the same picture with
 * the noise gone. WebGPU only: at sixteen billion multiply-adds per 256²
 * there is no CPU path worth offering.
 *
 * The weights are fp16, which needs the GPU's `shader-f16` feature. The
 * device is requested here rather than left to the runtime so that a GPU
 * without it fails with a sentence instead of a shader compile error.
 */

export interface DenoiseRequest {
  id: string
  modelUrl: string
  /** The picture as stored. Consumed: the worker closes it. */
  bitmap: ImageBitmap
}

export interface DenoiseTiming {
  width: number
  height: number
  tiles: number
  /** Fetching the weights and compiling the session; zero once warm. */
  loadMs: number
  /** The model alone, summed over tiles. */
  inferMs: number
  /** Everything from the request to the finished picture. */
  totalMs: number
}

/**
 * What the wait is for. The weights are only downloaded once, and the session
 * only started once a visit, so most runs go straight to the last of these.
 * `fraction` is null where there is nothing to count: a download whose length
 * the server did not give, and the start, which the runtime does not report.
 */
export type DenoiseStage = 'downloading' | 'starting' | 'denoising'

/** Call off a request, running or still queued. It answers with `cancelled`. */
export interface DenoiseCancel {
  cancel: string
}

export type DenoiseReply =
  | { id: string; stage: DenoiseStage; fraction: number | null }
  /** The picture with the noise gone, the same size and the same way up as it came. */
  | { id: string; ok: true; bitmap: ImageBitmap; timing: DenoiseTiming }
  | { id: string; ok: false; error: string; cancelled?: boolean }

/** The slice of WebGPU used here; the DOM lib does not describe it. */
interface Adapter {
  features: { has(name: string): boolean }
  limits: Record<string, number>
  requestDevice(descriptor: object): Promise<object>
}
type GpuNavigator = WorkerNavigator & {
  gpu?: { requestAdapter(options?: object): Promise<Adapter | null> }
}

const FEATURES = ['shader-f16', 'subgroups', 'timestamp-query']
const LIMITS = [
  'maxBindGroups',
  'maxComputeWorkgroupStorageSize',
  'maxComputeWorkgroupsPerDimension',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
]

/**
 * The weights, counted as they arrive: at 59 MB they are the longest wait the
 * feature has, and the only one that depends on somebody's connection. The
 * service worker keeps them once fetched, so this is counted once.
 */
async function fetchWeights(modelUrl: string, onProgress: (fraction: number | null) => void): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(modelUrl)
  } catch {
    throw new Error('The denoising model could not be downloaded. Check the connection and try again.')
  }
  // A host that answers every unknown path with its front page says 200 for
  // a file it does not have; a page is not a model, whatever the status.
  const page = (response.headers.get('content-type') ?? '').includes('text/html')
  if (!response.ok || page) {
    throw new Error(
      response.status === 404 || page
        ? 'The denoising model is not on this site.'
        : `The denoising model could not be downloaded (${response.status}).`,
    )
  }

  const length = Number(response.headers.get('content-length'))
  if (!response.body || !Number.isFinite(length) || length <= 0) {
    onProgress(null)
    return new Uint8Array(await response.arrayBuffer())
  }

  const bytes = new Uint8Array(length)
  const reader = response.body.getReader()
  let at = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    // More than the server said was coming is not the file that was asked for.
    if (at + value.length > length) throw new Error('The denoising model did not download cleanly. Try again.')
    bytes.set(value, at)
    at += value.length
    onProgress(at / length)
  }
  if (at !== length) throw new Error('The denoising model did not download cleanly. Try again.')
  return bytes
}

let session: Promise<ort.InferenceSession> | null = null

function load(
  modelUrl: string,
  report: (stage: DenoiseStage, fraction: number | null) => void,
): Promise<ort.InferenceSession> {
  if (session) return session
  const attempt = (async () => {
    // The GPU is asked first: one that cannot run the model should say so
    // before 59 MB has been fetched to find out.
    const adapter = await (navigator as GpuNavigator).gpu?.requestAdapter({
      powerPreference: 'high-performance',
    })
    if (!adapter) throw new Error('AI denoise needs WebGPU, which this browser does not have.')
    if (!adapter.features.has('shader-f16')) {
      throw new Error('AI denoise needs half-float shaders, which this GPU does not have.')
    }
    const device = await adapter.requestDevice({
      requiredFeatures: FEATURES.filter((f) => adapter.features.has(f)),
      requiredLimits: Object.fromEntries(LIMITS.map((name) => [name, adapter.limits[name]])),
    })

    report('downloading', 0)
    const weights = await fetchWeights(modelUrl, (fraction) => report('downloading', fraction))

    report('starting', null)
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    return ort.InferenceSession.create(weights, {
      executionProviders: [{ name: 'webgpu', preferredLayout: 'NCHW', device: device as never }],
      graphOptimizationLevel: 'all',
    })
  })()
  attempt.catch(() => {
    if (session === attempt) session = null
  })
  session = attempt
  return attempt
}

/** The picture as bytes, the way up it is stored. */
function read(bitmap: ImageBitmap) {
  const { width, height } = bitmap
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('no 2D context in the worker')
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return { width, height, data: ctx.getImageData(0, 0, width, height).data }
}

async function denoise(
  model: ort.InferenceSession,
  source: Uint8ClampedArray,
  W: number,
  H: number,
  onTile: (done: number, total: number) => void,
  stopped: () => boolean,
): Promise<{ clean: Uint8ClampedArray; tiles: number; inferMs: number }> {
  const xs = tileStarts(W)
  const ys = tileStarts(H)
  const winW = Math.min(TILE, W)
  const winH = Math.min(TILE, H)
  // A picture smaller than a tile is padded out by repeating its last row and
  // column, which the network reads as more of the same rather than an edge.
  const tw = padTo16(winW)
  const th = padTo16(winH)
  const plane = tw * th
  const input = new Float32Array(3 * plane)

  const clean = new Uint8ClampedArray(W * H * 4)
  // Weighted sums for one row of tiles; rows above the next tile are final.
  const band = new Float32Array(W * winH * 4)
  const inputName = model.inputNames[0]
  const outputName = model.outputNames[0]
  const total = xs.length * ys.length
  let done = 0
  let inferMs = 0

  for (let r = 0; r < ys.length; r++) {
    const wy = ys[r]
    const ry = ramp(winH, r === 0, r === ys.length - 1)

    for (let c = 0; c < xs.length; c++) {
      // Between tiles is the only place a run can stop: the GPU has the one
      // in hand until it answers.
      if (stopped()) throw new Cancelled()
      const wx = xs[c]
      const rx = ramp(winW, c === 0, c === xs.length - 1)

      for (let y = 0; y < th; y++) {
        const row = (wy + Math.min(y, winH - 1)) * W + wx
        for (let x = 0; x < tw; x++) {
          const i = (row + Math.min(x, winW - 1)) * 4
          const o = y * tw + x
          input[o] = source[i] / 255
          input[plane + o] = source[i + 1] / 255
          input[2 * plane + o] = source[i + 2] / 255
        }
      }

      const began = performance.now()
      const result = await model.run({ [inputName]: new ort.Tensor('float32', input, [1, 3, th, tw]) })
      const tensor = result[outputName]
      const out = (await tensor.getData()) as Float32Array
      tensor.dispose()
      inferMs += performance.now() - began

      for (let y = 0; y < winH; y++) {
        for (let x = 0; x < winW; x++) {
          const w = ry[y] * rx[x]
          const o = y * tw + x
          const a = (y * W + wx + x) * 4
          band[a] += out[o] * w
          band[a + 1] += out[plane + o] * w
          band[a + 2] += out[2 * plane + o] * w
          band[a + 3] += w
        }
      }
      onTile(++done, total)
    }

    // Everything above the next row of tiles has had its last contribution.
    const rows = r === ys.length - 1 ? winH : ys[r + 1] - wy
    const at = wy * W * 4
    for (let p = 0; p < W * rows * 4; p += 4) {
      const w = band[p + 3]
      clean[at + p] = (band[p] / w) * 255 + 0.5
      clean[at + p + 1] = (band[p + 1] / w) * 255 + 0.5
      clean[at + p + 2] = (band[p + 2] / w) * 255 + 0.5
      clean[at + p + 3] = 255
    }
    band.copyWithin(0, W * rows * 4)
    band.fill(0, W * (winH - rows) * 4)
  }

  return { clean, tiles: total, inferMs }
}

class Cancelled extends Error {}

const cancellations = new Cancellations()

async function run(request: DenoiseRequest): Promise<void> {
  const { id } = request
  if (cancellations.has(id)) {
    request.bitmap.close()
    throw new Cancelled()
  }
  const began = performance.now()
  const report = (stage: DenoiseStage, fraction: number | null) =>
    self.postMessage({ id, stage, fraction } satisfies DenoiseReply)

  let model: ort.InferenceSession
  try {
    model = await load(request.modelUrl, report)
  } catch (err) {
    request.bitmap.close()
    throw err
  }
  const loadMs = performance.now() - began
  if (cancellations.has(id)) {
    request.bitmap.close()
    throw new Cancelled()
  }

  const { width, height, data } = read(request.bitmap)
  report('denoising', 0)
  const result = await denoise(model, data, width, height, (done, total) => report('denoising', done / total), () => cancellations.has(id))
  const bitmap = await createImageBitmap(new ImageData(result.clean as Uint8ClampedArray<ArrayBuffer>, width, height))

  const timing: DenoiseTiming = {
    width,
    height,
    tiles: result.tiles,
    loadMs,
    inferMs: result.inferMs,
    totalMs: performance.now() - began,
  }
  self.postMessage({ id, ok: true, bitmap, timing } satisfies DenoiseReply, [bitmap])
}

/**
 * One at a time. `run` awaits the GPU between tiles, so a second request
 * arriving mid-picture would otherwise interleave with the first — two sets
 * of tiles through one session.
 */
let queue: Promise<void> = Promise.resolve()

self.addEventListener('message', (event: MessageEvent<DenoiseRequest | DenoiseCancel>) => {
  const message = event.data
  if ('cancel' in message) {
    cancellations.cancel(message.cancel)
    return
  }
  queue = queue.then(() =>
    run(message)
      .catch((err) => {
        self.postMessage({
          id: message.id,
          ok: false,
          cancelled: err instanceof Cancelled || undefined,
          error: err instanceof Cancelled ? 'cancelled' : err instanceof Error ? err.message : 'could not denoise the photo',
        } satisfies DenoiseReply)
      })
      .finally(() => cancellations.settle(message.id)),
  )
})
