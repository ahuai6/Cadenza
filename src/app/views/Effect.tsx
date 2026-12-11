import { LyricSourcesEditor } from '../ui/LyricSources';
// The effect-lyrics view's controls, over the engine's picture. The picture itself and the move into it are the
// engine's (the hand-over from the now-playing page); these controls appear as it lands. The bottom bar rises whenever
// the pointer moves and sinks after a still moment; the pointer itself hides with it and comes back on any movement.
// The song's own settings slide in from the right edge.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { createStore } from '../../core/emitter';
import { useOutsideClose } from '../ui/outside';
import { tx } from '../../i18n';
import { coverUrl, toggleFullscreen } from '../bridge';
import { ui, settings, useStore, trackOf, toast, openMenu } from '../state';
import { usePhone, usePortraitPhone } from '../form';
import { setSettings } from '../actions/settings';
import { SettingField } from '../ui/SettingField';
import { Button, IconButton, Row, Slider, Note, Section, Dropdown, Cover, usePresence } from '../ui/kit';
import { Icon } from '../ui/icons';
import { engine } from '../playback/stage';
import { duration } from '../motion';
import { player, seekBy, toggle } from '../playback/player';
import { editSong, chooseSongPreset, saveSong, setLyricOffset, spacedLines, saveSpacing } from '../playback/song-data';
import { setMvOn, unbindMv } from '../playback/mv';
import { fxAspect, FX_ASPECTS, setFxAspect } from '../playback/visual';
import { refs } from '../layers';
import { NpLyrics } from '../ui/NpLyrics';
import { StylePart, STYLE_PARTS, type StylePartId, ExportPanel } from './panes';
import { askMv, askMvOffset } from './Modals';
import s from './Effect.module.css';
import { PerfHud } from './PerfHud';
import { canEdit, useEditing, useEditingDraft } from '../editing';
import { EditControls, EditModeButton, EditRequired } from '../ui/EditModeButton';

/** The effect view's own floating parts — the song's settings panel and the lyric list. They are opened from the
 *  bars the view shares with the playing page (its top bar and its player bar), so their state lives here. */
export const fxParts = createStore({ panel: false, list: false });
/* When the panel is closed with the pointer resting on the window's right edge, the page under the pointer changes
   from the panel to the edge's strip, and the browser reports the pointer entering the strip (at the same place) —
   which opened the panel again at once (Esc seemed to do nothing). The strip opens it only from a pointer that has
   moved since the panel closed. */
const pointer = { x: -1, y: -1 };
addEventListener('pointermove', (e) => ((pointer.x = e.clientX), (pointer.y = e.clientY)), {
  passive: true,
  capture: true,
});
let closedAt = { x: -2, y: -2 };
fxParts.subscribe((s, prev) => {
  if (prev.panel && !s.panel) closedAt = { ...pointer };
});
const movedSinceClose = (e: React.PointerEvent) => e.clientX !== closedAt.x || e.clientY !== closedAt.y;
const closeParts = () => fxParts.set({ panel: false, list: false });
/** A double click on the picture: in its middle it plays or pauses; in its left or right part it goes back or on by
 *  SEEK_S seconds (user 2026-12-06). The sides are SIDE of the width each. */
const SEEK_S = 5,
  SIDE = 1 / 3;
type Gesture = { kind: 'back' | 'on' | 'play' | 'pause'; n: number };
export function EffectView() {
  const hud = useStore(settings, (x) => !!x.perfHud);
  const layer = useStore(ui, (x) => x.layer),
    idle = useStore(ui, (x) => x.idle);
  const shownId = useStore(player, (x) => x.shownId),
    session = useStore(player, (x) => x.session),
    hasLyrics = useStore(player, (x) => x.hasLyrics),
    { panel, list } = useStore(fxParts);
  const t = trackOf(shownId),
    root = useRef<HTMLDivElement>(null);
  const on = layer === 'fx';
  const listPresence = usePresence(list && on);
  // (on a phone held upright the effect lyrics play as they are, and a hint says once each time they open that turning
  // the phone shows the whole picture — a hint only, never a condition; docs/design/phone.md)
  const portraitPhone = usePortraitPhone();
  useEffect(() => {
    if (on && portraitPhone) toast(tx('fx.turnPhone'));
  }, [on, portraitPhone]);
  const [gesture, setGesture] = useState<Gesture | null>(null),
    gestureTm = useRef(0);
  useEffect(() => () => clearTimeout(gestureTm.current), []);
  // (on the bare picture only: the bars, the panel, the list and the edge strip keep their own double clicks)
  const onPictureDouble = (e: React.MouseEvent) => {
    if (e.target !== root.current || !session) return;
    const x = e.clientX / innerWidth;
    let kind: Gesture['kind'];
    if (x < SIDE) {
      seekBy(-SEEK_S);
      kind = 'back';
    } else if (x > 1 - SIDE) {
      seekBy(SEEK_S);
      kind = 'on';
    } else {
      kind = player.get().playing ? 'pause' : 'play';
      toggle();
    }
    setGesture((g) => ({ kind, n: (g?.n ?? 0) + 1 }));
    clearTimeout(gestureTm.current);
    gestureTm.current = window.setTimeout(() => setGesture(null), duration('--t-gesture'));
  };
  useLayoutEffect(() => {
    refs.fxUi = root.current;
  });
  useEffect(
    () => () => {
      refs.fxUi = null;
    },
    [],
  );
  useEffect(() => {
    if (!on) closeParts();
  }, [on]);
  useEffect(() => {
    if (!on) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !ui.get().modal && (fxParts.get().list || fxParts.get().panel)) {
        e.stopImmediatePropagation();
        closeParts();
      }
    };
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, [on]);
  // (the lyric list and the song's panel go away when the picture is pressed; the bars' own buttons open and close them)
  useOutsideClose(
    on && (list || panel),
    closeParts,
    '[data-test="song-panel"]',
    '[data-test="fx-list"]',
    '[data-fx-tool]',
  );
  if (!t) return null;
  // (the pointer rests out of sight with the bars — the window's one idle, Shell keeps it — unless a part is open)
  const cursor = !idle || panel || list;
  return (
    <div
      data-test="fx"
      data-mid-part=""
      className={s.fx + ' on-picture'}
      ref={root}
      data-on={on}
      data-cursor={cursor}
      aria-hidden={!on}
      inert={!on}
      onDoubleClick={onPictureDouble}
    >
      <Waiting shown={on} cover={t.cover} title={t.title} artist={t.artist} />
      {gesture && (
        <div key={gesture.n} className={s.gesture} data-kind={gesture.kind} aria-hidden="true">
          {gesture.kind === 'play' || gesture.kind === 'pause' ? (
            <Icon n={gesture.kind} size={34} />
          ) : (
            <span>{tx('fxg.seek', { n: (gesture.kind === 'back' ? '−' : '+') + SEEK_S })}</span>
          )}
        </div>
      )}
      {hud && on && <PerfHud />}
      <div
        className={s.edge}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse' && movedSinceClose(e)) fxParts.set({ panel: true });
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' && !fxParts.get().panel && movedSinceClose(e)) fxParts.set({ panel: true });
        }}
      />
      {listPresence.shown && hasLyrics && session && (
        <div
          className={s.list + ' glass'}
          role="dialog"
          data-test="fx-list"
          aria-label={tx('s.lyricList')}
          data-presence=""
          data-closing={listPresence.closing || undefined}
          inert={listPresence.closing}
        >
          <NpLyrics lines={session.doc.lines} live compact song={session.showing} />
        </div>
      )}
      {/* (over the bars, as the queue opens: on a phone on its side it takes the screen's whole height, and under the
          player bar a finger scrolling its foot pressed the progress line — the song moved, and the press outside it
          folded it away; the listener, 2026-12-11) */}
      {on &&
        session &&
        createPortal(<SongPanel open={panel} onClose={() => fxParts.set({ panel: false })} />, document.body)}
    </div>
  );
}
/** The effect lyrics' own tools, at the right of the player bar it shares with the playing page: the lyric list, the
 *  frame's shape, the MV, full screen. */
export function FxTools() {
  const { list } = useStore(fxParts),
    hasLyrics = useStore(player, (x) => x.hasLyrics),
    full = useStore(ui, (x) => x.win.full),
    // (a phone's page is the whole screen already)
    phone = usePhone();
  return (
    <>
      <IconButton
        n="quote"
        label={tx('s.lyricList')}
        pressed={list}
        data-fx-tool=""
        onClick={() => fxParts.set({ list: !list })}
        disabled={!hasLyrics}
      />
      <EditControls inline>
        <AspectPick />
      </EditControls>
      <MvButton />
      {!phone && (
        <IconButton
          n={full ? 'unfull' : 'full'}
          label={tx(full ? 's.unfullscreen' : 's.fullscreen')}
          onClick={toggleFullscreen}
        />
      )}
    </>
  );
}
/** The song's settings panel, from the top bar the view shares with the playing page (where the page has 显示). */
export function FxPanelButton({ className, inert }: { className?: string; inert?: boolean }) {
  const { panel } = useStore(fxParts);
  return (
    <button
      type="button"
      className={className}
      inert={inert}
      data-fx-tool=""
      data-test="fx-settings"
      aria-expanded={panel}
      onClick={() => fxParts.set({ panel: !panel })}
    >
      <Icon n="sliders" size={16} />
      <span>{tx('fx.set')}</span>
    </button>
  );
}

/** While the canvas has no picture — the song's scene not drawn yet and nothing of the song before held over — the song's
 *  cover over a blur of itself, as the playing page shows it, in place of an empty frame; it fades as the scene's first
 *  frame comes. While a change of style is made ready (Engine.restyling) the canvas still holds the last frame: a veil
 *  over it then, frosted, with no cover — the song's cover laid over the picture is for a canvas with nothing on it
 *  (4.1.0, the listener). The kind is kept while it fades, so the veil never turns into the cover as it goes. It leaves
 *  VEIL_HOLD_MS after the first frame, not with it: the scene's first moments of drawing are its heaviest, and they
 *  pass under the veil (the listener, 2026-12-08). */
const VEIL_HOLD_MS = 1000;
/** `on`, and still true for `ms` after it turns false (it turns true at once) */
function useHeldOn(on: boolean, ms: number) {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) return setHeld(true);
    const timer = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || held;
}
function Waiting({
  shown,
  cover,
  title,
  artist,
}: {
  shown: boolean;
  cover?: string | null;
  title: string;
  artist?: string;
}) {
  const pictured = useSyncExternalStore(
    (on) => engine.on('picture', on),
    () => engine.pictured,
  );
  const waiting = useHeldOn(!pictured, VEIL_HOLD_MS),
    up = shown && waiting;
  const veil = useRef(false);
  // (the kind read only while there is truly nothing new to show: not changed in the second it is held)
  if (shown && !pictured) veil.current = engine.restyling;
  return (
    <div
      className={s.waiting}
      data-up={up}
      data-veil={veil.current || undefined}
      aria-hidden="true"
      data-test="fx-waiting"
    >
      {cover && <img className={s.waitingGround} src={coverUrl(cover, true)} alt="" draggable={false} />}
      <div className={s.waitingSong}>
        <Cover k={cover} full eager className={s.waitingCover} />
        <b>{title}</b>
        {artist && <small>{artist}</small>}
      </div>
    </div>
  );
}

/** The frame's shape, right in the bar: the scene is planned again for it (it changes size; nothing is cropped). */
function AspectPick() {
  useStore(settings, (x) => x.fxAspect);
  // (on a phone the screen chooses the shape: playback/visual.ts fxAspect)
  if (usePhone()) return null;
  return (
    <Dropdown
      className={s.aspect}
      label={tx('aspect')}
      value={fxAspect()}
      options={FX_ASPECTS.map((a) => [a, a])}
      onChange={(value) => {
        if (canEdit()) setFxAspect(value);
      }}
    />
  );
}
function MvButton() {
  const mv = useStore(player, (x) => x.mv);
  const click = () => {
    if (!mv.bound) askMv();
    else if (!mv.ready) toast(tx('s.mvLoading'));
    else setMvOn(!mv.on);
  };
  const menu = (e: React.MouseEvent) =>
    openMenu(e, [
      canEdit() && { label: tx('s.mvChange'), icon: 'mv', run: () => askMv() },
      canEdit() && mv.bound && { label: tx('s.mvOffset'), icon: 'refresh', run: () => askMvOffset() },
      mv.bound && mv.on && { label: tx('s.mvOff'), icon: 'close', run: () => setMvOn(false) },
      canEdit() && mv.bound && '-',
      canEdit() && mv.bound && { label: tx('s.mvUnbind'), icon: 'trash', danger: true, run: () => unbindMv() },
    ]);
  const button = (
    // (the same ground as the frame-shape dropdown beside it on the player bar: the element grey over the picture)
    <Button
      className={s.mvb}
      aria-pressed={mv.on}
      title={mv.bound ? mv.name : tx('s.mvBind')}
      onClick={click}
      onContextMenu={menu}
      icon="mv"
    >
      MV
    </Button>
  );
  return mv.bound ? button : <EditControls inline>{button}</EditControls>;
}

/* ---------- this song's settings ---------- */
const pc = (v: number | string) => Math.round(+v * 100) + '%';
/** How a song's own MV sits behind the lyrics: darker, softer, less colour (app-wide, set here where it is seen; 4.0.0
 *  phase 7 took it off the settings page, and its "less crop" is now how it is always drawn). */
function MvLook() {
  const st = useStore(settings);
  return (
    <>
      <EditRequired />
      <EditControls>
        <Slider
          label={tx('vd.dark')}
          min={0}
          max={0.9}
          step={0.01}
          value={st.mvDark ?? 0.34}
          format={pc}
          onChange={(v) => setSettings({ mvDark: +v })}
        />
        <Slider
          label={tx('vd.blur')}
          min={0}
          max={1}
          step={0.01}
          value={st.mvBlur ?? 0.12}
          format={pc}
          onChange={(v) => setSettings({ mvBlur: +v })}
        />
        <Slider
          label={tx('vd.desat')}
          min={0}
          max={1}
          step={0.01}
          value={st.mvDesat ?? 0}
          format={pc}
          onChange={(v) => setSettings({ mvDesat: +v })}
        />
      </EditControls>
    </>
  );
}
/** The captions under the effect lyrics: which of the line's own words, its translation and its reading they show
 *  (app-wide, set here where they are seen — 4.0.0 phase 7; the space sets its own in its settings card). */
function CaptionsPane() {
  // (held in a block of its own: a section at the page's top level is numbered, and this page's other parts are not)
  return (
    <div data-test="fx-captions">
      <Section title={tx('s.set.fxCaps')} note={tx('s.set.fxCapsHelp')}>
        <SettingField k="fxCapOrig" frame={({ children }) => children} />
        <SettingField k="fxCapSubs" frame={({ children }) => children} />
        <SettingField k="fxCapReads" frame={({ children }) => children} />
      </Section>
    </div>
  );
}
/** The song's MV: bind or change it, and how it sits behind the lyrics (the look is app-wide). */
function MvPane() {
  const mv = useStore(player, (x) => x.mv);
  return (
    <Section title={tx('s.set.mv')} note={tx(mv.bound ? 's.set.mvHelp' : 's.mvBindHelp')}>
      <Row>
        <Button size="sm" onClick={() => askMv()}>
          {tx(mv.bound ? 's.mvChange' : 's.mvBind')}
        </Button>
        {mv.bound && (
          <Button size="sm" onClick={() => askMvOffset()}>
            {tx('s.mvOffset')}
          </Button>
        )}
        {mv.bound && mv.ready && (
          <Button kind="ghost" size="sm" onClick={() => setMvOn(!mv.on)}>
            {tx(mv.on ? 's.mvOff' : 's.mv')}
          </Button>
        )}
      </Row>
      <MvLook />
    </Section>
  );
}
// (one page a tab of the rail: the song's picture on four — 主题, 画面, 动态, 特效 — then its lyrics and the export)
const TABS: [string, string, string][] = [
  ['theme', 'ptab.theme', 'palette'],
  ['look', 'ptab.look', 'image'],
  ['motion', 'ptab.motion', 'motion'],
  ['fx', 'ptab.fx', 'sparkles'],
  ['lyrics', 'ptab.lyrics', 'lyrics'],
  ['export', 'ptab.export', 'download'],
]; // (the ending's card follows the song's own details, like its title)
let lastTab = 'theme';
/** The strip along the window's right edge that opens the song's panel (px; Effect.module.css .edge). */
const EDGE = 22;
function SongPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const editing = useEditing();
  useStore(player, (x) => x.rev);
  const session = useStore(player, (x) => x.session)!,
    song = useStore(player, (x) => x.song),
    locked = !!song?.locked;
  const [tab, setTab0] = useState(lastTab),
    setTab = (k: string) => setTab0((lastTab = k)),
    el = useRef<HTMLElement>(null),
    leaveTm = useRef(0);
  // An input method's candidate window (Zhuyin, Pinyin, Japanese, Korean…) is a window of its own: while it is up the
  // page sees the pointer leave. So the panel never closes while one of its fields is focused or being composed in, or
  // while the window has lost focus; it closes once the pointer has been outside it for a moment with nothing typed.
  const composing = useRef(false),
    inside = useRef(false);
  const typing = () => {
    const a = document.activeElement as HTMLElement | null;
    return !!(el.current && a && el.current.contains(a) && a.matches('input,textarea,select,[contenteditable="true"]'));
  };
  const leave = () => {
    clearTimeout(leaveTm.current);
    leaveTm.current = window.setTimeout(() => {
      if (
        !inside.current &&
        !composing.current &&
        !typing() &&
        document.hasFocus() &&
        !ui.get().modal &&
        !ui.get().menu &&
        !document.querySelector('[data-colorpop]')
      )
        onClose();
    }, 600);
  }; // (nor while a colour picker of its is open: its eyedropper roams the whole screen)
  useEffect(() => () => clearTimeout(leaveTm.current), []);
  const props = { s: session, edit: editSong, choose: chooseSongPreset, ctx: 'song' as const };
  // (the panel is tinted by the song's own dark, as the play page is)
  const tone = useMemo(() => {
    const A = session.ambient;
    if (!A) return {};
    return { '--amb-base': A.base.map((x) => Math.round(x)).join(',') } as React.CSSProperties;
  }, [session]);
  return (
    <aside
      data-test="song-panel"
      className={s.panel + ' glass on-picture'}
      ref={el}
      data-open={open}
      style={tone}
      aria-hidden={!open}
      inert={!open}
      onPointerLeave={(e) => {
        // (only a mouse leaves it: a finger "leaves" whatever it was on as it lifts, or as the browser takes it for a
        // scroll — the panel folded away under a finger scrolling it, on a phone; the listener, 2026-12-11)
        if (e.pointerType !== 'mouse') return;
        const r = el.current!.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
        // (nor onto the window's right edge it is opened from: as it slides in, its edge passes under a pointer resting
        // there — that is not leaving it)
        if (e.clientX >= innerWidth - EDGE) return;
        inside.current = false;
        leave();
      }}
      onPointerEnter={() => {
        inside.current = true;
        clearTimeout(leaveTm.current);
      }}
      onCompositionStart={() => {
        composing.current = true;
        clearTimeout(leaveTm.current);
      }}
      onCompositionEnd={() => {
        composing.current = false;
        if (!inside.current) leave();
      }}
      onBlur={(e) => {
        if (!inside.current && !el.current!.contains(e.relatedTarget as Node)) leave();
      }}
    >
      {/* the sections down the left edge (the song's cover at their head), the one open beside them */}
      <nav className={s.rail} role="tablist" aria-orientation="vertical" aria-label={tx('s.panel.song')}>
        <span className={s.railCover}>
          <Cover k={trackOf(player.get().shownId)?.cover} />
        </span>
        {TABS.map(([k, l, ic]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            data-k={k}
            className={s.railTab}
            onClick={() => setTab(k)}
          >
            <Icon n={ic as never} size={18} />
            <span>{tx(l)}</span>
          </button>
        ))}
        <span className={s.railGap} />
        {/* (the edit mode is switched here, where the edits are: not on the player bar) */}
        <EditModeButton className={s.railEdit} compact />
      </nav>
      <header className={s.phead}>
        <div>
          <small className={s.pkick}>{tx('s.panel.song')}</small>
          <b className={s.ptitle}>{tx(TABS.find((x) => x[0] === tab)![1])}</b>
          <small>{tx('s.panel.bound')}</small>
        </div>
        {editing && (
          <IconButton
            n={locked ? 'lock' : 'unlock'}
            pressed={locked}
            label={tx(locked ? 's.locked' : 's.lock')}
            onClick={() => {
              if (!locked) saveSong({ locked: true });
            }}
            onDoubleClick={() => {
              if (locked) saveSong({ locked: false });
            }}
          />
        )}
      </header>
      <div className={s.pbody} data-locked={locked}>
        {(STYLE_PARTS as readonly string[]).includes(tab) && (
          <StylePart {...props} part={tab as StylePartId} media={tab === 'look' ? <MvPane /> : undefined} />
        )}
        {tab === 'lyrics' && <LyricsTab captions />}
        {tab === 'export' && (
          <ExportPanel
            engine={engine}
            s={session}
            before={() => engine.pause()}
            aspect={{ value: fxAspect(), options: FX_ASPECTS, set: setFxAspect }}
          />
        )}
        {editing && locked && tab !== 'export' && (
          <div className={s.lockCover} onDoubleClick={() => saveSong({ locked: false })}>
            <Icon n="lock" size={22} />
            <span>{tx('s.locked')}</span>
          </div>
        )}
      </div>
    </aside>
  );
}
/** The song's word breaks: its lines as they are spaced now, editable, back to the segmenter's in one go. */
function SpacingEditor() {
  const doc = useStore(player, (x) => x.session?.doc),
    id = useStore(player, (x) => x.shownId),
    [msg, setMsg] = useState('');
  const [text, setText, clearDraft, sync] = useEditingDraft('spacing:' + id, () => spacedLines().join('\n'));
  useEffect(() => {
    sync(spacedLines().join('\n'));
  }, [doc]); // (a new song or new lyrics, not every repaint)
  return (
    <div style={{ display: 'grid', gap: 8, padding: '0 0 14px' }}>
      <b style={{ fontSize: 13 }}>{tx('s.lyr.spacing')}</b>
      <Note>{tx('s.lyr.spacingHelp')}</Note>
      <textarea className={s.lyricsTa} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      <Row>
        <Button
          kind="primary"
          size="sm"
          onClick={async () => {
            if (!(await saveSpacing(text.split('\n')))) return;
            clearDraft();
            setMsg(tx('s.lyr.spacingSaved'));
          }}
        >
          {tx('s.lyr.spacingSave')}
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            if (!(await saveSpacing(null))) return;
            clearDraft();
            setMsg(tx('s.lyr.spacingRestored'));
          }}
        >
          {tx('s.lyr.spacingReset')}
        </Button>
      </Row>
      {msg && <Note>{msg}</Note>}
    </div>
  );
}
/** A song's lyrics: its pages (which lyrics, their draft, their translations — LyricSourcesEditor); on the editing page
 *  also the lyrics' offset and their word breaks, and, in the effect view, the captions' switches by the lyrics chosen. */
export function LyricsTab({ captions = false }: { captions?: boolean }) {
  const id = useStore(player, (value) => value.shownId);
  const offset = useStore(player, (value) => value.session?.spec.lshift || 0);
  const hasLyrics = useStore(player, (value) => value.hasLyrics);
  const timing = (
    <EditControls>
      <Slider
        label={tx('s.lyr.offset')}
        min={-1500}
        max={1500}
        step={10}
        value={offset}
        format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)} ms`}
        onCommit={setLyricOffset}
      />
      {hasLyrics && <SpacingEditor />}
    </EditControls>
  );
  return id ? (
    <LyricSourcesEditor key={id} id={id} extras={{ choose: captions ? <CaptionsPane /> : undefined, edit: timing }} />
  ) : (
    timing
  );
}
