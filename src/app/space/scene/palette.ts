// The space's colours (docs/SPACE.md): paper and shade make the space, ink makes the line, accents stay under 10%. Dusk
// with a light interface, midnight with a dark one — the same colours, at midnight darker and cooler; the lamps keep
// their warmth.
import type { RoomId } from '../plan';

export interface Palette {
  wheat: string;
  oat: string;
  ivory: string;
  taupe: string;
  ink: string;
  clay: string;
  kraft: string;
  olive: string;
  mist: string;
  apricot: string;
  text: string;
  sub: string;
  sky0: string;
  sky1: string;
  ceil0: string;
  ceil1: string;
  beam: string;
  /** the paper the space is made of (the wheat) */
  paper: string;
  /** each room's own wall colour (docs/SPACE.md 第 3 節: the atrium a sky blue-grey, the ring apricot, the collection
   *  room sage, the listening room dusk violet, the studio sand) */
  walls: Record<RoomId, string>;
}

const NIGHT: Omit<Palette, 'paper'> = {
  wheat: '#2A2F45',
  oat: '#343A52',
  ivory: '#474E68',
  taupe: '#3D4259',
  ink: '#0C0E17',
  clay: '#A9604B',
  kraft: '#94775D',
  olive: '#67765A',
  mist: '#62799B',
  apricot: '#FFD9A8',
  text: '#EAE4D8',
  sub: '#A6A1B8',
  sky0: '#1B2447',
  sky1: '#060A1A',
  ceil0: '#23283A',
  ceil1: '#2E3449',
  beam: '#A9BEE6',
  walls: { atrium: '#2B3347', gallery: '#3A3142', lists: '#2B3838', listening: '#2F2C48', settings: '#3A3530' },
};
const DUSK: Omit<Palette, 'paper'> = {
  wheat: '#E8DCC4',
  oat: '#D8C7A8',
  ivory: '#F5EEE0',
  taupe: '#BFAF97',
  ink: '#29241F',
  clay: '#D97757',
  kraft: '#C99A6E',
  olive: '#8C9A62',
  mist: '#8BA2BD',
  apricot: '#FFE3B8',
  text: '#29241F',
  sub: '#7a6f63',
  sky0: '#F3C9A0',
  sky1: '#9DBEEB',
  ceil0: '#D4C5AA',
  ceil1: '#E2D5BC',
  beam: '#FFE3B8',
  walls: { atrium: '#D9DEE0', gallery: '#EDD5BD', lists: '#D3DAC6', listening: '#D3CFDF', settings: '#E8DABF' },
};

export function palette(night: boolean): Palette {
  const p = night ? NIGHT : DUSK;
  return { ...p, walls: { ...p.walls }, paper: p.wheat };
}

/** Each room's accent (the place sign's mark, a room's own furniture). */
export const roomAccents = (C: Palette): Record<RoomId, string> => ({
  gallery: C.clay,
  atrium: C.olive,
  lists: C.mist,
  settings: C.kraft,
  listening: C.clay,
});
