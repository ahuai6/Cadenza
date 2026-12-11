// The audio program (native/cadenza-audio) and the USB audio driver (native/usb-direct) for the Android app: built for the phones (aarch64) and the emulator
// (x86_64), linked with the NDK's clang at the app's floor (API 31). android/app packs each as lib/<abi>/
// libcadenza_audio.so. The Rust targets come first: rustup target add aarch64-linux-android x86_64-linux-android.
//   node scripts/native-android.mjs [aarch64|x86_64 …]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** the NDK the app builds with (android/app/build.gradle.kts: ndkVersion) */
const NDK_VERSION = '28.2.13676358';
/** the app's minSdk */
const API = 31;
const TARGETS = { aarch64: 'aarch64-linux-android', x86_64: 'x86_64-linux-android' };

const sdk =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk');
const ndk = process.env.ANDROID_NDK_HOME || path.join(sdk, 'ndk', NDK_VERSION);
const host =
  process.platform === 'win32' ? 'windows-x86_64' : process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64';
const bin = path.join(ndk, 'toolchains', 'llvm', 'prebuilt', host, 'bin');
if (!existsSync(bin)) {
  console.error(`no NDK toolchain at ${bin} (set ANDROID_NDK_HOME)`);
  process.exit(1);
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TARGETS);
for (const arch of wanted) {
  const target = TARGETS[arch];
  if (!target) {
    console.error(`unknown architecture: ${arch} (${Object.keys(TARGETS).join(', ')})`);
    process.exit(1);
  }
  const clang = path.join(bin, `${target}${API}-clang${process.platform === 'win32' ? '.cmd' : ''}`);
  const env = { ...process.env, [`CARGO_TARGET_${target.toUpperCase().replace(/-/g, '_')}_LINKER`]: clang };
  // the audio program, and the app's own USB audio driver (native/usb-direct, a JNI library)
  for (const crate of ['cadenza-audio', 'usb-direct']) {
    console.log(`${crate} for ${target}`);
    const run = spawnSync(
      'cargo',
      ['build', '--release', '--manifest-path', `native/${crate}/Cargo.toml`, '--target', target],
      { stdio: 'inherit', env, shell: process.platform === 'win32' },
    );
    if (run.status !== 0) process.exit(run.status || 1);
  }
}
