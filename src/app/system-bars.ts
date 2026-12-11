// The system's bars on a phone (docs/design/phone.md, 触控规则; android: SystemBars.kt). The page draws under them:
// the app gives their room as two lengths on the root (--sa-t above, the status bar's, which the title bar takes;
// --sa-b below while upright, the navigation bar's, which the row of places takes), and hides or shows them as the
// page asks — hidden over the playing page and the effect lyrics, their icons dark on light paper, the screen's own
// margins (a phone on its side) in the page's ground colour. Hidden in the space and on every page of a phone on its
// side too: the bar then lies against the screen's top edge. A phone that keeps a black band where the bars were when they are hidden keeps them shown instead
// (`kept`): the root is marked data-bars="kept", and --sa-over-t / --sa-over-b give the room they keep over a page that
// asked them hidden (0 elsewhere).
//
//   page → app  {op:'hello'} · {op:'bars', shown, light, ground} · {op:'turn', to:'landscape'|'follow'}
//   app → page  {e:'insets', t, b, kept} (CSS px)
import { ScreenLine as L } from './bridge';
import { createStore } from '../core/emitter';
import { ui } from './state';
import { shell } from './actions/shell';

type Report = { e: 'insets'; t: number; b: number; kept?: boolean };

/** Whether the page has turned the screen onto its side itself (turnScreen), the system's rotation lock aside. */
export const turned = createStore({ landscape: false });
/** The screen turned onto its side, whichever way it is held — a phone locked upright too —, or back to following the
 *  system (upright again while its lock is on). Only where the app has a screen line. */
export function turnScreen(landscape: boolean) {
  if (!L) return;
  L.postMessage(JSON.stringify({ op: 'turn', to: landscape ? 'landscape' : 'follow' }));
  turned.set({ landscape });
}
export const canTurnScreen = () => !!L;

/** Follow the page's layer and paper for the bars; returns the function that stops. Only where the app has bars. */
export function bindSystemBars(): () => void {
  const line = L;
  if (!line) return () => {};
  const root = document.documentElement;
  const send = (o: Record<string, unknown>) => line.postMessage(JSON.stringify(o));
  const heard = (m: { data: unknown }) => {
    try {
      const r = JSON.parse(String(m.data)) as Report;
      if (r.e !== 'insets') return;
      root.style.setProperty('--sa-t', `${Math.max(0, r.t)}px`);
      root.style.setProperty('--sa-b', `${Math.max(0, r.b)}px`);
      root.dataset.bars = r.kept ? 'kept' : 'hidable';
    } catch (error) {
      console.warn('system bars report', error);
    }
  };
  line.addEventListener('message', heard);
  // (the ground as the browser resolves it — rgb(r, g, b) — whatever way the theme writes it: #fff, color-mix(…))
  const probe = document.createElement('i');
  probe.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;color:var(--bg)';
  document.body.append(probe);
  let last = '';
  const tell = () => {
    const bars = {
      op: 'bars',
      // (on its side the status bar is hidden on every page: its room is a sixth of the height there)
      shown: ui.get().layer === 'none' && shell.get().now !== 'space' && root.dataset.form !== 'landscape',
      light: root.dataset.theme !== 'dark',
      ground: getComputedStyle(probe).color,
    };
    const key = JSON.stringify(bars);
    if (key === last) return;
    last = key;
    send(bars);
  };
  const offUi = ui.subscribe(tell),
    offShell = shell.subscribe(tell);
  // (the paper changes with the theme: the root's attribute)
  const paper = new MutationObserver(tell);
  paper.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-form'] });
  send({ op: 'hello' });
  tell();
  return () => {
    line.removeEventListener('message', heard);
    offUi();
    offShell();
    paper.disconnect();
    probe.remove();
  };
}
