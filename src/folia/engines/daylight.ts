// Whether a theme is the daytime one: upstream reads the app's day or night, Cadenza the look's ground colour.
import type { Theme } from '../vendor/types';

/** True when the theme's ground is light. */
export function isDaylight(theme: Pick<Theme, 'backgroundColor'>) {
  const hex = theme.backgroundColor.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]! > 0.5;
}
