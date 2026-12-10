// The poster wall (docs/design/new-ui.md, 六): the covers behind the interface, shown as they are. The interface and
// the glass go, and the cover layer itself is what is seen and handled — laid as a collage or drifting, moved by a drag
// or the wheel, a cover opening its album. The backdrop (backdrop/home.ts) keeps laying and drawing the covers; this
// lays each one's own sharp picture over where it is drawn, and takes the hand.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tx } from '../../i18n';
import { coverUrl } from '../bridge';
import { ui, lib, useStore, keep } from '../state';
import { rememberSpot } from '../actions/jump';
import { onBackdrop } from '../backdrop/HomeBackdrop';
import type { HomeBackdrop, WallTile, WallView } from '../backdrop/home';
import { Icon } from '../ui/icons';
import { Seg, Dropdown } from '../ui/kit';
import s from './Wall.module.css';

const MODES: [string, string, string][] = [
  ['collage', 's.wall.mosaic', 'wall'],
  ['drift', 's.wall.drift', 'drift'],
];
/** how far a press may move and still be a click on a cover (CSS px) */
const CLICK_SLOP = 6;
/** how long the wall's own pictures take to go as it is left (ms): the glass comes back over the covers meanwhile */
const LEAVE_MS = 420;

/** The poster wall, over the shell (not one of its pages: the page under it fades with the rest of the interface). It
 *  stays a moment as it is left, its pictures fading as the glass comes back, so nothing changes at once. */
export function PosterWallLayer() {
  const on = useStore(ui, (x) => x.page === 'wall');
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) return setShown(true);
    const t = setTimeout(() => setShown(false), LEAVE_MS);
    return () => clearTimeout(t);
  }, [on]);
  return shown || on ? <PosterWall leaving={!on} /> : null;
}

function PosterWall({ leaving }: { leaving: boolean }) {
  const playlists = useStore(lib, (x) => x.playlists),
    source = useStore(ui, (x) => x.wallSource),
    stored = useStore(ui, (x) => x.wallLayout);
  const [b, setB] = useState<HomeBackdrop | null>(null);
  useEffect(() => onBackdrop(setB), []);
  // (as chosen here, or as the covers lay when the wall was opened — the wall changes nothing until asked)
  const mode = stored === 'drift' || stored === 'collage' ? stored : (b?.layout ?? 'collage');
  const field = useRef<HTMLDivElement>(null),
    plane = useRef<HTMLDivElement>(null);

  // each cover's own picture, over where the backdrop draws it: kept per place, moved every frame drawn
  useEffect(() => {
    const box = plane.current;
    if (!b || !box) return;
    const shown = new Map<string, HTMLButtonElement>();
    const off = b.onTiles((tiles: WallTile[], { tilt, sharp }: WallView) => {
      // (the pictures shown as the backdrop's glass goes — after the lights have gathered back into the covers — and
      // gone as it comes back: one progress, whatever the way in took)
      field.current?.style.setProperty('--sharp', sharp.toFixed(3));
      // (the pictures on the plane the backdrop tilts its covers by: the same transform, about the window's centre)
      box.style.transform = tilt.pitch
        ? `perspective(${tilt.dist.toFixed(1)}px) rotateX(${tilt.pitch.toFixed(5)}rad) rotateY(${tilt.yaw.toFixed(5)}rad)`
        : '';
      const now = new Set<string>();
      for (const t of tiles) {
        now.add(t.id);
        let el = shown.get(t.id);
        if (!el || el.dataset.key !== t.item.key) {
          el?.remove();
          el = poster(t);
          shown.set(t.id, el);
          box.append(el);
        }
        el.style.transform = `translate3d(${t.x.toFixed(1)}px, ${t.y.toFixed(1)}px, 0)`;
        el.style.width = el.style.height = t.side.toFixed(1) + 'px';
        el.style.setProperty('--a', t.alpha.toFixed(3));
      }
      for (const [id, el] of shown)
        if (!now.has(id)) {
          el.remove();
          shown.delete(id);
        }
    });
    return () => {
      off();
      for (const el of shown.values()) el.remove();
    };
  }, [b]);

  // the hand: a drag moves the covers (the drifting view waits under it), a press that hardly moved opens the cover's
  // album, the wheel moves them too
  useEffect(() => {
    const box = field.current;
    if (!b || !box) return;
    let press: { id: number; x: number; y: number; lx: number; ly: number; moved: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
      b.hold(true);
    };
    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_SLOP) {
        press.moved = true;
        box.setPointerCapture(e.pointerId);
        box.dataset.dragging = '';
      }
      if (press.moved) b.panBy(e.clientX - press.lx, e.clientY - press.ly);
      press.lx = e.clientX;
      press.ly = e.clientY;
    };
    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      const moved = press.moved;
      press = null;
      b.hold(false);
      delete box.dataset.dragging;
      // (the click that follows a drag's release is not one on the cover it ends over)
      if (moved) {
        box.dataset.dragged = '';
        setTimeout(() => delete box.dataset.dragged, 0);
      }
    };
    const click = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-album]');
      if (!el || box.dataset.dragged) return;
      openAlbum(el);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      b.panBy(-e.deltaX, -e.deltaY);
    };
    box.addEventListener('pointerdown', down);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('click', click);
    box.addEventListener('wheel', wheel, { passive: false });
    return () => {
      b.hold(false);
      box.removeEventListener('pointerdown', down);
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      box.removeEventListener('click', click);
      box.removeEventListener('wheel', wheel);
    };
  }, [b]);

  // Esc leaves it, back to the library
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && ui.get().layer === 'none' && ui.get().page === 'wall')
        ui.set({ page: 'library' });
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  return createPortal(
    <div className={s.wall} data-test="wall" data-leaving={leaving || undefined} inert={leaving}>
      <div ref={field} className={s.field} aria-label={tx('s.wall')} role="group">
        <div ref={plane} className={s.plane} />
      </div>
      <div className={s.tools} data-test="wall-tools">
        <button type="button" className={s.leave} onClick={() => ui.set({ page: 'library' })} aria-label={tx('s.back')}>
          <Icon n="chevronLeft" size={16} />
          <span>{tx('s.back')}</span>
        </button>
        <Dropdown
          className={s.source}
          label={tx('s.wall.source')}
          value={source}
          onChange={(v) => {
            ui.set({ wallSource: v });
            keep('wallSource', v);
          }}
          options={[
            ['all', tx('s.wall.all')],
            ['fav', tx('s.favorites')],
            ...playlists.map((p) => [p.id, p.name] as [string, string]),
          ]}
        />
        <Seg
          role="tablist"
          fit
          size="sm"
          value={mode}
          label={tx('s.wall.layout')}
          onChange={(v) => {
            ui.set({ wallLayout: v });
            keep('wallLayout', v);
          }}
          options={MODES.map(([k, l, ic]) => [k, tx(l), ic])}
        />
        <span className={s.help}>{tx('s.wall.help')}</span>
      </div>
    </div>,
    document.body,
  );
}

/** A cover's own picture on the wall: its album's name and artist as its caption, the album opened by a click. */
function poster(t: WallTile): HTMLButtonElement {
  const el = document.createElement('button'),
    a = t.item.album;
  el.type = 'button';
  el.className = s.poster;
  el.dataset.key = t.item.key;
  if (a) {
    el.dataset.album = a.key;
    el.setAttribute('aria-label', [a.name, a.artist].filter(Boolean).join(' · '));
  } else el.tabIndex = -1;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  img.src = coverUrl(t.item.key, true);
  img.onload = () => (el.dataset.ready = '');
  el.append(img);
  if (a) {
    const cap = document.createElement('span');
    cap.className = s.cap;
    const name = document.createElement('b');
    name.textContent = a.name;
    const by = document.createElement('small');
    by.textContent = a.artist;
    cap.append(name, by);
    el.append(cap);
  }
  return el;
}

/** The album of a cover, on its page in the library (its way back returns to the wall: actions/jump.ts). */
function openAlbum(el: HTMLElement) {
  const key = el.dataset.album;
  if (key === undefined) return;
  rememberSpot({ kind: 'album', key });
  ui.set({ page: 'library', section: 'albums', detail: { kind: 'album', key }, layer: 'none', queue: false });
}
