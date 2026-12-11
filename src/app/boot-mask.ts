// The startup mask (index.html #boot): the theme's ground and the mark of waiting from the window's first frame, over
// the interface while its script runs and its first screen is made; it clears off once that screen is drawn — the
// classic pages' covers behind the glass (backdrop/HomeBackdrop.tsx), or the space's first frame (actions/shell.ts) —
// the ground first and the frost after it, so the interface comes out of the glass (the listener, 2026-12-11: not a
// black window while the app starts). The ground it shows is the one the page last had, kept here as the theme changes.

/** the latest the mask stands, whatever the interface says (ms from the script's start) */
const LIFT_AT_LATEST_MS = 6000;
/** how long its clearing takes (index.html: the frost's transition), before it is taken away */
const CLEAR_MS = 1300;
const KEY = 'cadenza.boot';

let lifted = false;

/** The interface's first screen is drawn: the mask clears off it (once; later calls do nothing). */
export function bootShown() {
  if (lifted) return;
  lifted = true;
  // (when, for the tests: ms from the page's start)
  document.documentElement.dataset.bootShown = String(Math.round(performance.now()));
  const el = document.getElementById('boot');
  if (!el) return;
  // (a frame drawn under it first: its clearing starts from the interface already there)
  requestAnimationFrame(() => {
    el.dataset.lift = '';
    window.setTimeout(() => el.remove(), CLEAR_MS);
  });
}

/** Keep the page's ground and whether it is dark, for the mask the next start shows before any script has run. */
function keepGround() {
  const root = document.documentElement,
    probe = document.createElement('i');
  probe.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;color:var(--bg)';
  const keep = () => {
    const theme = root.dataset.theme;
    if (theme !== 'light' && theme !== 'dark') return;
    document.body.append(probe);
    const ground = getComputedStyle(probe).color;
    probe.remove();
    try {
      localStorage.setItem(KEY, JSON.stringify({ dark: theme === 'dark', ground }));
    } catch {
      // (storage refused: the next start takes the system's colours)
    }
  };
  new MutationObserver(keep).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  keep();
}

/** Started with the page: the ground kept from now on, and the mask gone at the latest after LIFT_AT_LATEST_MS. */
export function installBootMask() {
  const el = document.getElementById('boot');
  if (!el) return;
  // (the desktop lyrics' window has none: index.html hides it there; it is taken away, and nothing is kept from a page
  // that has no theme of its own)
  if (location.hash === '#desk') {
    lifted = true;
    el.remove();
    return;
  }
  keepGround();
  window.setTimeout(bootShown, LIFT_AT_LATEST_MS);
}
