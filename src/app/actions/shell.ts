// Which of the two interfaces is up, and the move between them. Both stand on the same logic (the player, the queue, the
// library, the commands), started once by boot.ts, so going from one to the other changes only what is drawn: the song
// plays on, the queue and the lyrics stay. The space is built when it is entered and freed, all of it, when it is left.
//
// The move: the interface being left stays where it is, its title bar and all, while the other one is built under it;
// once that one has drawn its first frame (shellShown) the old one fades off it and is let go (4.0.0-alpha.30: a cover
// of the page's ground went over the window first, and the window stood blank while the space was built). The
// listener's last choice is the one the app starts in next time (the `ui` setting).
import { createStore } from '../../core/emitter';
import { duration } from '../motion';
import { ui } from '../state';

export type ShellName = 'classic' | 'space';

export const shell = createStore({
  now: 'classic' as ShellName,
  /** the interface being left, still shown over the new one until that one is drawn */
  leaving: null as ShellName | null,
  /** the one being left is fading off */
  lifting: false,
});

// (an interface that never says it is drawn must not leave the old one standing over it)
const LIFT_AT_LATEST_MS = 4000;
let liftTimer = 0;

/** The interface the app starts in (before anything is drawn: no move). */
export function startIn(name: ShellName) {
  shell.set({ now: name, leaving: null, lifting: false });
}

/** Go to the other interface. Whatever lies over the page (the playing page, the queue, a dialog, a menu) is closed. */
export function switchShell(to: ShellName) {
  const s = shell.get();
  if (s.leaving || s.now === to) return;
  ui.set({ layer: 'none', queue: false, modal: null, menu: null });
  shell.set({ now: to, leaving: s.now, lifting: false });
  liftTimer = window.setTimeout(shellShown, LIFT_AT_LATEST_MS);
  // (fetched here, not imported: the settings' module brings the player and the engine, which the first paint of the
  // web build's workshop must not wait for)
  import('./settings').then(({ setSettings }) => setSettings({ ui: to })).catch(() => {});
}

/** Called by an interface once its first frame is on the screen: the one being left fades off it. */
export function shellShown() {
  clearTimeout(liftTimer);
  const s = shell.get();
  if (!s.leaving || s.lifting) return;
  shell.set({ lifting: true });
  setTimeout(() => shell.set({ leaving: null, lifting: false }), duration('--t-enter'));
}
