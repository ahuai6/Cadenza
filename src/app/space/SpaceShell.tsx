// The space interface: the music library as a cathedral to walk through (docs/SPACE.md). It is the second appearance
// half of the interface: it keeps the logic half (state, actions, playback, the bridge) exactly as the classic pages do.
// The scene reads the library and the song playing through bind.ts, and plays through it; the settings page is React,
// opened by the scene (the gear, the , key, the south chapel's sculptures).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shell, shellShown, switchShell } from '../actions/shell';
import { bindEditingKey } from '../editing';
import { ensureFont } from '../../engine';
import { createWorld } from './world';
import '../actions/room-sound';
import { SpaceGuide } from './SpaceGuide';
import { createBind, isNight } from './bind';
import { hudHtml } from './hud';
import { SpaceSettings } from './SpaceSettings';
import { PlayerExtras, SpacePanel, WinButtons, type Panel } from './SpacePanels';
import { SpaceDetail, type Detail } from './SpaceDetail';
import { SpaceOnline } from './SpaceOnline';
import { ContextMenu, Toast, usePresence } from '../ui/kit';
import { menuFor, setHost } from '../commands';
import { ModalHost, askConfirm, askText, editMeta } from '../ui/dialogs';
import { targetOf } from './targets';
import { MiniLyrics } from '../ui/MiniLyrics';
import { lang as langStore, tx } from '../../i18n';
import { usePhone, usePortraitPhone } from '../form';
import { useStore, settings, ui, openMenu, toast } from '../state';
import './space.css';
import s from './SpaceShell.module.css';

// every face the scene's textures and the HUD draw with, loaded before the first texture is drawn
/** the gap the play button keeps from the player's tools on the bar (CSS px) */
const PP_CLEAR = 8;
const FACES: [string, string][] = [
  ['serif', '聖堂中殿全部歌曲歌單設定播放中清晨的光'],
  ['notosans', '聖堂中殿全部歌曲'],
  ['sansmed', '聖堂中殿全部歌曲清晨的光落在窗邊 Morning light'],
  ['tiempos', 'The Nave Crossing'],
];

export function SpaceShell() {
  const root = useRef<HTMLDivElement>(null),
    [cfg, setCfg] = useState<{ open: boolean; section?: string }>({ open: false }),
    [gen, setGen] = useState(0),
    [panel, setPanel] = useState<Panel>(null),
    [extra, setExtra] = useState<HTMLElement | null>(null),
    [detail, setDetail] = useState<Detail>(null),
    [winHost, setWinHost] = useState<{ acts: HTMLElement | null; win: HTMLElement | null }>({ acts: null, win: null });
  const world = useRef<ReturnType<typeof createWorld> | null>(null);
  const lang = useStore(langStore, (x) => x.lang),
    lite = useStore(settings, (x) => x.gfx === 'lite'),
    // (dusk or midnight: the scene is built for one of them, and built again when it changes)
    [night, setNight] = useState(() => isNight(settings.get())),
    mini = useStore(ui, (x) => !!x.win.mini),
    // (the rooms are best walked on a phone on its side: held upright they are walked as they are, and a hint says so
    // each time they open or the phone is turned upright — as the effect lyrics do; docs/design/phone.md)
    upright = usePortraitPhone(),
    phone = usePhone(),
    away = useStore(ui, (x) => !!x.win.min);
  // on a phone the player is part of the bar along the top, after the search and before the way out (the listener,
  // 2026-12-07: one bar, the player right after the search, nothing left empty between them — space.css): its element
  // is moved into the bar, and leaves its own mosaic to the bar's; the song's name and artist leave it for the words
  // floating at the top left (#now), its progress line for the foot of the screen (#seekf, 2026-12-08). Each HUD built anew (a language, a scene) is moved again; the scene finds its parts
  // by id, wherever they are.
  useLayoutEffect(() => {
    const at = (id: string) => root.current?.querySelector<HTMLElement>('#' + id),
      player = root.current?.querySelector<HTMLElement>('.player'),
      leave = at('leave'),
      now = at('now'),
      title = at('p-title'),
      sub = at('p-sub'),
      seek = at('p-seek'),
      foot = at('seekf'),
      song = player?.querySelector<HTMLElement>('.t');
    if (!player || !leave?.parentElement || !now || !title || !sub || !seek || !foot || !song) return;
    if (phone) {
      leave.parentElement.insertBefore(player, leave);
      player.removeAttribute('data-mosaic');
      now.append(title, sub);
      foot.append(seek);
    } else if (now.contains(title)) song.append(title, sub, seek);
  }, [phone, lang, gen, night]);
  // The play button is the bar's middle (space.css #pp), placed by hand, the player's other parts laid out around it.
  // On its side they come in from the bar's right end: where the bar is narrower — a phone that keeps its status bar
  // and its cut-out's room —, the headphones ran under the button; it moves left of the middle as far as it must to
  // clear them, and no further (the listener, 2026-12-11). Upright it has a row of its own, the headphones and the
  // first tool at its left, the rest at its right: on a narrow screen (360 px) or with a longer label, either side ran
  // under it — it keeps the middle where it can, else the middle of the room between the two sides.
  useLayoutEffect(() => {
    const bar = root.current?.querySelector<HTMLElement>('.top'),
      pp = root.current?.querySelector<HTMLElement>('#pp'),
      player = root.current?.querySelector<HTMLElement>('.player');
    if (!phone || !bar || !pp || !player) {
      pp?.style.removeProperty('--pp-left');
      return;
    }
    const place = () => {
      const b = bar.getBoundingClientRect(),
        half = pp.offsetWidth / 2,
        mid = b.width / 2,
        // (the player's own parts, those inside its tools' box too — upright that box lays them out in the row itself)
        parts = [...player.querySelectorAll<HTMLElement>(':scope > *, :scope > .extras > *')]
          .filter((el) => el !== pp && el.offsetWidth > 0 && getComputedStyle(el).display !== 'contents')
          .map((el) => el.getBoundingClientRect());
      let at = mid;
      if (!upright) {
        // (its centre at most this far right: its edge a gap clear of the first part)
        const first = parts.reduce((a, r) => Math.min(a, r.left), Infinity);
        at = Math.min(mid, Math.max(half, first - b.left - PP_CLEAR - half));
      } else {
        const left = parts.filter((r) => r.left + r.width / 2 - b.left < mid),
          right = parts.filter((r) => r.left + r.width / 2 - b.left >= mid),
          lo = left.reduce((a, r) => Math.max(a, r.right - b.left + PP_CLEAR + half), half),
          hi = right.reduce((a, r) => Math.min(a, r.left - b.left - PP_CLEAR - half), b.width - half);
        at = lo <= hi ? Math.min(hi, Math.max(lo, mid)) : (lo + hi) / 2;
      }
      if (Math.abs(at - mid) > 0.5) pp.style.setProperty('--pp-left', `${at.toFixed(1)}px`);
      else pp.style.removeProperty('--pp-left');
    };
    const ro = new ResizeObserver(place);
    // (a part's own width changes with its label — the headphones' as they are taken off and put on —, and the tools
    // come into their box after this has run, from PlayerExtras' portal)
    const watch = () => {
      ro.disconnect();
      ro.observe(bar);
      ro.observe(player);
      for (const el of player.querySelectorAll<HTMLElement>(':scope > *, :scope > .extras > *')) ro.observe(el);
      place();
    };
    const mo = new MutationObserver(watch);
    mo.observe(player, { childList: true, subtree: true });
    watch();
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [phone, upright, lang, gen, night]);
  const cfgPresence = usePresence(cfg.open);
  const lastDetail = useRef(detail);
  if (detail) lastDetail.current = detail;
  const detailPresence = usePresence(!!detail);
  useEffect(() => {
    document.documentElement.dataset.theme = night ? 'dark' : 'light';
  }, [night]);
  // The root carries which shell is up. Root-level space styles key on it instead of `:root:has(.space-root)`: a
  // `:has()` on the root made every text change anywhere (the playing time, each second) restyle the whole document.
  useEffect(() => {
    document.documentElement.dataset.shell = 'space';
    return () => {
      delete document.documentElement.dataset.shell;
    };
  }, []);
  useEffect(bindEditingKey, []);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)'),
      check = () => setNight(isNight(settings.get()));
    const off = settings.subscribe(check);
    mq.addEventListener('change', check);
    return () => {
      off();
      mq.removeEventListener('change', check);
    };
  }, []);
  useEffect(() => {
    if (!root.current) return;
    let gone = false,
      bind: ReturnType<typeof createBind> | null = null;
    Promise.all(FACES.map(([k, t]) => ensureFont(k, t).catch(() => {}))).then(() => {
      if (gone) return;
      setExtra(document.getElementById('p-extra'));
      // the way back to the classic pages (the scene knows nothing of it)
      document.getElementById('leave')?.addEventListener('click', () => switchShell('classic'));
      setWinHost({ acts: document.getElementById('hud-acts'), win: document.getElementById('win-btns') });
      bind = createBind();
      world.current = createWorld(bind, {
        openSettings: (section) => {
          setPanel(null);
          setDetail(null);
          setCfg({ open: true, section });
        },
        show: (d) => {
          setDetail(d);
          if (d) {
            setPanel(null);
            setCfg((c) => (c.open ? { open: false } : c));
          }
        },
        closeSettings: () => setCfg((c) => (c.open ? { open: false } : c)),
        toggleSettings: () => {
          setPanel(null);
          setDetail(null);
          setCfg((c) => {
            if (!c.open) return { open: true };
            world.current?.takePointer();
            return { open: false };
          });
        },
        menu: (d, x, y) => {
          const t = targetOf(d);
          if (!t) return world.current?.takePointer();
          const at = { clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} };
          openMenu(at, menuFor(t));
        },
        // a lost graphics context: a fresh canvas and scene a moment later (the HUD remounts with it)
        lost: () => setTimeout(() => setGen((g) => g + 1), 600),
      });
      // (built, as part of a move from the classic pages: the move's veil fades straight off the rooms — the space's own
      // loading veil, which it hid, is not shown — once its first frame is drawn, its programs built in the background
      // meanwhile)
      if (shell.get().veil !== 'off') document.getElementById('loading')?.setAttribute('hidden', '');
      const built = world.current;
      void built.drawn.then(() => {
        if (world.current === built) requestAnimationFrame(shellShown);
      });
    });
    return () => {
      gone = true;
      world.current?.dispose();
      world.current = null;
      bind?.dispose();
    };
  }, [lang, gen, night]);
  // (a menu closed: the view held again, if it was let out for the menu)
  const menuOpen = useStore(ui, (x) => !!x.menu),
    modalOpen = useStore(ui, (x) => !!x.modal);
  useEffect(() => {
    if (!menuOpen && !modalOpen) world.current?.takePointer();
  }, [menuOpen, modalOpen]);
  // (what the space can do for the library's commands: ask a name, open a song's information)
  useEffect(() => setHost({ ask: askText, confirm: askConfirm, editTags: editMeta }), []);
  useEffect(() => {
    document.getElementById('mini')?.setAttribute('aria-pressed', String(mini));
    world.current?.pause(mini || away);
  }, [mini, away, gen, lang]);
  useEffect(() => {
    if (upright) toast(tx('sp.turnPhone'));
  }, [upright]);
  const close = () => {
    setCfg({ open: false });
    world.current?.takePointer();
  };
  return (
    <div
      className={`space-root ${s.space}${cfg.open ? ' space-cfg' : ''}${lite ? ' space-lite' : ''}${mini ? ' space-mini' : ''}`}
      data-test="space"
    >
      {/* a language change rebuilds the HUD and the scene's labels */}
      <div
        key={lang + ':' + gen + ':' + night}
        ref={root}
        className={s.hud}
        dangerouslySetInnerHTML={{ __html: hudHtml() }}
      />
      {cfgPresence.shown && <SpaceSettings section={cfg.section} closing={cfgPresence.closing} onClose={close} />}
      <PlayerExtras
        host={extra}
        panel={panel}
        setPanel={(p) => {
          if (p) {
            setCfg({ open: false });
            setDetail(null);
          }
          setPanel(p);
        }}
      />
      {detailPresence.shown && lastDetail.current?.kind === 'source' && (
        <SpaceOnline
          source={(detail || lastDetail.current).key}
          closing={detailPresence.closing}
          onClose={() => {
            setDetail(null);
            world.current?.closed();
          }}
        />
      )}
      {detailPresence.shown && lastDetail.current && lastDetail.current.kind !== 'source' && (
        <SpaceDetail
          detail={detail || lastDetail.current}
          closing={detailPresence.closing}
          onClose={() => {
            setDetail(null);
            world.current?.closed();
          }}
        />
      )}
      <ContextMenu />
      <ModalHost />
      <Toast />
      <SpaceGuide phone={phone} />
      <WinButtons acts={winHost.acts} host={winHost.win} />
      {mini && <MiniLyrics />}
      <SpacePanel
        panel={cfg.open ? null : panel}
        onClose={() => {
          setPanel(null);
          world.current?.takePointer();
        }}
      />
    </div>
  );
}
