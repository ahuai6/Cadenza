import { balanceDb } from '../../engine';
import type { Track } from '../bridge';
import { lib, settings } from '../state';

/* The volume balance: one steady gain per song towards a like loudness (rhythm/loudness.ts balanceDb), the same rule for
 * every output. A song is measured in the background, the one playing and the next two first (player.ts prioritize);
 * until then it takes the library's typical balance, so it does not come in at full level beside songs turned down
 * (4.5.0: a song not yet measured was left at 0 dB, and against the measured ones, most turned down 6-12 dB, the levels
 * jumped — the balance sounded worse than none). */

/** fewer measured songs than this: no typical balance yet (0 dB) */
const TYPICAL_FROM = 8;

let typicalOf: Track[] | null = null,
  typical = 0;
/** The middle balance of the library's measured songs, in dB (0 until there are enough); never a boost: a boost rests
 *  on the song's own peak, which is not known before it is measured. */
export function typicalBalance(): number {
  const tracks = lib.get().tracks;
  if (tracks !== typicalOf) {
    typicalOf = tracks;
    const measured: number[] = [];
    for (const t of tracks) if (t.loudness) measured.push(balanceDb(t.loudness));
    measured.sort((a, b) => a - b);
    typical = measured.length >= TYPICAL_FROM ? Math.min(0, measured[measured.length >> 1]) : 0;
  }
  return typical;
}

/** The balance for this song in dB: its own once measured, else the typical one; 0 with the setting off. */
export function balanceFor(t: Track | null | undefined): number {
  if (!t || settings.get().volBalance === false) return 0;
  return t.loudness ? balanceDb(t.loudness) : typicalBalance();
}
