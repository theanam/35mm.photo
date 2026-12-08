import { useState } from 'react'
import { Slider, formatPlain } from '../../app/ui/Slider'
import { IconEye } from '../../app/ui/icons'
import { useEditor } from '../edit-stack/store'
import type { GradeZone, GradeZoneId } from '../edit-stack/types'
import { ColorWheel } from './ColorWheel'
import { zoneTouched } from './wheel-geometry'

const ZONE_LABEL: Record<GradeZoneId, string> = {
  shadows: 'Shadows',
  midtones: 'Midtones',
  highlights: 'Highlights',
  global: 'Global',
}

/** What the panel is showing: all three wheels at once, or one zone large. */
type View = 'three' | GradeZoneId

const VIEWS: View[] = ['three', 'shadows', 'midtones', 'highlights', 'global']
const VIEW_TITLE: Record<View, string> = { three: 'All three wheels', ...ZONE_LABEL }
/** The order the three wheels are laid out in: midtones above, as Lightroom has them. */
const THREE: GradeZoneId[] = ['midtones', 'shadows', 'highlights']

/**
 * Colour grading, laid out as Lightroom's panel is.
 *
 * The model underneath was always Lightroom's — three zones and a global one,
 * each a hue, a saturation and a luminance, with a balance and a blending —
 * and its presets import into it. What it lacked was the face: somebody
 * coming from Lightroom looks for three wheels and drags a point, and three
 * sliders a zone, one zone at a time, is a different instrument. So this is
 * that panel: the Adjust row to choose between all three wheels and one zone
 * large, a luminance slider and a hold-to-hide eye under each wheel, and
 * Blending and Balance beneath.
 */
export function ColorGradeTool() {
  const grade = useEditor((s) => s.edits.colorGrade)
  const update = useEditor((s) => s.update)
  const setPeek = useEditor((s) => s.setGradePeek)
  const [view, setView] = useState<View>('three')

  const set = (zone: GradeZoneId, patch: Partial<GradeZone>, key: string) => {
    update({ colorGrade: { ...grade, [zone]: { ...grade[zone], ...patch } } }, `${key}-${zone}`)
  }

  const wheel = (zone: GradeZoneId) => (
    <ColorWheel
      label={ZONE_LABEL[zone]}
      value={grade[zone]}
      onChange={(v) => set(zone, v, 'grade-wheel')}
      onReset={() => set(zone, { hue: 0, sat: 0 }, 'grade-wheel-reset')}
    />
  )

  /** Held down, the photo is shown without this zone. Nothing is changed by looking. */
  const eye = (zone: GradeZoneId) => (
    <button
      className="grade-eye"
      disabled={!zoneTouched(grade, zone)}
      title={`Hold to see the photo without the ${ZONE_LABEL[zone].toLowerCase()} grade`}
      aria-label={`Hold to see the photo without the ${ZONE_LABEL[zone].toLowerCase()} grade`}
      onPointerDown={() => setPeek(zone)}
      onPointerUp={() => setPeek(null)}
      onPointerLeave={() => setPeek(null)}
      onPointerCancel={() => setPeek(null)}
      onBlur={() => setPeek(null)}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') setPeek(zone)
      }}
      onKeyUp={() => setPeek(null)}
    >
      <IconEye size={14} />
    </button>
  )

  return (
    <div className="tool">
      <div className="grade-adjust" role="radiogroup" aria-label="Adjust">
        <span className="grade-adjust__label">Adjust</span>
        {VIEWS.map((v) => (
          <button
            key={v}
            className="grade-adjust__view"
            role="radio"
            aria-checked={view === v}
            aria-label={VIEW_TITLE[v]}
            title={VIEW_TITLE[v]}
            data-active={view === v || undefined}
            // The mark under a zone's button: that zone is doing something.
            data-touched={(v !== 'three' && zoneTouched(grade, v)) || undefined}
            onClick={() => setView(v)}
          >
            <span className="grade-adjust__icon" data-view={v} aria-hidden />
          </button>
        ))}
      </div>

      {view === 'three' ? (
        <div className="grade-wheels">
          {THREE.map((zone) => (
            <section key={zone} className="grade-wheels__zone" data-zone={zone}>
              <button className="grade-wheels__name" onClick={() => setView(zone)} title={`Show ${ZONE_LABEL[zone].toLowerCase()} large`}>
                {ZONE_LABEL[zone]}
              </button>
              {wheel(zone)}
              <div className="grade-lum">
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={grade[zone].lum}
                  aria-label={`${ZONE_LABEL[zone]} luminance`}
                  title={`Luminance ${grade[zone].lum > 0 ? '+' : ''}${grade[zone].lum} · double-click to reset`}
                  onChange={(event) => set(zone, { lum: Number(event.target.value) }, 'grade-lum')}
                  onDoubleClick={() => set(zone, { lum: 0 }, 'grade-lum')}
                />
                {eye(zone)}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <section className="tool__group grade-single">
          <header className="tool__group-head">
            <span>{ZONE_LABEL[view]}</span>
            {eye(view)}
          </header>
          {wheel(view)}
          <Slider
            label="Hue"
            value={grade[view].hue}
            min={0}
            max={360}
            origin={0}
            format={(v) => formatPlain(v)}
            onChange={(v) => set(view, { hue: v }, 'grade-hue')}
          />
          <Slider
            label="Saturation"
            value={grade[view].sat}
            min={0}
            max={100}
            origin={0}
            format={(v) => formatPlain(v)}
            onChange={(v) => set(view, { sat: v }, 'grade-sat')}
          />
          <Slider
            label="Luminance"
            value={grade[view].lum}
            min={-100}
            max={100}
            onChange={(v) => set(view, { lum: v }, 'grade-lum')}
          />
        </section>
      )}

      <div className="tool__footer-row">
        <Slider
          label="Blending"
          value={grade.blending}
          min={0}
          max={100}
          resetTo={50}
          onChange={(v) => update({ colorGrade: { ...grade, blending: v } }, 'grade-blending')}
        />
        <Slider
          label="Balance"
          value={grade.balance}
          min={-100}
          max={100}
          onChange={(v) => update({ colorGrade: { ...grade, balance: v } }, 'grade-balance')}
        />
      </div>
    </div>
  )
}
