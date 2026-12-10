import { BackgroundActivity } from '../ui/BackgroundActivity';
import { LyricSourcesEditor } from '../ui/LyricSources';
// The space's player bar, completed: the lyric list (the same list the classic effect lyrics open), the play queue and
// the play mode, as the classic player card has them. The buttons live in the HUD's player card (a portal into it); the
// lists open as glass cards above it.
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { tx } from '../../i18n';
import { useStore, trackOf, lib, toast, ui, settings } from '../state';
import { hifi, refresh as hifiRefresh } from '../playback/hifi';
import { setSettings } from '../actions/settings';
import { D, Lib, winOp } from '../bridge';
import { Icon } from '../ui/icons';
import { Seg, Cover, Turn, usePresence } from '../ui/kit';
import { NpLyrics } from '../ui/NpLyrics';
import {
  player,
  setMode,
  MODES,
  MODE_ICON,
  playQueueAt,
  removeFromQueue,
  clearQueue,
  type Mode,
} from '../playback/player';
import { ts } from './i18n';

import { useOutsideClose } from '../ui/outside';
import { PLAYER, iconOf, label, run } from '../commands';
import { EditModeButton } from '../ui/EditModeButton';
import { Volume } from '../ui/Volume';
import { useEditing } from '../editing';
import s from './SpacePanels.module.css';
import { endSelect, selection, startSelect, toggleChosen } from '../selection';
import { ChooseBar, Tick } from './SpaceChoose';

export type Panel = 'lyrics' | 'queue' | null;

/** The three buttons, placed into the HUD's player card. */
export function PlayerExtras({
  host,
  panel,
  setPanel,
}: {
  host: HTMLElement | null;
  panel: Panel;
  setPanel: (p: Panel) => void;
}) {
  const mode = useStore(player, (x) => x.mode),
    hasSong = useStore(player, (x) => !!x.id),
    hifiOk = useStore(hifi, (x) => !!x.supported),
    hifiOn = useStore(settings, (x) => x.audioOut === 'hifi'),
    deskOn = useStore(settings, (x) => !!x.deskLyrics);
  useEffect(() => {
    hifiRefresh();
  }, []);
  if (!host) return null;
  const btn = (n: string, label: string, on: boolean, f: () => void, dis = false) => (
    <button
      type="button"
      className={'btn ' + s.ib}
      aria-pressed={on}
      title={label}
      aria-label={label}
      onClick={f}
      disabled={dis}
    >
      <Icon n={n} size={18} />
    </button>
  );
  return createPortal(
    <>
      {btn(
        'quote',
        tx('s.lyricList'),
        panel === 'lyrics',
        () => setPanel(panel === 'lyrics' ? null : 'lyrics'),
        !hasSong,
      )}
      {btn('queue', tx('s.queue'), panel === 'queue', () => setPanel(panel === 'queue' ? null : 'queue'))}
      {btn(iconOf('player.mode', PLAYER), label('player.mode', PLAYER), mode !== 'stop', () =>
        run('player.mode', PLAYER),
      )}
      {!!D?.deskFeed && btn('desk', tx('s.desk'), deskOn, () => void setSettings({ deskLyrics: !deskOn }))}
      {/* the app's music volume, the same one the classic player sets (4.0.0-alpha.33) */}
      <Volume className={s.vol} fixedClassName={s.volFixed} size={16} />
      {/* Hi-Fi passthrough in one press, where this machine has it (the same setting as Settings → Audio → Output) */}
      {hifiOk && (
        <button
          type="button"
          className={'btn ' + s.hifi}
          aria-pressed={hifiOn}
          title={tx('s.set.out.hifi')}
          data-test="space-hifi"
          onClick={() => void setSettings({ audioOut: hifiOn ? 'standard' : 'hifi' })}
        >
          <i aria-hidden="true" />
          Hi-Fi
        </button>
      )}
    </>,
    host,
  );
}

/** The window's own buttons (the window has no frame): minimise, maximise or restore, full screen, close. */
/** The top bar's right end, as the classic title bar's: the background activity and the edit mode (`acts`), the
 *  settings button between (the scene's own), then the window's buttons with close at the far end (`host`) — the
 *  settings had stood past close, a slip from closing the window, 4.0.0-alpha.41. */
export function WinButtons({ acts, host }: { acts: HTMLElement | null; host: HTMLElement | null }) {
  const st = useStore(ui, (x) => x.win);
  if (!host || !acts || !winOp) return null;
  const b = (n: string, label: string, op: 'min' | 'max' | 'full' | 'close', close = false) => (
    <button
      type="button"
      className={s.wb + (close ? ' ' + s.wclose : '')}
      title={label}
      aria-label={label}
      data-window-action={op}
      onClick={() => winOp?.(op)}
    >
      <Icon n={n} size={15} />
    </button>
  );
  return (
    <>
      {createPortal(
        <>
          <BackgroundActivity />
          <EditModeButton className={s.wb + ' ' + s.modeEntry} compact />
        </>,
        acts,
      )}
      {createPortal(
        <>
          {!st.full && b('min', tx('s.min'), 'min')}
          {!st.full && b(st.max ? 'restore' : 'max', tx(st.max ? 's.restore' : 's.max'), 'max')}
          {b(st.full ? 'unfull' : 'full', tx(st.full ? 's.unfullscreen' : 's.fullscreen'), 'full')}
          {b('close', tx('s.quit'), 'close', true)}
        </>,
        host,
      )}
    </>
  );
}

/** The open list: the lyrics (scrolling with the song; a line clicked plays from it), or the queue. */
export function SpacePanel({ panel, onClose }: { panel: Panel; onClose: () => void }) {
  const session = useStore(player, (x) => x.session),
    hasLyrics = useStore(player, (x) => x.hasLyrics),
    shownId = useStore(player, (x) => x.shownId || x.id);
  const last = useRef(panel);
  if (panel) last.current = panel;
  const presence = usePresence(!!panel);
  useEffect(() => {
    if (!panel) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [panel, onClose]);
  // (a press anywhere else closes it; the player's buttons open and close it themselves)
  useOutsideClose(!!panel, onClose, '[data-test="space-lyrics"]', '[data-test="space-queue"]', '#p-extra');
  if (!presence.shown) return null;
  const current = panel || last.current;
  if (current === 'lyrics')
    return (
      <Lyrics
        key={shownId || ''}
        onClose={onClose}
        closing={presence.closing}
        hasLyrics={hasLyrics}
        session={session}
        shownId={shownId}
      />
    );
  if (current === 'queue') return <Queue onClose={onClose} closing={presence.closing} />;
  return null;
}

// the lyric list, and its editor: the song's lyrics as text (LRC, TTML or plain), saved where the settings say
function Lyrics({
  onClose,
  closing,
  hasLyrics,
  session,
  shownId,
}: {
  onClose: () => void;
  closing: boolean;
  hasLyrics: boolean;
  session: ReturnType<typeof player.get>['session'];
  shownId: string | null;
}) {
  const editing = useEditing();
  const [editor, setEditor] = useState(false);
  const showEditor = editor || (editing && !hasLyrics);
  return (
    <section
      className={`hud card ${s.panel} ${s.lyr}`}
      data-mosaic=""
      aria-label={tx('s.lyricList')}
      data-test="space-lyrics"
      data-ledger=""
      data-presence=""
      data-closing={closing || undefined}
      inert={closing}
    >
      <header className={s.head}>
        <b>{showEditor ? ts('lyr.edit') : tx('s.lyricList')}</b>
        {!showEditor && (
          <button type="button" className={s.clear} data-test="open-lyric-sources" onClick={() => setEditor(true)}>
            {ts('lyr.edit')}
          </button>
        )}
        <button type="button" className={s.x} onClick={onClose} aria-label={tx('close')}>
          ✕
        </button>
      </header>
      <Turn k={showEditor ? 'editor' : 'reading'} boxClassName={s.lyricSurface} className={s.lyricContent}>
        {showEditor ? (
          <div className={s.editor}>
            {shownId && <LyricSourcesEditor key={shownId} id={shownId} />}
            {editor && (
              <button type="button" className={s.ghost} onClick={() => setEditor(false)}>
                {tx('s.cancel')}
              </button>
            )}
          </div>
        ) : (
          <div className={s.lyrBox}>
            {hasLyrics && session ? (
              <NpLyrics
                key={session.version + ':' + shownId}
                lines={session.doc.lines}
                live
                compact
                song={session.showing}
              />
            ) : null}
          </div>
        )}
      </Turn>
    </section>
  );
}

/** the space queue's own name as a list that chooses (selection.ts) */
const QUEUE_CHOOSER = 'space-queue';
function Queue({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const p = useStore(player);
  useStore(lib, (x) => x.tracks);
  useStore(lib, (x) => x.online);
  const [, bump] = useState(0);
  useEffect(() => {
    const el = document.querySelector('[data-test="space-queue"] [data-cur="true"]');
    el?.scrollIntoView({ block: 'center' });
    bump(1);
  }, []);
  const items = p.queue.map((id, i) => ({ id, i, t: trackOf(id) })).filter((x) => x.t),
    cur = items.findIndex((x) => x.id === p.id);
  // choosing several of the queue (selection.ts, as the classic queue does): by their places' keys — a song may be
  // queued twice; the song playing is never taken out
  const chosen = useStore(selection, (x) => (x.owner === QUEUE_CHOOSER ? x.ids : null)),
    picked = chosen && new Set(chosen),
    keys = items.map((x) => String(p.queueKeys[x.i])),
    idsOf = (ks: string[]) =>
      ks.flatMap((k) => {
        const i = p.queueKeys.indexOf(+k);
        return i >= 0 ? [p.queue[i]] : [];
      });
  useEffect(() => () => void (selection.get().owner === QUEUE_CHOOSER && endSelect()), []);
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
      className={`hud card ${s.panel}`}
      data-mosaic=""
      aria-label={tx('s.queue')}
      data-test="space-queue"
      data-ledger=""
      data-presence=""
      data-closing={closing || undefined}
      inert={closing}
    >
      <header className={s.head}>
        <div>
          <b>{tx('s.queue')}</b>
          <small>{tx('s.queue.count', { n: items.length, rest: Math.max(0, items.length - 1 - cur) })}</small>
        </div>
        {!chosen && items.length > 1 && (
          <button
            type="button"
            className={s.clear}
            data-test="space-queue-select"
            onClick={() => startSelect(QUEUE_CHOOSER)}
          >
            {tx('s.select')}
          </button>
        )}
        <button
          type="button"
          className={s.clear}
          disabled={!items.length}
          onClick={async () => {
            const n = tx('s.queue');
            await Lib?.playlist(
              'create',
              n,
              items.map((x) => x.id),
            );
            toast(tx('s.addedTo', { name: n }));
          }}
        >
          {ts('saveQueue')}
        </button>
        <button type="button" className={s.clear} disabled={items.length < 2} onClick={() => clearQueue()}>
          {tx('s.queue.clear')}
        </button>
        <button type="button" className={s.x} onClick={onClose} aria-label={tx('close')}>
          ✕
        </button>
      </header>
      {chosen && (
        <ChooseBar
          chosen={chosen}
          all={keys}
          target={{ kind: 'tracks', ids: idsOf(chosen) }}
          omit={['tracks.play', 'tracks.enqueue', 'tracks.playNext']}
          remove={{ label: tx('remove'), can: true, run: removeChosen }}
        />
      )}
      <div className={s.modes}>
        <Seg
          size="sm"
          value={p.mode}
          label={tx('s.mode')}
          onChange={(m: Mode) => setMode(m)}
          options={MODES.map((m) => [m, '', MODE_ICON[m], tx('s.mode.' + m)])}
        />
        <small>{tx('s.mode.' + p.mode + '.help')}</small>
      </div>
      <ol className={s.list}>
        {items.map((x) => {
          const on = x.i === p.index,
            key = String(p.queueKeys[x.i]),
            mine = picked?.has(key);
          return (
            <li key={key} data-cur={on} data-picked={picked ? !!mine : undefined}>
              <button
                type="button"
                className={s.row}
                aria-pressed={picked ? !!mine : undefined}
                onClick={() => (picked ? toggleChosen(key) : playQueueAt(x.i))}
              >
                {picked && <Tick on={!!mine} />}
                <span className={s.cover}>
                  <Cover k={x.t!.cover} />
                </span>
                <span className={s.text}>
                  <b>{x.t!.title}</b>
                  <small>{x.t!.artist}</small>
                </span>
              </button>
              {/* (the playing song too: the queue goes on with the next — player.ts removeFromQueue) */}
              {!picked && (
                <button
                  type="button"
                  className={s.rm}
                  onClick={() => removeFromQueue(x.i)}
                  aria-label={tx('s.queue.remove')}
                  title={tx('s.queue.remove')}
                >
                  ✕
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
