// @chenglou/pretext as Folia's styles get it: the same, but for the font a text is prepared in, whose size is snapped
// to the grid of ../textSize.ts — the grid their text is drawn at (../pixi.ts), so what is measured is what is drawn.
import * as pretext from '@chenglou/pretext';
import { snapFontSpec } from '../textSize';

export * from '@chenglou/pretext';

export const prepare: typeof pretext.prepare = (text, font, options) =>
  pretext.prepare(text, snapFontSpec(font), options);
export const prepareWithSegments: typeof pretext.prepareWithSegments = (text, font, options) =>
  pretext.prepareWithSegments(text, snapFontSpec(font), options);
