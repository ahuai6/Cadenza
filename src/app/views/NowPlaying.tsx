// The engine's picture sits within the listening spread. The cover and song information share it with the lyric column.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tx } from '../../i18n';
import { ui, useStore, trackOf, openMenu, lib } from '../state';
import { Icon } from '../ui/icons';
import { IconButton, Cover, Swap, Badge, Popover, usePictureKey } from '../ui/kit';
import { engine } from '../playback/stage';
import { coverUrl } from '../bridge';
import { player } from '../playback/player';
import { refs, openFx, refreshSpread } from '../layers';
import { NpLyrics } from '../ui/NpLyrics';
import { QualityTag } from '../ui/quality';
import { SourceTag } from '../ui/SourceTag';
import { Marquee } from '../ui/Marquee';
import { HifiBadge, Heart } from './Player';
import { npLyrics, NpViewOptions } from './Modals';
import { menuFor } from '../commands';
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
  useStore(lib, (x) => x.tracks);
  const t = trackOf(shownId);
  const spread = useRef<HTMLDivElement>(null),
    root = useRef<HTMLElement>(null),
    cover = useRef<HTMLDivElement>(null);
  const layer = useStore(ui, (x) => x.layer);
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
  if (!t) return null;
  // (the song's own menu, as in the library; its lyrics have their own button beside it, and the song playing is not
  // played again)
  const more = (e: React.MouseEvent) =>
    openMenu(e, menuFor({ kind: 'track', track: t, list: [t] }, ['track.play', 'track.playNext']));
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
            <div className={s.left} inert={layer !== 'np'}>
              <div className={s.coverBox}>
                <div className={s.cover} ref={cover} data-test="np-cover">
                  <div className={s.coverClip} data-clip>
                    <Swap k={pictureKey} dir={dir} fill>
                      <Cover k={t.cover} full eager />
                    </Swap>
                  </div>
                </div>
              </div>
              <div className={s.info} data-sheet-fade="">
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
                      <Heart id={t.id} />
                    </span>
                  </div>
                  <div className={s.qrow}>
                    <QualityTag t={t} look="glass" />
                    <SourceTag t={t} look="glass" />
                    {album && <Badge>{tx('s.albumOn')}</Badge>}
                  </div>
                  {/* what else this song can be: its effect lyrics; and the rest of what can be done with it */}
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
                </div>
              </div>
            </div>
            <div className={s.right} data-sheet-fade="">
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
export function NpDisplay({ className }: { className?: string }) {
  const [open, setOpen] = useState(false),
    btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        ref={btn}
        className={className}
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
