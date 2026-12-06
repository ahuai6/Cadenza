// The Pixi module Folia's styles are handed (src/folia/engines): Pixi itself, but for its text, whose sizes are snapped
// to the grid of textSize.ts. Upstream's code builds every text from the module it is given, so this is the one place
// its sizes pass through: nothing of upstream's is edited for it.
import * as pixi from 'pixi.js';
import { snapTextSize } from './textSize';

const snap = <T>(v: T): T => (typeof v === 'number' ? (snapTextSize(v) as T) : v);

/** A text style whose size is on the grid however it is set (the constructor sets every field through its setter). */
class SnappedTextStyle extends pixi.TextStyle {
  override get fontSize(): number {
    return super.fontSize;
  }
  override set fontSize(value: number | string) {
    super.fontSize = snap(value);
  }
}
type TextOptions = ConstructorParameters<typeof pixi.Text>[0];
type StyleInput = pixi.TextStyle | Partial<pixi.TextStyleOptions> | undefined;
// (a plain object as a style would be made a TextStyle of Pixi's own, past the snapping: it is made one of these first)
const snappedStyle = (style: StyleInput) =>
  style instanceof pixi.TextStyle ? style : new SnappedTextStyle(style as pixi.TextStyleOptions);

/** Pixi's text, its style always a snapped one. */
class SnappedText extends pixi.Text {
  constructor(options?: TextOptions) {
    const o = (options ?? {}) as pixi.TextOptions;
    super({ ...o, style: snappedStyle(o.style as StyleInput) });
  }
  override get style(): pixi.TextStyle {
    return super.style;
  }
  override set style(style: StyleInput) {
    super.style = snappedStyle(style);
  }
}

/** Pixi as Folia's styles get it. */
export const foliaPixi: typeof pixi = {
  ...pixi,
  Text: SnappedText as unknown as typeof pixi.Text,
  TextStyle: SnappedTextStyle as unknown as typeof pixi.TextStyle,
};
