// The desktop's capabilities are declared once (electron/ipc.contract.cjs). The preload script is written from it, and
// this test holds the other two ends to it: the main process's handlers and the types the page uses (src/app/bridge.ts).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

interface Method {
  kind: 'invoke' | 'send' | 'on' | 'value';
  channel?: string;
}
const ROOT = resolve(__dirname, '../..');
// (the checkout may have Windows line ends)
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const { globals, preloadSource } = createRequire(import.meta.url)(join(ROOT, 'electron/ipc.contract.cjs')) as {
  globals: Record<string, { type: string; api: Record<string, Method> }>;
  preloadSource(): string;
};
const methods = Object.values(globals).flatMap((g) => Object.values(g.api));
const channels = (kind: Method['kind']) => new Set(methods.filter((m) => m.kind === kind).map((m) => m.channel!));

// the main process's sources (the preload and the contract themselves left out)
const MAIN = readdirSync(join(ROOT, 'electron'))
  .filter((f) => f.endsWith('.cjs') && f !== 'preload.cjs' && f !== 'ipc.contract.cjs')
  .map((f) => read(join(ROOT, 'electron', f)))
  .join('\n');

/** Every channel the main process answers: literal ones, and those registered in a loop over an object of operations
 *  (`ipcMain.handle('online:' + name, ...)` for each key of `onlineOperations`). */
function handled(kind: 'handle' | 'on') {
  const out = new Set<string>();
  for (const m of MAIN.matchAll(new RegExp(`ipcMain\\.${kind}\\('([^']+)'\\s*,`, 'g'))) out.add(m[1]);
  for (const m of MAIN.matchAll(
    new RegExp(
      `for \\(const \\[name[^\\]]*\\] of Object\\.entries\\((\\w+)\\)\\) \\{\\s*ipcMain\\.${kind}\\('([^']+)' \\+ name`,
      'g',
    ),
  )) {
    const block = MAIN.match(new RegExp(`const ${m[1]} = \\{\\n([\\s\\S]*?)\\n\\};`));
    expect(block, `the operations object ${m[1]}`).toBeTruthy();
    for (const k of block![1].matchAll(/^ {2}(\w+):/gm)) out.add(m[2] + k[1]);
  }
  return out;
}

/** The member names of an interface in bridge.ts (as Prettier lays it out: one member per line, two spaces in). */
function members(type: string) {
  const src = read(join(ROOT, 'src/app/bridge.ts')),
    body = src.match(new RegExp(`interface ${type} \\{\\n([\\s\\S]*?)\\n\\}`));
  expect(body, `interface ${type} in bridge.ts`).toBeTruthy();
  const out = new Set<string>();
  for (const line of body![1].split('\n')) {
    const m = line.match(/^ {2}(?:\/\*\*.*?\*\/\s*)?(\w+)\??[(:<]/);
    if (m) out.add(m[1]);
  }
  return out;
}

describe('the desktop contract (electron/ipc.contract.cjs)', () => {
  it('electron/preload.cjs is written from it (npm run gen:ipc)', () => {
    expect(read(join(ROOT, 'electron/preload.cjs'))).toBe(preloadSource());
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

  it("each global's methods are the ones its type in bridge.ts declares", () => {
    for (const [name, g] of Object.entries(globals)) {
      const declared = members(g.type),
        given = new Set(Object.keys(g.api));
      expect(
        [...given].filter((k) => !declared.has(k)),
        `${name}: in the contract, not in ${g.type}`,
      ).toEqual([]);
      expect(
        [...declared].filter((k) => !given.has(k)),
        `${name}: in ${g.type}, not in the contract`,
      ).toEqual([]);
    }
  });
});
