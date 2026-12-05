// The line's captions under the room, as the effect lyrics show them: each kind its own size and strength, Latin text
// spaced and lower-cased; a line's block rises in a moment after the line begins and fades before it ends.
import type { NowLine, SpaceBind } from '../bind';

const LAT = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\s]+$/u;
/** how long a block takes to fade out before it leaves the page (ms; the stylesheet's own fade) */
const OUT_MS = 360;

export class CaptionBand {
  private key = '';
  private el: HTMLElement | null = null;
  constructor(
    private box: () => HTMLElement | null,
    private bind: Pick<SpaceBind, 'captions' | 'capFace'>,
  ) {}
  /** A frame: the lines of the song `songId` and the song's time. */
  tick(lines: NowLine[], t: number, songId: unknown) {
    let k = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].t <= t) k = i;
      else break;
    }
    const line = k >= 0 ? lines[k] : null,
      parts = line && t < line.end - 0.15 ? this.bind.captions(line) : [],
      key = parts.length ? songId + ':' + k : '';
    if (key === this.key) return;
    this.key = key;
    const box = this.box();
    if (!box) return;
    if (this.el) {
      const old = this.el;
      old.classList.add('out');
      setTimeout(() => old.remove(), OUT_MS);
      this.el = null;
    }
    if (!key) return;
    const el = document.createElement('div');
    el.className = 'cb in';
    el.style.fontFamily = this.bind.capFace(parts.map((p) => p.s).join(''));
    for (const p of parts) {
      const d = document.createElement('div'),
        lat = LAT.test(p.s);
      d.className = `cap ${p.kind}${lat ? ' lat' : ''}`;
      d.textContent = lat ? p.s.toLowerCase() : p.s;
      el.append(d);
    }
    box.append(el);
    this.el = el;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('in')));
  }
}
