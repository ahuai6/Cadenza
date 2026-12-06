// Writes electron/preload.cjs, and the page's side of the Android host (android/app/src/main/assets/host/bridge.js), from
// the one contract of what the page may ask the host for (electron/ipc.contract.cjs). Run after adding or changing a
// capability; a unit test fails while either file is out of date.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { globals, preloadSource, pageBridgeSource } = createRequire(import.meta.url)('../electron/ipc.contract.cjs');
writeFileSync(new URL('../electron/preload.cjs', import.meta.url), preloadSource());
const android = new URL('../android/app/src/main/assets/host/', import.meta.url);
mkdirSync(android, { recursive: true });
writeFileSync(new URL('bridge.js', android), pageBridgeSource('android'));
const n = Object.values(globals).reduce((s, g) => s + Object.keys(g.api).length, 0);
console.log(
  `ipc: ${Object.keys(globals).length} globals, ${n} methods → electron/preload.cjs, android/app/src/main/assets/host/bridge.js`,
);
