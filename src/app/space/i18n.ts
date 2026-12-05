// The space's words live in Cadenza's one dictionary (src/i18n/dict.json) under `sp.`; this is the short way to read
// them. Words the classic interface already has are read with tx() under their own names.
import { tx, has } from '../../i18n';

/** A space word in the interface's language, with {n}-style values filled in. */
export const ts = (key: string, vars?: Record<string, string | number>) => tx('sp.' + key, vars);
/** A control's tooltip from a full dictionary key (`sp.…` or a classic word): its name, and on the next line what it
 *  does, where the word has a description (`.d`). */
export const tip = (key: string) => tx(key) + (has(key + '.d') ? '\n' + tx(key + '.d') : '');
