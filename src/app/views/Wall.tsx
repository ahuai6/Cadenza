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
/** The hand's glide: a drag let go carries on at the speed it had and slows as on a smooth table; the wheel's steps
 *  are given as pushes rather than jumps (the listener, 2026-12-11). The slowing's time constant (s), the samples a
 *  release's speed is read from (ms), the speed below which it stops (CSS px/s), and how much of a wheel step's
 *  distance becomes speed (so the step's own glide covers about that distance). */
const GLIDE_TAU_S = 0.33;
const RELEASE_WINDOW_MS = 90;
const GLIDE_STOP = 12;
const WHEEL_PUSH = 1 / GLIDE_TAU_S;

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
    const shown = new Map<string, HTMLElement>();
    const off = b.onTiles((tiles: WallTile[], { tilt, sharp }: WallView) => {
      // (the pictures shown as the backdrop's glass goes — after the lights have gathered back into the covers — and
      // gone as it comes back: one progress, whatever the way in took)
      // (written as the property itself, never as a custom property: an element given one of its own copies every
      // variable it inherits, and the root has many — written each frame on each poster, that was most of the wall's
      // frame time with a large library)
      if (field.current) field.current.style.opacity = sharp.toFixed(3);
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
        // (only what changed is written: each write restyles the poster)
        const at = `translate3d(${t.x.toFixed(1)}px, ${t.y.toFixed(1)}px, 0)`,
          side = t.side.toFixed(1) + 'px',
          a = t.alpha.toFixed(3);
        if (el.style.transform !== at) el.style.transform = at;
        if (el.style.width !== side) el.style.width = el.style.height = side;
        if (el.style.opacity !== a) el.style.opacity = a;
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
    // the recent moves of the press (time, dx, dy), for the speed it is let go at
    let trail: [number, number, number][] = [];
    // the glide after a release or a wheel's push: its speed (CSS px/s) and its frame
    const v = { x: 0, y: 0 };
    let raf = 0,
      lastT = 0;
    const glide = (t: number) => {
      const dt = lastT ? Math.min(0.05, (t - lastT) / 1000) : 1 / 60;
      lastT = t;
      const k = Math.exp(-dt / GLIDE_TAU_S);
      // (the distance this frame is the exact integral of the slowing speed over it)
      b.panBy(v.x * GLIDE_TAU_S * (1 - k), v.y * GLIDE_TAU_S * (1 - k));
      v.x *= k;
      v.y *= k;
      if (Math.hypot(v.x, v.y) > GLIDE_STOP) raf = requestAnimationFrame(glide);
      else stopGlide();
    };
    const startGlide = () => {
      if (raf) return;
      b.hold(true);
      lastT = 0;
      raf = requestAnimationFrame(glide);
    };
    const stopGlide = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      v.x = v.y = 0;
      if (!press) b.hold(false);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      // (a hand on the moving covers stops them where they are)
      stopGlide();
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
      trail = [];
      b.hold(true);
    };
    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_SLOP) {
        press.moved = true;
        box.setPointerCapture(e.pointerId);
        box.dataset.dragging = '';
      }
      if (press.moved) {
        const dx = e.clientX - press.lx,
          dy = e.clientY - press.ly;
        b.panBy(dx, dy);
        trail.push([e.timeStamp, dx, dy]);
        while (trail.length && e.timeStamp - trail[0][0] > RELEASE_WINDOW_MS * 2) trail.shift();
      }
      press.lx = e.clientX;
      press.ly = e.clientY;
    };
    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      const moved = press.moved;
      press = null;
      delete box.dataset.dragging;
      // (let go moving: the speed of its last moments carries on; let go still — or after a pause — nothing does)
      const recent = trail.filter(([t]) => e.timeStamp - t <= RELEASE_WINDOW_MS);
      trail = [];
      if (moved && recent.length >= 2) {
        const span = Math.max(16, e.timeStamp - recent[0][0]) / 1000;
        v.x = recent.reduce((s, m) => s + m[1], 0) / span;
        v.y = recent.reduce((s, m) => s + m[2], 0) / span;
      }
      if (Math.hypot(v.x, v.y) > GLIDE_STOP * 4) startGlide();
      else {
        v.x = v.y = 0;
        b.hold(false);
      }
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
    // (a poster is a button to the keys as well: Enter or Space opens its album)
    const key = (e: KeyboardEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-album]');
      if (!el || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      openAlbum(el);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // (a line or a page of the wheel as pixels; each step a push the glide spends, so steps flow into one another)
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? innerHeight : 1;
      v.x -= e.deltaX * unit * WHEEL_PUSH;
      v.y -= e.deltaY * unit * WHEEL_PUSH;
      startGlide();
    };
    box.addEventListener('pointerdown', down);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('click', click);
    box.addEventListener('keydown', key);
    box.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      b.hold(false);
      box.removeEventListener('pointerdown', down);
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      box.removeEventListener('click', click);
      box.removeEventListener('keydown', key);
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

/** A cover's own picture on the wall: its album's name and artist as its caption, the album opened by a click. A
 *  plain element in the button's role rather than a button: a button is restyled through the platform's form-control
 *  adjustments each time it changes, and the posters change every frame — with a large library that was most of the
 *  wall's frame time (measured 2026-12-11: 80 moving buttons with pictures cost four times as many as plain boxes). */
function poster(t: WallTile): HTMLElement {
  const el = document.createElement('div'),
    a = t.item.album;
  el.className = s.poster;
  el.dataset.key = t.item.key;
  if (a) {
    el.dataset.album = a.key;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.setAttribute('aria-label', [a.name, a.artist].filter(Boolean).join(' · '));
  }
  // (the picture and its caption lift together as one face: each scaled about its own box, the caption's shade fell
  // short of the picture's foot — the listener, 2026-12-11)
  const face = document.createElement('span');
  face.className = s.face;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  img.src = coverUrl(t.item.key, true);
  img.onload = () => (el.dataset.ready = '');
  face.append(img);
  el.append(face);
  if (a) {
    const cap = document.createElement('span');
    cap.className = s.cap;
    const name = document.createElement('b');
    name.textContent = a.name;
    const by = document.createElement('small');
    by.textContent = a.artist;
    cap.append(name, by);
    face.append(cap);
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
