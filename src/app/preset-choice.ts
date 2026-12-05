import type { Session } from '../engine';
import { MOTIONS, PRESETS, pairedMotion } from '../theme/style';
import { motions } from './motions';
import { themes } from './themes';

export type PresetChoice = { kind: 'pairing' | 'look' | 'theme' | 'motion' | 'saved-motion'; id: string };

export function applyExistingPreset(session: Session, choice: PresetChoice) {
  if (choice.kind === 'pairing') return session.applyPairing(choice.id);
  if (choice.kind === 'look' && Object.hasOwn(PRESETS, choice.id)) {
    if (session.custom) session.applyLook(choice.id);
    else session.applyPreset(choice.id);
    return true;
  }
  if (choice.kind === 'theme') {
    const entry = themes.get().list.find((t) => t.id === choice.id);
    if (!entry) return false;
    return session.applyTheme(entry.style, { id: entry.id, name: entry.name });
  }
  // (a style, built in or one's own, goes on one's own theme only — a theme as it comes is locked, and one with a world
  // of its own keeps its own: 4.0.0, a theme was made one's own here unasked)
  if (choice.kind === 'motion' && Object.hasOwn(MOTIONS, choice.id)) {
    if (!session.custom || pairedMotion(session.style) || MOTIONS[choice.id].engine) return false;
    return session.applyMotion(choice.id);
  }
  if (choice.kind === 'saved-motion') {
    const entry = motions.get().list.find((m) => m.id === choice.id);
    if (!entry || !session.custom || pairedMotion(session.style) || entry.motion.engine) return false;
    return session.applySavedMotion(entry.motion, entry.id, entry.name);
  }
  return false;
}
