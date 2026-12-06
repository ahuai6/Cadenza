// The desktop's capabilities are declared once (electron/ipc.contract.cjs). The preload script is written from it, and
// this test holds the other two ends to it: the main process's handlers and the types the page uses (src/app/bridge.ts).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

interface Method {
  kind: 'invoke' | 'send' | 'on' | 'value';
  channel?: string;
  scope?: 'desktop';
}
const ROOT = resolve(__dirname, '../..');
// (the checkout may have Windows line ends)
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const { globals, preloadSource, pageBridgeSource } = createRequire(import.meta.url)(
  join(ROOT, 'electron/ipc.contract.cjs'),
) as {
  globals: Record<string, { type: string; scope?: 'desktop'; api: Record<string, Method> }>;
  preloadSource(): string;
  pageBridgeSource(host: string): string;
};
const methods = Object.values(globals).flatMap((g) => Object.values(g.api));
const channels = (kind: Method['kind']) => new Set(methods.filter((m) => m.kind === kind).map((m) => m.channel!));

// the main process's sources (the preload and the contract themselves left out)
const MAIN = readdirSync(join(ROOT, 'electron'))
  .filter((f) => f.endsWith('.cjs') && f !== 'preload.cjs' && f !== 'ipc.contract.cjs')
  .map((f) => read(join(ROOT, 'electron', f)))
  .join('\n');

// the Android host's: its own sources (android/host) and the shared ones it runs (electron/host-core.cjs starts the
// library and what the listener keeps)
const ANDROID = [
  ...readdirSync(join(ROOT, 'android/host'))
    .filter((f) => f.endsWith('.cjs'))
    .map((f) => join('android/host', f)),
  'electron/host-core.cjs',
  'electron/library.cjs',
  'electron/kept.cjs',
]
  .map((f) => read(join(ROOT, f)))
  .join('\n');

/** Every channel the main process answers: literal ones, and those registered in a loop over an object of operations
 *  (`ipcMain.handle('online:' + name, ...)` for each key of `onlineOperations`). */
function handled(kind: 'handle' | 'on', source = MAIN) {
  const out = new Set<string>();
  for (const m of source.matchAll(new RegExp(`ipcMain\\.${kind}\\('([^']+)'\\s*,`, 'g'))) out.add(m[1]);
  for (const m of source.matchAll(
    new RegExp(
      `for \\(const \\[name[^\\]]*\\] of Object\\.entries\\((\\w+)\\)\\) \\{\\s*ipcMain\\.${kind}\\('([^']+)' \\+ name`,
      'g',
    ),
  )) {
    // (the object may sit inside a function, as in electron/host-core.cjs: its members are one level in from it)
    const block = source.match(new RegExp(`\\n( *)const ${m[1]} = \\{\\n([\\s\\S]*?)\\n\\1\\};`));
    expect(block, `the operations object ${m[1]}`).toBeTruthy();
    for (const k of block![2].matchAll(new RegExp(`^${block![1]} {2}(\\w+):`, 'gm'))) out.add(m[2] + k[1]);
  }
  return out;
}

/** The members of an interface in bridge.ts (as Prettier lays it out: one member per line, two spaces in), each with
 *  whether it is optional. */
function members(type: string) {
  const src = read(join(ROOT, 'src/app/bridge.ts')),
    body = src.match(new RegExp(`interface ${type} \\{\\n([\\s\\S]*?)\\n\\}`));
  expect(body, `interface ${type} in bridge.ts`).toBeTruthy();
  const out = new Map<string, boolean>();
  for (const line of body![1].split('\n')) {
    const m = line.match(/^ {2}(?:\/\*\*.*?\*\/\s*)?(\w+)(\??)[(:<]/);
    if (m) out.set(m[1], m[2] === '?');
  }
  return out;
}

describe('the desktop contract (electron/ipc.contract.cjs)', () => {
  it('electron/preload.cjs is written from it (npm run gen:ipc)', () => {
    expect(read(join(ROOT, 'electron/preload.cjs'))).toBe(preloadSource());
  });

  it("the Android host's page bridge is written from it too, without the desktop's own methods", () => {
    const bridge = read(join(ROOT, 'android/app/src/main/assets/host/bridge.js'));
    expect(bridge).toBe(pageBridgeSource('android'));
    for (const g of Object.values(globals))
      for (const [key, m] of Object.entries(g.api)) {
        const given = new RegExp(`^ {4}${key}: `, 'm');
        if (m.scope === 'desktop') expect(bridge).not.toMatch(given);
      }
  });

  it('every request has its handler in the main process, and every handler is in the contract', () => {
    const asked = channels('invoke'),
      answered = handled('handle');
    expect([...asked].filter((c) => !answered.has(c))).toEqual([]);
    expect([...answered].filter((c) => !asked.has(c))).toEqual([]);
  });

  it('every message has its listener, and every listener is in the contract', () => {
    const sent = channels('send'),
      heard = handled('on');
    expect([...sent].filter((c) => !heard.has(c))).toEqual([]);
    expect([...heard].filter((c) => !sent.has(c))).toEqual([]);
  });

  it('every subscription is something the main process sends', () => {
    expect([...channels('on')].filter((c) => !MAIN.includes(`'${c}'`))).toEqual([]);
  });

  it("the Android host answers every request and message but the desktop's own, and nothing outside the contract", () => {
    const every = (kind: Method['kind']) =>
      new Set(
        Object.values(globals)
          .filter((g) => g.scope !== 'desktop')
          .flatMap((g) => Object.values(g.api))
          .filter((m) => m.kind === kind && m.scope !== 'desktop')
          .map((m) => m.channel!),
      );
    for (const [kind, ipc] of [
      ['invoke', 'handle'],
      ['send', 'on'],
    ] as const) {
      const asked = every(kind),
        answered = handled(ipc, ANDROID);
      expect(
        [...asked].filter((c) => !answered.has(c)),
        kind,
      ).toEqual([]);
      expect(
        [...answered].filter((c) => !asked.has(c)),
        kind,
      ).toEqual([]);
    }
  });

  it("each global's methods are the ones its type in bridge.ts declares", () => {
    for (const [name, g] of Object.entries(globals)) {
      const declared = members(g.type),
        given = new Set(Object.keys(g.api));
      expect(
        [...given].filter((k) => !declared.has(k)),
        `${name}: in the contract, not in ${g.type}`,
      ).toEqual([]);
      expect(
        [...declared.keys()].filter((k) => !given.has(k)),
        `${name}: in ${g.type}, not in the contract`,
      ).toEqual([]);
    }
  });

  // (the line a port draws: another platform's host gives everything that is not the desktop's own, and the page must
  // work without the desktop's — bridge.ts declares those optional, so the type checker makes every use a guarded one)
  it("the desktop's own methods are optional in bridge.ts, and every other one is required of every host", () => {
    for (const [name, g] of Object.entries(globals)) {
      if (g.scope === 'desktop') continue;
      const declared = members(g.type);
      for (const [key, m] of Object.entries(g.api)) {
        if (m.kind === 'value') continue;
        const own = m.scope === 'desktop';
        expect(declared.get(key), `${name}.${key}: ${own ? "the desktop's own, so optional" : 'required'}`).toBe(own);
      }
    }
  });

  it('every global is read as possibly absent (a host may not give it)', () => {
    const src = read(join(ROOT, 'src/app/bridge.ts'));
    for (const [name, g] of Object.entries(globals))
      expect(src, `${name}: exported as ${g.type} | null`).toContain(`: ${g.type} | null = W.${name} ?? null;`);
  });
});
