import './lyric-words';
import './lyric-editor-words';
// Two ways in: the desktop app (the music library, the player and the workshop) or the web build (the workshop alone,
// its project kept in this browser). The desktop app has two interfaces, chosen at start by the `ui` setting: the
// classic pages or the space. The desktop lyrics have an isolated entry route.
import './styles/base.css';
import './words';
import { createRoot } from 'react-dom/client';
import { D, Lib } from './bridge';
import { loadKept } from './kept';
import { pointerFocusRelease } from './focus';
import { installTips } from './ui/tips';

pointerFocusRelease();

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
  const mode = D && Lib ? (await D.settings().catch(() => null))?.ui : null;
  // (what the listener made and chose, read before any part of the interface that shows it starts)
  await loadKept();
  if (mode === 'space') {
    const { SpaceShell } = await import('./space/SpaceShell');
    root.render(<SpaceShell />);
    return;
  }
  if (Lib) {
    const { Shell } = await import('./views/Shell');
    root.render(<Shell />);
  } else {
    const { WebApp } = await import('./views/workshop/WebApp');
    root.render(<WebApp />);
  }
})();
