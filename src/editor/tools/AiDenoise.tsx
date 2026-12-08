import { useEffect, useState } from 'react'
import { Slider, formatPlain } from '../../app/ui/Slider'
import { useEditor } from '../edit-stack/store'
import { denoiseSupport, isDenoiseModelCached, probeDenoiseSupport, supportMessage } from '../../denoise/denoise'
import { DEFAULT_STRENGTH } from '../../denoise/inline'
import { MODEL_MB, RUNTIME_MB, costLine, describeStage } from '../../denoise/tiles'
import { isUpscaleModelCached } from '../../upscale/upscale'

/**
 * AI denoise, as it sits in the Detail panel.
 *
 * The two sliders above it are filters: they cost nothing, and they trade
 * noise for detail. This is a model, and it is a different kind of thing to
 * ask for — seconds of GPU, and a download the first time — so it is switched
 * on with a button that says what it will cost, not by nudging a slider that
 * then stops the photo for a quarter of a minute.
 *
 * Once on, the model has run and its picture is kept, so what is left to
 * choose is how much of it to use. That is a slider like the others: it is
 * instant, it is undone with ⌘Z, and taking it to nothing switches the
 * denoise off without throwing the model's work away.
 */
export function AiDenoise() {
  const strength = useEditor((s) => s.edits.aiDenoise)
  const update = useEditor((s) => s.update)
  const refresh = useEditor((s) => s.refreshDenoise)
  const frameId = useEditor((s) => s.photo?.frameId ?? null)
  const width = useEditor((s) => s.photo?.meta.width ?? 0)
  const height = useEditor((s) => s.photo?.meta.height ?? 0)
  const iso = useEditor((s) => s.photo?.meta.iso)
  const done = useEditor((s) => Boolean(s.photo?.denoised))
  const run = useEditor((s) => (s.denoiseRun && s.denoiseRun.frameId === s.photo?.frameId ? s.denoiseRun : null))
  const error = useEditor((s) => (s.denoiseError && s.denoiseError.frameId === s.photo?.frameId ? s.denoiseError.message : null))

  const [support, setSupport] = useState(() => denoiseSupport())
  // Megabytes still to download; null until the caches have been asked.
  const [download, setDownload] = useState<number | null>(null)
  // Where the strength was when the denoise was last switched off here, so
  // switching it back on returns to it rather than to the default.
  const [last, setLast] = useState(DEFAULT_STRENGTH)

  useEffect(() => {
    let live = true
    void probeDenoiseSupport().then((s) => live && setSupport(s))
    return () => {
      live = false
    }
  }, [])

  // Asked again whenever a run ends: that is when the answer changes.
  useEffect(() => {
    let live = true
    void Promise.all([isDenoiseModelCached(), isUpscaleModelCached()]).then(([model, runtime]) => {
      // The WebGPU runtime is the upscaler's too, and arrives with whichever
      // of the two is used first; its own file name is not known here.
      if (live) setDownload(model ? 0 : MODEL_MB + (runtime ? 0 : RUNTIME_MB))
    })
    return () => {
      live = false
    }
  }, [done])

  useEffect(() => {
    if (strength > 0) setLast(strength)
  }, [strength])
  useEffect(() => setLast(DEFAULT_STRENGTH), [frameId])

  const unsupported = supportMessage(support)
  const on = strength > 0

  return (
    <section className="tool__group">
      <header className="tool__group-head">
        <span>AI denoise</span>
        {on ? (
          <button className="link-button" onClick={() => update({ aiDenoise: 0 }, 'ai-denoise')}>
            Turn off
          </button>
        ) : (
          iso !== undefined && <span className="mono tool__note">ISO {iso}</span>
        )}
      </header>

      {unsupported && !on ? (
        <p className="tool__hint">{unsupported}</p>
      ) : !on ? (
        <>
          <button
            className="button ai-denoise__go"
            disabled={!frameId}
            onClick={() => update({ aiDenoise: last }, 'ai-denoise')}
          >
            Denoise this photo
          </button>
          <p className="tool__hint">
            A model that takes the grain out of a high-ISO photo and leaves the detail, where the
            sliders above have to trade one for the other. {frameId && costLine(width, height, download, done)}
          </p>
        </>
      ) : (
        <>
          <Slider
            label="Strength"
            value={strength}
            min={0}
            max={100}
            origin={0}
            resetTo={DEFAULT_STRENGTH}
            format={(v) => formatPlain(v)}
            onChange={(v) => update({ aiDenoise: v }, 'ai-denoise')}
          />
          {error ? (
            <>
              <p className="tool__hint ai-denoise__error" role="alert">
                Not applied: {error}
              </p>
              <button className="button ai-denoise__go" onClick={() => void refresh()}>
                Try again
              </button>
            </>
          ) : run ? (
            <p className="tool__hint" role="status">
              <strong>{describeStage(run.stage, run.fraction)}</strong> The photo shows the denoise as
              soon as it is done; the strength can be set meanwhile.
            </p>
          ) : done ? (
            <p className="tool__hint">
              How much of the model’s picture is mixed into the photo, so moving it is instant. It
              runs before everything else: retouching, the grade and the export all work on the
              cleaned picture. Press <strong>\</strong> to compare with the photo as shot, at 100%.
            </p>
          ) : (
            <p className="tool__hint" role="status">
              <strong>Waiting to run.</strong> {costLine(width, height, download, false)}
            </p>
          )}
        </>
      )}
    </section>
  )
}
