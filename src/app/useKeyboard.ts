import { useEffect } from 'react'
import { getStripOrder, useEditor } from '../editor/edit-stack/store'
import { LOOKS } from '../editor/presets/looks'
import { pickFiles } from '../io/file-system'
import { stepBrush } from '../retouch/brush'
import { displaySize } from '../editor/gpu/transform'
import { nudgeCrop, swapOrientation, toggleAspectLock } from '../editor/edit-stack/crop-drag'
import { nextGuide } from '../editor/edit-stack/crop-guides'
import { isBrush, stepMaskBrush } from '../editor/edit-stack/brush-mask'
import { toggleClipWarning } from '../editor/edit-stack/clipping'
import { markForKey, markTargets, nextInStrip, stepInStrip } from './marks'

/**
 * The strip as drawn, or the frames as opened when the open photo is not in
 * it — filtered out, or on a layout that draws no strip.
 */
function stripNow(s: { frames: { id: string }[]; activeFrameId: string | null }): string[] {
  const drawn = getStripOrder()
  if (s.activeFrameId && drawn.includes(s.activeFrameId)) return drawn
  return s.frames.map((f) => f.id)
}

/** Keyboard shortcuts, aimed at the habits a Lightroom user already has. */
export function useKeyboard() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Checked rather than cast: a keydown can be dispatched at the window or
      // the document, which have no closest(), and the throw would take every
      // shortcut down with it.
      const target = event.target instanceof Element ? event.target : null
      // Save is claimed before the typing guard below: after touching a slider or
      // a dropdown the focus is on a form field, and a ⌘S that fell through
      // there reached the browser's own save-page dialog.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        const state = useEditor.getState()
        if (state.photo) void state.saveWork('quick')
        return
      }

      // Never steal a key from a field the user is typing in.
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) {
        if (!(event.key === 'Escape')) return
      }

      const s = useEditor.getState()
      const mod = event.metaKey || event.ctrlKey

      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) s.redo()
        else s.undo()
        return
      }
      if (mod && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        void pickFiles().then(s.openFiles)
        return
      }
      if (mod && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        if (s.photo) s.setExportOpen(true)
        return
      }
      if (mod && event.key.toLowerCase() === 'c' && s.dirty()) {
        event.preventDefault()
        s.copyLook()
        return
      }
      if (mod && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        s.pasteLook()
        return
      }
      if (mod) return

      // The retouch brush borrows the bracket keys for its size, as every
      // brush does, and Delete for the spot it has selected.
      // So does the mask brush, while a painted mask is the one selected.
      if (s.activeTool === 'masks' && (event.key === '[' || event.key === ']')) {
        const active = s.edits.masks.find((m) => m.id === s.activeMaskId)
        if (active && isBrush(active)) {
          event.preventDefault()
          s.setMaskBrush({ size: stepMaskBrush(s.maskBrush.size, event.key === ']' ? 1 : -1) })
          return
        }
      }
      if (s.activeTool === 'retouch') {
        if (event.key === '[' || event.key === ']') {
          event.preventDefault()
          s.setRetouchBrush({ size: stepBrush(s.retouchBrush.size, event.key === ']' ? 1 : -1) })
          return
        }
        if ((event.key === 'Delete' || event.key === 'Backspace') && s.activeRetouchId) {
          event.preventDefault()
          s.removeRetouchStroke(s.activeRetouchId)
          return
        }
      }

      // Lightroom's crop keys, while the crop is open: O and ⇧O for the guide,
      // X turns the box on its side, A is the padlock, and the arrows nudge
      // by a pixel of the picture (ten with ⇧) — so while cropping they do
      // not step the filmstrip, which would apply the crop and leave.
      if (s.activeTool === 'crop' && s.photo) {
        const frame = displaySize(s.photo.meta.width, s.photo.meta.height, s.edits.crop.rotate90)
        const step = event.shiftKey ? 10 : 1
        switch (event.key) {
          case 'o':
            event.preventDefault()
            s.setCropGuide(nextGuide(s.cropGuide))
            return
          case 'O':
            event.preventDefault()
            s.setCropGuide(s.cropGuide, s.cropGuideTurn + 1)
            return
          case 'x':
          case 'X':
            event.preventDefault()
            s.updateCrop(swapOrientation(s.edits.crop, frame), 'crop-aspect')
            return
          case 'a':
          case 'A':
            event.preventDefault()
            s.updateCrop(toggleAspectLock(s.edits.crop, frame), 'crop-aspect')
            return
          case 'ArrowLeft':
          case 'ArrowRight':
          case 'ArrowUp':
          case 'ArrowDown': {
            event.preventDefault()
            const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
            const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
            s.updateCrop(nudgeCrop(s.edits.crop, dx / frame.width, dy / frame.height), 'crop-nudge')
            return
          }
          default:
            break
        }
      }

      // Stars and flags, on Lightroom's keys. After the crop's, which has
      // its own use for X while it is open.
      const mark = markForKey(event)
      if (mark && s.activeFrameId) {
        event.preventDefault()
        s.setMarks(markTargets(s.selection, s.activeFrameId), mark.change)
        if (mark.advance) {
          const next = nextInStrip(stripNow(s), s.activeFrameId)
          if (next) void s.selectFrame(next)
        }
        return
      }

      switch (event.key) {
        case '\\':
          event.preventDefault()
          s.setSplit(!s.splitCompare)
          break
        case 'c':
        case 'C':
          event.preventDefault()
          s.openTool('crop')
          break
        case 'm':
        case 'M':
          event.preventDefault()
          s.openTool('masks')
          break
        case 'q':
        case 'Q':
          // Lightroom's key for spot removal.
          event.preventDefault()
          if (s.photo) s.openTool('retouch')
          break
        case 'Escape':
          // The open tool owns Escape while it is open.
          if (s.exportOpen) s.setExportOpen(false)
          break
        case 'j':
        case 'J':
          // Lightroom's key: show where the shadows and highlights clip.
          s.setClipWarning(toggleClipWarning(s.clipWarning))
          break
        case 'f':
        case 'F':
          s.setZoom('fit')
          break
        case 'z':
        case 'Z':
          // Lightroom's zoom key: between the whole photo and its pixels. The
          // digits it might have had are the star ratings.
          s.setZoom(s.zoom === 'fit' ? 1 : 'fit')
          break
        case 'ArrowLeft':
        case 'ArrowRight': {
          // Step through the filmstrip, in the order it is drawn.
          const next = stepInStrip(stripNow(s), s.activeFrameId, event.key === 'ArrowRight' ? 1 : -1)
          if (next) {
            event.preventDefault()
            void s.selectFrame(next)
          }
          break
        }
        case '[':
        case ']': {
          // Cycle looks.
          const ids = [null, ...LOOKS.map((l) => l.id)]
          const at = ids.indexOf(s.edits.look.id)
          const next = (at + (event.key === ']' ? 1 : -1) + ids.length) % ids.length
          s.applyLook(ids[next])
          break
        }
        default:
          break
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
