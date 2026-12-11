// One entry to the test suites (docs/TESTING.md): what each covers, what it needs, and which sources call for it are
// declared once here. Builds are made once for all the suites chosen; the headless-browser suites run alongside the
// desktop (Electron) ones, which run one at a time (their windows share the screen), those timed against the
// machine's pace last, on their own. A desktop suite that fails is run once more and, if it passes then, reported as
// passing on the second run — a flaky check, not a hidden one.
//
//   node scripts/check.mjs                 quick: format, types, unit tests (each change)
//   node scripts/check.mjs --changed [ref] quick + the suites the changed files call for (against ref, default HEAD:
//                                          the uncommitted changes; e.g. origin/refactor/4.0.0 for a branch's)
//   node scripts/check.mjs --full          quick + every suite that runs unattended (before an alpha)
//   node scripts/check.mjs render desktop  the named suites (no quick steps)
//   node scripts/check.mjs --list          the suites, what they need and when they run
//
// Environment: Playwright resolvable by Node (CADENZA_NODE_TOOLS: a folder whose node_modules has it), FFmpeg on PATH,
// MSYS2's Python with NumPy and Pillow for the desktop fixtures (CADENZA_MSYS, default C:\msys64\ucrt64\bin, put first
// on PATH for the suites), Rust for the native program (~/.cargo/bin is added to PATH).
import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, createWriteStream, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, delimiter } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const LOGS = join(ROOT, 'tests', '.cache', 'check');

/* Each suite: the command; what it needs built first (app: dist-app, harness: dist-harness, native: the audio
   program, models: the neural models); where it runs (logic: Node only; browser: headless Chromium, alongside the
   desktop lane; desktop: Electron windows, one at a time); the sources that call for it (path prefixes); and whether
   it is part of --full (manual ones need hardware, a corpus, an upstream checkout or a packaged build). */
const SUITES = [
  // ---- Node only
  {
    id: 'profile',
    cmd: 'node --test tests/profile.cjs',
    lane: 'logic',
    on: ['electron/profile', 'electron/start.cjs', 'electron/main.cjs'],
    what: 'profile versions, data generations, cleanup and recovery, junctions, file locks',
  },
  {
    id: 'file-response',
    cmd: 'node --test tests/file-response.cjs',
    lane: 'logic',
    on: ['electron/file-response'],
    what: 'media responses: GET/HEAD, ranges, 416, file changes, cancellation',
  },
  {
    id: 'lyric-services',
    cmd: 'node --test tests/lyric-services.cjs',
    lane: 'logic',
    on: [
      'electron/lyric-service',
      'electron/ai-lyrics',
      'electron/chatgpt-auth',
      'electron/credential-vault',
      'src/lyrics/',
    ],
    what: 'lyric services, AI streaming, OAuth callback, secure storage transactions',
  },
  {
    id: 'online-sources',
    cmd: 'node --test tests/online-sources.cjs',
    lane: 'logic',
    on: ['electron/online', 'electron/source-', 'electron/netease-', 'electron/credential-vault'],
    what: 'online sources against a stand-in NetEase: encodings, QR sign-in, paging, tiers, previews, downloads, expiry',
  },
  {
    id: 'online-qq-kugou',
    cmd: 'node --test tests/online-qq-kugou.cjs',
    lane: 'logic',
    on: ['electron/online', 'electron/source-', 'electron/krc', 'electron/qq-lyrics'],
    what: 'QQ Music and KuGou against stand-ins: QR sign-in, accounts, memberships, dimmed songs, tiers, previews, lyrics',
  },
  {
    id: 'online-bodian',
    cmd: 'node --test tests/online-bodian.cjs',
    lane: 'logic',
    on: ['electron/online', 'electron/source-'],
    what: 'Bodian against a stand-in: signature, QR sign-in, search, playlists, play rights, tiers, region, lyrics, GET with body',
  },
  {
    id: 'playlist-sync',
    cmd: 'node --test tests/playlist-sync.cjs',
    lane: 'logic',
    on: ['electron/playlist-sync', 'electron/versions', 'electron/library', 'electron/online'],
    what: "Playlists from a source: three-way merge, pairing a source's songs with the library's, follow, preview, apply",
  },
  {
    id: 'online-stream',
    cmd: 'node tests/online-stream.cjs',
    lane: 'logic',
    on: ['electron/online-stream', 'electron/online'],
    what: 'a song fetched while it plays: the file and its map, a reader served first, no ranges, renewal, withdrawal',
  },
  {
    id: 'native-source',
    cmd: 'cargo test --release --manifest-path native/cadenza-audio/Cargo.toml --target x86_64-pc-windows-gnu source',
    lane: 'logic',
    on: ['native/'],
    what: 'the native reader of a song still arriving: whole and torn maps, a read waiting for its piece',
  },
  {
    id: 'usb-direct',
    cmd: 'cargo test --release --manifest-path native/usb-direct/Cargo.toml --target x86_64-pc-windows-gnu',
    lane: 'logic',
    on: ['native/usb-direct'],
    what: "the phone's own USB audio driver on a simulated DAC: descriptors, bit-perfect samples, feedback, resampled length, volume, release",
  },
  {
    id: 'hifi-clock',
    cmd: 'node --test tests/hifi-clock.cjs',
    lane: 'logic',
    needs: ['native'],
    on: ['native/', 'electron/audio'],
    what: 'native clock units, rate changes, underruns, device reopen, exclusive fallback, single EOF',
  },
  {
    id: 'audio-identity',
    cmd: 'node --test tests/audio-identity.cjs',
    lane: 'logic',
    needs: ['native'],
    on: ['native/', 'electron/audio-identity', 'electron/library'],
    what: 'audio fingerprints across tag edits, MP4 edit times and re-encodes; index migration',
  },
  {
    id: 'hifi',
    cmd: 'node tests/hifi.cjs',
    lane: 'logic',
    needs: ['native'],
    on: ['native/'],
    what: 'Hi-Fi output against a simulated DAC: bit-perfect samples, pause/seek, run generations, release',
  },
  // ---- headless Chromium
  {
    id: 'render',
    cmd: 'node tests/render.cjs',
    lane: 'browser',
    needs: ['harness'],
    env: { BUILD: '0' },
    on: ['src/render/', 'src/director/', 'src/folia/', 'src/engine/', 'src/theme/', 'src/text/', 'src/core/'],
    what: 'every look and backdrop draws, GPU lyrics match the canvas, glyphs, culling, perf ratio, export, world layers',
  },
  {
    id: 'space',
    cmd: 'node tests/space.cjs tests/.cache/check/space-shots',
    lane: 'browser',
    needs: ['app'],
    on: ['src/app/space/', 'src/app/ui/', 'src/app/state', 'src/app/commands/', 'src/app/settings/', 'src/i18n/'],
    what: 'space interface: rooms, lyrics in the air, controls, settings cards, 30 s heap growth (look at the shots)',
  },
  {
    id: 'phone',
    cmd: 'node tests/phone.cjs tests/.cache/check/phone-shots',
    lane: 'browser',
    needs: ['app'],
    // (the phone is the classic interface in another form: what changes the classic pages can change it — 2026-12-07)
    on: ['src/app/', 'src/i18n/', 'src/engine/', 'tests/phone.cjs'],
    what: 'the classic interface on a phone, upright and on its side: places, player block, playing page, turning, settings, space by touch (look at the shots)',
  },
  {
    id: 'neural',
    cmd: 'node tests/neural.cjs',
    lane: 'browser',
    needs: ['harness', 'models'],
    env: { BUILD: '0' },
    on: ['src/rhythm/neural/', 'electron/infer'],
    what: 'the neural rhythm models end to end on WebGPU (SwiftShader) against a known score',
  },
  // ---- Electron, one at a time
  {
    id: 'desktop',
    cmd: 'node tests/desktop.cjs tests/.cache/check/desktop-shots',
    lane: 'desktop',
    needs: ['app'],
    on: ['src/app/', 'src/engine/', 'src/render/', 'electron/', 'src/i18n/'],
    what: 'classic interface end to end: library, playback, queue, now playing, effect lyrics, looks, workshop, settings, export, mini window',
  },
  {
    id: 'online-desktop',
    cmd: 'node tests/online-desktop.cjs tests/.cache/check/online-shots',
    lane: 'desktop',
    needs: ['app'],
    on: [
      'electron/online',
      'electron/source-',
      'src/app/online',
      'src/app/views/Online',
      'src/app/ui/OnlineSignIn',
      'native/cadenza-audio/src/source',
    ],
    what: 'online page against a stand-in NetEase: QR sign-in, search, playing (while it arrives too), playlists, adding to the library, settings',
  },
  {
    id: 'continuity',
    cmd: 'node tests/continuity-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: ['src/engine/', 'src/app/playback/', 'src/render/', 'src/app/ui/NpLyrics', 'src/app/layers'],
    what: 'the picture across a change of song: no empty frames, prebuilt next scene, waiting cover, lyric entrances',
  },
  {
    id: 'playback',
    cmd: 'node tests/playback-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: ['src/app/playback/', 'src/engine/audio', 'electron/audio', 'electron/main.cjs'],
    what: 'playback lifecycle with stalled visuals, both outputs, 100+ quick requests, resources released',
  },
  {
    id: 'media-controls',
    cmd: 'node tests/media-controls-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: [
      'native/cadenza-audio/src/media_controls',
      'electron/media-controls',
      'src/app/actions/system-media',
      'src/app/actions/boot',
      'tests/gsmtc',
    ],
    what: "Windows' media flyout: the song, status and place shown; its play, pause, seek and next move the player",
  },
  {
    id: 'gapless',
    cmd: 'node tests/gapless-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: [
      'src/app/playback/',
      'src/engine/audio',
      'src/engine/stream/',
      'electron/playback-pcm',
      'electron/audio',
      'native/',
    ],
    what: 'gapless album play across formats on both outputs: residual, phase, no underrun',
  },
  {
    id: 'streaming',
    cmd: 'node tests/streaming-desktop.cjs --space --alac',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: [
      'src/app/playback/',
      'src/engine/audio',
      'src/engine/media',
      'src/engine/stream/',
      'electron/playback-pcm',
      'electron/file-response',
      'electron/alac',
      'native/',
    ],
    what: 'standard output streaming: formats, damaged files, stalls, end seeks, process exit, space room audio, ALAC',
  },
  {
    id: 'output-handoff',
    cmd: 'node tests/output-handoff-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: ['src/app/playback/', 'electron/audio'],
    what: 'handing playback between the standard and Hi-Fi outputs both ways',
  },
  {
    id: 'desktop-hifi',
    cmd: 'node tests/desktop-hifi.cjs tests/.cache/check/hifi-shots',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: ['native/', 'electron/audio', 'src/app/playback/'],
    what: 'the app on the simulated DAC: Hi-Fi playback, lyrics, devices, release on switching back',
  },
  {
    id: 'alac',
    cmd: 'node tests/alac-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: ['native/', 'electron/alac', 'electron/tag-lyrics', 'electron/mp4-integrity', 'src/lyrics/'],
    what: 'ALAC decode, seek, analysis, workshop, export with audio, MP4 tag writes',
  },
  {
    id: 'identity',
    cmd: 'node tests/identity-desktop.cjs',
    lane: 'desktop',
    needs: ['app', 'native'],
    on: ['electron/audio-identity', 'electron/library', 'native/'],
    what: 'library identity migration, same content twice, moves, replacements, stale writes, cache recovery',
  },
  {
    id: 'library-data',
    cmd: 'node tests/library-data-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: ['electron/library', 'electron/kept', 'src/app/state', 'src/app/kept'],
    what: 'library journal and snapshot, one-time localStorage migration, crash safety',
  },
  {
    id: 'lyrics',
    cmd: 'node tests/lyrics-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: [
      'src/lyrics/',
      'electron/tag-lyrics',
      'electron/flac-lyrics',
      'electron/lyric-service',
      'electron/krc',
      'electron/auto-lyrics',
      'electron/auto-tags',
      'electron/tag-service',
      'src/app/workshop/',
      'src/app/views/workshop/',
    ],
    what: 'TTML editing, enhanced LRC, saving and deleting lyric fields, draft recovery, lyrics and tags filled in',
  },
  {
    id: 'product',
    cmd: 'node tests/product-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: ['src/app/', 'electron/main.cjs', 'electron/preload'],
    what: 'edit-mode permissions, IPC guards, shortcuts, drafts, song settings, daily presets, window count',
  },
  {
    id: 'profile-desktop',
    cmd: 'node --test tests/profile-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: ['electron/profile', 'electron/start.cjs', 'electron/main.cjs'],
    what: 'version update, same-version restart, single-instance lock, --reset-data, the official first start in real Electron',
  },
  {
    id: 'rhythm-opening',
    cmd: 'node tests/rhythm-opening-desktop.cjs',
    lane: 'desktop',
    // (the opening's reading must reach the scene before it shows: under the browser suites' load it came late)
    quiet: true,
    needs: ['app'],
    on: [
      'src/rhythm/',
      'src/app/playback/',
      'electron/infer',
      'electron/analysis-pcm',
      'electron/htdemucs',
      'electron/onnx',
    ],
    what: 'a new song shows on a reading of its opening, the full reading swapped in under a blur',
  },
  {
    id: 'rhythm-analysis',
    cmd: 'node tests/rhythm-analysis-desktop.cjs',
    lane: 'desktop',
    needs: ['app'],
    on: ['src/rhythm/', 'electron/analysis-pcm', 'electron/infer'],
    what: 'shared analysis per content, long audio beat positions, playback during analysis, persistent cache',
  },
  // ---- manual (hardware, a corpus, an upstream checkout, a packaged build)
  {
    id: 'hifi-wasapi',
    cmd: 'node tests/hifi-wasapi.cjs --real',
    lane: 'manual',
    needs: ['native'],
    what: 'the real default Windows endpoint, shared and exclusive (quiet synthetic tone)',
  },
  {
    id: 'library-stress',
    cmd: 'node tests/library-stress.cjs',
    lane: 'manual',
    needs: ['app'],
    what: '10 000 synthetic songs: scan, the 30 s after, reopen; main-process stalls and memory',
  },
  {
    id: 'profile-packaged',
    cmd: 'node --test tests/profile-packaged.cjs',
    lane: 'manual',
    what: 'the installer payload on a fresh profile: reset, keep, --reset-data (CADENZA_PROFILE_INSTALLER_PAYLOAD)',
  },
  {
    id: 'frame-probe',
    cmd: 'node tests/frame-probe.cjs',
    lane: 'manual',
    needs: ['app'],
    what: "frame time on this machine's GPU: page and GPU process busy share, per layer (options in the file)",
  },
  {
    id: 'folia-compare',
    cmd: 'node tests/folia-compare.cjs',
    lane: 'manual',
    needs: ['harness'],
    what: "Folia's styles against Folia itself frame by frame (<checkout> <out> …)",
  },
  {
    id: 'folia-bg-compare',
    cmd: 'node tests/folia-bg-compare.cjs',
    lane: 'manual',
    needs: ['harness'],
    what: "Folia's backgrounds against Folia itself (<checkout> <out>)",
  },
  {
    id: 'g7-render',
    cmd: 'node tests/g7-render.cjs',
    lane: 'manual',
    needs: ['harness'],
    what: 'G7 renderer probe: context recovery, large canvases, resource pressure (<harness> <out> [--verify])',
  },
  {
    id: 'g8-library-bench',
    cmd: 'node tests/g8-library-bench.cjs',
    lane: 'manual',
    needs: ['app'],
    what: 'analysis throughput over a licensed read-only corpus (<folder> <report> [engine])',
  },
];

const BUILDS = {
  app: 'npm run build:app',
  harness: 'npm run build:harness',
  native: 'npm run build:native',
  models: 'node scripts/models.mjs',
};
const QUICK = [
  { id: 'format', cmd: 'npm run format:check' },
  { id: 'types', cmd: 'npm run typecheck' },
  { id: 'unit', cmd: 'npx vitest run' },
];

/* ---------- the environment the suites run in ---------- */
function suiteEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  const msys = process.env.CADENZA_MSYS || 'C:\\msys64\\ucrt64\\bin';
  const cargo = join(homedir(), '.cargo', 'bin');
  const path = [existsSync(msys) ? msys : null, env.PATH || env.Path, existsSync(cargo) ? cargo : null].filter(Boolean);
  env.PATH = path.join(delimiter);
  delete env.Path;
  if (process.env.CADENZA_NODE_TOOLS)
    env.NODE_PATH = [join(process.env.CADENZA_NODE_TOOLS, 'node_modules'), env.NODE_PATH]
      .filter(Boolean)
      .join(delimiter);
  return env;
}

function run(id, cmd, extraEnv) {
  mkdirSync(LOGS, { recursive: true });
  const file = join(LOGS, `${id}.log`),
    log = createWriteStream(file);
  const t0 = Date.now();
  return new Promise((resolve) => {
    const p = spawn(cmd, { cwd: ROOT, shell: true, env: suiteEnv(extraEnv), windowsHide: true });
    p.stdout.pipe(log, { end: false });
    p.stderr.pipe(log, { end: false });
    p.on('close', (code) => {
      log.end();
      resolve({ id, ok: code === 0, sec: (Date.now() - t0) / 1000, file });
    });
  });
}

/** The lines worth reading in a failed suite's log: its FAIL lines, else its last lines. */
function failLines(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const fails = lines.filter((l) => /^\s*(FAIL|not ok|✗|×)|Error:|AssertionError/.test(l));
  return (fails.length ? fails : lines.filter(Boolean).slice(-6)).slice(0, 8);
}

/** The suites the changed files call for: those whose sources include a changed path, and those of a changed test. */
function changedSuites(ref) {
  const out = execSync(`git diff --name-only ${ref} --`, { cwd: ROOT, encoding: 'utf8' });
  const untracked = execSync('git ls-files --others --exclude-standard', { cwd: ROOT, encoding: 'utf8' });
  const files = [...out.split('\n'), ...untracked.split('\n')].map((f) => f.trim()).filter(Boolean);
  const pick = new Set();
  for (const s of SUITES) {
    if (s.lane === 'manual') continue;
    const script = s.cmd.match(/tests\/[\w.-]+\.cjs/)?.[0];
    if (files.some((f) => (s.on || []).some((p) => f.startsWith(p)) || f === script)) pick.add(s.id);
  }
  return { files, ids: SUITES.filter((s) => pick.has(s.id)).map((s) => s.id) };
}

function list() {
  for (const lane of ['logic', 'browser', 'desktop', 'manual']) {
    console.log(`\n${lane}`);
    for (const s of SUITES.filter((x) => x.lane === lane))
      console.log(`  ${s.id.padEnd(17)} ${(s.needs || []).join(',').padEnd(14)} ${s.what}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) return list();
  const named = args.filter((a) => !a.startsWith('--') && SUITES.some((s) => s.id === a));
  let ids = named,
    quick = !named.length;
  if (args.includes('--full')) ids = SUITES.filter((s) => s.lane !== 'manual').map((s) => s.id);
  const ci = args.indexOf('--changed');
  if (ci >= 0) {
    const ref = args[ci + 1] && !args[ci + 1].startsWith('--') ? args[ci + 1] : 'HEAD';
    const c = changedSuites(ref);
    ids = c.ids;
    console.log(
      `${c.files.length} changed files against ${ref}: ${ids.length ? ids.join(', ') : 'no suites beyond the quick steps'}`,
    );
  }
  const ref = ci >= 0 ? args[ci + 1] : null;
  const unknown = args.filter((a) => !a.startsWith('--') && a !== ref && !SUITES.some((s) => s.id === a));
  if (unknown.length) {
    console.error(`unknown suite: ${unknown.join(', ')} (node scripts/check.mjs --list)`);
    process.exit(2);
  }
  const chosen = SUITES.filter((s) => ids.includes(s.id));
  const results = [];
  const t0 = Date.now();
  const report = (r, note = '') => {
    results.push({ ...r, note });
    console.log(
      `${r.ok ? 'pass' : 'FAIL'}  ${r.id.padEnd(17)} ${r.sec.toFixed(0).padStart(5)} s${note ? '  ' + note : ''}`,
    );
    if (!r.ok) for (const l of failLines(r.file)) console.log('        ' + l.slice(0, 220));
  };
  if (quick) for (const q of QUICK) report(await run(q.id, q.cmd));

  // builds, once each, before any suite that needs them
  const needs = new Set(chosen.flatMap((s) => s.needs || []));
  for (const b of ['models', 'native', 'harness', 'app'])
    if (needs.has(b)) {
      const r = await run('build-' + b, BUILDS[b]);
      report(r);
      if (!r.ok) {
        console.log(`build ${b} failed: suites needing it are left out`);
        for (const s of chosen.filter((x) => (x.needs || []).includes(b))) ids = ids.filter((i) => i !== s.id);
      }
    }
  const ready = chosen.filter((s) => ids.includes(s.id));

  // the lanes: Node-only and headless-browser suites alongside the desktop ones, which go one at a time
  const lane = async (suites, retry) => {
    for (const s of suites) {
      let r = await run(s.id, s.cmd, s.env);
      if (!r.ok && retry) {
        const again = await run(s.id + '-again', s.cmd, s.env);
        if (again.ok) {
          report(
            { ...again, id: s.id, sec: r.sec + again.sec },
            'passed on a second run: a flaky check, see ' + r.file,
          );
          continue;
        }
      }
      report(r);
    }
  };
  // (the headless-browser suites one after another on a lane of their own: they are CPU-bound, and run side by side
  // (alpha.16, tried) they slowed each other by half and made timed checks fail in them and in the desktop lane; the
  // desktop suites marked quiet — checks timed against the machine's pace — run once everything else is done)
  await Promise.all([
    lane(
      ready.filter((s) => s.lane === 'logic'),
      false,
    ),
    lane(
      ready.filter((s) => s.lane === 'browser'),
      false,
    ),
    lane(
      ready.filter((s) => s.lane === 'desktop' && !s.quiet),
      true,
    ),
  ]);
  await lane(
    ready.filter((s) => s.lane === 'desktop' && s.quiet),
    true,
  );
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length} passed, ${failed.length} failed, ${((Date.now() - t0) / 60000).toFixed(1)} min  (logs: ${LOGS})`,
  );
  process.exit(failed.length ? 1 : 0);
}
main();
