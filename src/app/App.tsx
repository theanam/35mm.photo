import { useEffect } from 'react'
import { TopBar } from './TopBar'
import { Toolbar } from './Toolbar'
import { ToolPanel } from './ToolPanel'
import { Filmstrip } from './Filmstrip'
import { Viewport } from './Viewport'
import { BottomBar } from './BottomBar'
import { RightRail } from './RightRail'
import { IdleRail } from './IdleRail'
import { EmptyState } from './EmptyState'
import { LoadingOverlay } from './LoadingOverlay'
import { ExportDialog } from './ExportDialog'
import { AboutDialog } from './AboutDialog'
import { SyncDialog } from './SyncDialog'
import { StackDialog } from './StackDialog'
import { ExifDialog } from './ExifDialog'
import { ResetDialog } from './ResetDialog'
import { BatchBar } from './BatchBar'
import { Tour } from './tour/Tour'
import { Toasts } from './Toasts'
import { useKeyboard } from './useKeyboard'
import { useDropTarget } from './useDropTarget'
import { useLayout } from './useLayout'
import { Splitter } from './Splitter'
import { useIsPhone } from './phone/useLayoutMode'
import { PhoneShell } from './phone/PhoneShell'
import { useEditor } from '../editor/edit-stack/store'
import { LOOKS } from '../editor/presets/looks'
import { warmLuts } from '../editor/presets/lutCache'
import { storageBlocked, storageStale } from '../storage/indexeddb'

export function App() {
  const photo = useEditor((s) => s.photo)
  const activeTool = useEditor((s) => s.activeTool)
  const isPhone = useIsPhone()
  const viewScale = useEditor((s) => s.viewScale)
  const fitScale = useEditor((s) => s.fitScale)
  const dragging = useDropTarget()
  const layout = useLayout()
  useKeyboard()

  // Build the LUTs up front; the first click on a look should not wait for one.
  // Imported presets come out of IndexedDB first, so their swatches fill in at
  // the same time as the built-ins rather than a beat later.
  useEffect(() => {
    warmLuts(LOOKS.map((l) => l.id))
    void useEditor.getState().loadPresets().then(() => {
      warmLuts(useEditor.getState().presets.map((p) => p.id))
      void useEditor.getState().loadFramePresets()
      // Loading presets is the first thing to touch storage, so by now we know
      // whether it opened. The top bar promises edits are being saved; if they
      // are not, that has to be said rather than discovered later.
      if (storageBlocked()) {
        useEditor
          .getState()
          .toast(
            'Another tab has 35mm open, so this one cannot save edits. Close it and reload.',
            'warn',
          )
      }
      // A tab left open across an update. It looks like it is working and it is
      // not saving a thing, which is the one storage failure worth interrupting
      // for.
      if (storageStale()) {
        useEditor
          .getState()
          .toast('35mm was updated in another tab. Reload this one to keep saving edits.', 'warn')
      }
    })
  }, [])

  // Nothing leaves the machine, but unsaved work is still worth a prompt.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!useEditor.getState().dirty()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  /*
   * A hard branch, not a class on one tree that CSS hides half of.
   *
   * Both trees mounted at once would mean two live WebGL contexts on top of
   * the viewport's — the look previews build their own renderer — on exactly
   * the device with the least GPU memory to spare. The effects above stay
   * shared: they are about the document, not the layout.
   */
  if (isPhone) return <PhoneShell />

  return (
    <div className="app" data-dragging={dragging || undefined} style={layout.style}>
      <TopBar />

      {photo && <Toolbar />}

      <div className="app__body">
        <Filmstrip />
        <Splitter
          side="left"
          label="Resize the filmstrip"
          onResize={layout.setStrip}
          onReset={() => layout.setStrip(undefined)}
        />

        {photo ? (
          <>
            <main className="app__center">
              <Viewport />
              <LoadingOverlay />
              <BottomBar scale={viewScale} fitScale={fitScale} />
            </main>
            <Splitter
              side="right"
              label="Resize the panels"
              onResize={layout.setRail}
              onReset={() => layout.setRail(undefined)}
            />
            {/* One column, two things it can show. A tool takes the rail
                over rather than a band off the top of the picture, so the
                viewport is the same height whatever is open. */}
            <div className="rail-dock" data-tool={activeTool ?? undefined}>
              <RightRail />
              <ToolPanel />
            </div>
          </>
        ) : (
          <>
            <main className="app__center app__center--empty">
              <EmptyState dragging={dragging} />
              <LoadingOverlay />
            </main>
            <Splitter
              side="right"
              label="Resize the panels"
              onResize={layout.setRail}
              onReset={() => layout.setRail(undefined)}
            />
            <IdleRail />
          </>
        )}
      </div>

      {dragging && (
        <div className="drop-veil" aria-hidden>
          <span>Drop to open</span>
        </div>
      )}

      <ExportDialog />
      <AboutDialog />
      <SyncDialog />
      <StackDialog />
      <ExifDialog />
      <ResetDialog />
      <BatchBar />
      <Tour />
      <Toasts />
    </div>
  )
}
