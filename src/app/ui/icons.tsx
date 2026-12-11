// Cadenza's icon set: drawn on a 24-unit grid with one stroke weight, round joins and caps, and built from rounded
// rectangles wherever a shape allows (the same corner language as the interface), so every icon reads at the same
// weight next to the others. Filled icons (transport) use the same rounded geometry.
import type { ReactNode } from 'react';

const R = (x: number, y: number, w: number, h: number, rx: number, extra: Record<string, unknown> = {}) => (
  <rect x={x} y={y} width={w} height={h} rx={rx} {...extra} />
);
const P = (d: string) => <path d={d} />;
const LIST = 'M4.5 6.5h11M4.5 11h11M4.5 15.5h6.5';
const ICONS: Record<string, { fill?: boolean; d: ReactNode }> = {
  library: {
    d: (
      <>
        {R(4, 4.5, 3.6, 15, 1.3)}
        {R(9.6, 4.5, 3.6, 15, 1.3)}
        {R(15.4, 5, 3.6, 14.4, 1.3, { transform: 'rotate(-14 17.2 12.2)' })}
      </>
    ),
  },
  wall: {
    d: (
      <>
        {R(4, 4, 7, 9, 2.2)}
        {R(13, 4, 7, 5, 2.2)}
        {R(4, 15, 7, 5, 2.2)}
        {R(13, 11, 7, 9, 2.2)}
      </>
    ),
  },
  // (the online sources: a globe — one meridian and the equator, so it stays legible at the foot places' size)
  online: {
    d: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <ellipse cx="12" cy="12" rx="3.6" ry="8.5" />
        {P('M3.5 12h17')}
      </>
    ),
  },
  // (the workshop: a lyric's lines over a timeline with a key on it — making the effect lyrics, not the pencil of the
  // editing mode)
  workshop: {
    d: (
      <>
        {P('M4.5 6.5h10M4.5 10.2h6.5')}
        {P('M3.5 17h9.6M18.9 17h1.6')}
        {P('M16 14.1l2.9 2.9-2.9 2.9-2.9-2.9z')}
      </>
    ),
  },
  // (an eyedropper: its bulb at the top right, its glass tube down to the tip at the bottom left)
  pipette: {
    d: (
      <>
        {P('M14.6 5.6l1.9-1.9a2.1 2.1 0 0 1 3 3l-1.9 1.9')}
        {P('M12.6 7.6l3.8 3.8')}
        {P('M14.5 9.5l-8 8-2.6.6.6-2.6 8-8')}
      </>
    ),
  },
  settings: {
    d: (
      <>
        {P('M4.5 7h8M17.5 7h2M4.5 17h2M11.5 17h8')}
        {R(12.5, 4.6, 5, 4.8, 1.6)}
        {R(6.5, 14.6, 5, 4.8, 1.6)}
      </>
    ),
  },
  play: {
    fill: true,
    d: P('M7.6 5.7v12.6a1.1 1.1 0 0 0 1.7.93l10-6.3a1.1 1.1 0 0 0 0-1.86l-10-6.3a1.1 1.1 0 0 0-1.7.93z'),
  },
  pause: {
    fill: true,
    d: (
      <>
        {R(6.3, 5, 4.2, 14, 1.4)}
        {R(13.5, 5, 4.2, 14, 1.4)}
      </>
    ),
  },
  next: {
    fill: true,
    d: (
      <>
        {P('M4.6 6.7v10.6a1.1 1.1 0 0 0 1.7.92l7.9-5.3a1.1 1.1 0 0 0 0-1.84L6.3 5.8a1.1 1.1 0 0 0-1.7.9z')}
        {R(16.3, 5.5, 2.8, 13, 1.2)}
      </>
    ),
  },
  prev: {
    fill: true,
    d: (
      <>
        {P('M19.4 6.7v10.6a1.1 1.1 0 0 1-1.7.92l-7.9-5.3a1.1 1.1 0 0 1 0-1.84l7.9-5.3a1.1 1.1 0 0 1 1.7.9z')}
        {R(4.9, 5.5, 2.8, 13, 1.2)}
      </>
    ),
  },
  heart: {
    d: P(
      'M12 19.6s-7.2-4.3-8.7-8.9C2.2 7.4 4.3 4.6 7.4 4.6c1.9 0 3.4 1 4.6 2.6 1.2-1.6 2.7-2.6 4.6-2.6 3.1 0 5.2 2.8 4.1 6.1-1.5 4.6-8.7 8.9-8.7 8.9z',
    ),
  },
  search: {
    d: (
      <>
        <circle cx="11" cy="11" r="6.3" />
        {P('M15.8 15.8l4 4')}
      </>
    ),
  },
  plus: { d: P('M12 5.5v13M5.5 12h13') },
  close: { d: P('M6.5 6.5l11 11M17.5 6.5l-11 11') },
  check: { d: P('M5.5 12.5l4.2 4.2 8.8-9') },
  // choosing several (a selection, 4.0.0): a box as wide as the window buttons' (5.5–18.5) with the check inside it,
  // kept clear of its sides
  select: {
    d: (
      <>
        {R(4.5, 4.5, 15, 15, 3.6)}
        {P('M8.4 12.2l2.5 2.5 4.9-5')}
      </>
    ),
  },
  min: { d: P('M6.5 12h11') },
  max: { d: R(5.5, 5.5, 13, 13, 3.2) },
  // the small window: a frame as wide as the full screen's corners (4.5–19.5) and the window inside it solid, well
  // clear of the frame — drawn as two strokes 1.5 apart, they ran together into one heavy corner (4.0.0-alpha.41)
  pip: {
    d: (
      <>
        {R(4.5, 6, 15, 12, 2.8)}
        {R(11.75, 11.25, 5, 4, 1.1, { fill: 'currentColor', stroke: 'none' })}
      </>
    ),
  },
  restore: {
    d: (
      <>
        {R(5, 8.5, 10.5, 10.5, 2.6)}
        {P('M8.5 5.5h7.5a3 3 0 0 1 3 3V16')}
      </>
    ),
  },
  full: {
    d: P(
      'M4.5 9V7a2.5 2.5 0 0 1 2.5-2.5h2M15 4.5h2A2.5 2.5 0 0 1 19.5 7v2M19.5 15v2a2.5 2.5 0 0 1-2.5 2.5h-2M9 19.5H7A2.5 2.5 0 0 1 4.5 17v-2',
    ),
  },
  unfull: {
    d: P(
      'M9 4.5v2A2.5 2.5 0 0 1 6.5 9h-2M15 4.5v2A2.5 2.5 0 0 0 17.5 9h2M19.5 15h-2a2.5 2.5 0 0 0-2.5 2.5v2M4.5 15h2A2.5 2.5 0 0 1 9 17.5v2',
    ),
  },
  chevronDown: { d: P('M6.5 9.5l5.5 5.5 5.5-5.5') },
  chevronUp: { d: P('M6.5 14.5L12 9l5.5 5.5') },
  chevronLeft: { d: P('M14.5 6.5L9 12l5.5 5.5') },
  chevronRight: { d: P('M9.5 6.5L15 12l-5.5 5.5') },
  sparkles: {
    d: (
      <>
        {P('M10.5 3.6c.5 3.9 2.2 5.6 6.1 6.1-3.9.5-5.6 2.2-6.1 6.1-.5-3.9-2.2-5.6-6.1-6.1 3.9-.5 5.6-2.2 6.1-6.1z')}
        {P('M18 14.4c.26 1.75 1 2.5 2.6 2.75-1.6.25-2.34 1-2.6 2.75-.26-1.75-1-2.5-2.6-2.75 1.6-.25 2.34-1 2.6-2.75z')}
      </>
    ),
  },
  mv: {
    d: (
      <>
        {R(3.5, 6, 12.5, 12, 2.8)}
        {P('M16 10.4l3.6-2.1a.9.9 0 0 1 1.4.77v5.86a.9.9 0 0 1-1.4.77L16 13.6')}
      </>
    ),
  },
  lock: {
    d: (
      <>
        {R(5, 10.5, 14, 9.5, 2.6)}
        {P('M8 10.5V8a4 4 0 0 1 8 0v2.5')}
      </>
    ),
  },
  unlock: {
    d: (
      <>
        {R(5, 10.5, 14, 9.5, 2.6)}
        {P('M8 10.5V8a4 4 0 0 1 7.6-1.75')}
      </>
    ),
  },
  more: {
    fill: true,
    d: (
      <>
        {R(4.6, 10.8, 2.6, 2.4, 1.1)}
        {R(10.7, 10.8, 2.6, 2.4, 1.1)}
        {R(16.8, 10.8, 2.6, 2.4, 1.1)}
      </>
    ),
  },
  folder: {
    d: P(
      'M3.5 8a2.5 2.5 0 0 1 2.5-2.5h3.2c.6 0 1.1.2 1.5.6l1.3 1.3c.4.4.9.6 1.5.6H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5z',
    ),
  },
  // (a phone and the turn it makes: the screen onto its side)
  rotate: {
    d: P(
      'M5.75 9.5h12.5a1.75 1.75 0 0 1 1.75 1.75v6.5a1.75 1.75 0 0 1-1.75 1.75H5.75A1.75 1.75 0 0 1 4 17.75v-6.5A1.75 1.75 0 0 1 5.75 9.5zM6 6.25A6.5 6.5 0 0 1 15.5 4.6M13.6 2.9l1.9 1.7-1.7 1.9',
    ),
  },
  refresh: { d: P('M19.5 12a7.5 7.5 0 0 1-13.1 5M4.5 12a7.5 7.5 0 0 1 13.1-5M17.6 3.8V7h-3.2M6.4 20.2V17h3.2') },
  note: {
    d: (
      <>
        {P('M9.2 17.4V6.7a1 1 0 0 1 .8-1l8.2-1.6a1 1 0 0 1 1.2 1v10.3')}
        <ellipse cx="6.8" cy="17.4" rx="2.6" ry="2.2" />
        <ellipse cx="17" cy="15.4" rx="2.6" ry="2.2" />
      </>
    ),
  },
  shuffle: {
    d: P(
      'M4 7.5h2.6c4.6 0 6.2 9 10.8 9H20M17.5 14l2.5 2.5-2.5 2.5M4 16.5h2.6c1.4 0 2.5-.8 3.4-2M13.9 9.6c.9-1.3 2-2.1 3.5-2.1H20M17.5 5l2.5 2.5-2.5 2.5',
    ),
  },
  repeat: {
    d: P(
      'M16.8 3.6l2.6 2.5-2.6 2.5M19.4 6.1H8.2a3.6 3.6 0 0 0-3.6 3.6V11M7.2 20.4l-2.6-2.5 2.6-2.5M4.6 17.9h11.2a3.6 3.6 0 0 0 3.6-3.6V13',
    ),
  },
  repeat1: {
    d: P(
      'M16.8 3.6l2.6 2.5-2.6 2.5M19.4 6.1H8.2a3.6 3.6 0 0 0-3.6 3.6V11M7.2 20.4l-2.6-2.5 2.6-2.5M4.6 17.9h11.2a3.6 3.6 0 0 0 3.6-3.6V13M11.2 10.2l1.4-.9v5.6',
    ),
  },
  // (play through once and stop: the arrow of the play modes' family, run into a stop)
  once: { d: P('M3.5 12h12.8M12.3 7.6l4.4 4.4-4.4 4.4M20.5 6.5v11') },
  queue: {
    d: (
      <>
        {P(LIST)}
        {P('M15 14.3v5.4a.7.7 0 0 0 1.06.6l4.1-2.7a.7.7 0 0 0 0-1.17l-4.1-2.7a.7.7 0 0 0-1.06.57z')}
      </>
    ),
  },
  lyrics: { d: P('M4.5 6.5h15M4.5 10.8h10M4.5 15.1h15M4.5 19.4h7') },
  // (a playlist: the list of the queue's family, with a note where the queue has its play mark)
  playlist: {
    d: (
      <>
        {P(LIST)}
        <circle cx="15.9" cy="18" r="2" />
        {P('M17.9 18v-6.6c1 .2 2 .9 2.5 1.8')}
      </>
    ),
  },
  // (the desktop lyrics: a line of words on a screen)
  desk: {
    d: (
      <>
        {R(3.5, 4.5, 17, 11.5, 2.6)}
        {P('M7.5 10.2h9M12 16v3.5M8.8 19.5h6.4')}
      </>
    ),
  },
  // (the lyric list: lines with the one being sung marked)
  quote: {
    d: (
      <>
        {P('M9.5 6.5h10M9.5 12h10M9.5 17.5h7')}
        <circle cx="5.2" cy="12" r="1.9" fill="currentColor" stroke="none" />
      </>
    ),
  },
  tag: {
    d: (
      <>
        {P(
          'M4 11.6V5.5A1.5 1.5 0 0 1 5.5 4h6.1c.4 0 .8.16 1.06.44l7.4 7.4a1.5 1.5 0 0 1 0 2.12l-6.1 6.1a1.5 1.5 0 0 1-2.12 0l-7.4-7.4A1.5 1.5 0 0 1 4 11.6z',
        )}
        {R(7.3, 7.3, 2.4, 2.4, 0.9)}
      </>
    ),
  },
  volume: {
    d: P(
      'M4.5 9.5a1 1 0 0 1 1-1h2.3l3.9-3.2a.8.8 0 0 1 1.3.62v12.16a.8.8 0 0 1-1.3.62l-3.9-3.2H5.5a1 1 0 0 1-1-1zM16 9a4.2 4.2 0 0 1 0 6M18.7 6.4a8 8 0 0 1 0 11.2',
    ),
  },
  mute: {
    d: P(
      'M4.5 9.5a1 1 0 0 1 1-1h2.3l3.9-3.2a.8.8 0 0 1 1.3.62v12.16a.8.8 0 0 1-1.3.62l-3.9-3.2H5.5a1 1 0 0 1-1-1zM16.3 9.6l4.8 4.8M21.1 9.6l-4.8 4.8',
    ),
  },
  grid: {
    d: (
      <>
        {R(4, 4, 7, 7, 2.2)}
        {R(13, 4, 7, 7, 2.2)}
        {R(4, 13, 7, 7, 2.2)}
        {R(13, 13, 7, 7, 2.2)}
      </>
    ),
  },
  // (a record: its edge, its label, a glint across its grooves)
  disc: {
    d: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="2.5" />
        {P('M6.4 10.5A5.8 5.8 0 0 1 10.5 6.4')}
      </>
    ),
  },
  flow: {
    d: (
      <>
        {R(8, 4.5, 8, 15, 2.4)}
        {P('M5 7v10M19 7v10')}
      </>
    ),
  },
  // (covers left where they fell: two tilted above, one straight below, none touching)
  drift: {
    d: (
      <>
        {R(4, 3.5, 6.5, 7.5, 1.8, { transform: 'rotate(-7 7.25 7.25)' })}
        {R(13.5, 3.5, 6.5, 7.5, 1.8, { transform: 'rotate(7 16.75 7.25)' })}
        {R(8.75, 13.6, 6.5, 7, 1.8)}
      </>
    ),
  },
  grip: {
    fill: true,
    d: (
      <>
        {R(8.2, 5.2, 2.6, 2.6, 1)}
        {R(13.2, 5.2, 2.6, 2.6, 1)}
        {R(8.2, 10.7, 2.6, 2.6, 1)}
        {R(13.2, 10.7, 2.6, 2.6, 1)}
        {R(8.2, 16.2, 2.6, 2.6, 1)}
        {R(13.2, 16.2, 2.6, 2.6, 1)}
      </>
    ),
  },
  film: {
    d: (
      <>
        {R(3.5, 5, 17, 14, 3)}
        {P('M8 5v14M16 5v14M3.5 9.6H8M16 9.6h4.5M3.5 14.4H8M16 14.4h4.5')}
      </>
    ),
  },
  user: {
    d: (
      <>
        <circle cx="12" cy="8.6" r="3.8" />
        {P('M4.8 20c.9-3.6 3.8-5.8 7.2-5.8s6.3 2.2 7.2 5.8')}
      </>
    ),
  },
  pencil: {
    d: P('M14.7 5.6l3.7 3.7M4.7 19.3l1-4.8L15.9 4.3a1.5 1.5 0 0 1 2.1 0L19.7 6a1.5 1.5 0 0 1 0 2.1L9.5 18.3l-4.8 1Z'),
  },
  trash: { d: P('M5 7h14M10 4.5h4M7 7l.8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7') },
  alert: {
    d: (
      <>
        {P('M12 4.5 3.5 19h17L12 4.5Z')}
        {P('M12 10v4.2M12 16.6v.1')}
      </>
    ),
  },
  image: {
    d: (
      <>
        {R(3.5, 4.5, 17, 15, 3.2)}
        {P('M4 17l4.6-4.6a1.5 1.5 0 0 1 2.1 0L16 17.7M14 15.5l1.6-1.6a1.5 1.5 0 0 1 2.1 0l2.7 2.7')}
        {R(14.3, 7.8, 2.6, 2.6, 1.1)}
      </>
    ),
  },
  wave: { d: P('M4 11v2M8 8v8M12 5v14M16 9v6M20 11v2') },
  // (a liquid surface; a pointed arch, a lancet inside it — the looks' own marks)
  liquid: { d: P('M3 9c3-3 6 3 9 0s6-3 9 0M3 15c3-3 6 3 9 0s6-3 9 0') },
  arch: {
    d: (
      <>
        {P('M6 20.5v-9c0-3.6 2.6-6.6 6-8 3.4 1.4 6 4.4 6 8v9')}
        {P('M9.6 20.5v-6.2c0-1.9 1-3.5 2.4-4.4 1.4.9 2.4 2.5 2.4 4.4v6.2')}
      </>
    ),
  },
  locate: {
    d: (
      <>
        <circle cx="12" cy="12" r="6.5" />
        <circle cx="12" cy="12" r="2.2" />
        {P('M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3')}
      </>
    ),
  },
  download: {
    d: P('M12 4.5v10M7.8 10.6L12 14.8l4.2-4.2M5 15.5v1.8A2.7 2.7 0 0 0 7.7 20h8.6a2.7 2.7 0 0 0 2.7-2.7v-1.8'),
  },
  type: { d: P('M5 19L11 5h2l6 14M8 13.5h8') },
  // (motion: a mark in flight, its trail behind it — not the liquid's waves)
  motion: {
    d: (
      <>
        <circle cx="16" cy="12" r="4.2" />
        {P('M4.5 8.6h5.2M3 12h6.8M5.5 15.4h4.2')}
      </>
    ),
  },
  // (a painter's palette: its thumb hole on the right, three colours on it)
  palette: {
    d: (
      <>
        {P(
          'M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8h2.2a3.6 3.6 0 0 0 3.6-3.6C20.5 6.9 16.7 3.5 12 3.5z',
        )}
        <circle cx="7.7" cy="11.6" r="1.25" fill="currentColor" stroke="none" />
        <circle cx="9.9" cy="7.6" r="1.25" fill="currentColor" stroke="none" />
        <circle cx="14.4" cy="7.6" r="1.25" fill="currentColor" stroke="none" />
      </>
    ),
  },
};
ICONS.sliders = ICONS.settings;
export type IconName = keyof typeof ICONS | string;
/** filled: an outline icon drawn solid (a favourite's heart). */
export function Icon({
  n,
  size = 18,
  className,
  filled,
}: {
  n: IconName;
  size?: number;
  className?: string;
  filled?: boolean;
}) {
  const ic = ICONS[n] || ICONS.note,
    solid = ic.fill || filled;
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill={solid ? 'currentColor' : 'none'}
      stroke={ic.fill ? 'none' : 'currentColor'}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ic.d}
    </svg>
  );
}
