// Starting the interface, whatever it looks like: the settings (and the engine configured from them), the language,
// the library and its live updates, the last song (paused), the background analysis; the keys; moving between pages.
// And the hooks the desktop tests read (window.__cadenza): a new interface keeps them by keeping this module.
import { listenSync } from '../device-sync';
import { detectLang, setLang as setI18n, LANGS, words, type Lang } from '../../i18n';
import { D, Lib, Online, toggleFullscreen } from '../bridge';
import { ui, lib, settings, patchLibrary, type Page } from '../state';
import * as playerApi from '../playback/player';
import * as songData from '../playback/song-data';
import * as mvApi from '../playback/mv';
import * as visualApi from '../playback/visual';
import * as lyricEdit from '../playback/lyric-edit';
import { seekBy, resumeLast } from '../playback/player';
import { engine } from '../playback/stage';
import { PLAYER, commandForKey, run } from '../commands';
import { startAnalysis, pauseAnalysis } from '../playback/analysis';
import { applyEngineConfig } from '../engineConfig';
import { loadSegmenter } from '../../engine';
import { bindEditingKey } from '../editing';
import { trackInputMode } from '../input-mode';
import * as layers from '../layers';
import { back } from '../layers';
import { jumpBack } from './jump';
import { applyUiFont } from '../uifont';
import { bindSystemBars } from '../system-bars';
import { bindSystemMedia, runMediaOp } from './system-media';
import { setSettings } from './settings';
import { bindOnline, loadCatalogue, online } from '../online';
import '../playback/desk'; // (the desktop lyrics are fed from here, in either interface)
import { ws as workshop, engine as wsEngine } from '../workshop/project';

/** Start: `ready` is called once the settings and the library are in; `failed` if they could not be read (the page
 *  offers to try again: a new boot after this one's cleanup — audit D08, a failed start left an empty window). Returns
 *  the cleanup (the live updates off). */
export function boot(ready: () => void, failed: (error: unknown) => void = () => {}): () => void {
  if (!D || !Lib) return () => {};
  const d = D,
    l = Lib;
  let gone = false;
  (async () => {
    try {
      const st = await d.settings();
      settings.set(st);
      const lg = (st.lang && LANGS.some(([k]) => k === st.lang) ? st.lang : detectLang()) as Lang;
      await applyUiFont(lg, st.uiFont || 'default', words(lg));
      setI18n(lg);
      applyEngineConfig(st);
      lib.set({ ...(await l.get()), loaded: true });
      // (the lists' online songs not fetched yet, before the lists and the queue are read)
      await loadCatalogue();
    } catch (error) {
      console.error('start failed', error);
      if (!gone) failed(error);
      return;
    }
    if (gone) return;
    ready();
    // Restore the listening dock and its queue, paused, while leaving the library in front.
    resumeLast().catch(() => {});
    // what the first play would otherwise wait for, made in idle time after launch: the audio context and the word
    // segmenter's dictionary
    const idle = (f: () => void) =>
      typeof requestIdleCallback !== 'undefined' ? requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 1500);
    idle(() => {
      try {
        playerApi.warmAudio();
      } catch {
        /* ignore */
      }
      loadSegmenter().catch(() => {});
    });
    startAnalysis();
    // (what the listener's other devices change, applied here as it comes)
    listenSync();
  })();
  // During effects playback, automatic analysis fills the basic reading and defers GPU quality upgrades.
  const watch = () => pauseAnalysis(ui.get().layer === 'fx' && playerApi.player.get().playing, 'watching');
  const offW = [ui.subscribe(watch), playerApi.player.subscribe(watch)];
  // (the taskbar's play / pause button shows what a click would do)
  let wasPlaying: boolean | null = null;
  const tell = () => {
    const on = playerApi.player.get().intent;
    if (on !== wasPlaying) {
      wasPlaying = on;
      d.playing?.(on)?.catch?.(() => {});
    }
  };
  offW.push(playerApi.player.subscribe(tell));
  tell();
  const offs = [
    l.onChanged((v) => lib.set(v)),
    l.onPatch((p) => lib.set(patchLibrary(lib.get(), p))),
    l.onProgress((p) => lib.set({ progress: p })),
    l.onAnalysis((a) => lib.set({ analysis: a })),
    ...(d.onWin ? [d.onWin((win) => ui.set({ win }))] : []),
    // (the media keys, the taskbar's buttons and the system's media controls, in either interface: the player's
    // commands)
    d.onMedia(runMediaOp),
    bindSystemMedia(d),
    bindOnline(),
    // (a song playing whose source's lyrics were fetched again: read them again, as a switch of lyrics is)
    ...(Online ? [Online.onLyrics(({ id }) => void lyricEdit.lyricsChanged(id))] : []),
    // (lyrics found for a song by themselves: read again, likewise)
    l.onLyricsFound(({ id }) => void lyricEdit.lyricsChanged(id)),
    // (a phone's: its system bars — their room, hidden over the playing page — and its back and return; for either
    // interface, from the start)
    bindSystemBars(),
    bindHost(),
  ];
  return () => {
    gone = true;
    offs.forEach((f) => f());
    offW.forEach((f) => f());
  };
}
/** One step back, as Esc and the mouse's back button take it: a dialog, then the queue, then the effect view and the
 *  playing page, then a secondary page (an album, a playlist, an online source's list) back to the page above it.
 *  False when there was nowhere to go back to. */
export function stepBack(): boolean {
  const u = ui.get();
  if (u.modal) ui.set({ modal: null });
  else if (u.queue) ui.set({ queue: false });
  // (a page reached from a song's menu: back to where the menu was opened)
  else if (jumpBack()) return true;
  else if (u.layer !== 'none') back();
  else if (u.page === 'library' && u.detail) ui.set({ detail: null });
  else if (u.page === 'online' && online.get().view.list) online.set({ view: { ...online.get().view, list: null } });
  else if (![...pageSteps].reverse().some((f) => f())) return false;
  return true;
}
/** steps back inside a page whose sub-page is its own state (a phone's settings part): each true when it took one */
const pageSteps = new Set<() => boolean>();
/** A page's own step back, last of all (stepBack); returns the function that removes it. */
export function onPageStep(f: () => boolean): () => void {
  pageSteps.add(f);
  return () => void pageSteps.delete(f);
}
/** what the last Esc did in the key binding (bindKeys): stepBack's answer; null while none reached it */
let escaped: boolean | null = null;
/** The system's back (a phone's gesture or key, asked by the app: window.cadenzaBack): one step back as Esc takes it —
 *  an open menu or dialog first, which stop the key on its way, then stepBack. False when there was nowhere to go
 *  back to: the app then goes to the background, the music playing on. */
export function systemBack(): boolean {
  const at = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  // (a field being typed in lets go of the keyboard first)
  if (at.closest('input,textarea,select,[contenteditable]')) {
    at.blur();
    return true;
  }
  escaped = null;
  at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  return escaped ?? true;
}
/** The app's screen back from the background (a phone's: AndroidHost's MainActivity, window.cadenzaShown). The page
 *  draws its next picture anew, whole: on some phones the screen came back black until a touch, the page's last
 *  picture gone with the background and no change on the page to draw a new one (4.1.0, a listener's phone). The root
 *  taken a shade off whole opacity and back over two frames is a change to all of it, drawn at once and invisible. */
export function redrawShown() {
  const root = document.documentElement;
  root.style.opacity = '0.999';
  // (and measured anew, once it is laid out again: the picture's canvas — the effect lyrics' captions sit at its foot —
  // and what follows the window's shape kept a size from out of sight, the captions below the screen's edge; 2026-12-11)
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      root.style.opacity = '';
      engine.refit();
      dispatchEvent(new Event('resize'));
    }),
  );
}
/** What the phone's app asks of the page, whichever interface is up (AndroidHost's MainActivity and PageHost): the
 *  system's back before it leaves, and a picture drawn anew when the screen comes back. Bound at the start, not by an
 *  interface: started in the space, the classic one that bound them was never shown (2026-12-08). */
function bindHost(): () => void {
  if (D?.platform !== 'android') return () => {};
  window.cadenzaBack = systemBack;
  window.cadenzaShown = redrawShown;
  return () => {
    if (window.cadenzaBack === systemBack) delete window.cadenzaBack;
    if (window.cadenzaShown === redrawShown) delete window.cadenzaShown;
  };
}
/** The keys: the player's own (space plays or pauses: commands/playback.ts) wherever no page takes the key for itself,
 *  Esc steps back (stepBack), arrows seek in the playing page and the effect view. The mouse's back button steps back
 *  as Esc does. */
export function bindKeys(): () => void {
  const k = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
    const u = ui.get();
    let key: string | null = null;
    if (e.key === 'Escape') {
      escaped = stepBack();
    } else if ((key = commandForKey(e.code, PLAYER)) && (u.page !== 'workshop' || u.layer !== 'none')) {
      // (the workshop page takes space for its own preview; over it, a layer gives it back to the player)
      e.preventDefault();
      run(key, PLAYER);
    } else if (e.key === 'F11') {
      e.preventDefault();
      toggleFullscreen();
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && u.layer !== 'none' && !u.modal) {
      e.preventDefault();
      seekBy(e.key === 'ArrowRight' ? 5 : -5);
    }
  };
  // (the back button is button 3; taken on its press, and its own default — none in an app's page — kept from it)
  const mouse = (e: MouseEvent) => {
    if (e.button !== 3) return;
    if (stepBack()) e.preventDefault();
  };
  addEventListener('keydown', k);
  addEventListener('mousedown', mouse);
  const offEdit = bindEditingKey(),
    offInput = trackInputMode();
  return () => {
    offEdit();
    offInput();
    removeEventListener('keydown', k);
    removeEventListener('mousedown', mouse);
  };
}
/** Go to a page (closing the now-playing and effect layers). */
export function go(page: Page) {
  // (the online page asked for once its last source is off: the library instead)
  if (page === 'online' && !online.get().sources.some((x) => x.on)) page = 'library';
  const u = ui.get();
  if (u.page === page && !u.detail) return;
  ui.set({ page, detail: null, layer: 'none', queue: false });
}

// read by the desktop tests
Object.assign((window.__cadenza ??= {}), {
  ui,
  lib,
  settings,
  setSettings,
  player: playerApi.player,
  api: { ...playerApi, ...songData, ...mvApi, ...visualApi, ...lyricEdit },
  layers,
  workshop,
  wsEngine,
  pauseAnalysis,
  online,
});
