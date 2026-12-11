// The library and the listening dock share a book. The dock opens into the full lyric spread without moving the page.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { rememberSpot } from '../actions/jump';
import { tx, lang as langStore } from '../../i18n';
import { winOp } from '../bridge';
import { ui, lib, settings, useStore, keep, trackOf, type Page } from '../state';
import { Icon } from '../ui/icons';
import { ContextMenu, Cover, Toast, Turn } from '../ui/kit';
import { player } from '../playback/player';
import { BackgroundActivity } from '../ui/BackgroundActivity';
import mark from '../brand/mark.svg';
import { LibraryView } from './Library';
import { PosterWallLayer } from './Wall';
import { SettingsView } from './Settings';
import { bindKeys, go } from '../actions/boot';
import { bindTurn } from '../turn';
import { shellShown, switchShell } from '../actions/shell';
import { findOnline, online } from '../online';
import type { Where } from '../commands';
import { OnlineView } from './Online';
import { ListeningDock, PlayerCard, QueuePanel } from './Player';
import { Stage, NowPlaying, NpDisplay } from './NowPlaying';
import { EffectView, FxTools, FxPanelButton, fxParts } from './Effect';
import { ModalHost, askConfirm, askText, editMeta, exportTrack } from './Modals';
import { WorkshopPage, sendToWorkshop } from './workshop/Workshop';
import { setHost } from '../commands';
import { Guard } from '../ui/Guard';
import { back, refs, refreshSpread } from '../layers';
import { MiniLyrics } from '../ui/MiniLyrics';
import { EditModeButton } from '../ui/EditModeButton';
import { WindowButtons } from './WindowButtons';
import { PageFloat, toTop } from './PageFloat';
import { Tour, tour } from './Tour';
import { useEditing } from '../editing';
import { songHsl } from '../ui/songColor';
import { usePhone, usePortraitPhone } from '../form';
import { canTurnScreen, turnScreen, turned } from '../system-bars';
import { HomeBackdrop } from '../backdrop/HomeBackdrop';
import s from './Shell.module.css';

function resolveTheme(t: string) {
  return t === 'light' || t === 'dark' ? t : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function useTheme() {
  const t = useStore(settings, (x) => x.theme);
  useLayoutEffect(() => {
    const apply = () => {
      const r = document.documentElement;
      r.dataset.theme = resolveTheme(t);
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [t]);
}

/** how long the pointer rests before the bars over the picture go (ms) */
const IDLE_MS = 2600;
/** how long after the bars went (a control used, the pointer leaving them) the pointer's moves away from them do not
 *  bring them back (ms): the move of leaving them. Counted from their going, never from the last move — counted from the
 *  last move, a pointer that kept moving never brought them (nor itself) back (4.0.0) */
const QUIET_MS = 450;
/** the bars over the picture: the top bar and the player bar it shares with the playing page */
const BARS = '[data-test="np-bar"], [data-test="card"]';
export function Shell() {
  const page = useStore(ui, (x) => x.page),
    layer = useStore(ui, (x) => x.layer),
    modal = useStore(ui, (x) => !!x.modal),
    menu = useStore(ui, (x) => !!x.menu);
  const songId = useStore(player, (x) => x.shownId || x.id),
    // (a song the library has: a remembered id it no longer holds — its file gone or renamed — draws no player bar, and
    // the page keeps no room for one; 2026-12-07, the page ended short of the foot over nothing)
    hasTrack = useStore(lib, () => !!songId && !!trackOf(songId));
  const lng = useStore(langStore, (x) => x.lang);
  const sheet = useRef<HTMLElement>(null);
  const editing = useEditing(),
    portraitPhone = usePortraitPhone();
  useTheme();
  useSongTint();
  // (the workshop is a place of the edit mode: leaving the mode there goes back to the library — 4.0.0-alpha.23)
  useEffect(() => {
    if (!editing && ui.get().page === 'workshop') go('library');
  }, [editing]);
  // (and the online page, once its last source is turned off)
  const anyOnline = useStore(online, (x) => x.sources.some((src) => src.on)),
    onlineKnown = useStore(online, (x) => x.sources.length > 0);
  useEffect(() => {
    if (onlineKnown && !anyOnline && ui.get().page === 'online') go('library');
  }, [anyOnline, onlineKnown]);
  // the keys (the app itself was started by main.tsx: actions/boot.ts)
  useEffect(bindKeys, []);
  useEffect(bindTurn, []);
  // (drawn: the space, if this is a move from it, fades off — two frames, so the first one is on the screen)
  useEffect(() => {
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(shellShown)));
    return () => cancelAnimationFrame(raf);
  }, []);
  // (what this interface can do for the library's commands: ask a name, open the tag editor, the export, the workshop)
  useEffect(
    () =>
      setHost({
        ask: askText,
        confirm: askConfirm,
        editTags: editMeta,
        exportVideo: exportTrack,
        toWorkshop: sendToWorkshop,
        show: showWhere,
      }),
    [],
  );
  // full screen over the picture: the window's buttons (leaving full screen) show only while the pointer moves, as the
  // play page's and the effect view's own controls do
  const full = useStore(ui, (x) => x.win.full),
    mini = useStore(ui, (x) => !!x.win.mini),
    root = useRef<HTMLDivElement>(null);
  // (the idle is set on the shell's element as it changes, never through a render: rendered, every coming and going of
  // the bars drew the whole interface again — the pages under the picture included — and the effect lyrics stuttered
  // each time the bars went or came, 4.0.0 — the listener)
  useLayoutEffect(() => {
    const put = () => {
      const el = root.current;
      if (el) el.toggleAttribute('data-idle', ui.get().idle);
    };
    put();
    return ui.subscribe(put);
  }, [lng]);
  useEffect(() => {
    const setIdle = (v: boolean) => ui.get().idle !== v && ui.set({ idle: v });
    // (full screen over the playing page; over the effect lyrics at any size, as their bars always rested)
    if (layer === 'none' || (!full && layer !== 'fx')) {
      setIdle(false);
      return;
    }
    let tm = 0,
      // a control of the bars was used (played, paused, sought…): the pointer leaving the bars then means done
      used = false,
      // the bars just went away so: until then the pointer still moving away does not bring them back (performance.now)
      quietUntil = 0;
    // (not while something has the keyboard's focus or a menu is open: what is being used stays)
    const busy = () => {
      const u = ui.get(),
        parts = fxParts.get();
      return (
        !!(u.queue || u.modal || u.menu || parts.panel || parts.list) ||
        !!document.querySelector(':focus-visible, [aria-expanded="true"]')
      );
    };
    const wake = () => {
      setIdle(false);
      clearTimeout(tm);
      tm = window.setTimeout(() => !busy() && setIdle(true), IDLE_MS);
    };
    const inBars = (t: EventTarget | null) => t instanceof Element && !!t.closest(BARS);
    const onMove = (e: PointerEvent) => {
      // (the listener's wish, 4.0.0: once a control was used and the pointer leaves the bars, they go at once — the
      // still moment still hides them when nothing was used)
      if (used && !inBars(e.target) && !busy()) {
        used = false;
        quietUntil = performance.now() + QUIET_MS;
        clearTimeout(tm);
        setIdle(true);
        return;
      }
      if (performance.now() < quietUntil && !inBars(e.target)) return;
      quietUntil = 0;
      wake();
    };
    const onUse = (e: Event) => {
      const t = e.target;
      if (t instanceof Element && inBars(t) && t.closest('button, input, [role="slider"]')) used = true;
    };
    const onOther = (e: Event) => {
      // (a click on the bare picture of the effect lyrics puts the bars and the pointer away at once — user 2026-12-06;
      // the pointer settling after it does not bring them back. A second click of a double one does the same, and the
      // double click itself plays, pauses or seeks: Effect.tsx onPictureDouble)
      if (
        e.type === 'pointerdown' &&
        layer === 'fx' &&
        e.target instanceof Element &&
        e.target.matches('[data-test="fx"]') &&
        !busy()
      ) {
        // (a finger has no pointer to move: its tap on the picture brings the bars back as well as it puts them away)
        if ((e as PointerEvent).pointerType === 'touch' && ui.get().idle) {
          quietUntil = 0;
          wake();
          return;
        }
        used = false;
        quietUntil = performance.now() + QUIET_MS;
        clearTimeout(tm);
        setIdle(true);
        return;
      }
      quietUntil = 0;
      wake();
    };
    const evs = ['pointerdown', 'keydown', 'wheel'] as const;
    evs.forEach((e) => addEventListener(e, onOther, { passive: true }));
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerup', onUse, { passive: true, capture: true });
    addEventListener('change', onUse, { passive: true, capture: true });
    wake();
    return () => {
      clearTimeout(tm);
      evs.forEach((e) => removeEventListener(e, onOther));
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUse, { capture: true });
      removeEventListener('change', onUse, { capture: true });
      setIdle(false);
    };
  }, [full, layer]);

  const top = modal ? 'modal' : menu ? 'menu' : layer;
  return (
    // a language change rebuilds the interface (every label is read again)
    <div
      key={lng}
      ref={root}
      className={s.shell}
      data-page={page}
      data-layer={layer}
      data-top={top}
      data-mini={mini || undefined}
      data-card={(page !== 'workshop' && hasTrack) || undefined}
    >
      <ChapterWash />
      <TitleBar sheet={sheet} buttonsOnBar={page !== 'workshop' && page !== 'wall' && hasTrack} />
      <main
        ref={sheet}
        data-scroll
        data-test="sheet"
        className={s.page}
        aria-hidden={layer !== 'none'}
        inert={layer !== 'none'}
      >
        {/* a page turns: the old one fades out, the new one rises in */}
        {/* (the poster wall lies over the library, which is only faded under it: kept as it was — its scroll, its
            rows — and back without being built again, which was a few heavy frames as the wall closed) */}
        <Turn k={page === 'wall' ? 'library' : page} className={s.pageInner} boxClassName={s.pageBox}>
          <Guard name="page" k={page === 'wall' ? 'library' : page}>
            {(page === 'library' || page === 'wall') && <LibraryView />}
            {page === 'online' && <OnlineView />}
            {page === 'settings' && <SettingsView />}
            {page === 'workshop' && <WorkshopPage />}
          </Guard>
        </Turn>
      </main>
      <PageFloat scroller={sheet} />
      <PosterWallLayer />
      <Tour />
      {portraitPhone && <FootPlaces sheet={sheet} />}
      {page !== 'workshop' && hasTrack && (
        <ListeningDock
          corner={
            // (the window's buttons, where the title bar has them: they stay while the playing page grows over the
            // title bar's corner and fade with the bar's content, instead of going at once under the page — 4.0.0-alpha.19;
            // since 4.2 the bar lies over the title bar at rest, so these are the ones that are clicked)
            <div className={s.winRide}>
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

/** The window's ground under everything: the backdrop (the song's colour, the library's covers, the glass), and an
 *  album page's cover tint over it. */
function ChapterWash() {
  const album = useStore(ui, (x) => (x.page === 'library' && x.detail?.kind === 'album' ? x.detail.key : null));
  const cover = useStore(
    lib,
    (x) => album !== null && x.tracks.find((t) => t.cover && (t.album || '').trim().toLowerCase() === album)?.cover,
  );
  return (
    <div className={s.ambience} aria-hidden="true">
      <HomeBackdrop className={s.backdrop} />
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
    groundPage = useRef<HTMLDivElement>(null),
    seal = useRef<HTMLDivElement>(null);
  const layer = useStore(ui, (x) => x.layer);
  // (the layer last open: the bar keeps its words and its tool while it fades as that layer closes)
  const lastOpen = useRef<'np' | 'fx'>('np');
  if (layer === 'np' || layer === 'fx') lastOpen.current = layer;
  const barLayer = lastOpen.current;
  useLayoutEffect(() => {
    refs.panel = panel.current;
    refs.scrim = scrim.current;
    refs.shade = shade.current;
    refs.groundBar = groundBar.current;
    refs.groundPage = groundPage.current;
    refs.seal = seal.current;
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
        {/* (the bar's left edge sealed: a sheen and a soft shade inside it, riding on the edge — layers.ts) */}
        <div className={s.npSeal} ref={seal} data-ground="seal" aria-hidden="true" />
        <div
          className={s.npBar}
          data-sheet-fade=""
          data-test="np-bar"
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('button,input')) winOp?.('max');
          }}
        >
          <button
            type="button"
            className={s.npBack}
            data-test="np-collapse"
            aria-label={tx(barLayer === 'fx' ? 's.fxExit' : 's.collapse')}
            inert={layer === 'none'}
            onClick={back}
          >
            <Icon n={barLayer === 'fx' ? 'chevronLeft' : 'chevronRight'} size={18} />
            <span>{tx(barLayer === 'fx' ? 's.fxExit' : 's.collapse')}</span>
          </button>
          <div className={s.npBarEnd}>
            {/* (the tool of the layer last open stays as the page closes, and fades with the collapse button — taken away
                at once, it was gone before the rest of the bar had begun to fade; the listener, 2026-12-11) */}
            {barLayer === 'np' && <NpDisplay className={s.npBack} inert={layer === 'none'} />}
            {barLayer === 'fx' && <FxPanelButton className={s.npBack} inert={layer === 'none'} />}
            <WindowButtons className={s.winbtns} />
          </div>
        </div>
      </div>
    </>
  );
}

/** On a phone, the screen onto its side from the title bar — the system's rotation lock aside, so a listener who keeps
 *  it locked upright need not turn it off for the playing page or the space (the listener, 2026-12-11) — and back. */
function TurnButton() {
  const phone = usePhone(),
    side = useStore(turned, (x) => x.landscape);
  if (!phone || !canTurnScreen()) return null;
  const label = tx(side ? 's.turnUp' : 's.turnSide');
  return (
    <button
      type="button"
      className={s.round}
      data-test="turn-screen"
      aria-pressed={side}
      title={label}
      aria-label={label}
      onClick={() => turnScreen(!side)}
    >
      <Icon n="rotate" size={18} />
    </button>
  );
}

/** The places to go, in the middle of the title bar (along the foot on a phone held upright): the pages of the sheet
 *  (online only with a source on, the workshop only in the edit mode). */
const NAV: [Page, string, string][] = [
  ['library', 's.library', 'library'],
  ['wall', 's.wall', 'wall'],
  ['online', 's.online', 'online'],
  ['workshop', 's.workshop', 'workshop'],
];
/** The places shown now. */
function usePlaces() {
  const editing = useEditing(),
    anyOnline = useStore(online, (x) => x.sources.some((src) => src.on)),
    // (shown for the tour's last step, the online sources, until it is answered: Tour.tsx)
    guided = useStore(tour, (x) => x.showOnline);
  return NAV.filter(([k]) => (k !== 'workshop' || editing) && (k !== 'online' || anyOnline || guided));
}
/** A place chosen: its page; the page open, chosen again: the playing page closes if it was up, else back to its top. */
function openPlace(k: Page, sheet: HTMLElement | null) {
  const u = ui.get();
  if (u.page !== k) go(k);
  else if (u.layer !== 'none' || u.queue) ui.set({ layer: 'none', queue: false });
  else toTop(sheet);
}
let beforeSettings: Page = 'library';

/** Where a song's menu leads (commands/library.ts, track.goAlbum / goArtist): an album's or an artist's page of the
 *  library, on its shelf (whose name its way back shows), or the online page searching the song's source. */
function showWhere(w: Where) {
  // (its way back returns here: actions/jump.ts)
  rememberSpot(w);
  if ('key' in w)
    ui.set({
      page: 'library',
      section: w.kind === 'album' ? 'albums' : 'artists',
      detail: { kind: w.kind, key: w.key },
      layer: 'none',
      queue: false,
    });
  else {
    findOnline(w.source, w.q);
    ui.set({ page: 'online', detail: null, layer: 'none', queue: false });
  }
}

/** The playing song's colour (its cover's ambient palette), as --song-tint on the window: the title bar's one touch of
 *  colour comes from the music, as every colour of the interface does (docs/DESIGN.md). Kept readable on the paper:
 *  some saturation, a lightness the theme's ink would have. */
function useSongTint() {
  // (the song's colour as soon as its cover is read: projection.face, before its scene is)
  const ambient = useStore(player, (x) => x.session?.ambient ?? (x.face?.id === x.id ? x.face.ambient : null));
  // (between two songs there is no picture for a moment: the colour stays as it was and then eases straight to the
  // next song's, rather than back to the ink and out again — 4.0.0-alpha.35; it goes only when no song is chosen)
  const between = useStore(player, (x) => !!x.id && !x.session);
  useLayoutEffect(() => {
    const root = document.documentElement,
      c = ambient ? ambient.cols[0] || ambient.base : null;
    if (!c) {
      if (!between) {
        root.style.removeProperty('--song-tint');
        delete root.dataset.tinted;
      }
      return;
    }
    // (the backdrop's wash of the song's colour follows the same colour: backdrop/HomeBackdrop.tsx)
    root.dataset.tinted = '';
    // (a grey cover stays grey; a coloured one is held between these, calmer than the cover itself — the listener's
    // wish of 2026-12-05. The lightness is the theme's, --song-l, set with the theme in Shell.module.css, so a change
    // of the system's theme needs nothing from here)
    root.style.setProperty('--song-tint', songHsl(c, 0.3, 0.56, 'var(--song-l)', 0.75));
  }, [ambient, between]);
}

function TitleBar({ sheet, buttonsOnBar }: { sheet: React.RefObject<HTMLElement | null>; buttonsOnBar: boolean }) {
  const bar = useRef<HTMLElement>(null),
    settingsButton = useRef<HTMLButtonElement>(null);
  const page = useStore(ui, (x) => x.page),
    places = usePlaces();
  useLayoutEffect(() => {
    refs.titlebar = bar.current;
    refreshSpread();
    return () => {
      refs.titlebar = null;
    };
  }, []);
  return (
    <>
      {/* the bar's ground — frosted glass over the page, and the rule through it — a layer of its own under the player
        bar's block, so the block's shadow falls on it (over it, the glass cut the shadow off along the bar, and the
        playing page, growing over both, set it back at once — 4.0.0-alpha.24) */}
      <div className={s.tbGround} data-acrylic="" aria-hidden="true" />
      <header
        data-test="titlebar"
        ref={bar}
        className={s.tb}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button,input')) winOp?.('max');
        }}
      >
        {/* the name, its C the mark itself (a mask: in the song's colour, or the bar's ink without one) */}
        <div className={s.brand} aria-label="Cadenza" role="img">
          <i className={s.mark} data-mark style={{ ['--mark' as string]: `url("${mark}")` }} aria-hidden="true" />
          <span className="display" aria-hidden="true">
            adenza
          </span>
        </div>
        <nav className={s.places} aria-label="Cadenza" data-test="places">
          {places.map(([k, label]) => (
            <button
              key={k}
              type="button"
              data-page={k}
              aria-current={page === k ? 'page' : undefined}
              onClick={() => openPlace(k, sheet.current)}
            >
              {tx(label)}
            </button>
          ))}
          {/* the other interface: the rooms to walk through, entered without a restart (actions/shell.ts). On a phone
            held upright it is the one place left in the title bar (the others are at the foot); the rooms are walked by
            touch either way, best on its side (space/systems/touch.ts, docs/design/phone.md) */}
          <button
            type="button"
            data-test="enter-space"
            title={`${tx('s.space')}\n${tx('s.space.d')}`}
            // (asked first: the rooms take the graphics card and a moment to build — 4.0.0, the listener's wish)
            onClick={() =>
              void askConfirm(tx('s.space.ask'), tx('s.space.ask.d'), tx('s.space.go')).then(
                (yes) => yes && switchShell('space'),
              )
            }
          >
            {tx('s.space')}
          </button>
        </nav>
        <div className={s.tbEnd}>
          <BackgroundActivity className={s.busy} />
          {/* (where the way to the playing page was: it is on the player bar's head now — 4.0.0-alpha.23) */}
          <EditModeButton className={s.modeEntry} />
          <TurnButton />
          <button
            ref={settingsButton}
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
        {/* (under the player bar's block while it is there, which draws them again and takes the clicks: these are
          then out of the way of a screen reader too) */}
        <div className={s.tbWin} inert={buttonsOnBar} aria-hidden={buttonsOnBar || undefined}>
          <WindowButtons className={s.winbtns} />
        </div>
      </header>
    </>
  );
}

/** The places along the foot, on a phone held upright (docs/design/phone.md): the title bar's places and the settings,
 *  each an icon over a short name, in the thumb's reach under the player bar's block. */
function FootPlaces({ sheet }: { sheet: React.RefObject<HTMLElement | null> }) {
  const page = useStore(ui, (x) => x.page),
    places = usePlaces();
  const all: [Page, string, string][] = [...places, ['settings', 's.settings', 'settings']];
  return (
    <nav className={s.foot} aria-label="Cadenza" data-test="foot-places" data-acrylic="">
      {all.map(([k, label, icon]) => (
        <button
          key={k}
          type="button"
          data-page={k}
          aria-current={page === k ? 'page' : undefined}
          onClick={() => openPlace(k, sheet.current)}
        >
          <Icon n={icon} size={22} />
          <span>{tx(label)}</span>
        </button>
      ))}
    </nav>
  );
}

export { keep };
