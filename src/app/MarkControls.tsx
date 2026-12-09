import { useEditor } from '../editor/edit-stack/store'
import { IconFlag, IconReject, IconStar } from './ui/icons'
import { MAX_RATING, describeRating, flagForClick, markTargets, ratingForClick } from './marks'

/**
 * Stars and flags for the open photo, under it where Lightroom's toolbar has
 * them. With photos selected in the strip a click marks all of them, the same
 * as the keys do, and the title of each control says so.
 */
export function MarkControls() {
  const activeFrameId = useEditor((s) => s.activeFrameId)
  const frame = useEditor((s) => s.frames.find((f) => f.id === s.activeFrameId))
  const selection = useEditor((s) => s.selection)
  const setMarks = useEditor((s) => s.setMarks)
  if (!frame) return null

  const targets = markTargets(selection, activeFrameId)
  const many = targets.length > 1 ? ` ${targets.length} photos` : ''
  const rating = frame.rating ?? 0

  return (
    <div className="marks" role="group" aria-label="Rating and flag">
      <button
        className="marks__flag"
        data-on={frame.flag === 'pick' || undefined}
        aria-pressed={frame.flag === 'pick'}
        onClick={() => setMarks(targets, { flag: flagForClick(frame.flag, 'pick') })}
        title={frame.flag === 'pick' ? `Unflag${many} (U)` : `Flag${many} as a pick (P)`}
        aria-label="Flag as a pick"
      >
        <IconFlag size={15} lit={frame.flag === 'pick'} />
      </button>
      <button
        className="marks__flag marks__flag--reject"
        data-on={frame.flag === 'reject' || undefined}
        aria-pressed={frame.flag === 'reject'}
        onClick={() => setMarks(targets, { flag: flagForClick(frame.flag, 'reject') })}
        title={frame.flag === 'reject' ? `Unflag${many} (U)` : `Reject${many} (X)`}
        aria-label="Reject"
      >
        <IconReject size={15} />
      </button>
      <span className="marks__stars" role="radiogroup" aria-label={describeRating(rating)}>
        {Array.from({ length: MAX_RATING }, (_, i) => i + 1).map((star) => (
          <button
            key={star}
            className="marks__star"
            role="radio"
            aria-checked={rating === star}
            data-on={star <= rating || undefined}
            onClick={() => setMarks(targets, { rating: ratingForClick(rating, star) })}
            title={
              rating === star
                ? `Clear the rating${many && ` of${many}`} (0)`
                : `${describeRating(star)}${many && ` for${many}`} (${star})`
            }
            aria-label={describeRating(star)}
          >
            <IconStar size={15} lit={star <= rating} />
          </button>
        ))}
      </span>
    </div>
  )
}
