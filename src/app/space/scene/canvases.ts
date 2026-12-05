// The space's canvases: text set on paper (titles, labels, a line of the lyrics) and soft round glows. Each is drawn once into a texture; who shows it disposes of it.
import * as THREE from 'three';
import type { Palette } from './palette';

/** A face as the lyrics in the air use it (systems/lyrics.ts AirLyrics.face). */
export interface LyricFace {
  w: number;
  stack: string;
}

export function canvasKit(C: Palette, lyricFace: () => LyricFace) {
  const mk = (w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const tex = (c: HTMLCanvasElement) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  };
  const textTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const c = mk(w, h);
    draw(c.getContext('2d')!, w, h);
    return tex(c);
  };
  // text set in a width: the size it is drawn at shrinks until it fits (down to `min`); still too long, it ends in an
  // ellipsis — never cut off at the edge of its texture (a long album title once lost its last letters)
  const fitText = (
    g: CanvasRenderingContext2D,
    text: string,
    maxW: number,
    font: (px: number) => string,
    px: number,
    min: number,
  ) => {
    let p = px;
    g.font = font(p);
    while (p > min && g.measureText(text).width > maxW) g.font = font((p -= 2));
    let t = text;
    if (g.measureText(t).width > maxW) {
      const cs = [...t];
      while (cs.length > 1 && g.measureText(cs.join('') + '…').width > maxW) cs.pop();
      t = cs.join('').trimEnd() + '…';
    }
    return t;
  };
  const labelTex = (title: string, sub: string, w = 512) =>
    textTex(w, 140, (g, W, h) => {
      g.fillStyle = C.text;
      g.fillText(
        fitText(g, title, W - 20, (p) => `500 ${p}px "Noto Serif TC", serif`, 46, 30),
        8,
        56,
      );
      g.fillStyle = C.sub;
      g.fillText(
        fitText(g, sub, W - 20, (p) => `italic 400 ${p}px "Source Serif 4", serif`, 30, 22),
        8,
        108,
      );
    });
  // (the lyrics' face is the settings' lyric font: the one the lyrics in the air use)
  // a line on the sanctuary's paper: one row when it fits, smaller if a little long, two rows (broken at a space where it can) if longer
  const lyricTex = (t: string) =>
    textTex(1600, 180, (g, w, h) => {
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.fillStyle = C.text;
      // (a wide margin, and a little room on what the canvas measures: a face's own glyphs can run past its advance)
      const maxW = (w - 200) * 0.94;
      const fits = (px: number) => {
        g.font = `${lyricFace().w} ${px}px ${lyricFace().stack}`;
        return g.measureText(t).width <= maxW;
      };
      for (const px of [108, 96, 86])
        if (fits(px)) {
          g.fillText(t, w / 2, h / 2);
          return;
        }
      const cs = [...t],
        mid = cs.length / 2;
      let cut = Math.round(mid);
      for (let d = 0; d < cs.length / 3; d++) {
        if (cs[Math.round(mid + d)] === ' ') {
          cut = Math.round(mid + d);
          break;
        }
        if (cs[Math.round(mid - d)] === ' ') {
          cut = Math.round(mid - d);
          break;
        }
      }
      const rows = [cs.slice(0, cut).join('').trim(), cs.slice(cut).join('').trim()];
      let px = 74;
      g.font = `${lyricFace().w} ${px}px ${lyricFace().stack}`;
      while (px > 30 && Math.max(...rows.map((r) => g.measureText(r).width)) > maxW) {
        px -= 4;
        g.font = `${lyricFace().w} ${px}px ${lyricFace().stack}`;
      }
      g.fillText(rows[0], w / 2, h / 2 - px * 0.55);
      g.fillText(rows[1], w / 2, h / 2 + px * 0.55);
    });
  const titleTex = (zh: string, en: string) =>
    textTex(1024, 260, (g, w, h) => {
      g.textAlign = 'center';
      g.fillStyle = C.text;
      g.font = '700 132px "Noto Serif TC", serif';
      g.fillText(zh, w / 2, 140);
      g.fillStyle = C.sub;
      g.font = 'italic 400 56px "Source Serif 4", serif';
      g.fillText(en, w / 2, 222);
    });
  const softTex = (rgb: string, a0: number) =>
    textTex(256, 256, (g, w, h) => {
      const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      r.addColorStop(0, `rgba(${rgb},${a0})`);
      r.addColorStop(0.55, `rgba(${rgb},${a0 * 0.45})`);
      r.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = r;
      g.fillRect(0, 0, w, h);
    });
  // (the setting sun's light, as a multiple of the beams' own colour)
  const DUSK_COL: readonly number[] = [1.15, 0.72, 0.48];
  // (the dusk patch on the wall: a gaussian falloff, no edge anywhere — the low sun's light is diffuse, not a spot)
  const DUSK = textTex(256, 256, (g, w, h) => {
      const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      for (let i = 0; i <= 12; i++) {
        const x = i / 12;
        r.addColorStop(x, `rgba(255,150,90,${(0.8 * Math.exp(-4.2 * x * x) * (1 - x)).toFixed(4)})`);
      }
      g.fillStyle = r;
      g.fillRect(0, 0, w, h);
    }),
    BLOB = softTex('110,92,70', 1);
  return {
    textTex,
    labelTex,
    lyricTex,
    titleTex,
    DUSK_COL,
    DUSK,
    BLOB,
  };
}
export type CanvasKit = ReturnType<typeof canvasKit>;
