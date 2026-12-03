/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/webgpu'
import type { Orientation } from '../io/exif'
import { applyOrientationTransform } from '../io/orient'
import { TILE, padTo16, ramp, tileStarts } from './tiles'

/**
 * PROTOTYPE — learned denoising, off the main thread.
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
  /** Identifies the picture, so a second request can re-blend without re-running. */
  key: string
  modelUrl: string
  /** Absent when asking for a new strength of the picture already denoised. */
  bitmap?: ImageBitmap
  orientation: Orientation
  /** 0..1: how much of the denoised picture replaces the original. */
  strength: number
}

export interface DenoiseTiming {
  width: number
  height: number
  tiles: number
  /** Fetching the weights and compiling the session; zero once warm. */
  loadMs: number
  /** The model alone, summed over tiles. */
  inferMs: number
  /** Everything from the request to the encoded file. */
  totalMs: number
  /** True when the model was not run: only the blend changed. */
  reblended: boolean
}

export type DenoiseReply =
  | { id: string; stage: 'loading' | 'denoising' | 'encoding'; fraction: number }
  | { id: string; ok: true; blob: Blob; timing: DenoiseTiming }
  | { id: string; ok: false; error: string }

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

let session: Promise<ort.InferenceSession> | null = null

function load(modelUrl: string): Promise<ort.InferenceSession> {
  if (session) return session
  const attempt = (async () => {
    const adapter = await (navigator as GpuNavigator).gpu?.requestAdapter({
      powerPreference: 'high-performance',
    })
    if (!adapter) throw new Error('AI denoise needs WebGPU, which this browser does not have.')
    if (!adapter.features.has('shader-f16')) {
      throw new Error('AI denoise needs half-float shaders, which this GPU does not offer.')
    }
    const device = await adapter.requestDevice({
      requiredFeatures: FEATURES.filter((f) => adapter.features.has(f)),
      requiredLimits: Object.fromEntries(LIMITS.map((name) => [name, adapter.limits[name]])),
    })

    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    return ort.InferenceSession.create(modelUrl, {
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

/** The last picture through, so a change of strength costs a blend and not a model run. */
let last: { key: string; width: number; height: number; source: Uint8ClampedArray; clean: Uint8ClampedArray } | null =
  null

/** The picture upright, as bytes. */
function read(bitmap: ImageBitmap, orientation: Orientation) {
  const swap = orientation >= 5
  const width = swap ? bitmap.height : bitmap.width
  const height = swap ? bitmap.width : bitmap.height
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('no 2D context in the worker')
  applyOrientationTransform(ctx, orientation, width, height)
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

async function run(request: DenoiseRequest): Promise<void> {
  const { id, key } = request
  const began = performance.now()
  const report = (stage: 'loading' | 'denoising' | 'encoding', fraction: number) =>
    self.postMessage({ id, stage, fraction } satisfies DenoiseReply)

  let loadMs = 0
  let inferMs = 0
  let tiles = 0
  let reblended = true

  if (request.bitmap) {
    reblended = false
    last = null
    report('loading', 0)
    const model = await load(request.modelUrl)
    loadMs = performance.now() - began

    const { width, height, data } = read(request.bitmap, request.orientation)
    report('denoising', 0)
    const result = await denoise(model, data, width, height, (done, total) => report('denoising', done / total))
    inferMs = result.inferMs
    tiles = result.tiles
    last = { key, width, height, source: data, clean: result.clean }
  }
  if (!last || last.key !== key) throw new Error('the denoised picture is no longer in hand')

  report('encoding', 0)
  const { width, height, source, clean } = last
  const strength = Math.min(1, Math.max(0, request.strength))
  const mixed = new Uint8ClampedArray(clean.length)
  for (let i = 0; i < mixed.length; i += 4) {
    mixed[i] = source[i] + (clean[i] - source[i]) * strength + 0.5
    mixed[i + 1] = source[i + 1] + (clean[i + 1] - source[i + 1]) * strength + 0.5
    mixed[i + 2] = source[i + 2] + (clean[i + 2] - source[i + 2]) * strength + 0.5
    mixed[i + 3] = 255
  }
  const canvas = new OffscreenCanvas(width, height)
  canvas.getContext('2d')?.putImageData(new ImageData(mixed, width, height), 0, 0)
  const blob = await canvas.convertToBlob({ type: 'image/png' })

  const timing: DenoiseTiming = {
    width,
    height,
    tiles,
    loadMs,
    inferMs,
    totalMs: performance.now() - began,
    reblended,
  }
  self.postMessage({ id, ok: true, blob, timing } satisfies DenoiseReply)
}

/**
 * One at a time. `run` awaits the GPU between tiles, so a second request
 * arriving mid-picture would otherwise interleave with the first — two sets
 * of tiles through one session, and `last` describing whichever finished
 * second.
 */
let queue: Promise<void> = Promise.resolve()

self.addEventListener('message', (event: MessageEvent<DenoiseRequest>) => {
  queue = queue.then(() =>
    run(event.data).catch((err) => {
      self.postMessage({
        id: event.data.id,
        ok: false,
        error: err instanceof Error ? err.message : 'could not denoise the photo',
      } satisfies DenoiseReply)
    }),
  )
})
