// The Android release (docs/MAINTENANCE.md, Android signing and release): the interface and the host bundle, the audio
// program for the phones, the rhythm models, then the signed APK, copied to release/Cadenza-<version>.apk. The
// Windows installer is built and published by the release workflow on GitHub; the APK is built here, where the
// nodejs-mobile build and the release key are, and added to that same release with --upload (once the workflow has
// made it: gh release view v<version>).
//   node scripts/android-release.mjs [--upload]
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const version = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const upload = process.argv.includes('--upload');
const win = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: win, cwd: ROOT, ...opts });
  if (r.status !== 0) {
    console.error(`failed: ${cmd} ${args.join(' ')}`);
    process.exit(r.status || 1);
  }
}

run('npm', ['run', 'build:android']);
run('node', ['scripts/native-android.mjs', 'aarch64']);
run('node', ['scripts/models.mjs']);
// (the phones' ABI only: the emulator's x86_64 is for debug builds)
// (named by its full path: cmd may not look in the working folder for a program — NoDefaultCurrentDirectoryInExePath)
const android = path.join(ROOT, 'android');
run(`"${path.join(android, win ? 'gradlew.bat' : 'gradlew')}"`, [':app:assembleRelease', '-q'], { cwd: android });

const built = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(built)) {
  console.error(`no APK at ${built}`);
  process.exit(1);
}
mkdirSync(path.join(ROOT, 'release'), { recursive: true });
const out = path.join(ROOT, 'release', `Cadenza-${version}.apk`);
copyFileSync(built, out);
console.log(`APK: ${out} (${(statSync(out).size / 1048576).toFixed(0)} MB)`);

if (upload) {
  const tag = `v${version}`;
  if (spawnSync('gh', ['release', 'view', tag], { stdio: 'ignore', shell: win }).status !== 0) {
    console.error(`no release ${tag} yet: the release workflow makes it when main is pushed; upload once it is there`);
    process.exit(1);
  }
  run('gh', ['release', 'upload', tag, out, '--clobber']);
}
