import { useEffect, useMemo, useRef, useState } from 'react'
import { getOpenedFile, useEditor } from '../editor/edit-stack/store'
import { defaultRawDevelop } from '../editor/edit-stack/defaults'
import { STACK_MODES, stackModeInfo, type StackMode } from '../stack/modes'
import type { StackInput, StackProgress } from '../stack/stack'
import * as db from '../storage/indexeddb'

const STAGE_TEXT: Record<StackProgress['stage'], string> = {
  developing: 'Opening',
  aligning: 'Aligning',
  merging: 'Merging',
  encoding: 'Finishing',
}

/**
 * How far along the whole run is, from how far along one stage is. Opening
 * the frames is most of the wait for raws and almost none of it for JPEGs;
 * a third is the honest middle.
 */
function overall(progress: StackProgress): number {
  switch (progress.stage) {
    case 'developing': return 0.3 * progress.fraction
    case 'aligning': return 0.3 + 0.1 * progress.fraction
    case 'merging': return 0.4 + 0.5 * progress.fraction
    case 'encoding': return 0.92
  }
}

/**
 * Merge the selected photos into one.
 *
 * A stack is not an edit to any of its frames, so it does not live in any of
 * their edit stacks: it makes a new photo, which lands in the filmstrip
 * beside them and is graded like anything else.
 */
export function StackDialog() {
  const open = useEditor((s) => s.stackOpen)
  const setOpen = useEditor((s) => s.setStackOpen)
  const selection = useEditor((s) => s.selection)
  const frames = useEditor((s) => s.frames)
  const openFiles = useEditor((s) => s.openFiles)
  const clearSelection = useEditor((s) => s.clearSelection)
  const toast = useEditor((s) => s.toast)

  const [mode, setMode] = useState<StackMode>('exposure')
  // Null until touched: each mode has its own answer, and switching modes
  // should bring that answer along unless the choice was made by hand.
  const [alignChoice, setAlignChoice] = useState<boolean | null>(null)
  const [progress, setProgress] = useState<StackProgress | null>(null)
  const abort = useRef<AbortController | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const busy = progress !== null
  const align = alignChoice ?? stackModeInfo(mode).alignByDefault

  // In the order the strip holds them, which for a bracket is the order shot.
  const chosen = useMemo(() => frames.filter((f) => selection.includes(f.id)), [frames, selection])

  useEffect(() => {
    if (!open) return
    setAlignChoice(null)
    panelRef.current?.focus()
  }, [open])

  const close = () => {
    abort.current?.abort()
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !abort.current) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null

  const run = async () => {
    const controller = new AbortController()
    abort.current = controller
    setProgress({ stage: 'developing', fraction: 0 })
    try {
      const inputs: StackInput[] = []
      for (const frame of chosen) {
        const opened = getOpenedFile(frame.id)
        if (!opened) continue
        // A raw is developed the way it opens in the editor, so the frames
        // of the stack are the pictures already seen, not a second opinion.
        const saved = await db.loadEdits(frame.id)
        inputs.push({ file: opened.file, raw: { ...defaultRawDevelop(), ...saved?.edits?.raw } })
      }

      // Loaded on demand, with its worker: nobody who never stacks pays for it.
      const { stackFiles } = await import('../stack/stack')
      // Read when the run starts, not when the dialog opened: an earlier stack
      // of these same frames may have landed in the strip since.
      const taken = useEditor.getState().frames.map((f) => f.meta.name)
      const result = await stackFiles(inputs, { mode, align, taken }, setProgress, controller.signal)

      setOpen(false)
      clearSelection()
      await openFiles([{ file: result.file }])
      toast(
        `Stacked ${inputs.length} photos into ${result.file.name}. Export it, or save a project, to keep it.`,
      )
      if (result.unaligned > 0) {
        toast(
          result.unaligned === 1
            ? 'One frame could not be lined up with the rest and was used as shot.'
            : `${result.unaligned} frames could not be lined up with the rest and were used as shot.`,
          'warn',
        )
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'StackCancelled')) {
        toast(err instanceof Error ? err.message : 'Could not stack those photos', 'error')
      }
    } finally {
      abort.current = null
      setProgress(null)
    }
  }

  const stageLine = progress
    ? progress.stage === 'developing' && progress.frame
      ? `${STAGE_TEXT.developing} ${progress.frame} of ${progress.frames}`
      : STAGE_TEXT[progress.stage]
    : ''

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Stack photos">
      <div className="modal__scrim" onClick={() => !busy && setOpen(false)} />
      <div className="modal__panel" ref={panelRef} tabIndex={-1}>
        <header className="modal__header">
          <h2>Stack photos</h2>
          <button className="icon-button" onClick={close} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="modal__body">
          <p className="modal__note">
            Merge the <strong>{chosen.length}</strong> selected photos into one new photo. The
            originals are left as they are.
          </p>

          <div className="stack__modes" role="radiogroup" aria-label="How to stack">
            {STACK_MODES.map((m) => (
              <label key={m.id} className="stack__mode" data-on={mode === m.id || undefined}>
                <input
                  type="radio"
                  name="stack-mode"
                  checked={mode === m.id}
                  disabled={busy}
                  onChange={() => setMode(m.id)}
                />
                <span className="stack__mode-text">
                  <span className="stack__mode-name">
                    {m.label}
                    <span className="stack__mode-input">{m.input}</span>
                  </span>
                  <span className="stack__mode-blurb">{m.blurb}</span>
                </span>
              </label>
            ))}
          </div>

          <label className="sync__group">
            <input
              type="checkbox"
              checked={align}
              disabled={busy}
              onChange={(e) => setAlignChoice(e.target.checked)}
            />
            <span>Align the frames first</span>
          </label>
          <p className="modal__note stack__hint">
            {mode === 'lighten'
              ? 'Leave off for star and light trails: the movement between frames is the picture.'
              : 'For a bracket shot from the hand, and for the change of framing as a lens refocuses. The result is trimmed to what every frame covers.'}
          </p>

          {progress && (
            <div className="stack__progress" role="status" aria-live="polite">
              <span>{stageLine}…</span>
              <div className="batchbar__track" aria-hidden>
                <span style={{ width: `${Math.round(overall(progress) * 100)}%` }} />
              </div>
            </div>
          )}
        </div>

        <footer className="modal__footer">
          <div className="modal__spacer" />
          {/* Stopping leaves the dialog up: the likely next move is another mode. */}
          <button className="button" onClick={busy ? () => abort.current?.abort() : close}>
            {busy ? 'Stop' : 'Cancel'}
          </button>
          <button className="button button--accent" onClick={run} disabled={busy || chosen.length < 2}>
            {busy ? 'Stacking…' : `Stack ${chosen.length}`}
          </button>
        </footer>
      </div>
    </div>
  )
}
