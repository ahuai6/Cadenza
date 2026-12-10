// The player controls (progress, transport, volume, the Hi-Fi badge), the floating player card, and the queue panel,
// which opens from the card, the now-playing page and the effect view alike.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tx } from '../../i18n';
import { D, Lib } from '../bridge';
import { ui, lib, settings, useStore, useTrack, useIndex, fmtTime, songOf, openMenu } from '../state';
import { Icon } from '../ui/icons';
import { Button, IconButton, Seg, Cover, Swap, usePresence, usePictureKey } from '../ui/kit';
import { LiveEq } from '../ui/LiveEq';
import { useReorder } from '../ui/reorder';
import { engine } from '../playback/stage';
import {
  player,
  setMode,
  seekBy,
  seekFile,
  playback,
  MODES,
  MODE_ICON,
  playQueueAt,
  replayQueueAt,
  removeFromQueue,
  reorderQueue,
  clearQueue,
  type Mode,
} from '../playback/player';
import { hifi, describe, refresh as hifiRefresh } from '../playback/hifi';
import { Volume as SharedVolume } from '../ui/Volume';
import { setSettings } from '../actions/settings';
import { refs, openNp, npProgress } from '../layers';
import { Marquee } from '../ui/Marquee';
import { NpLyrics } from '../ui/NpLyrics';
import { EditModeButton } from '../ui/EditModeButton';
import { PLAYER, iconOf, label, menuFor, run } from '../commands';
import { chooseAll, endSelect, invertChosen, selection, startSelect, toggleChosen } from '../selection';
import { songHsl } from '../ui/songColor';
import { usePortraitPhone, tapStarts } from '../form';
import s from './Player.module.css';

/* ---------- progress: written straight to the DOM on every tick ---------- */
const txt = (el: HTMLElement | null, attr: string, v: string) => {
  if (!el) return;
  if (attr) {
    if (el.getAttribute(attr) !== v) el.setAttribute(attr, v);
  } else if (el.textContent !== v) el.textContent = v;
};
export function Progress({ className = '', times = true }: { className?: string; times?: boolean }) {
  const bar = useRef<HTMLDivElement>(null),
    cur = useRef<HTMLSpanElement>(null),
    tot = useRef<HTMLSpanElement>(null),
    drag = useRef(false);
  const end = () => player.get().duration || 0.01;
  useEffect(() => {
    const paint = (t: number) => {
      const d = end(),
        k = Math.min(1, Math.max(0, t / d));
      bar.current?.style.setProperty('--k', k.toFixed(5));
      txt(bar.current, 'aria-valuenow', String(Math.round(t)));
      // (the ending after the music is not counted: the time stops at the song's length)
      // (the times written only when they change — once a second —: a text written anew each frame is a layout each frame)
      txt(cur.current, '', fmtTime(Math.min(t, d)));
      txt(tot.current, '', fmtTime(d));
    };
    paint(playback.time());
    // (a bar out of use — the play page's while the page is down, inert — is not written each frame: it is painted when
    // its layer changes, before it shows. Written all the same, it was a style recalculation each frame for nothing)
    const a = engine.on('tick', () => {
        if (!bar.current?.closest('[inert]')) paint(playback.time());
      }),
      b = player.subscribe((x, y) => {
        if (x.duration !== y.duration || x.phase !== y.phase || x.id !== y.id) paint(playback.time());
      }),
      c = ui.subscribe((x, y) => {
        if (x.layer !== y.layer) paint(playback.time());
      });
    return () => {
      a();
      b();
      c();
    };
  }, []);
  const at = (e: React.PointerEvent) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * end();
  };
  return (
    <div className={s.prog + ' ' + className} data-times={times}>
      {times && (
        <span className={s.pt} ref={cur}>
          0:00
        </span>
      )}
      <div
        className={s.bar}
        ref={bar}
        data-test="progress"
        role="slider"
        aria-label={tx('s.nowPlaying')}
        aria-valuemin={0}
        tabIndex={0}
        onPointerDown={(e) => {
          drag.current = true;
          bar.current!.dataset.drag = 'true';
          e.currentTarget.setPointerCapture(e.pointerId);
          seekFile(at(e), true);
        }}
        onPointerMove={(e) => {
          if (drag.current) seekFile(at(e), true);
        }}
        onPointerUp={(e) => {
          if (drag.current) {
            drag.current = false;
            bar.current!.dataset.drag = '';
            seekFile(at(e), false);
          }
        }}
        onPointerCancel={() => {
          drag.current = false;
          bar.current!.dataset.drag = '';
          seekFile(playback.time(), false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') {
            e.stopPropagation();
            seekBy(5);
          } else if (e.key === 'ArrowLeft') {
            e.stopPropagation();
            seekBy(-5);
          }
        }}
      >
        <i className={s.fill} />
        <i className={s.head} />
      </div>
      {times && (
        <span className={s.pt} ref={tot}>
          0:00
        </span>
      )}
    </div>
  );
}

export function Transport({ big }: { big?: boolean }) {
  // (the play button's icon and name come from the command, which reads the player: subscribed here so it is drawn
  // again as the player starts and stops)
  useStore(player, (x) => x.intent);
  const loading = useStore(player, (x) => x.loading);
  return (
    <div className={s.trans} data-test="transport" data-big={big || undefined}>
      <IconButton
        n={iconOf('player.prev', PLAYER)}
        label={label('player.prev', PLAYER)}
        size={big ? 'lg' : undefined}
        iconSize={big ? 22 : 18}
        onClick={() => run('player.prev', PLAYER)}
      />
      <IconButton
        n={iconOf('player.toggle', PLAYER)}
        label={label('player.toggle', PLAYER)}
        solid
        size={big ? 'xl' : 'lg'}
        iconSize={big ? 28 : 20}
        className={s.playb}
        data-loading={loading}
        onClick={() => run('player.toggle', PLAYER)}
      />
      <IconButton
        n={iconOf('player.next', PLAYER)}
        label={label('player.next', PLAYER)}
        size={big ? 'lg' : undefined}
        iconSize={big ? 22 : 18}
        onClick={() => run('player.next', PLAYER)}
      />
    </div>
  );
}
/** The desktop lyrics on and off (electron/desk.cjs); the same setting as Settings → Desktop lyrics. */
export function DeskButton() {
  const on = useStore(settings, (x) => !!x.deskLyrics);
  if (!D?.deskFeed) return null;
  return (
    <IconButton n="desk" label={tx('s.desk')} pressed={on} onClick={() => void setSettings({ deskLyrics: !on })} />
  );
}
/** How the queue moves on; one click steps to the next mode. */
export function ModeButton() {
  const mode = useStore(player, (x) => x.mode);
  return (
    <IconButton
      n={iconOf('player.mode', PLAYER)}
      label={label('player.mode', PLAYER)}
      pressed={mode !== 'stop'}
      onClick={() => run('player.mode', PLAYER)}
    />
  );
}
/** the shared volume (ui/Volume.tsx) in the classic player's look */
const Volume = () => <SharedVolume className={s.vol} fixedClassName={s.volFixed} />;
/** Hi-Fi passthrough on or off in one press (the same setting as Settings → Audio → Output). Only where it exists. */
export function HifiSwitch({ className = '', hidden }: { className?: string; hidden?: boolean }) {
  const h = useStore(hifi),
    on = useStore(settings, (x) => x.audioOut === 'hifi');
  useEffect(() => {
    hifiRefresh();
  }, []);
  if (!h.supported) return null;
  return (
    <button
      type="button"
      className={`${s.hifiSw} ${className}`}
      aria-pressed={on}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : 0}
      title={tx('s.set.out.hifi')}
      data-test="hifi-switch"
      onClick={() => setSettings({ audioOut: on ? 'standard' : 'hifi' })}
    >
      <i aria-hidden="true" />
      Hi-Fi
    </button>
  );
}
/** What is playing and what reaches the DAC: "FLAC 24/96 → 96 kHz / 24 bit · Bit-perfect". */
export function HifiBadge() {
  const h = useStore(hifi),
    route = useStore(player, (x) => x.route);
  if (route !== 'hifi') return null;
  const d = describe(h);
  if (!d) return null;
  return (
    <div className={s.hifi} data-k={d.bitperfect ? 'bp' : d.exclusive ? 'ex' : 'sh'}>
      <span>{d.src}</span>
      <span aria-hidden="true">→</span>
      <span>{d.out}</span>
      <em>{tx(d.bitperfect ? 's.hifi.bitperfect' : d.exclusive ? 's.hifi.exclusive' : 's.hifi.shared')}</em>
      {d.resample && <em>{tx('s.hifi.resampled')}</em>}
    </div>
  );
}
export function Heart({ id, size }: { id: string; size?: 'sm' | 'lg' }) {
  const on = useStore(lib, (x) => x.favorites.includes(id));
  return (
    <IconButton
      n="heart"
      size={size}
      filled={on}
      on={on}
      data-fav=""
      label={tx(on ? 's.unfav' : 's.fav')}
      onClick={() => Lib!.favorite(id, !on)}
    />
  );
}
export function QueueButton({ glass }: { glass?: boolean }) {
  const open = useStore(ui, (x) => x.queue),
    n = useStore(player, (x) => x.queue.length);
  return (
    <IconButton
      n="queue"
      glass={glass}
      label={tx('s.queue')}
      pressed={open}
      aria-expanded={open}
      count={n}
      data-queue-button
      onClick={(e) => toggleQueue(e.currentTarget as HTMLElement)}
    />
  );
}
/** Open or close the queue, anchored at the control that asked for it. */
export function toggleQueue(at: HTMLElement) {
  queueAnchor = at;
  ui.set({ queue: !ui.get().queue });
}
let queueAnchor: HTMLElement | null = null;

/** The dock and spread use the same transport and song model. Its artwork is the origin of the shared move. */
/** how far up a finger moves on the phone's player block before it opens the playing page (CSS px) */
const OPEN_SWIPE_PX = 24;
export function ListeningDock({ corner }: { corner?: React.ReactNode } = {}) {
  const shownId = useStore(player, (x) => x.shownId || x.id),
    dir = useStore(player, (x) => x.dir),
    expanded = useStore(ui, (x) => x.layer !== 'none');
  const track = useTrack(shownId),
    dock = useRef<HTMLElement>(null),
    artwork = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    refs.dock = dock.current;
    refs.dockCover = artwork.current;
    return () => {
      refs.dock = null;
      refs.dockCover = null;
    };
  }, [track?.id]);
  const pictureKey = usePictureKey(track?.id, track?.cover);
  // on a phone held upright the bar is a block above the places: a tap on it, or a swipe up, opens the playing page
  // out of it (docs/design/phone.md); its own buttons keep their own work
  const portrait = usePortraitPhone(),
    swipe = useRef<{ y: number; id: number } | null>(null);
  if (!track) return null;
  const onBlock = (e: React.SyntheticEvent) => !(e.target as HTMLElement).closest('button, input, [role="slider"]');
  return (
    <aside
      className={s.dock}
      ref={dock}
      inert={expanded}
      aria-label={tx('s.nowPlaying')}
      data-test="listening-dock"
      onClick={portrait ? (e) => onBlock(e) && openNp() : undefined}
      onPointerDown={portrait ? (e) => (swipe.current = { y: e.clientY, id: e.pointerId }) : undefined}
      // (held once it has clearly moved: a mouse's or a pen's release above the block still ends the swipe here)
      onPointerMove={
        portrait
          ? (e) => {
              const from = swipe.current;
              if (from?.id === e.pointerId && Math.abs(e.clientY - from.y) > OPEN_SWIPE_PX / 3)
                e.currentTarget.setPointerCapture(e.pointerId);
            }
          : undefined
      }
      onPointerUp={
        portrait
          ? (e) => {
              const from = swipe.current;
              swipe.current = null;
              if (from?.id === e.pointerId && from.y - e.clientY > OPEN_SWIPE_PX && onBlock(e)) openNp();
            }
          : undefined
      }
    >
      <div className={s.dockContent}>
        <header className={s.dockHead}>
          <b>{tx('s.nowPlaying')}</b>
          {/* (the way to the playing page, here at the bar's head — it was in the title bar until 4.0.0-alpha.23) */}
          <button type="button" className={s.dockOpen} data-test="np-open" onClick={openNp}>
            <Icon n="chevronLeft" size={15} />
            <span>{tx('s.expand')}</span>
          </button>
        </header>
        <button type="button" className={s.dockArtwork} aria-label={tx('s.expand')} onClick={openNp}>
          <DockWash />
          <span ref={artwork} data-test="dock-cover">
            <Swap k={pictureKey} dir={dir} fill>
              <Cover k={track.cover} full eager />
            </Swap>
          </span>
        </button>
        <div className={s.dockBody}>
          <div className={s.dockMeta}>
            <div>
              <Marquee className={s.dockTitle}>{track.title}</Marquee>
              <Marquee className={s.dockByline}>
                {[track.artist || tx('s.unknownArtist'), track.album].filter(Boolean).join(' · ')}
              </Marquee>
            </div>
            <Heart id={track.id} />
          </div>
          <Progress />
          <div className={s.dockTransport}>
            <ModeButton />
            <Transport big />
            <QueueButton />
          </div>
          <div className={s.dockExtras}>
            <Volume />
            <DeskButton />
            <HifiSwitch />
          </div>
          <DockLyrics live={!expanded} />
        </div>
        <Button className={s.compactExpand} kind="ghost" icon="lyrics" onClick={openNp}>
          {tx('s.expand')}
        </Button>
        {/* (what of the title bar lies over the bar's block, drawn again as part of the bar — the shell's window
            buttons: hidden under the title bar's own at rest, it rides over the playing page with the bar's content
            as the page grows out of the bar, and fades with it) */}
        {corner}
      </div>
    </aside>
  );
}

/** how many beats one slow turn of the dock's wash takes */
const WASH_BEATS = 32;
/** the most of a turn the wash goes on by between two frames: two beats (more is a jump, not music played) */
const MAX_WASH_STEP = 2 / WASH_BEATS;
/** The cover's colours spread under it in the player bar, flowing slowly in time with the song (the listener's wish,
 *  2026-12-05). Part of the bar's content, behind all of it: it fades with the content as the playing page grows out
 *  of the bar (layers.ts, --dock-content) and stays while the cover itself is carried across (--dock-cover). Its turn
 *  is the song's beat count (one turn a WASH_BEATS), its breath the beat's own pulse: read off the engine's tick, so a
 *  paused song holds it still and a seek eases it to its new place. Nothing is written while the bar is not shown as
 *  itself — the playing page over it, the compact bar, reduced motion. */
/** the pools' saturation, low and high (a grey cover stays grey): the block's own grey with the cover's colours showing
 *  through it, as through frosted glass — not coloured lights (the listener's wish, 2026-12-06; it was 0.4–0.8, then
 *  0.14–0.32, still too present the same day) */
const WASH_SAT = [0.1, 0.22] as const;
function DockWash() {
  const ambient = useStore(player, (x) => x.session?.ambient ?? (x.face?.id === x.id ? x.face.ambient : null)),
    // (between two songs there is no palette for a moment: the colours stay and then ease to the next song's)
    between = useStore(player, (x) => !!x.id && !x.session),
    box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const cols = ambient ? (ambient.cols.length ? ambient.cols : [ambient.base]) : null;
    for (let i = 0; i < 3; i++) {
      if (cols)
        el.style.setProperty(
          '--w' + (i + 1),
          songHsl(cols[i % cols.length], WASH_SAT[0], WASH_SAT[1], 'var(--wash-l)'),
        );
      else if (!between) el.style.removeProperty('--w' + (i + 1));
    }
    // (whether it has colours to show: it fades in when they first come and out when no song is chosen)
    if (cols) el.setAttribute('data-tinted', '');
    else if (!between) el.removeAttribute('data-tinted');
  }, [ambient, between]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)'),
      compact = matchMedia('(max-width: 1000px), (max-height: 675px)');
    // (the turn goes on by the beats played, never back: a new song's beats start again from 0, a jump goes to another
    // beat and a rhythm map arriving changes the count — each was eased toward as a turn of its own, several turns in a
    // moment, 4.0.0. Only steps the music could have played since the last frame are taken.)
    let goal = 0,
      shown = 0,
      prev: number | null = null,
      pulse = 0,
      last = performance.now();
    return engine.on('tick', (p) => {
      if (still.matches || compact.matches || ui.get().layer !== 'none') {
        prev = null;
        return;
      }
      const now = performance.now(),
        dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // (without a rhythm map yet, a beat of half a second)
      const turn = (p.rs ? p.rs.bt : p.t * 2) / WASH_BEATS,
        step = prev === null ? 0 : turn - prev;
      prev = turn;
      if (step > 0 && step < MAX_WASH_STEP) goal += step;
      shown += (goal - shown) * (1 - Math.exp(-dt * 4));
      pulse += ((p.rs?.pulse ?? 0) - pulse) * (1 - Math.exp(-dt * 10));
      el.style.setProperty('--ph', shown.toFixed(4));
      el.style.setProperty('--pulse', pulse.toFixed(3));
    });
  }, []);
  return (
    <div ref={box} className={s.dockWash} aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
}

/* ---------- the spread's transport ---------- */
/** The player bar at the foot of the playing page — and of the effect lyrics, the same bar (their own tools at its
 *  right, `tools`): switching between the two changes only what is between the bars. */
export function PlayerCard({ tools }: { tools?: React.ReactNode }) {
  const id = useStore(player, (x) => x.id),
    onStage = useStore(ui, (x) => x.layer !== 'none'),
    // (the pointer still — full screen on the play page, any time over the effect lyrics: the bar rests out of sight)
    idle = useStore(ui, (x) => x.idle && x.layer !== 'none');
  const t = useTrack(id),
    card = useRef<HTMLDivElement>(null),
    portrait = usePortraitPhone();
  useLayoutEffect(() => {
    refs.card = card.current;
    // (a bar made while the stage is up — a new song — starts in the stage's colours; layers.ts keeps it so)
    if (card.current) {
      card.current.style.setProperty('--stage', npProgress().toFixed(3));
    }
    return () => {
      refs.card = null;
    };
  });
  if (!t) return null;
  // held upright, a phone's bar is three rows in the thumb's reach (docs/design/phone.md): how far the song is, the
  // transport with the way the queue moves and the queue at its sides, and the rest of the tools under it. Its volume
  // is the phone's own keys
  if (portrait)
    return (
      <div
        className={s.card + ' on-picture'}
        ref={card}
        data-test="card"
        data-phone=""
        data-sheet-fade=""
        data-idle={idle || undefined}
        inert={!onStage}
      >
        <Progress className={s.line} />
        <div className={s.phoneRow}>
          <ModeButton />
          <Transport big />
          <QueueButton />
        </div>
        {/* (over the effect lyrics, their tools; on the playing page the edit mode and the desktop lyrics are in the
            song's ⋯ by its title, so the row is there only over the effect lyrics) */}
        {tools && (
          <div className={s.phoneTools}>
            {tools}
            <EditModeButton bar />
            <Heart id={t.id} />
          </div>
        )}
      </div>
    );
  return (
    <div
      className={s.card + ' on-picture'}
      ref={card}
      data-test="card"
      data-sheet-fade=""
      data-idle={idle || undefined}
      inert={!onStage}
    >
      <Progress className={s.line} />
      <div className={s.row}>
        <div className={s.spreadLeft}>
          <HifiSwitch />
        </div>
        <div className={s.center}>
          <ModeButton />
          <Transport />
          <span className={s.even} aria-hidden="true" />
        </div>
        <div className={s.right}>
          <div className={s.end}>
            {tools}
            <Volume />
            {!tools && <DeskButton />}
            <QueueButton />
            {/* (the edit mode, where the page's and the effect lyrics' own settings are: 4.0.0-alpha.20) */}
            <EditModeButton bar />
            {/* (on the playing page the song's heart is by its title; over the effect lyrics, here) */}
            {tools && <Heart id={t.id} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The reading page's lyrics, fitted to the listening dock's available width. */
function DockLyrics({ live }: { live: boolean }) {
  const session = useStore(player, (x) => x.session),
    face = useStore(player, (x) => (!x.session && x.face?.id === x.id ? x.face : null)),
    has = useStore(player, (x) => x.hasLyrics) || !!face?.hasLyrics;
  // (the song's words before its scene, projection.face: the same list when the scene comes)
  const lines = session?.doc.lines ?? face?.lines,
    showing = session?.showing ?? face?.showing;
  if (!has || !lines?.length) return null;
  return (
    <div className={s.dockLyrics} aria-live="off" data-test="bar-lyric">
      <NpLyrics key={showing} lines={lines} live={live} layout="dock" song={showing} />
    </div>
  );
}

/* ---------- the queue ---------- */
/** the queue's own name as a list that chooses (selection.ts) */
const QUEUE_OWNER = 'queue';
export function QueuePanel() {
  const open = useStore(ui, (x) => x.queue),
    hasSong = useStore(player, (x) => !!x.id);
  const presence = usePresence(open && hasSong);
  const box = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (box.current && !box.current.contains(t) && !t.closest('[data-queue-button]') && !t.closest('[role="menu"]'))
        ui.set({ queue: false });
    };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
  }, [open]);
  if (!presence.shown) return null;
  return <QueueBody box={box} closing={presence.closing} />;
}
function QueueBody({ box, closing }: { box: React.MutableRefObject<HTMLElement | null>; closing: boolean }) {
  const p = useStore(player),
    idx = useIndex(),
    [pos, setPos] = useState<React.CSSProperties | null>(null);
  const pict = useStore(ui, (x) => x.layer !== 'none'); // (over the picture: the dark glass of the play page)
  const items = useMemo(
    () => p.queue.map((id, i) => ({ key: p.queueKeys[i], t: songOf(idx, id) })),
    [p.queue, p.queueKeys, idx],
  );
  const { shown, down, listProps } = useReorder(items, (list) => reorderQueue(list.map((x) => x.key)), {
    scroller: '[data-qlist]',
    ignore: '[data-x]',
  });
  // Anchor to the current trigger and size the scrollable panel to the space on that side.
  useLayoutEffect(() => {
    const place = () => {
      const a = queueAnchor?.isConnected ? queueAnchor.getBoundingClientRect() : null;
      const top = Math.max(12, (refs.titlebar?.getBoundingClientRect().bottom ?? 0) + 12);
      if (!a) {
        setPos({ right: 12, top, maxHeight: innerHeight - top - 12 });
        return;
      }
      const right = `clamp(12px, ${innerWidth - a.right}px, calc(100vw - var(--queue-width) - 12px))`,
        triggerTop = Math.min(a.top, innerHeight - 12),
        triggerBottom = Math.max(a.bottom, top - 10),
        above = triggerTop - top - 10,
        below = innerHeight - triggerBottom - 22,
        openAbove = above >= below;
      setPos(
        openAbove
          ? { right, bottom: innerHeight - triggerTop + 10, maxHeight: Math.min(620, above) }
          : { right, top: triggerBottom + 10, maxHeight: Math.min(620, below) },
      );
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && queueAnchor && e.target.contains(queueAnchor)) place();
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', onScroll, true);
    return () => {
      removeEventListener('resize', place);
      removeEventListener('scroll', onScroll, true);
    };
  }, []);
  useEffect(() => {
    const el = box.current?.querySelector('[data-cur="true"]');
    if (el) el.scrollIntoView({ block: 'center' });
  }, []);
  const cur = shown.findIndex((x) => x.key === p.queueKeys[p.index]),
    rest = Math.max(0, shown.length - 1 - cur);
  // choosing several of the queue (selection.ts, as a list's): by their places' keys — a song may be queued twice
  const chosen = useStore(selection, (x) => (x.owner === QUEUE_OWNER ? x.ids : null)),
    picked = chosen && new Set(chosen),
    keysOf = () => shown.map((x) => String(x.key)),
    idsOf = (keys: string[]) =>
      keys.flatMap((k) => {
        const i = p.queueKeys.indexOf(+k);
        return i >= 0 ? [p.queue[i]] : [];
      });
  useEffect(() => () => void (selection.get().owner === QUEUE_OWNER && endSelect()), []);
  // (taken out of the queue together: from the last place up, each removal moving the places after it; the song
  // playing stays)
  const removeChosen = () => {
    const at = (chosen || [])
      .map((k) => p.queueKeys.indexOf(+k))
      .filter((i) => i >= 0 && i !== p.index)
      .sort((a, b) => b - a);
    for (const i of at) removeFromQueue(i);
    endSelect();
  };
  return (
    <section
      data-test="queue"
      className={s.queue + ' glass' + (pict ? ' on-picture' : '')}
      data-presence=""
      data-closing={closing || undefined}
      inert={closing}
      ref={(el) => {
        box.current = el;
      }}
      style={pos || { visibility: 'hidden' }}
      aria-label={tx('s.queue')}
    >
      <header className={s.qhead}>
        <div>
          <b>{tx('s.queue')}</b>
          <small>{tx('s.queue.count', { n: items.length, rest })}</small>
        </div>
        <span className={s.qheadActs}>
          {!chosen && items.length > 1 && (
            <button type="button" className="muted" data-test="queue-select" onClick={() => startSelect(QUEUE_OWNER)}>
              {tx('s.select')}
            </button>
          )}
          <button type="button" className="muted" disabled={items.length < 2} onClick={() => clearQueue()}>
            {tx('s.queue.clear')}
          </button>
        </span>
      </header>
      {chosen && (
        <div className={s.qselect} role="toolbar" aria-label={tx('s.select')} data-test="queue-select-bar">
          <span aria-live="polite">{tx('s.selectedN', { n: chosen.length })}</span>
          <Button size="sm" kind="ghost" onClick={() => chooseAll(keysOf())}>
            {tx('s.selectAll')}
          </Button>
          <Button size="sm" kind="ghost" onClick={() => invertChosen(keysOf())}>
            {tx('s.invert')}
          </Button>
          <Button size="sm" kind="ghost" icon="trash" disabled={!chosen.length} onClick={removeChosen}>
            {tx('remove')}
          </Button>
          <IconButton
            n="more"
            size="sm"
            label={tx('s.more')}
            disabled={!chosen.length}
            onClick={(e) =>
              openMenu(
                e,
                menuFor({ kind: 'tracks', ids: idsOf(chosen) }, ['tracks.play', 'tracks.enqueue', 'tracks.playNext']),
              )
            }
          />
          <span className={s.qselectEnd}>
            <Button size="sm" kind="primary" onClick={endSelect}>
              {tx('s.done')}
            </Button>
          </span>
        </div>
      )}
      {/* the modes as icons on one line; the chosen one is named below (labels never wrap or squeeze) */}
      <div className={s.qmodes}>
        <Seg
          size="sm"
          value={p.mode}
          label={tx('s.mode')}
          onChange={(m: Mode) => setMode(m)}
          options={MODES.map((m) => [m, '', MODE_ICON[m], tx('s.mode.' + m)])}
        />
        <small className={s.qmode}>
          <b>{tx('s.mode.' + p.mode)}</b> · {tx('s.mode.' + p.mode + '.help')}
        </small>
      </div>
      <div
        className={s.qlist}
        role="list"
        data-qlist
        aria-multiselectable={chosen ? true : undefined}
        data-choosing={chosen ? true : undefined}
        {...listProps}
      >
        {shown.map((x, k) => {
          if (!x.t) return null;
          const i = p.queueKeys.indexOf(x.key),
            isCur = i === p.index;
          return (
            <div
              key={x.key}
              role="listitem"
              className={s.qrow}
              data-cur={isCur}
              data-picked={picked ? picked.has(String(x.key)) : undefined}
              aria-selected={picked ? picked.has(String(x.key)) : undefined}
              onPointerDown={(e) => !picked && down(e, k)}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                if (picked) toggleChosen(String(x.key));
                // (a tap on a phone plays it, the one playing from its start again: form.ts tapStarts)
                else if (tapStarts()) void replayQueueAt(i);
              }}
              onDoubleClick={() => !picked && !tapStarts() && playQueueAt(i)}
            >
              <span className={s.qgrip} aria-hidden="true">
                {picked ? (
                  <span className={s.qtick} data-on={picked.has(String(x.key)) || undefined}>
                    {picked.has(String(x.key)) && <Icon n="check" size={12} />}
                  </span>
                ) : (
                  <Icon n="grip" size={14} />
                )}
              </span>
              <span className={s.qcover} onClick={() => !picked && playQueueAt(i)}>
                <Cover k={x.t!.cover} row />
                {isCur && p.playing && (
                  <span className={s.qeq}>
                    <LiveEq />
                  </span>
                )}
              </span>
              <span className={s.qtext} onClick={() => !picked && playQueueAt(i)}>
                <b>{x.t!.title}</b>
                <small>{x.t!.artist || tx('s.unknownArtist')}</small>
              </span>
              <span className={s.qtime}>{fmtTime(x.t!.duration)}</span>
              {isCur || picked ? (
                <span />
              ) : (
                <IconButton
                  n="close"
                  size="sm"
                  iconSize={14}
                  className={s.qx}
                  data-x
                  label={tx('s.queue.remove')}
                  onClick={() => removeFromQueue(i)}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
