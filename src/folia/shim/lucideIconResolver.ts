// Folia's Lucide icon resolver, for Hanabi's collage stickers. Upstream loads any Lucide icon a theme names through
// lucide-react; Cadenza's themes name none, so the stickers fall back to the flower, as upstream's do then. The few
// icons Cadenza keeps (sonnetIcons.ts, Lucide, ISC licence) are given as icon nodes parsed from their SVG bodies.
import { LUCIDE_BODIES } from './sonnetIcons';
import type { IconNode } from './lucide';

const nodes = new Map<string, IconNode>();
const TAG = /<(\w+)([^>]*?)\/?>/g;
const ATTR = /([\w-]+)="([^"]*)"/g;

/** An icon kept here, as Lucide's icon node; null when it is not one of them. */
export const resolveLucideIconNode = (name: string | null | undefined): IconNode | null => {
  if (!name || !(name in LUCIDE_BODIES)) return null;
  let node = nodes.get(name);
  if (!node) {
    node = [...LUCIDE_BODIES[name].matchAll(TAG)].map(
      ([, tag, attrs]) => [tag, Object.fromEntries([...attrs.matchAll(ATTR)].map(([, k, v]) => [k, v]))] as const,
    ) as IconNode;
    nodes.set(name, node);
  }
  return node;
};

/** The names a theme asks for that are kept here (Cadenza's themes ask for none). */
export const resolveLucideIconNames = (names: readonly string[] | undefined): string[] => [
  ...new Set((names ?? []).filter((n) => typeof n === 'string' && n in LUCIDE_BODIES)),
];
