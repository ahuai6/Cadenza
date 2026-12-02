// The native audio program the tests run: CADENZA_NATIVE_TEST_BIN, else the newer of the two builds — `npm run
// build:native` (the Windows GNU target the app is packaged with) and a plain `cargo build --release` — as the app picks
// it in development (electron/audio.cjs), so the tests run the program the app would.
const fs = require('node:fs');
const path = require('node:path');

const exe = process.platform === 'win32' ? 'cadenza-audio.exe' : 'cadenza-audio';
const target = path.join(__dirname, '..', 'native', 'cadenza-audio', 'target');
const builtAt = (p) => fs.statSync(p, { throwIfNoEntry: false })?.mtimeMs || 0;

function nativeBin() {
  if (process.env.CADENZA_NATIVE_TEST_BIN) return process.env.CADENZA_NATIVE_TEST_BIN;
  const host = path.join(target, 'release', exe),
    production = path.join(target, 'x86_64-pc-windows-gnu', 'release', exe);
  if (process.platform !== 'win32') return host;
  return builtAt(production) >= builtAt(host) ? production : host;
}
/** The program, built first when there is none (with the app's own build: npm run build:native on Windows). */
function ensureNativeBin() {
  const bin = nativeBin();
  if (!fs.existsSync(bin)) {
    const { execFileSync } = require('node:child_process');
    const args = ['build', '--release', ...(process.platform === 'win32' ? ['--target', 'x86_64-pc-windows-gnu'] : [])];
    execFileSync('cargo', args, { cwd: path.join(target, '..'), stdio: 'inherit' });
  }
  return nativeBin();
}
module.exports = { nativeBin, ensureNativeBin };
