// The Cadenza mark, as SVG (4.0.0): a lower-case italic serif "c" in black on a white tile — the letter's full bowl
// leaning right, the upper terminal cut as a flag, the lower stroke lifting into a tail. Black and white only. The glyph
// is drawn here as one outline (no font): the same curves at every size, the small sizes drawn for themselves — the
// letter larger in its tile and its thin parts thickened, so a 16 px icon still reads as the letter.
const N = 5; // superellipse exponent: the tile's corners are continuous curves
function squircle(S, inset = 0) {
  const r = S / 2 - inset,
    c = S / 2,
    pts = [];
  for (let i = 0; i < 128; i++) {
    const a = (i / 128) * Math.PI * 2,
      ca = Math.cos(a),
      sa = Math.sin(a);
    pts.push([c + r * Math.sign(ca) * Math.abs(ca) ** (2 / N), c + r * Math.sign(sa) * Math.abs(sa) ** (2 / N)]);
  }
  return 'M' + pts.map((p) => p.map((v) => v.toFixed(2)).join(' ')).join('L') + 'Z';
}
/** The letter's outline, in a 1000-unit box (y down), its ink centred on (500, 500): one closed path, clockwise —
 *  the flag, the counter (the inside of the bowl), the tail, then the outside of the bowl back to the flag. */
const GLYPH = [
  'M 868 226', // the flag's upper point
  'L 712 380', // its right edge, down to the left
  'L 622 398', // its foot
  'L 728 232', // its inner edge, up into the counter
  'C 690 204 628 214 578 246', // the counter: across its top
  'C 446 330 352 492 350 612', // down its left side
  'C 348 704 398 738 470 736', // round its foot
  'C 580 734 682 664 764 556', // up to the tail
  'L 790 574', // the tail's tip
  'C 680 742 516 868 350 872', // the outside: under the bowl
  'C 214 876 128 792 128 682', // round its left foot
  'C 128 436 380 162 684 156', // up the left side to the top
  'C 760 154 820 186 868 226 Z', // over the top to the flag
].join(' ');
/** How large the letter stands in its tile, and how much its thin parts are thickened, at a size (px). */
function fit(S) {
  if (S <= 20) return { scale: 0.84, weight: 34 };
  if (S <= 32) return { scale: 0.8, weight: 22 };
  if (S <= 64) return { scale: 0.78, weight: 10 };
  return { scale: 0.76, weight: 0 };
}
/** The letter alone (for the app: drawn in the interface's ink by a mask), or on its tile (the platforms' icons). */
function svg(S, id = 'cz', { tile = true } = {}) {
  // (the letter alone fills its box: it stands beside words, not in a tile, and is drawn small — a little heavier)
  const { scale, weight } = tile ? fit(S) : { scale: 0.98, weight: 18 },
    k = (S / 1000) * scale,
    // (centred on its ink, nudged a hair left: the bowl's weight sits left of the letter's middle)
    t = `translate(${(S / 2 - 500 * k + S * 0.01).toFixed(3)} ${(S / 2 - 514 * k).toFixed(3)}) scale(${k.toFixed(5)})`;
  const ink = tile ? '#0b0b0b' : '#000';
  const letter = `<path transform="${t}" d="${GLYPH}" fill="${ink}"${weight ? ` stroke="${ink}" stroke-width="${weight}" stroke-linejoin="round"` : ''}/>`;
  if (!tile)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">${letter}</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
<defs><clipPath id="${id}tile"><path d="${squircle(S)}"/></clipPath></defs>
<g clip-path="url(#${id}tile)">
  <rect width="${S}" height="${S}" fill="#ffffff"/>
  ${letter}
  ${S >= 48 ? `<path d="${squircle(S, S * 0.004)}" fill="none" stroke="#000" stroke-opacity=".08" stroke-width="${Math.max(1, S * 0.008)}"/>` : ''}
</g>
</svg>`;
}
module.exports = { svg, squircle, GLYPH };
