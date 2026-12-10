// Which of the two interfaces is up, and the move between them. Both stand on the same logic (the player, the queue, the
// library, the commands), started once by boot.ts, so going from one to the other changes only what is drawn: the song
// plays on, the queue and the lyrics stay. The space is built when it is entered and freed, all of it, when it is left.
//
// The move: a veil fades in over the interface being left; once it covers the window, that one is let go and the other
// built under it; once the new one has drawn its first frame (shellShown), the veil fades off it. Building the space
// holds the page's thread for a while: under the veil that is a quiet wait, where before the interface being left stood
// frozen over it, deaf to the pointer (4.0.0, the listener's wish; alpha.30 had the old interface held over the new one
// instead, and alpha.29 a cover that showed a blank window). The listener's last choice is the one the app starts in
// next time (the `ui` setting).
import { createStore } from '../../core/emitter';
import { duration } from '../motion';
import { ui } from '../state';
import { bootShown } from '../boot-mask';

export type ShellName = 'classic' | 'space';

export const shell = createStore({
  now: 'classic' as ShellName,
  /** the veil over the window: coming in over the interface being left ('in'), covering it while the next one is
   *  built ('on'), fading off the new one ('lifting'), or none */
  veil: 'off' as 'off' | 'in' | 'on' | 'lifting',
});

// (an interface that never says it is drawn must not leave the veil standing over it)
const LIFT_AT_LATEST_MS = 6000;
let liftTimer = 0;

/** The interface the app starts in (before anything is drawn: no move). */
export function startIn(name: ShellName) {
  shell.set({ now: name, veil: 'off' });
}

/** Go to the other interface. Whatever lies over the page (the playing page, the queue, a dialog, a menu) is closed. */
export function switchShell(to: ShellName) {
  const s = shell.get();
  if (s.veil !== 'off' || s.now === to) return;
  ui.set({ layer: 'none', queue: false, modal: null, menu: null });
  shell.set({ veil: 'in' });
  // (the old interface let go and the new one asked for once the veil is fully in — and painted: the frame after its
  // fade, so the wait that follows happens under a veil already on the screen)
  window.setTimeout(
    () =>
      requestAnimationFrame(() => {
        shell.set({ now: to, veil: 'on' });
        liftTimer = window.setTimeout(shellShown, LIFT_AT_LATEST_MS);
      }),
    duration('--t-enter'),
  );
  // (fetched here, not imported: the settings' module brings the player and the engine, which the first paint of the
  // web build's workshop must not wait for)
  import('./settings').then(({ setSettings }) => setSettings({ ui: to })).catch(() => {});
}

/** Called by an interface once its first frame is on the screen: the veil over it fades off. */
export function shellShown() {
  // (the space's first frame clears the startup mask; the classic pages wait for their covers: HomeBackdrop.tsx)
  if (shell.get().now === 'space') bootShown();
  if (shell.get().veil !== 'on') return;
  clearTimeout(liftTimer);
  shell.set({ veil: 'lifting' });
  setTimeout(() => shell.get().veil === 'lifting' && shell.set({ veil: 'off' }), duration('--t-enter'));
}
