import { useState } from 'react'
import { Slider, formatPlain } from '../../app/ui/Slider'
import { useEditor } from '../edit-stack/store'
import { canDenoise, denoisePhoto } from '../../denoise/denoise'
import type { DenoiseTiming } from '../../denoise/denoise-worker'

const STAGE_LABEL = { loading: 'Loading the denoiser', denoising: 'Denoising', encoding: 'Finishing' } as const

/** "24.0 MP in 41.2 s — 1.7 s per megapixel", for the prototype's readout. */
function describe(t: DenoiseTiming): string {
  const megapixels = (t.width * t.height) / 1e6
  if (t.reblended) return `Re-blended ${megapixels.toFixed(1)} MP in ${(t.totalMs / 1000).toFixed(1)} s`
  return (
    `${megapixels.toFixed(1)} MP, ${t.tiles} tiles: model ${(t.inferMs / 1000).toFixed(1)} s ` +
    `(${(t.inferMs / 1000 / megapixels).toFixed(2)} s/MP), load ${(t.loadMs / 1000).toFixed(1)} s, ` +
    `total ${(t.totalMs / 1000).toFixed(1)} s`
  )
}

/**
 * PROTOTYPE. Runs NAFNet over the open photo and adds the result to the
 * filmstrip as a new photo, with how long it took — enough to judge whether
 * the model earns its 59 MB before deciding where it belongs in the stack.
 */
function AiDenoise() {
  const photo = useEditor((s) => s.photo)
  const busy = useEditor((s) => s.loading)
  const [strength, setStrength] = useState(100)
  const [timing, setTiming] = useState<DenoiseTiming | null>(null)

  if (!canDenoise()) {
    return <p className="tool__hint">AI denoise needs WebGPU, which this browser does not have.</p>
  }

  const run = async () => {
    const state = useEditor.getState()
    const open = state.photo
    if (!open) return
    useEditor.setState({ loading: true, loadingLabel: STAGE_LABEL.loading, loadingProgress: null, loadingName: open.meta.name })
    try {
      const result = await denoisePhoto(
        {
          key: open.key,
          file: open.file,
          // A copy: the worker consumes what it is sent, and the editor still needs its own.
          bitmap: async () => {
            const source = await state.ensureFullSource()
            if (!source) throw new Error('The photo is no longer open')
            useEditor.setState({ loading: true, loadingLabel: STAGE_LABEL.loading, loadingName: open.meta.name })
            return createImageBitmap(source)
          },
          orientation: open.meta.orientation,
          strength: strength / 100,
        },
        (stage, fraction) =>
          useEditor.setState({
            loadingLabel: STAGE_LABEL[stage],
            loadingProgress: stage === 'denoising' ? fraction : null,
          }),
      )
      setTiming(result.timing)
      console.info('[35mm] AI denoise', result.timing)
      useEditor.setState({ loading: false, loadingLabel: '', loadingProgress: null, loadingName: '' })
      await useEditor.getState().openFiles([{ file: result.file }])
    } catch (err) {
      useEditor.setState({ loading: false, loadingLabel: '', loadingProgress: null, loadingName: '' })
      state.toast(err instanceof Error ? err.message : 'Could not denoise the photo', 'error')
    }
  }

  return (
    <>
      <Slider
        label="AI strength"
        value={strength}
        min={0}
        max={100}
        origin={0}
        resetTo={100}
        format={(v) => formatPlain(v)}
        onChange={setStrength}
      />
      <button className="button button--sm" onClick={run} disabled={busy || !photo}>
        AI denoise (prototype)
      </button>
      <p className="tool__hint">
        Runs a 59 MB model on your GPU and adds the result as a new photo. Run it from the
        original again with another strength and only the blend is redone.
        {timing && (
          <>
            <br />
            <strong>{describe(timing)}</strong>
          </>
        )}
      </p>
    </>
  )
}

export function DetailTool() {
  const edits = useEditor((s) => s.edits)
  const update = useEditor((s) => s.update)

  return (
    <div className="tool">
      <div className="tool__columns">
        <section className="tool__group">
          <header className="tool__group-head">
            <span>Contrast &amp; detail</span>
          </header>
          <Slider
            label="Clarity"
            value={edits.clarity}
            min={-100}
            max={100}
            onChange={(v) => update({ clarity: v }, 'clarity')}
          />
          <Slider
            label="Texture"
            value={edits.texture}
            min={-100}
            max={100}
            onChange={(v) => update({ texture: v }, 'texture')}
          />
          <Slider
            label="Dehaze"
            value={edits.dehaze}
            min={-100}
            max={100}
            onChange={(v) => update({ dehaze: v }, 'dehaze')}
          />
          <Slider
            label="Sharpen"
            value={edits.sharpen}
            min={0}
            max={100}
            origin={0}
            resetTo={0}
            format={(v) => formatPlain(v)}
            onChange={(v) => update({ sharpen: v }, 'sharpen')}
          />
        </section>

        <section className="tool__group">
          <header className="tool__group-head">
            <span>Noise</span>
          </header>
          <Slider
            label="Luma NR"
            value={edits.denoiseLuma}
            min={0}
            max={100}
            origin={0}
            resetTo={0}
            format={(v) => formatPlain(v)}
            onChange={(v) => update({ denoiseLuma: v }, 'denoise-luma')}
          />
          <Slider
            label="Chroma NR"
            value={edits.denoiseChroma}
            min={0}
            max={100}
            origin={0}
            resetTo={0}
            format={(v) => formatPlain(v)}
            onChange={(v) => update({ denoiseChroma: v }, 'denoise-chroma')}
          />
          <AiDenoise />
          <p className="tool__hint">
            These read at 100% zoom. Fitted to the window the preview is downsampled, so
            sharpening looks weaker here than in the exported file.
          </p>
        </section>
      </div>
    </div>
  )
}
