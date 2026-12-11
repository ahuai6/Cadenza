// The CSS lengths Folia's DOM styles hand their elements as strings ('0.8rem', 'calc(1.2em + 3px)',
// 'max(0.6rem, calc(… - 2 * 0.2rem))'), worked out to px the way the browser does for the canvas redraws.

/** CSS px per rem (the page's root size). */
export const REM_PX = 16;

/** `value` in px, its em `emPx` px; a plain number is px. Unknown input is 0. */
export function cssLength(value: string | number | undefined, emPx: number): number {
  if (typeof value === 'number') return value;
  if (!value) return 0;
  const parser = new Parser(value, emPx);
  const out = parser.sum();
  return Number.isFinite(out) ? out : 0;
}

class Parser {
  private i = 0;

  constructor(
    private readonly s: string,
    private readonly em: number,
  ) {}

  private space() {
    while (this.s[this.i] === ' ') this.i++;
  }

  sum(): number {
    let v = this.product();
    for (;;) {
      this.space();
      const c = this.s[this.i];
      if (c !== '+' && c !== '-') return v;
      this.i++;
      const r = this.product();
      v = c === '+' ? v + r : v - r;
    }
  }

  private product(): number {
    let v = this.term();
    for (;;) {
      this.space();
      const c = this.s[this.i];
      if (c !== '*' && c !== '/') return v;
      this.i++;
      const r = this.term();
      v = c === '*' ? v * r : v / r;
    }
  }

  private term(): number {
    this.space();
    const rest = this.s.slice(this.i);
    const fn = /^(calc|max|min)\(/.exec(rest);
    if (fn) {
      this.i += fn[0].length;
      const args = [this.sum()];
      this.space();
      while (this.s[this.i] === ',') {
        this.i++;
        args.push(this.sum());
        this.space();
      }
      this.i++;
      return fn[1] === 'max' ? Math.max(...args) : fn[1] === 'min' ? Math.min(...args) : args[0]!;
    }
    if (rest[0] === '(') {
      this.i++;
      const v = this.sum();
      this.space();
      this.i++;
      return v;
    }
    const num = /^(-?[\d.]+)(px|rem|em|)/.exec(rest);
    if (!num) {
      this.i = this.s.length;
      return NaN;
    }
    this.i += num[0].length;
    const n = Number(num[1]);
    return num[2] === 'rem' ? n * REM_PX : num[2] === 'em' ? n * this.em : n;
  }
}
