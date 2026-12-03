// The library and the listening dock share a book. The dock opens into the full lyric spread without moving the page.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tx, lang as langStore } from '../../i18n';
import { D } from '../bridge';
import { ui, lib, settings, useStore, trackOf, keep, type Page } from '../state';
import { Icon } from '../ui/icons';
import { ContextMenu, Cover, Toast, Turn } from '../ui/kit';
import { player } from '../playback/player';
import { BackgroundActivity } from '../ui/BackgroundActivity';
import mark from '../brand/mark.svg';
import { LibraryView } from './Library';
import { PosterWall } from './Wall';
import { SettingsView } from './Settings';
import { boot, bindKeys, go } from '../actions/boot';
import { ListeningDock, PlayerCard, QueuePanel } from './Player';
import { Stage, NowPlaying, NpDisplay } from './NowPlaying';
import { EffectView, FxTools, FxPanelButton, fxParts } from './Effect';
import { ModalHost, askText, editMeta, exportTrack } from './Modals';
import { WorkshopPage, sendToWorkshop } from './workshop/Workshop';
import { setHost } from '../commands';
import { Guard } from '../ui/Guard';
import { back, openNp, refs, refreshSpread } from '../layers';
import { MiniLyrics } from '../ui/MiniLyrics';
import { EditModeButton } from '../ui/EditModeButton';
import { WindowButtons } from './WindowButtons';
import s from './Shell.module.css';

function resolveTheme(t: string) {
  return t === 'light' || t === 'dark' ? t : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function useTheme() {
  const t = useStore(settings, (x) => x.theme),
    tone = useStore(settings, (x) => x.tone);
  useLayoutEffect(() => {
    const apply = () => {
      const r = document.documentElement;
      r.dataset.theme = resolveTheme(t);
      r.dataset.tone = tone === 'white' ? 'white' : 'paper';
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [t, tone]);
}

export function Shell() {
  const page = useStore(ui, (x) => x.page),
    layer = useStore(ui, (x) => x.layer),
    modal = useStore(ui, (x) => !!x.modal),
    menu = useStore(ui, (x) => !!x.menu);
  const hasTrack = useStore(player, (x) => !!x.id),
    songId = useStore(player, (x) => x.shownId || x.id);
  const lng = useStore(langStore, (x) => x.lang);
  const [ready, setReady] = useState(false);
  useTheme();
  // start (the settings, the library, the last song, the analysis) and the keys: actions/boot.ts
  useEffect(() => boot(() => setReady(true)), []);
  useEffect(bindKeys, []);
  // (what this interface can do for the library's commands: ask a name, open the tag editor, the export, the workshop)
  useEffect(
    () => setHost({ ask: askText, editTags: editMeta, exportVideo: exportTrack, toWorkshop: sendToWorkshop }),
    [],
  );
  // full screen over the picture: the window's buttons (leaving full screen) show only while the pointer moves, as the
  // play page's and the effect view's own controls do
  const full = useStore(ui, (x) => x.win.full),
    mini = useStore(ui, (x) => !!x.win.mini),
    idle = useStore(ui, (x) => x.idle);
  useEffect(() => {
    const setIdle = (v: boolean) => ui.get().idle !== v && ui.set({ idle: v });
    // (full screen over the playing page; over the effect lyrics at any size, as their bars always rested)
    if (layer === 'none' || (!full && layer !== 'fx')) {
      setIdle(false);
      return;
    }
    let tm = 0;
    const wake = () => {
      setIdle(false);
      clearTimeout(tm);
      // (not while something has the keyboard's focus or a menu is open: what is being used stays)
      tm = window.setTimeout(() => {
        const u = ui.get(),
          parts = fxParts.get();
        if (u.queue || u.modal || u.menu || parts.panel || parts.list) return;
        if (!document.querySelector(':focus-visible, [aria-expanded="true"]')) setIdle(true);
      }, 2600);
    };
    const evs = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
    evs.forEach((e) => addEventListener(e, wake, { passive: true }));
    wake();
    return () => {
      clearTimeout(tm);
      evs.forEach((e) => removeEventListener(e, wake));
      setIdle(false);
    };
  }, [full, layer]);

  if (!ready) return <div className={s.boot} />;
  const top = modal ? 'modal' : menu ? 'menu' : layer;
  return (
    // a language change rebuilds the interface (every label is read again)
    <div
      key={lng}
      className={s.shell}
      data-page={page}
      data-layer={layer}
      data-top={top}
      data-idle={idle || undefined}
      data-mini={mini || undefined}
      data-card={(page !== 'workshop' && hasTrack) || undefined}
    >
      <ChapterWash />
      <TitleBar />
      <main data-scroll data-test="sheet" className={s.page} aria-hidden={layer !== 'none'} inert={layer !== 'none'}>
        {/* a page turns: the old one fades out, the new one rises in */}
        <Turn k={page} className={s.pageInner} boxClassName={s.pageBox}>
          <Guard name="page" k={page}>
            {page === 'library' && <LibraryView />}
            {page === 'wall' && <PosterWall />}
            {page === 'settings' && <SettingsView />}
            {page === 'workshop' && <WorkshopPage />}
          </Guard>
        </Turn>
      </main>
      {page !== 'workshop' && hasTrack && (
        <ListeningDock
          corner={
            // (the window's buttons, where the title bar has them: they stay while the playing page grows over the
            // title bar's corner and fade with the bar's content, instead of going at once under the page — 4.0.0-alpha.19)
            <div className={s.winRide} inert aria-hidden="true">
              <WindowButtons className={s.winbtns} />
            </div>
          }
        />
      )}
      {/* (each large part in a Guard: one failing shows nothing of itself until the next song — never a white window) */}
      {/* the playing page: one sheet the height of the window that slides over the library from the right (layers.ts) */}
      <NpPanel>
        <Stage />
        {/* (the play controls at the foot of the page slide with it) */}
        {hasTrack && (
          <Guard name="player bar" k={songId}>
            <PlayerCard tools={layer === 'fx' ? <FxTools /> : undefined} />
          </Guard>
        )}
        {hasTrack && (
          <Guard name="now playing" k={songId}>
            <NowPlaying />
          </Guard>
        )}
        {hasTrack && (
          <Guard name="effect lyrics" k={songId}>
            <EffectView />
          </Guard>
        )}
      </NpPanel>
      <Guard name="queue" k={songId}>
        <QueuePanel />
      </Guard>
      <ModalHost />
      {mini && <MiniLyrics />}
      <ContextMenu />
      <Toast />
    </div>
  );
}

/** The cover's tint belongs to the window surface, so the title bar and scroller see the same light. */
function ChapterWash() {
  const album = useStore(ui, (x) => (x.page === 'library' && x.detail?.kind === 'album' ? x.detail.key : null));
  const cover = useStore(
    lib,
    (x) => album !== null && x.tracks.find((t) => t.cover && (t.album || '').trim().toLowerCase() === album)?.cover,
  );
  return (
    <div className={s.ambience} aria-hidden="true">
      <Turn k={cover || ''} className={s.ambienceLayer} boxClassName={s.ambienceLayer}>
        {cover && <Cover k={cover} className={s.wash} eager />}
      </Turn>
    </div>
  );
}

/** The playing page's sheet: over the whole window, the title bar's place included, with its own bar — the way back,
 *  a place to drag the window by, and the window's buttons. layers.ts slides it; its scrim dims the library it covers. */
function NpPanel({ children }: { children: React.ReactNode }) {
  const panel = useRef<HTMLDivElement>(null),
    scrim = useRef<HTMLDivElement>(null),
    shade = useRef<HTMLDivElement>(null),
    groundBar = useRef<HTMLDivElement>(null),
    groundPage = useRef<HTMLDivElement>(null);
  const layer = useStore(ui, (x) => x.layer);
  useLayoutEffect(() => {
    refs.panel = panel.current;
    refs.scrim = scrim.current;
    refs.shade = shade.current;
    refs.groundBar = groundBar.current;
    refs.groundPage = groundPage.current;
    refreshSpread();
    return () => {
      refs.panel = null;
      refs.scrim = null;
      refs.shade = null;
      refs.groundBar = null;
      refs.groundPage = null;
    };
  }, []);
  return (
    <>
      <div className={s.npScrim} ref={scrim} data-vis="false" data-test="np-scrim" aria-hidden="true" onClick={back} />
      <div className={s.npShade} ref={shade} data-vis="false" aria-hidden="true">
        <i />
      </div>
      <div className={s.npPanel} ref={panel} data-vis="false" data-test="np-panel">
        {/* (the grounds the sheet is: the player bar's grey it grows out of, the page's dark it becomes — layers.ts) */}
        <div className={s.npGround} ref={groundBar} data-ground="bar" aria-hidden="true" />
        <div className={s.npGround} ref={groundPage} data-ground="page" aria-hidden="true" />
        {children}
        <div
          className={s.npBar}
          data-sheet-fade=""
          data-test="np-bar"
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('button,input')) D?.win('max');
          }}
        >
          <button
            type="button"
            className={s.npBack}
            data-test="np-collapse"
            aria-label={tx(layer === 'fx' ? 's.fxExit' : 's.collapse')}
            inert={layer === 'none'}
            onClick={back}
          >
            <Icon n={layer === 'fx' ? 'chevronLeft' : 'chevronRight'} size={18} />
            <span>{tx(layer === 'fx' ? 's.fxExit' : 's.collapse')}</span>
          </button>
          <div className={s.npBarEnd}>
            {layer === 'np' && <NpDisplay className={s.npBack} />}
            {layer === 'fx' && <FxPanelButton className={s.npBack} />}
            <WindowButtons className={s.winbtns} />
          </div>
        </div>
      </div>
    </>
  );
}

/** The places to go, in the middle of the title bar: the song playing, and the pages of the sheet. */
const NAV: [Page, string][] = [
  ['library', 's.library'],
  ['wall', 's.wall'],
  ['workshop', 's.workshop'],
];
let beforeSettings: Page = 'library';
function TitleBar() {
  const bar = useRef<HTMLElement>(null);
  const page = useStore(ui, (x) => x.page),
    layer = useStore(ui, (x) => x.layer),
    song = useStore(player, (x) => x.shownId || x.id),
    hasTrack = useStore(lib, () => !!trackOf(song));
  const onStage = layer !== 'none';
  useLayoutEffect(() => {
    refs.titlebar = bar.current;
    refreshSpread();
    return () => {
      refs.titlebar = null;
    };
  }, []);
  return (
    <header
      data-test="titlebar"
      ref={bar}
      className={s.tb}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('button,input')) D?.win('max');
      }}
    >
      <div className={s.brand}>
        {/* (the letter alone, in the title bar's ink: a mask, so it reads on either theme) */}
        <i className={s.mark} style={{ ['--mark' as string]: `url("${mark}")` }} aria-hidden="true" />
        <span className="display">Cadenza</span>
      </div>
      <nav className={s.places} aria-label="Cadenza" data-test="places">
        {NAV.map(([k, label]) => (
          <button
            key={k}
            type="button"
            data-page={k}
            aria-current={page === k ? 'page' : undefined}
            onClick={() => (ui.get().page === k ? ui.set({ layer: 'none', queue: false }) : go(k))}
          >
            {tx(label)}
          </button>
        ))}
      </nav>
      <div className={s.tbEnd}>
        <BackgroundActivity className={s.busy} />
        <EditModeButton className={s.modeEntry} />
        <button
          type="button"
          className={s.spreadAction}
          disabled={!hasTrack}
          aria-label={tx(onStage ? 's.collapse' : 's.expand')}
          onClick={onStage ? back : openNp}
        >
          <span aria-hidden="true" data-hidden={onStage || undefined}>
            {tx('s.expand')}
          </span>
          <span aria-hidden="true" data-hidden={!onStage || undefined}>
            {tx('s.collapse')}
          </span>
        </button>
        <button
          type="button"
          className={s.round}
          data-page="settings"
          aria-current={page === 'settings' ? 'page' : undefined}
          title={tx('s.settings')}
          aria-label={tx('s.settings')}
          onClick={() => {
            const u = ui.get();
            // (the settings are opened by this button, and closed by it: back to the page they were opened over)
            if (u.page === 'settings' && u.layer === 'none') go(beforeSettings);
            else if (u.page === 'settings') ui.set({ layer: 'none', queue: false });
            else {
              beforeSettings = u.page;
              go('settings');
            }
          }}
        >
          <Icon n="settings" size={18} />
        </button>
      </div>
      {/* (the window's buttons sit at the window's corner — over the player bar's block when it is there — and the
          title bar's own controls end at the page's edge, never across the two) */}
      <WindowButtons className={s.winbtns + ' ' + s.tbWin} />
    </header>
  );
}

export { keep };
