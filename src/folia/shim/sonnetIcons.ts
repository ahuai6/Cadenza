// Sonnet's theme icons. Upstream renders any Lucide icon a theme names through React; Cadenza's
// themes name none, so Sonnet always falls back to the Lucide flower, which is kept here as SVG
// (Lucide, ISC licence) with a few others a theme may ask for. The particle and timing helpers are
// upstream's, unchanged.
const SONNET_FALLBACK_ICON = 'Flower';

/** Lucide icon bodies (24×24 viewBox), ISC licence: https://lucide.dev */
export const LUCIDE_BODIES: Record<string, string> = {
  Flower:
    '<circle cx="12" cy="12" r="3"/><path d="M12 16.5A4.5 4.5 0 1 1 7.5 12 4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 1 1 4.5 4.5 4.5 4.5 0 1 1-4.5 4.5"/><path d="M12 7.5V9"/><path d="M7.5 12H9"/><path d="M16.5 12H15"/><path d="M12 16.5V15"/><path d="m8 8 1.88 1.88"/><path d="M14.12 9.88 16 8"/><path d="m8 16 1.88-1.88"/><path d="M14.12 14.12 16 16"/>',
  Music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  Star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  Heart:
    '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  Moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  Sparkles:
    '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
  Leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
  // (雾笺's doodles and the emoji it draws as icons: nebbiaChars.ts, lucide-react 1.48.0)
  // (町景's signs: machi's fallback icons, lucide-react 1.48.0)
  Store:
    '<path d="M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"/><path d="M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"/><path d="M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"/>',
  Sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  Music2: '<circle cx="8" cy="18" r="4"/><path d="M12 18V2l7 4"/>',
  Flower2:
    '<path d="M12 5a3 3 0 1 1 3 3m-3-3a3 3 0 1 0-3 3m3-3v1M9 8a3 3 0 1 0 3 3M9 8h1m5 0a3 3 0 1 1-3 3m3-3h-1m-2 3v-1"/><circle cx="12" cy="8" r="2"/><path d="M12 10v12"/><path d="M12 22c4.2 0 7-1.667 7-5-4.2 0-7 1.667-7 5Z"/><path d="M12 22c-4.2 0-7-1.667-7-5 4.2 0 7 1.667 7 5Z"/>',
  Cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  CloudRain:
    '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M16 14v6"/><path d="M8 14v6"/><path d="M12 16v6"/>',
  Umbrella:
    '<path d="M12 13v7a2 2 0 0 0 4 0"/><path d="M12 2v2"/><path d="M20.992 13a1 1 0 0 0 .97-1.274 10.284 10.284 0 0 0-19.923 0A1 1 0 0 0 3 13z"/>',
  Cat: '<path d="M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 16.97 21 12 21s-9-3-9-7.56c0-1.25.5-2.4 1-3.44 0 0-1.89-6.42-.5-7 1.39-.58 4.72.23 6.5 2.23A9.04 9.04 0 0 1 12 5Z"/><path d="M8 14v.5"/><path d="M16 14v.5"/><path d="M11.25 16.25h1.5L12 17l-.75-.75Z"/>',
  Smile:
    '<path d="M15 10V9"/><path d="M16.472 15a6 6 0 01-8.943 0"/><path d="M9 10V9"/><circle cx="12" cy="12" r="10"/>',
  Snowflake:
    '<path d="m10 20-1.25-2.5L6 18"/><path d="M10 4 8.75 6.5 6 6"/><path d="m14 20 1.25-2.5L18 18"/><path d="m14 4 1.25 2.5L18 6"/><path d="m17 21-3-6h-4"/><path d="m17 3-3 6 1.5 3"/><path d="M2 12h6.5L10 9"/><path d="m20 10-1.5 2 1.5 2"/><path d="M22 12h-6.5L14 15"/><path d="m4 10 1.5 2L4 14"/><path d="m7 21 3-6-1.5-3"/><path d="m7 3 3 6h4"/>',
  Feather:
    '<path d="M14.086 18.412A2 2 0 0112.67 19H5v-7.672a2 2 0 01.586-1.414L11.75 3.75a6 6 0 118.49 8.49z"/><path d="M16 8 2 22"/><path d="M17.488 15H9"/>',
};

export const loadSonnetIconNames = async (names: string[] | undefined): Promise<string[]> => {
  const resolved = (names ?? []).filter((n) => n in LUCIDE_BODIES);
  return resolved.length > 0 ? resolved : [SONNET_FALLBACK_ICON];
};

// Spreads icon particles through the scene while guaranteeing every available theme icon is used.
export const buildSonnetIconParticleIndices = (
  iconCount: number,
  particleCount: number,
  seed: number,
): Array<number | null> => {
  const safeIconCount = Math.max(0, Math.floor(iconCount));
  const safeParticleCount = Math.max(0, Math.floor(particleCount));
  if (safeIconCount === 0) return Array.from({ length: safeParticleCount }, () => null);
  const iconParticleCount = Math.min(safeParticleCount, Math.max(Math.ceil(safeParticleCount / 4), safeIconCount));
  let emittedIconCount = 0;
  return Array.from({ length: safeParticleCount }, (_, index) => {
    const previousBand = Math.floor((index * iconParticleCount) / safeParticleCount);
    const currentBand = Math.floor(((index + 1) * iconParticleCount) / safeParticleCount);
    if (currentBand === previousBand) return null;
    const iconIndex = (((seed + emittedIconCount) % safeIconCount) + safeIconCount) % safeIconCount;
    emittedIconCount += 1;
    return iconIndex;
  });
};

// Distributes icon starts across most of a shot while reserving time for the final reveal.
export const resolveSonnetIconEntryPhase = (index: number, iconCount: number) => {
  const safeCount = Math.max(0, Math.floor(iconCount));
  if (safeCount <= 1) return 0.12;
  const safeIndex = Math.min(safeCount - 1, Math.max(0, Math.floor(index)));
  return 0.04 + (safeIndex / (safeCount - 1)) * 0.82;
};

export const resolveSonnetIconEntryDuration = (sceneDuration: number, preferredDuration: number) => {
  const safeSceneDuration = Math.max(0.01, sceneDuration);
  return Math.min(Math.max(0.01, preferredDuration), Math.max(0.08, safeSceneDuration * 0.18), safeSceneDuration);
};

export const resolveSonnetIconEntryDelay = (entryPhase: number, sceneDuration: number, entryDuration: number) =>
  Math.min(1, Math.max(0, entryPhase)) * Math.max(0, sceneDuration - entryDuration);

export const buildSonnetIconTextureKey = (
  name: string,
  color: string,
  strokeWidth: number,
  size: number,
  resolution: number,
) => `${name}|${color}|${strokeWidth}|${size}|${resolution}`;

/** The icon as an SVG data URL, drawn like lucide-react with `absoluteStrokeWidth`. */
export const buildSonnetIconDataUrl = (name: string, color: string, strokeWidth: number, size: number) => {
  const body = LUCIDE_BODIES[name];
  if (!body) return null;
  const sw = (strokeWidth * 24) / Math.max(1, size);
  const markup =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    `stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
};
