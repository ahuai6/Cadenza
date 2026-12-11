// The engine's picture sits within the listening spread. The cover and song information share it with the lyric column.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tx } from '../../i18n';
import { ui, useStore, useTrack, trackOf, openMenu, lib, settings } from '../state';
import { Icon } from '../ui/icons';
import { IconButton, Cover, Swap, Badge, Popover, usePictureKey } from '../ui/kit';
import { engine } from '../playback/stage';
import { coverUrl, D } from '../bridge';
import { setSettings } from '../actions/settings';
import { player } from '../playback/player';
import { refs, openFx, refreshSpread } from '../layers';
import { NpLyrics } from '../ui/NpLyrics';
import { QualityTag } from '../ui/quality';
import { SourceTag } from '../ui/SourceTag';
import { Marquee } from '../ui/Marquee';
import { HifiBadge, Heart } from './Player';
import { npLyrics, NpViewOptions } from './Modals';
import { menuFor } from '../commands';
import { usePhone, usePortraitPhone } from '../form';
import { toggleEditing, useEditing } from '../editing';
import { Drive, rectOf } from '../motion';
import s from './NowPlaying.module.css';

export function Stage() {
  const el = useRef<HTMLDivElement>(null);
  const backdrop = useStore(ui, (x) => x.npLyr.bg);
  useLayoutEffect(() => {
    refs.stage = el.current;
    engine.mount(el.current!);
    refreshSpread();
    return () => {
      refs.stage = null;
    };
  }, []);
  return (
    <div
      data-test="stage"
      data-stage=""
      data-sheet-fade=""
      className={s.stage}
      ref={el}
      data-vis="false"
      data-backdrop={backdrop}
      aria-hidden="true"
    >
      <StageWait />
    </div>
  );
}
/** Until the engine's picture is up (the song's scene made, its backdrop drawn), the page is a pale grey with the
 *  song's cover blurred into it — not the bare dark ground; the picture comes in under it as it fades (user 2026-12-06:
 *  the page was black while it loaded). Within the stage, over the engine's canvas by its z-index. */
function StageWait() {
  const pictured = useSyncExternalStore(
    (on) => engine.on('picture', on),
    () => engine.pictured,
  );
  const cover = useStore(player, (x) => trackOf(x.shownId || x.id)?.cover ?? null);
  return (
    <div className={s.wait} data-up={!pictured} data-test="np-wait">
      {cover && <img src={coverUrl(cover, true)} alt="" draggable={false} />}
    </div>
  );
}

/** how far a finger moves over the cover and the song, on a phone held upright, before the lyrics open (up) or close
 *  (down) (CSS px) */
const LYRICS_SWIPE_PX = 36;
/** how far a pointer moves before a swipe holds it (CSS px) */
const HOLD_AFTER_PX = 8;
/** On a phone held upright, the lyrics given the page or the cover back (docs/design/phone.md). The two arrangements
 *  are the styles' (NowPlaying.module.css, data-lyrics-up); a move between them is one spring over the parts marked
 *  data-lyrics-part — each drawn from where it was to where it lies now, the cover's box also from its size —, so a
 *  move sent back halfway goes on from where the parts are. */
function usePortraitLyrics(root: React.RefObject<HTMLElement | null>, cover: React.RefObject<HTMLElement | null>) {
  const portrait = usePortraitPhone();
  const moves = useRef<{ el: HTMLElement; dx: number; dy: number; k: number }[]>([]);
  const drive = useRef<Drive | null>(null);
  const draw = useCallback((x: number) => {
    const rest = x >= 1;
    for (const m of moves.current) {
      const left = 1 - x;
      m.el.style.transform = rest
        ? ''
        : `translate3d(${(m.dx * left).toFixed(2)}px, ${(m.dy * left).toFixed(2)}px, 0) scale(${(1 + (m.k - 1) * left).toFixed(4)})`;
    }
  }, []);
  const set = useCallback(
    (up: boolean) => {
      const el = root.current;
      if (!el || (el.dataset.lyricsUp === 'true') === up) return;
      const parts = [...el.querySelectorAll<HTMLElement>('[data-lyrics-part]')];
      // (where each part is seen now, a move under way included; then where it lies in the other arrangement)
      const before = parts.map(rectOf);
      parts.forEach((p) => (p.style.transform = ''));
      el.dataset.lyricsUp = String(up);
      const after = parts.map(rectOf);
      moves.current = parts.map((p, i) => ({
        el: p,
        dx: before[i].left - after[i].left,
        dy: before[i].top - after[i].top,
        k: p.dataset.lyricsPart === 'scale' ? before[i].width / Math.max(1, after[i].width) : 1,
      }));
      const d = (drive.current ??= new Drive(1, draw));
      d.jump(0);
      void d.to(1);
    },
    [root, draw],
  );
  // (upright, the lyrics start folded under the cover — marked, so the list leaves a finger to the page, NpLyrics; turned
  // on its side, or off a phone: the arrangement of the other form, nothing of this one left over)
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (portrait) {
      el.dataset.lyricsUp ??= 'false';
      return;
    }
    drive.current?.jump(1);
    delete el.dataset.lyricsUp;
  }, [portrait, root]);
  const start = useRef<{ y: number; id: number } | null>(null);
  if (!portrait) return {};
  const up = () => root.current?.dataset.lyricsUp === 'true';
  return {
    /** the cover and the song: a swipe up opens the lyrics, a swipe down or a tap on the cover closes them */
    left: {
      onPointerDown: (e: React.PointerEvent) => (start.current = { y: e.clientY, id: e.pointerId }),
      // (a finger is the element's until it lifts; a mouse or a pen is not: held once it has clearly moved, so its
      // release past the cover still ends the swipe here — held from the press, a tap on a button would be ours)
      onPointerMove: (e: React.PointerEvent) => {
        const from = start.current;
        if (from?.id === e.pointerId && Math.abs(e.clientY - from.y) > HOLD_AFTER_PX)
          e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerUp: (e: React.PointerEvent) => {
        const from = start.current;
        start.current = null;
        if (from?.id !== e.pointerId) return;
        const dy = from.y - e.clientY;
        if (dy > LYRICS_SWIPE_PX) set(true);
        else if (dy < -LYRICS_SWIPE_PX) set(false);
        // (the small cover at the top is the way back to the large one)
        else if (up() && cover.current?.contains(e.target as Node)) set(false);
      },
      onPointerCancel: () => (start.current = null),
    },
    /** the lyrics, folded: a tap on them, or a swipe up, opens them — no line is played from until they are open */
    right: {
      onPointerDown: (e: React.PointerEvent) => (start.current = up() ? null : { y: e.clientY, id: e.pointerId }),
      onPointerUp: (e: React.PointerEvent) => {
        const from = start.current;
        start.current = null;
        if (from?.id === e.pointerId && from.y - e.clientY > LYRICS_SWIPE_PX) set(true);
      },
      onPointerCancel: () => (start.current = null),
      onClickCapture: (e: React.MouseEvent) => {
        if (up()) return;
        e.stopPropagation();
        e.preventDefault();
        set(true);
      },
    },
  };
}

export function NowPlaying() {
  const album = useStore(player, (x) => !!x.album),
    dir = useStore(player, (x) => x.dir),
    shownId = useStore(player, (x) => x.shownId || x.id),
    loading = useStore(player, (x) => !!x.shownId && !x.session && !x.face && !x.visualError && !x.error),
    session = useStore(player, (x) => x.session),
    // (the song's words before its scene: projection.face — the same lyric list when the scene comes)
    face = useStore(player, (x) => (!x.session && x.face && x.face.id === (x.shownId || x.id) ? x.face : null)),
    hasLyrics = useStore(player, (x) => x.hasLyrics) || !!face?.hasLyrics,
    instr = useStore(lib, () => !!trackOf(shownId)?.instrumental);
  const t = useTrack(shownId);
  const spread = useRef<HTMLDivElement>(null),
    root = useRef<HTMLElement>(null),
    cover = useRef<HTMLDivElement>(null);
  const layer = useStore(ui, (x) => x.layer);
  const swipe = usePortraitLyrics(root, cover);
  useLayoutEffect(() => {
    refs.np = root.current;
    refs.spread = spread.current;
    refs.npCover = cover.current;
    refreshSpread();
    return () => {
      refs.np = null;
      refs.spread = null;
      refs.npCover = null;
    };
  }, [t?.id]);
  // full screen: the controls rest out of sight while the pointer does (any move, key or wheel brings them back) — the
  // one idle the whole window shares (Shell keeps it), so the player bar goes with them
  const idle = useStore(ui, (x) => x.idle) && layer === 'np';
  const pictureKey = usePictureKey(t?.id, t?.cover);
  const phone = usePhone(),
    editing = useEditing();
  const deskOn = useStore(settings, (x) => !!x.deskLyrics);
  if (!t) return null;
  // (the song's own menu, as in the library; its lyrics have their own button beside it, and the song playing is not
  // played again)
  const more = (e: React.MouseEvent) =>
    openMenu(e, [
      // (on a phone the song's lyrics have no button of their own: the screen keeps to the cover — docs/design/phone.md)
      phone && { label: tx('np.lyrics'), icon: 'lyrics', run: () => void npLyrics() },
      // (and the edit mode, which the bar keeps as an icon on a computer and over the effect lyrics)
      phone && { label: tx('edit.mode'), icon: 'pencil', checked: editing, run: () => void toggleEditing() },
      // (and the desktop lyrics, which had a row of their own under the player's buttons: the listener, 2026-12-08)
      phone &&
        !!D?.deskFeed && {
          label: tx('s.desk'),
          icon: 'desk',
          checked: deskOn,
          run: () => void setSettings({ deskLyrics: !deskOn }),
        },
      phone && '-',
      ...menuFor({ kind: 'track', track: t, list: [t] }, ['track.play', 'track.playNext']),
    ]);
  const live = layer === 'np';
  // above the title: the album, its year and the track's place on it
  const kicker = [t.album, t.year, t.track ? tx('np.trackNo', { n: t.track }) : ''].filter(Boolean).join(' · ');
  return (
    <>
      <div className={s.spread} ref={spread} data-test="spread-surface" data-vis="false" aria-hidden="true" />
      <section
        data-test="np"
        data-mid-part=""
        className={s.np + ' on-picture'}
        ref={root}
        data-vis="false"
        data-idle={idle}
        aria-hidden={layer === 'none'}
        data-away={layer !== 'np'}
      >
        <div className={s.sheet} data-in>
          <div className={s.main}>
            {/* (inert on the page's own part, never on what holds the lyric list: inert set or taken away styles all
                an element holds again, and a word-timed song's list is three thousand and more elements — 30-70 ms
                each time the page opened or closed. The list keeps out of reach by itself: NpLyrics' away) */}
            <div className={s.left} data-leaf="left" inert={layer !== 'np'} {...swipe.left}>
              <div className={s.coverBox} data-lyrics-part="scale">
                <div className={s.cover} ref={cover} data-test="np-cover">
                  <div className={s.coverClip} data-clip>
                    <Swap k={pictureKey} dir={dir} fill>
                      <Cover k={t.cover} full eager />
                    </Swap>
                  </div>
                </div>
              </div>
              <div className={s.info} data-sheet-fade="" data-lyrics-part="move">
                <div className={s.infoIn}>
                  <div className={s.meta}>
                    <Swap k={t.id} dir={dir}>
                      <div>
                        {/* (nothing ends in an ellipsis here: a long one scrolls) */}
                        {kicker && <Marquee className={s.kicker}>{kicker}</Marquee>}
                        <Marquee className={s.title}>{t.title}</Marquee>
                        <Marquee className={s.artist}>{t.artist || tx('s.unknownArtist')}</Marquee>
                        <HifiBadge />
                      </div>
                    </Swap>
                    <span className={s.heart}>
                      {/* (on a phone the song's own buttons are three icons by its title, the cover the page's one large
                          thing: the effect lyrics — filled in the colour of the desktop's own pill for them, the way
                          into the app's own picture (4.1.0, the listener: it was lost among the quiet ones) —, the
                          heart, and the ⋯ with the lyrics in it) */}
                      {phone && (
                        <IconButton
                          n="sparkles"
                          className={s.fxPhone}
                          label={tx('s.fxLyrics')}
                          data-test="open-fx"
                          onClick={openFx}
                        />
                      )}
                      <Heart id={t.id} />
                      {phone && <IconButton n="more" label={tx('s.more')} onClick={more} />}
                    </span>
                  </div>
                  <div className={s.qrow}>
                    <QualityTag t={t} look="glass" />
                    <SourceTag t={t} look="glass" />
                    {album && <Badge>{tx('s.albumOn')}</Badge>}
                  </div>
                  {/* what else this song can be: its effect lyrics; and the rest of what can be done with it */}
                  {!phone && (
                    <div className={s.acts}>
                      <button type="button" className={s.fx} data-feedback="" data-test="open-fx" onClick={openFx}>
                        <Icon n="sparkles" size={16} />
                        {tx('s.fxLyrics')}
                      </button>
                      {/* (the song's lyrics: which play, finding more, keeping them — a button of its own, not a menu's
                        item behind the edit mode, 4.0.0-alpha.20) */}
                      <button
                        type="button"
                        className={s.fx + ' ' + s.quiet}
                        data-feedback=""
                        data-test="open-lyrics"
                        onClick={() => void npLyrics()}
                      >
                        <Icon n="lyrics" size={16} />
                        {tx('np.lyrics')}
                      </button>
                      <IconButton n="more" label={tx('s.more')} onClick={more} />
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className={s.right} data-leaf="right" data-sheet-fade="" data-lyrics-part="move" {...swipe.right}>
              {/* a new song's lyrics come in from the side the queue went (a replan of the same song: in place, at once) */}
              <div key={shownId || ''} className={s.swapIn} style={{ ['--sd' as string]: dir }}>
                {loading ? (
                  <div className={s.none} role="status">
                    {tx('np.loadingTrack')}
                  </div>
                ) : instr ? (
                  <Instrumental />
                ) : hasLyrics && (session || face) ? (
                  <NpLyrics
                    key={session?.showing ?? face!.showing}
                    lines={session?.doc.lines ?? face!.lines}
                    live={live}
                    song={session?.showing ?? face!.showing}
                    away={layer !== 'np'}
                  />
                ) : (
                  <NoLyrics />
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
/** A song marked as an instrumental: this, in place of lyrics. */
function Instrumental() {
  return (
    <div className={s.none}>
      <Icon n="note" size={30} />
      <b>{tx('s.instr.text')}</b>
    </div>
  );
}
function NoLyrics() {
  return (
    <div className={s.none}>
      <Icon n="lyrics" size={30} />
      <b>{tx('s.noLyrics')}</b>
      <p>{tx('s.noLyricsHelp')}</p>
    </div>
  );
}

/** The play page's 显示 control, on its top bar: how the page is shown (background, the lyrics' face and size…), in a
 *  small panel at hand — a way of looking, not an edit, so it needs no edit mode. */
export function NpDisplay({ className, inert }: { className?: string; inert?: boolean }) {
  const [open, setOpen] = useState(false),
    btn = useRef<HTMLButtonElement>(null);
  // (the page going away closes its panel)
  useEffect(() => {
    if (inert) setOpen(false);
  }, [inert]);
  return (
    <>
      <button
        type="button"
        ref={btn}
        className={className}
        inert={inert}
        data-test="np-display"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Icon n="sliders" size={16} />
        <span>{tx('np.view')}</span>
      </button>
      <Popover open={open} anchor={btn} onClose={() => setOpen(false)} label={tx('np.view')} width={320}>
        <NpViewOptions />
      </Popover>
    </>
  );
}
