// The listener's devices kept in step (4.1.0, electron/device-sync.cjs): two devices on this machine, each with a library
// of its own (the same recordings under ids of each device's own), joined by a code over loopback HTTP; then what one
// changes, adds or removes reaches the other, a song one of them does not have is passed on and never dropped, and a
// device taken out leaves.
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const req = createRequire(import.meta.url);
const { createDeviceSync } = req('../../electron/device-sync.cjs') as {
  createDeviceSync(o: unknown): Device;
};
interface State {
  on: boolean;
  me: string;
  devices: { id: string; name: string }[];
}
interface Device {
  start(): Promise<void>;
  invite(on: boolean): Promise<{ code: string; addrs: string[] } | null>;
  join(addr: string, code: string): Promise<{ ok: boolean; why?: string }>;
  now(): Promise<State>;
  remove(id: string): Promise<State>;
  state(): State;
  poke(): void;
  close(): Promise<void>;
}

type Ref = { c: string; t: string; a: string; d: number };
/** A device: its songs (content → its own id), its lists, its settings, its kept items, its sign-ins. */
function device(name: string, songs: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'cz-sync-'));
  const ids = new Map(songs.map((c) => [c, name + ':' + c]));
  const lib = {
    favorites: [] as string[],
    added: [] as string[],
    playlists: [] as { gid: string; name: string; created: number; link: null; ids: string[] }[],
  };
  const settings: Record<string, unknown> = { theme: 'system', volBalance: true };
  const kept = new Map<string, unknown>();
  const vault = new Map<string, unknown>();
  let signIns: { source: string; session: unknown; account: { id: string } }[] = [];
  const ref = (id: string): Ref => {
    const c = [...ids].find(([, v]) => v === id)![0];
    return { c, t: c, a: 'A', d: 100 };
  };
  const sync = createDeviceSync({
    dir,
    vault: {
      read: async (s: { domain: string }) => vault.get(s.domain) ?? null,
      save: async (s: { domain: string }, v: unknown) => void vault.set(s.domain, v),
      remove: async (s: { domain: string }) => void vault.delete(s.domain),
    },
    name: () => name,
    addresses: async () => [{ address: '127.0.0.1', prefix: 8 }],
    listening: async () => {},
    portable: {
      theme: { kind: 'choice', options: ['system', 'light', 'dark'] },
      volBalance: { kind: 'toggle' },
    },
    settings: () => settings,
    saveSettings: (p: Record<string, unknown>) => Object.assign(settings, p),
    kept: {
      read: async (k: string) => kept.get(k) ?? null,
      write: async (k: string, v: unknown) => void kept.set(k, v),
    },
    library: {
      refKey: (r: Ref) => 'c:' + r.c,
      refResolver: () => (r: Ref) => (r && ids.get(r.c)) || null,
      portableRef: ref,
      syncView: () => ({
        favorites: lib.favorites.map((id) => ({ id, ref: ref(id) })),
        added: [],
        playlists: lib.playlists.map((p) => ({ ...p, ids: p.ids.slice() })),
      }),
      syncApply: async ({
        favorites = [],
        playlists = [],
      }: {
        favorites?: [string, boolean][];
        playlists?: [string, { name: string; created: number; ids: string[] } | null][];
      }) => {
        for (const [id, on] of favorites)
          lib.favorites = on ? [...new Set([id, ...lib.favorites])] : lib.favorites.filter((x) => x !== id);
        for (const [gid, v] of playlists) {
          const at = lib.playlists.findIndex((p) => p.gid === gid);
          if (!v) {
            if (at >= 0) lib.playlists.splice(at, 1);
          } else if (at >= 0) Object.assign(lib.playlists[at], { name: v.name, ids: v.ids });
          else lib.playlists.push({ gid, name: v.name, created: v.created, link: null, ids: v.ids });
        }
      },
      onListsChanged: () => () => {},
    },
    online: {
      signInsOut: async () => signIns,
      signInsIn: async (list: typeof signIns) =>
        void (signIns = [...signIns.filter((x) => !list.some((y) => y.source === x.source)), ...list]),
      signOut: async (source: string) => void (signIns = signIns.filter((x) => x.source !== source)),
    },
    send: () => {},
  });
  return {
    sync,
    lib,
    settings,
    kept,
    id: (c: string) => ids.get(c)!,
    signIns: () => signIns,
    signIn: (source: string) => void (signIns = [...signIns, { source, session: 's-' + source, account: { id: 'u' } }]),
    dispose: async () => {
      await sync.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const made: ReturnType<typeof device>[] = [];
afterEach(async () => {
  for (const d of made.splice(0)) await d.dispose();
});
/** two devices, the second joined to the first */
async function pair() {
  const a = device('Desk', ['x', 'y']),
    b = device('Phone', ['x', 'z']);
  made.push(a, b);
  await a.sync.start();
  await b.sync.start();
  return { a, b };
}

describe('devices kept in step', () => {
  it('a device joins by the code: it takes the settings, and its own favourites and sign-ins reach the other', async () => {
    const { a, b } = await pair();
    a.settings.theme = 'dark';
    a.lib.favorites.push(a.id('x'));
    b.settings.theme = 'light';
    b.lib.favorites.push(b.id('x'), b.id('z'));
    b.signIn('netease');
    const inv = (await a.sync.invite(true))!;
    expect(await b.sync.join(inv.addrs[0], '000000' === inv.code ? '111111' : '000000')).toEqual({
      ok: false,
      why: 'code',
    });
    expect(await b.sync.join(inv.addrs[0], inv.code)).toEqual({ ok: true });
    expect(b.settings.theme).toBe('dark');
    // (x: the same recording on both, one favourite; z: only the phone has it — the desk keeps it in its stamps)
    expect(a.lib.favorites).toEqual([a.id('x')]);
    expect(a.signIns().map((x) => x.source)).toEqual(['netease']);
    expect(a.sync.state().devices.map((d) => d.name)).toEqual(['Phone']);
    expect(b.sync.state().devices.map((d) => d.name)).toEqual(['Desk']);
  });

  it('what one changes, adds or deletes follows on the other; a song it lacks is passed on, not dropped', async () => {
    const { a, b } = await pair();
    b.lib.favorites.push(b.id('z'));
    const inv = (await a.sync.invite(true))!;
    await b.sync.join(inv.addrs[0], inv.code);
    a.lib.playlists.push({ gid: 'g1', name: 'Rain', created: 1, link: null, ids: [a.id('x'), a.id('y')] });
    a.settings.volBalance = false;
    await a.sync.now();
    expect(b.settings.volBalance).toBe(false);
    // (y is not on the phone: its playlist holds x there, and y stays in the playlist's item)
    expect(b.lib.playlists).toMatchObject([{ gid: 'g1', name: 'Rain', ids: [b.id('x')] }]);
    b.lib.playlists[0].name = 'Rain days';
    await b.sync.now();
    expect(a.lib.playlists).toMatchObject([{ name: 'Rain days', ids: [a.id('x'), a.id('y')] }]);
    // (the desk changes something else and syncs: the phone's z stays a favourite there)
    a.settings.theme = 'light';
    await a.sync.now();
    expect(b.lib.favorites).toContain(b.id('z'));
    a.lib.playlists.splice(0, 1);
    await a.sync.now();
    expect(b.lib.playlists).toEqual([]);
  });

  it('a device taken out leaves', async () => {
    const { a, b } = await pair();
    const inv = (await a.sync.invite(true))!;
    await b.sync.join(inv.addrs[0], inv.code);
    const st = a.sync.state();
    await a.sync.remove(st.devices[0].id);
    expect(b.sync.state().on).toBe(false);
    expect(a.sync.state().devices).toEqual([]);
  });

  it('a device that leaves is taken out on the others', async () => {
    const { a, b } = await pair();
    const inv = (await a.sync.invite(true))!;
    await b.sync.join(inv.addrs[0], inv.code);
    await b.sync.remove(b.sync.state().me);
    expect(b.sync.state().on).toBe(false);
    expect(a.sync.state().devices).toEqual([]);
  });
});
