/** 16px stroke icons, sized by the button they sit in. */

type Props = { size?: number }

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
})

export const IconLooks = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M8 1.8 14.2 5 8 8.2 1.8 5 8 1.8Z" />
    <path d="M1.8 8.4 8 11.6l6.2-3.2M1.8 11.4 8 14.6l6.2-3.2" />
  </svg>
)

export const IconLight = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="3.1" />
    <path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3.1 3.1l1.1 1.1M11.8 11.8l1.1 1.1M12.9 3.1l-1.1 1.1M4.2 11.8l-1.1 1.1" />
  </svg>
)

export const IconCurves = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.8 14.2 14.2 1.8" strokeDasharray="2 2" opacity=".45" />
    <path d="M1.8 14.2c3.4 0 3.6-8.1 6.2-8.1s2.8 3.6 6.2 3.6" />
    <circle cx="8" cy="6.1" r="1.5" fill="currentColor" stroke="none" />
  </svg>
)

export const IconMixer = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 1.8v12.4M2.6 4.9l10.8 6.2M2.6 11.1l10.8-6.2" />
  </svg>
)

/** Three overlapping discs: the shadow, midtone and highlight wheels. */
export const IconGrade = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="5.6" cy="6" r="4" />
    <circle cx="10.4" cy="6" r="4" />
    <circle cx="8" cy="10.4" r="4" />
  </svg>
)

/** A frame leaning back: keystone, plus the lens element correcting it. */
export const IconLens = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M3.4 2.6 12.6 4v8L3.4 13.4V2.6Z" />
    <circle cx="8" cy="8" r="2.1" />
  </svg>
)

/**
 * The "this photo has edits" mark: a length of film in the safelight amber.
 *
 * Filled rather than stroked, and carrying its own dark plate, because it sits
 * on top of a thumbnail whose colours are anyone's guess — an outline icon
 * would vanish against half the photos in a folder.
 */
export const MarkEdited = () => (
  <svg width="16" height="12" viewBox="0 0 16 12" aria-hidden>
    <rect width="16" height="12" rx="2.5" fill="#0b0a08" fillOpacity="0.78" />
    <rect x="2" y="2" width="12" height="8" rx="1" fill="#c9a227" />
    <g fill="#0b0a08">
      <rect x="3" y="2.9" width="1.7" height="1.3" rx="0.45" />
      <rect x="6.15" y="2.9" width="1.7" height="1.3" rx="0.45" />
      <rect x="9.3" y="2.9" width="1.7" height="1.3" rx="0.45" />
      <rect x="3" y="7.8" width="1.7" height="1.3" rx="0.45" />
      <rect x="6.15" y="7.8" width="1.7" height="1.3" rx="0.45" />
      <rect x="9.3" y="7.8" width="1.7" height="1.3" rx="0.45" />
    </g>
  </svg>
)

/** Two arrows trading places: swap the two numbers of a ratio. */
export const IconSwap = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M2.4 5.4h9.1M9.2 3.1l2.3 2.3-2.3 2.3" />
    <path d="M13.6 10.6H4.5M6.8 8.3 4.5 10.6l2.3 2.3" />
  </svg>
)

export const IconInfo = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6.4" />
    <path d="M8 7.2v4" />
    <path d="M8 4.7h.01" strokeWidth="1.8" />
  </svg>
)

/* One per section of the EXIF viewer, so a group is findable by shape. */
export const IconCamera = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.8 4.9h2.9l1-1.7h4.6l1 1.7h2.9v7.9H1.8V4.9Z" />
    <circle cx="8" cy="8.6" r="2.4" />
  </svg>
)

export const IconExposure = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 1.8v12.4M3.6 3.6l8.8 8.8" />
  </svg>
)

export const IconPlace = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M8 14.2s4.6-4 4.6-7.4a4.6 4.6 0 1 0-9.2 0c0 3.4 4.6 7.4 4.6 7.4Z" />
    <circle cx="8" cy="6.8" r="1.7" />
  </svg>
)

export const IconFile = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M9 1.8H4.2v12.4h7.6V4.6L9 1.8Z" />
    <path d="M8.9 1.9v2.8h2.8" />
  </svg>
)

export const IconHelp = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6.4" />
    <path d="M6.1 6.1a1.95 1.95 0 1 1 2.6 1.85c-.45.16-.7.6-.7 1.08v.32" />
    <path d="M8 11.9h.01" strokeWidth="1.8" />
  </svg>
)

/*
 * The GitHub mark is a filled silhouette, not a stroked outline like the rest
 * of this set — it is a trademark with a fixed shape, so it keeps its own
 * geometry rather than being redrawn to match.
 */
export const IconGitHub = ({ size = 16 }: Props) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38
      0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01
      1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95
      0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 2-.27c.68 0
      1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0
      3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01
      8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
)

export const IconEye = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.4 8s2.6-4.2 6.6-4.2S14.6 8 14.6 8s-2.6 4.2-6.6 4.2S1.4 8 1.4 8Z" />
    <circle cx="8" cy="8" r="1.9" />
  </svg>
)

export const IconEyeOff = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M2.6 5.4C1.8 6.4 1.4 8 1.4 8s2.6 4.2 6.6 4.2c1 0 1.9-.26 2.7-.66M6.1 4.1c.6-.2 1.2-.3 1.9-.3 4 0 6.6 4.2 6.6 4.2s-.7 1.15-1.9 2.25" />
    <path d="m6.5 6.5a2.1 2.1 0 0 0 3 3" />
    <path d="M2.2 2.2 13.8 13.8" opacity=".75" />
  </svg>
)

/** A disc half-painted: the mask, and the picture showing through beside it. */
/** A sticking plaster, laid across the diagonal: healing. */
export const IconHeal = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <g transform="rotate(-45 8 8)">
      <rect x="1.6" y="5.4" width="12.8" height="5.2" rx="2.6" />
      <path d="M5.8 5.4v5.2M10.2 5.4v5.2" />
    </g>
  </svg>
)

export const IconMask = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="5.6" />
    <path d="M8 2.4a5.6 5.6 0 0 0 0 11.2Z" fill="currentColor" stroke="none" opacity=".7" />
  </svg>
)

export const IconCrop = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M4.2 1v10.8H15" />
    <path d="M1 4.2h10.8V15" />
  </svg>
)

/*
 * Rotate and flip: the frame itself, plus what happens to it. A bare circular
 * arrow would be the obvious drawing, but IconReset is already that, and the
 * two sit a few centimetres apart in the crop panel — so these keep the square
 * and let the arrow describe the move being made to it.
 */
export const IconRotateLeft = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="6.2" y="6.2" width="8.2" height="8.2" rx="1.5" />
    <path d="M9.7 2.2a6 6 0 0 0-6 6" />
    <path d="M5.6 6.3 3.7 8.2 1.8 6.3" />
  </svg>
)

export const IconRotateRight = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="1.6" y="6.2" width="8.2" height="8.2" rx="1.5" />
    <path d="M6.3 2.2a6 6 0 0 1 6 6" />
    <path d="M10.4 6.3 12.3 8.2 14.2 6.3" />
  </svg>
)

/* One half filled, one half not: the asymmetry is the whole point, and two
   matching outlines would just read as an arrowhead pair. The dashed line is
   the mirror, drawn the way the curve icon draws its construction line. */
export const IconFlipH = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M8 1.6V14.4" strokeDasharray="2 2" opacity=".55" />
    <path d="M6.3 3.6 2 8l4.3 4.4V3.6Z" fill="currentColor" />
    <path d="M9.7 3.6 14 8l-4.3 4.4V3.6Z" />
  </svg>
)

export const IconFlipV = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.6 8h12.8" strokeDasharray="2 2" opacity=".55" />
    <path d="M3.6 6.3 8 2l4.4 4.3H3.6Z" fill="currentColor" />
    <path d="M3.6 9.7 8 14l4.4-4.3H3.6Z" />
  </svg>
)

/** A picture inside a mat: the outer edge, and the picture set in from it. */
export const IconFrame = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="1.4" y="1.4" width="13.2" height="13.2" rx="1.4" />
    <rect x="4.6" y="4.6" width="6.8" height="6.8" rx="0.8" opacity=".55" />
  </svg>
)

export const IconDetail = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.6 11.4 5.4 4.2l2.6 4.6 1.8-2.4 4.6 5" />
    <path d="M1.6 14.2h12.8" opacity=".45" />
  </svg>
)

export const IconGrain = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2" />
    <g fill="currentColor" stroke="none">
      <circle cx="5" cy="5.2" r=".85" />
      <circle cx="9.4" cy="4.4" r=".7" />
      <circle cx="11.6" cy="7.4" r=".85" />
      <circle cx="6.6" cy="8.4" r=".7" />
      <circle cx="4.4" cy="11" r=".85" />
      <circle cx="9" cy="11.4" r=".7" />
    </g>
  </svg>
)

export const IconRaw = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 1.8 4.6 7.6M14.2 8l-6.7.2M11.4 13.4 8.1 7.6" />
  </svg>
)

export const IconCheck = ({ size = 16 }: Props) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M3 8.4 6.4 12 13 4.6" />
  </svg>
)

export const IconSearch = ({ size = 16 }: Props) => (
  <svg {...base(size)} strokeWidth={1.6}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.4 10.4 14 14" />
  </svg>
)

/** A tilted line brought level: the straighten-by-drawing tool. */
export const IconLock = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="3.5" y="7.2" width="9" height="6.3" rx="1.3" />
    <path d="M5.6 7.2V5.3a2.4 2.4 0 0 1 4.8 0v1.9" />
  </svg>
)

export const IconLockOpen = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="3.5" y="7.2" width="9" height="6.3" rx="1.3" />
    <path d="M5.6 7.2V5.3a2.4 2.4 0 0 1 4.7-.6" />
  </svg>
)

export const IconUpscale = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="2.5" y="7" width="6.5" height="6.5" rx="1" />
    <path d="M9.5 2.5h4v4M13.3 2.7 8.6 7.4" />
  </svg>
)

/** A plumb line: the upright, and the lean that is about to be taken out of it. */
export const IconPlumb = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M10.5 2.5 5.5 13.5" strokeDasharray="1.6 2" />
    <path d="M8 2v12" />
  </svg>
)

export const IconLevel = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M2.5 11 13.5 5" strokeDasharray="1.6 2" />
    <path d="M2 8h12" />
    <circle cx="2.5" cy="11" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="13.5" cy="5" r="1.1" fill="currentColor" stroke="none" />
  </svg>
)

export const IconCross = ({ size = 16 }: Props) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
)

export const IconUndo = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M2.4 6.4h7.2a3.6 3.6 0 0 1 0 7.2H6" />
    <path d="M5.2 3.2 2 6.4l3.2 3.2" />
  </svg>
)

export const IconRedo = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M13.6 6.4H6.4a3.6 3.6 0 0 0 0 7.2H10" />
    <path d="M10.8 3.2 14 6.4l-3.2 3.2" />
  </svg>
)

export const IconReset = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M13.8 8a5.8 5.8 0 1 1-1.9-4.3" />
    <path d="M14 1.6v3.6h-3.6" />
  </svg>
)

export const IconCopy = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="5.4" y="5.4" width="8.8" height="8.8" rx="1.6" />
    <path d="M10.6 5.4V3.4a1.6 1.6 0 0 0-1.6-1.6H3.4a1.6 1.6 0 0 0-1.6 1.6v5.6a1.6 1.6 0 0 0 1.6 1.6h2" />
  </svg>
)

export const IconPaste = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M6 2.6H4.2a1.6 1.6 0 0 0-1.6 1.6v9.2a1.6 1.6 0 0 0 1.6 1.6h7.6a1.6 1.6 0 0 0 1.6-1.6V4.2a1.6 1.6 0 0 0-1.6-1.6H10" />
    <rect x="5.8" y="1" width="4.4" height="3.2" rx="1" />
  </svg>
)

/** The sparkle every AI feature wears, so the on-device models are recognisable at a glance. */
export const IconSparkle = ({ size = 16, className }: Props & { className?: string }) => (
  <svg {...base(size)} className={className} strokeWidth={1.3}>
    <path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8l4.4-1.4L8 2.2Z" />
    <path d="M12.6 1.8v2.4M11.4 3h2.4" />
  </svg>
)

export const IconDropper = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="m10.2 3.3 2.5 2.5M11.5 2l2.5 2.5-1.8 1.8L9.7 3.8 11.5 2ZM9.7 5.8 4 11.5l-.6 2.3 2.3-.6 5.7-5.7" />
  </svg>
)

export const IconSplit = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <rect x="1.8" y="3" width="12.4" height="10" rx="1.6" />
    <path d="M8 3v10" />
    <path d="M4 6.4h1.8M4 9.6h1.8" opacity=".5" />
  </svg>
)

export const IconHistogram = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M1.8 13.4V9.8M5.3 13.4V5.4M8.8 13.4V2.6M12.3 13.4V7.6" strokeWidth={1.6} />
  </svg>
)

export const IconMinus = ({ size = 16 }: Props) => (
  <svg {...base(size)} strokeWidth={1.7}>
    <path d="M3.4 8h9.2" />
  </svg>
)

export const IconPlus = ({ size = 16 }: Props) => (
  <svg {...base(size)} strokeWidth={1.7}>
    <path d="M8 3.4v9.2M3.4 8h9.2" />
  </svg>
)

/** Overflow. Three dots, because a phone bar has room for one more button. */
export const IconMore = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <circle cx="3.4" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12.6" cy="8" r="1.1" fill="currentColor" stroke="none" />
  </svg>
)

/** Export: out of the app and onto the device. */
export const IconDownload = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M8 1.8v8.4" />
    <path d="M4.6 7 8 10.4 11.4 7" />
    <path d="M2.4 11.6v1.4a1.2 1.2 0 0 0 1.2 1.2h8.8a1.2 1.2 0 0 0 1.2-1.2v-1.4" />
  </svg>
)

export const IconChevron = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M4.6 6.4 8 9.8l3.4-3.4" />
  </svg>
)

/** A star, lit or not. Filled rather than stroked: at 9px on a thumbnail a
    stroked star is a smudge. */
export const IconStar = ({ size = 16, lit = true }: Props & { lit?: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
    <path
      d="M8 1.6l1.95 4.1 4.45.6-3.25 3.1.8 4.45L8 11.7l-3.95 2.15.8-4.45L1.6 6.3l4.45-.6L8 1.6Z"
      fill={lit ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={lit ? 0.6 : 1.2}
      strokeLinejoin="round"
    />
  </svg>
)

/** A flag on its pole: a pick when raised and filled, a reject when crossed. */
export const IconFlag = ({ size = 16, lit = false }: Props & { lit?: boolean }) => (
  <svg {...base(size)}>
    <path d="M3.5 14.2V2" />
    <path d="M3.5 2.6h8.6l-2 2.9 2 2.9H3.5" fill={lit ? 'currentColor' : 'none'} />
  </svg>
)

export const IconReject = ({ size = 16 }: Props) => (
  <svg {...base(size)}>
    <path d="M3.5 14.2V2" />
    <path d="M3.5 2.6h8.6l-2 2.9 2 2.9H3.5" />
    <path d="M9.6 10.6l3.6 3.6M13.2 10.6l-3.6 3.6" />
  </svg>
)
