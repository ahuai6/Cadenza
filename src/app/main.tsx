import './lyric-words';
import './lyric-editor-words';
// Two ways in: the desktop app (the music library, the player and the workshop) or the web build (the workshop alone,
// its project kept in this browser). The desktop app has two interfaces on one logic: the classic pages and the space,
// moved between without a restart (actions/shell.ts); it starts in the one last used (the `ui` setting). The desktop
// lyrics have an isolated entry route.
import './styles/base.css';
import './words';
import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { D, Lib } from './bridge';
import { loadKept } from './kept';
import { pointerFocusRelease } from './focus';
import { installTips } from './ui/tips';
import { installScrollHover } from './ui/scroll-hover';
import { shell, startIn, type ShellName } from './actions/shell';
import { useStore } from './state';
import sw from './ui/ShellSwap.module.css';
import { installBootMask } from './boot-mask';

installBootMask();
pointerFocusRelease();

// (each interface's code is fetched the first time it is shown: the classic pages never load the space's scene)
const Shell = lazy(() => import('./views/Shell').then((m) => ({ default: m.Shell })));
const SpaceShell = lazy(() => import('./space/SpaceShell').then((m) => ({ default: m.SpaceShell })));

/** One interface's place, shown when it is the one up. Each has its own Suspense, so fetching one's code never takes the
 *  other off the screen. */
function Slot({ name, children }: { name: ShellName; children: React.ReactNode }) {
  const now = useStore(shell, (x) => x.now);
  return (
    <div className={sw.slot}>
      <Suspense fallback={null}>{now === name && children}</Suspense>
    </div>
  );
}
/** The veil over the window while it moves from one interface to the other (actions/shell.ts): the page's ground, and
 *  a quiet mark of waiting should the wait be long. */
function Veil() {
  const veil = useStore(shell, (x) => x.veil);
  if (veil === 'off') return null;
  return (
    <div className={sw.veil} data-veil={veil} data-shell-leaving="" aria-hidden>
      <i className={sw.wait}>
        <i />
        <i />
        <i />
      </i>
    </div>
  );
}

/** The desktop app: started once (the settings, the library, the last song, the analysis), then one interface at a time
 *  (two for a moment while it moves between them). */
function Desktop() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let off: (() => void) | null = null,
      gone = false;
    import('./actions/boot').then(({ boot }) => {
      if (!gone) off = boot(() => setReady(true));
    });
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  if (!ready) return null;
  return (
    <>
      <Slot name="classic">
        <Shell />
      </Slot>
      <Slot name="space">
        <SpaceShell />
      </Slot>
      <Veil />
    </>
  );
}

const root = createRoot(document.getElementById('root')!);
(async () => {
  // the desktop lyrics' own window (electron/desk.cjs): its lines and nothing else
  if (location.hash === '#desk') {
    const { DeskLyrics } = await import('./ui/DeskLyrics');
    root.render(<DeskLyrics />);
    return;
  }
  // (the interface's own tooltips, in place of the system's, for every interface but the desktop lyrics)
  installTips();
  installScrollHover();
  if (Lib) {
    startIn((await D?.settings().catch(() => null))?.ui === 'space' ? 'space' : 'classic');
    // (what the listener made and chose, read before any part of the interface that shows it starts)
    await loadKept();
    root.render(<Desktop />);
    return;
  }
  await loadKept();
  const { WebApp } = await import('./views/workshop/WebApp');
  root.render(<WebApp />);
})();
