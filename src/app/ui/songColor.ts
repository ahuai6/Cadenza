// The playing song's colours, as the interface takes them from its cover's ambient palette (render/palette.ts): a hue
// and a saturation, the lightness left to the theme, so a colour reads the same on either paper.

/** A cover colour (0..255 RGB) as its hue (degrees) and saturation (0..1). */
export function hueSat([r8, g8, b8]: readonly number[]): { h: number; s: number } {
  const r = r8 / 255,
    g = g8 / 255,
    b = b8 / 255,
    max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    d = max - min;
  let h = 0;
  if (d > 1e-4) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l = (max + min) / 2;
  return { h: Math.round(h * 60), s: d < 1e-4 ? 0 : d / (1 - Math.abs(2 * l - 1)) };
}

/** A cover colour as CSS: its saturation scaled by `k` and held between `lo` and `hi` (a grey cover stays grey), its
 *  lightness the CSS value given (a theme's custom property). */
export function songHsl(c: readonly number[], lo: number, hi: number, lightness: string, k = 1): string {
  const { h, s } = hueSat(c),
    sat = s < 0.08 ? s : Math.max(lo, Math.min(hi, s * k));
  return `hsl(${h} ${Math.round(sat * 100)}% ${lightness})`;
}
