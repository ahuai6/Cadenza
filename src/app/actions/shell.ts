// Which of the two interfaces is up, and the move between them. Both stand on the same logic (the player, the queue, the
// library, the commands), started once by boot.ts, so going from one to the other changes only what is drawn: the song
// plays on, the queue and the lyrics stay. The space is built when it is entered and freed, all of it, when it is left.
//
// The move: a cover in the page's ground fades over the interface being left, the other one is mounted under it, and the
// cover lifts once that one has drawn its first frame (shellShown). The listener's last choice is the one the app starts
// in next time (the `ui` setting).
import { createStore } from '../../core/emitter';
import { duration } from '../motion';
import { ui } from '../state';

export type ShellName = 'classic' | 'space';

export const shell = createStore({
  now: 'classic' as ShellName,
  /** the cover over the window during a move: rising over the old interface, shown, lifting off the new one */
  cover: 'none' as 'none' | 'shown' | 'lifting',
});

// (a cover that never lifts — a shell that failed to say it is drawn — must not leave the window blank)
const LIFT_AT_LATEST_MS = 4000;
let moving = false,
  liftTimer = 0;

/** The interface the app starts in (before anything is drawn: no move). */
export function startIn(name: ShellName) {
  shell.set({ now: name, cover: 'none' });
}

/** Go to the other interface. Whatever lies over the page (the playing page, the queue, a dialog, a menu) is closed. */
export async function switchShell(to: ShellName) {
  if (moving || shell.get().now === to) return;
  moving = true;
  ui.set({ layer: 'none', queue: false, modal: null, menu: null });
  shell.set({ cover: 'shown' });
  await new Promise((r) => setTimeout(r, duration('--t-exit')));
  shell.set({ now: to });
  liftTimer = window.setTimeout(shellShown, LIFT_AT_LATEST_MS);
  // (fetched here, not imported: the settings' module brings the player and the engine, which the first paint of the
  // web build's workshop must not wait for)
  import('./settings').then(({ setSettings }) => setSettings({ ui: to })).catch(() => {});
}

/** Called by an interface once its first frame is on the screen: the cover lifts. */
export function shellShown() {
  clearTimeout(liftTimer);
  if (shell.get().cover !== 'shown') return;
  shell.set({ cover: 'lifting' });
  setTimeout(() => {
    shell.set({ cover: 'none' });
    moving = false;
  }, duration('--t-enter'));
}
