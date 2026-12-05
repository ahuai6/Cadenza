// Writes electron/preload.cjs from the one contract of what the page may ask the desktop for
// (electron/ipc.contract.cjs). Run after adding or changing a desktop capability; a unit test fails while the file is
// out of date.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { globals, preloadSource } = createRequire(import.meta.url)('../electron/ipc.contract.cjs');
writeFileSync(new URL('../electron/preload.cjs', import.meta.url), preloadSource());
const n = Object.values(globals).reduce((s, g) => s + Object.keys(g.api).length, 0);
console.log(`ipc: ${Object.keys(globals).length} globals, ${n} methods → electron/preload.cjs`);
