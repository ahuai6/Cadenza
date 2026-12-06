// Bundles the Android host's Node side (android/host/main.cjs with the shared electron/*.cjs it uses) into one file for
// nodejs-mobile, which runs Node 18: `node android/host/build.mjs` writes android/host/dist/main.cjs (and boot.cjs, the
// starter, beside it), and the app's
// Gradle build packs it. `electron` resolves to the host's stand-in (electron.cjs); the desktop's native ONNX runtime is
// left out (the app runs the networks itself).
import { rolldown } from 'rolldown';
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spellOutLiterals } from './unicode-regexp.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const bundle = await rolldown({
  input: here('main.cjs'),
  platform: 'node',
  resolve: { alias: { electron: here('electron.cjs') } },
  external: ['onnxruntime-node'],
  transform: { target: 'node18' },
  logLevel: 'warn',
  plugins: [
    {
      // (the Android Node has no ICU: Unicode property escapes spelled out as ranges, unicode-regexp.mjs)
      name: 'spell-out-unicode-properties',
      renderChunk(code) {
        const { code: out, count } = spellOutLiterals(code);
        if (count) console.log(`android host: ${count} Unicode property expressions spelled out`);
        return out;
      },
    },
  ],
});
const { output } = await bundle.write({
  file: here('dist/main.cjs'),
  format: 'cjs',
  codeSplitting: false,
  sourcemap: false,
});
await bundle.close();
// (the starter stays a file of its own: it must load even when the bundle does not)
copyFileSync(here('boot.cjs'), here('dist/boot.cjs'));
console.log(`android host: ${(output[0].code.length / 1024).toFixed(0)} KB → android/host/dist/main.cjs`);
