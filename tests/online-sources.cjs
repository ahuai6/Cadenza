// Online sources (electron/online.cjs, source-netease.cjs, netease-crypto.cjs) against a stand-in NetEase service: the
// two request encodings, QR sign-in, the account, search and playlist paging, tiers within the account's rights,
// previews refused (by the address and by the file), songs the account may not play, the platform asking to wait,
// a sign-in it no longer honours, downloads shared, withdrawn and checked, the platform's lyrics beside the song, and
// the sign-in kept under its own credential names. No real service is reached.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkdtemp, readFile, readdir, rm, writeFile, mkdir } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { weapi, eapi, readEapi, readWeapi } = require('../electron/netease-crypto.cjs');
const { createNetease, SourceError } = require('../electron/source-netease.cjs');
const { onlineHost, songKey } = require('../electron/online.cjs');
const { credentialVault } = require('../electron/credential-vault.cjs');
const { cleanRetiredMusic } = require('../electron/cleanup-retired-music.cjs');

const { fakeNetease, testKeys } = require('./fixtures/netease-fake.cjs');

const keys = testKeys();
const HOST = 'http://netease.test';
const CDN = 'http://cdn.test';
const fakeService = () => fakeNetease({ host: HOST, cdn: CDN, privateKey: keys.privateKey });

const mockVault = () => {
  const data = new Map();
  const id = ({ domain, provider, account }) => [domain, provider, account].join('/');
  return {
    data,
    save: async (scope, value) => data.set(id(scope), structuredClone(value)),
    read: async (scope) => structuredClone(data.get(id(scope))),
    remove: async (scope) => data.delete(id(scope)),
  };
};
// The library as the online host sees it: songs taken in (arriving or whole), let go, kept offline.
const mockLibrary = () => {
  const adopted = new Map();
  const arrived = new Map();
  const gone = new Set();
  const offline = new Set();
  const listed = new Set();
  const origins = new Map();
  const played = new Map();
  const kept = (id) => adopted.has(id) && !gone.has(id);
  return {
    adopted,
    arrived,
    gone,
    offline,
    listed,
    origins,
    played,
    onlineKept: async (id) => kept(id),
    onlineView: async (id) => (kept(id) ? { id, kept: true } : null),
    adoptOnline: async (x) => {
      adopted.set(x.id, x);
      gone.delete(x.id);
      arrived.delete(x.id);
    },
    onlineArrived: async (id, fetch, info) => {
      if (adopted.get(id)?.fetch !== fetch) return false;
      arrived.set(id, info);
      return true;
    },
    onlineGone: async (id, fetch) => {
      if (fetch && adopted.get(id)?.fetch !== fetch) return false;
      gone.add(id);
      return true;
    },
    onlineFiles: () =>
      [...adopted.values()]
        .filter((x) => !gone.has(x.id))
        .map((x) => ({
          id: x.id,
          path: x.file,
          size: fs.existsSync(x.file) ? fs.statSync(x.file).size : 0,
          last: played.get(x.id) || 0,
          offline: offline.has(x.id),
          arriving: !!x.arriving && !arrived.has(x.id),
          fetch: x.fetch,
        })),
    keepOffline: (id, on) => (on ? offline.add(id) : offline.delete(id), true),
    listedIds: () => listed,
    onlineOrigin: (id) => origins.get(id) ?? null,
  };
};
async function isolated(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cadenza-online-'));
  // (with retries: the host's own background writes — a cover put right, lyrics renewed — may still be landing as
  // the test ends, and Windows refuses to remove a folder a file was just written into)
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}
const session = (netease, signedIn = true) => ({
  device: netease.newDevice(),
  cookies: signedIn ? { MUSIC_U: 'session-u', __csrf: 'csrf-1' } : {},
});

test('the two encodings read back to what was sent', () => {
  const object = { ids: '[1]', level: 'lossless', text: '中文' };
  assert.deepEqual(readEapi(eapi('/api/song/enhance/player/url/v1', object).params), {
    uri: '/api/song/enhance/player/url/v1',
    data: object,
  });
  // a changed byte no longer checks out
  const tampered = eapi('/api/x', object).params.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
  assert.equal(readEapi(tampered), null);
  const w = weapi(object, keys.publicKey);
  assert.equal(w.encSecKey.length, 256);
  assert.deepEqual(readWeapi(w.params, w.encSecKey, keys.privateKey), object);
  // the platform's own key: a 1024-bit modulus, so a 256-digit encSecKey
  assert.equal(weapi(object).encSecKey.length, 256);
});

test('QR sign-in, account, search and playlist paging', async () => {
  const fake = fakeService();
  const nm = createNetease({
    fetch: fake.fetch,
    hosts: { web: HOST, eapi: HOST, api: HOST, xeapi: HOST },
    publicKey: keys.publicKey,
  });
  const s = session(nm, false);
  const code = await nm.qrStart(s);
  assert.equal(code.url, 'https://music.163.com/login?codekey=key-1');
  assert.deepEqual(await nm.qrPoll(s, 'key-1'), { state: 'waiting' });
  assert.deepEqual(await nm.qrPoll(s, 'key-1'), { state: 'scanned' });
  const done = await nm.qrPoll(s, 'key-1');
  assert.equal(done.state, 'done');
  assert.deepEqual(done.cookies, { MUSIC_U: 'session-u', __csrf: 'csrf-1' });
  assert.deepEqual(await nm.qrPoll(s, 'other'), { state: 'expired' });
  s.cookies = done.cookies;
  assert.deepEqual(await nm.account(s), { id: '42', name: '测试用户', avatar: '', member: false });

  const first = await nm.search(s, 'x', 0);
  assert.equal(first.songs.length, 30);
  assert.equal(first.more, true);
  assert.deepEqual(first.songs[0], {
    id: '1',
    title: 'Song 1',
    artist: 'Artist A / Artist B',
    album: 'Album 0',
    cover: 'https://p1.music.126.net/x/1.jpg',
    duration: 180,
    state: 'ok',
  });
  const second = await nm.search(s, 'x', 1);
  assert.equal(second.songs.length, 15);
  assert.equal(second.more, false);

  const lists = await nm.playlists(s, '42');
  assert.equal(lists.length, 60);
  assert.equal(lists[0].liked, true);
  assert.equal(lists[50].mine, false);
  // (a picture from anywhere but the platform's own hosts is not passed on)
  assert.equal(lists[0].cover, '');
  const ids = await nm.playlistIds(s, '1000');
  assert.equal(ids.length, 250);
  const songs = await nm.details(s, ['1', '601', '701', '99999'].slice(0, 3));
  assert.deepEqual(
    songs.map((x) => x.state),
    ['ok', 'locked', 'gone'],
  );
  const before = fake.state.calls.filter((c) => c === '/api/v3/song/detail').length;
  await nm.details(s, ids);
  assert.equal(fake.state.calls.filter((c) => c === '/api/v3/song/detail').length - before, 2);
});

test('addresses: tiers within the account, previews and songs it may not play refused', async () => {
  const fake = fakeService();
  const nm = createNetease({
    fetch: fake.fetch,
    hosts: { web: HOST, eapi: HOST, api: HOST, xeapi: HOST },
    publicKey: keys.publicKey,
  });
  const s = session(nm);
  const lease = await nm.lease(s, '1', 'lossless', 180);
  assert.equal(lease.tier, 'exhigh');
  assert.equal(lease.format, 'mp3');
  // (each address is a lease of its own: 4.0.0-alpha.28 tests their expiry)
  assert.match(lease.url, new RegExp('^' + CDN + '/1\\.mp3\\?lease=\\d+$'));
  assert.equal((await nm.lease(s, '1', 'standard', 180)).tier, 'standard');
  for (const [id, code] of [
    ['501', 'preview'],
    ['601', 'locked'],
    ['701', 'gone'],
  ])
    await assert.rejects(nm.lease(s, id, 'exhigh', 180), (e) => e instanceof SourceError && e.code === code);
  assert.deepEqual(await nm.lyrics(s, '1'), {
    lrc: '[00:01.00]一行',
    yrc: '',
    translation: '[00:01.00]A line',
    transliteration: '',
  });
});

test('the platform asking to wait, and a sign-in it no longer honours', async () => {
  let clock = 1_000_000;
  const fake = fakeService();
  const nm = createNetease({
    fetch: fake.fetch,
    hosts: { web: HOST, eapi: HOST, api: HOST, xeapi: HOST },
    publicKey: keys.publicKey,
    now: () => clock,
  });
  const s = session(nm);
  await assert.rejects(nm.search(s, 'busy', 0), { code: 'cooldown' });
  const calls = fake.state.calls.length;
  // (while it waits, nothing is asked)
  await assert.rejects(nm.search(s, 'x', 0), { code: 'cooldown' });
  assert.equal(fake.state.calls.length, calls);
  clock += 61_000;
  assert.equal((await nm.search(s, 'x', 0)).songs.length, 30);
  fake.state.expired = true;
  await assert.rejects(nm.account(s), { code: 'signed-out' });
});

function host(t, dir, overrides = {}) {
  const fake = overrides.fake ?? fakeService();
  const vault = overrides.vault ?? mockVault();
  const library = overrides.library ?? mockLibrary();
  const sent = [];
  let current = { srcNetease: true, onlineTier: 'lossless' };
  const h = onlineHost({
    vault,
    library,
    cacheRoot: path.join(dir, 'online-cache'),
    catalogueFile: path.join(dir, 'online-songs.json'),
    queueFile: path.join(dir, 'queue.json'),
    settings: () => current,
    send: (channel, data) => sent.push([channel, data]),
    fetch: fake.fetch,
    test: { netease: HOST, neteaseKey: keys.publicKey },
    qrPollMs: 5,
  });
  t.after(() => h.close());
  return { h, fake, vault, library, sent, set: (v) => (current = { ...current, ...v }) };
}
const until = async (check) => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check());
};

test('host: signing in, lists, and fetching a song into the cache', async (t) => {
  const dir = await isolated(t);
  const { h, fake, vault, library, sent, set } = host(t, dir);
  assert.equal((await h.summary())[0].status, 'signed-out');
  await assert.rejects(h.search('netease', 'x', 0), { code: 'signed-out' });
  await h.signIn('netease');
  await until(() => sent.some(([c, d]) => c === 'online:signIn' && d.phase === 'done'));
  assert.deepEqual(
    sent.filter(([c]) => c === 'online:signIn').map(([, d]) => d.phase),
    ['code', 'waiting', 'scanned', 'done'],
  );
  const [state] = await h.summary();
  assert.equal(state.status, 'connected');
  assert.deepEqual(state.account, { name: '测试用户', avatar: '', member: false });
  // the page never sees the session
  assert.equal(JSON.stringify(sent).includes('session-u'), false);
  assert.equal(vault.data.get('source/netease/default').session.cookies.MUSIC_U, 'session-u');

  const found = await h.search('netease', 'x', 0);
  const one = found.songs[0];
  assert.equal(one.id, songKey('netease', '1'));
  assert.match(one.id, /^[a-f0-9]{32}$/);
  const page = await h.playlist('netease', '1000', 0);
  assert.equal(page.songs.length, 200);
  assert.equal(page.total, 250);
  assert.equal(page.next, 200);
  assert.equal((await h.playlist('netease', '1000', 200)).songs.length, 50);

  // two requests for one song share one download
  const hits = fake.state.cdnHits;
  await Promise.all([h.fetchSong(one.id, 't1'), h.fetchSong(one.id, 't2')]);
  assert.equal(fake.state.cdnHits - hits, 1);
  const kept = library.adopted.get(one.id);
  assert.deepEqual(kept.origin, { source: 'netease', song: '1', tier: 'exhigh' });
  assert.equal(path.basename(kept.file), one.id + '.mp3');
  assert.equal(kept.meta.title, 'Song 1');
  assert.equal(kept.cover.toString(), 'jpeg');
  // (taken in while it arrives; whole a moment later, with its length)
  assert.equal(kept.arriving, true);
  assert.match(kept.fetch, /^[a-f0-9]{24}$/);
  await until(() => library.arrived.has(one.id));
  assert.ok(Math.abs(library.arrived.get(one.id).duration - 180) < 1);
  const files = (await readdir(path.dirname(kept.file))).sort();
  // (with the note of which way the lyrics were got — 4.0.0-alpha.33)
  assert.deepEqual(files, [
    one.id + '.lrc',
    one.id + '.mp3',
    one.id + '.mp3.platform-lyrics.json',
    one.id + '.mp3.translation.lrc',
  ]);
  assert.equal(await readFile(path.join(path.dirname(kept.file), one.id + '.lrc'), 'utf8'), '﻿[00:01.00]一行');
  assert.ok(sent.some(([c, d]) => c === 'online:progress' && d.id === one.id));
  // a kept song is not fetched again
  await h.fetchSong(one.id, 't3');
  assert.equal(fake.state.cdnHits - hits, 1);

  // turned off: nothing more is asked
  set({ srcNetease: false });
  h.settingsChanged();
  await assert.rejects(h.search('netease', 'x', 0), { code: 'off' });
  set({ srcNetease: true });

  // signed out: the saved sign-in is removed
  await h.signOut('netease');
  assert.equal(vault.data.size, 0);
  assert.equal((await h.summary())[0].status, 'signed-out');
});

test('host: previews, songs it may not play, withdrawn downloads and an expired sign-in', async (t) => {
  const dir = await isolated(t);
  const { h, fake, library, sent } = host(t, dir);
  await h.signIn('netease');
  await until(() => sent.some(([c, d]) => c === 'online:signIn' && d.phase === 'done'));
  const found = (await h.search('netease', 'ids:800,501,601,900', 0)).songs;
  const id = (n) => found.find((s) => s.title === 'Song ' + n).id;
  assert.equal(found.find((s) => s.title === 'Song 601').state, 'locked');

  // the file holds 30 s of a 180 s song: refused, and nothing is left in the cache
  const cache = path.join(dir, 'online-cache', 'netease');
  await assert.rejects(h.fetchSong(id(800), 'p1'), { code: 'preview' });
  // the address says it is a preview
  await assert.rejects(h.fetchSong(id(501), 'p2'), { code: 'preview' });
  await assert.rejects(h.fetchSong(id(601), 'p3'), { code: 'locked' });
  assert.deepEqual(await readdir(cache).catch(() => []), []);
  assert.equal(library.adopted.size, 0);

  // withdrawn on the way, before it could play: the download stops and leaves nothing behind
  // (4.0.0-alpha.28: a song plays once its opening is here, so the CDN is slowed for the withdrawal to come first)
  fake.state.rate = 16 * 1024;
  const pending = h.fetchSong(id(900), 'slow');
  await until(() => sent.some(([c, d]) => c === 'online:progress' && d.id === id(900)));
  h.cancel('slow');
  await assert.rejects(pending, { code: 'canceled' });
  assert.deepEqual(await readdir(cache), []);
  fake.state.rate = 0;
  // an id the page never listed is not fetched
  await assert.rejects(h.fetchSong('0'.repeat(32), 'x'), { code: 'gone' });

  // the platform no longer honours the sign-in: the source asks to be connected again
  fake.state.expired = true;
  const other = (await h.search('netease', 'ids:2', 0)).songs[0].id;
  await assert.rejects(h.fetchSong(other, 'e1'), { code: 'signed-out' });
  assert.equal((await h.summary())[0].status, 'expired');
  await assert.rejects(h.search('netease', 'x', 0), { code: 'signed-out' });
});

test('sign-ins are kept under their own credential names, which the old cleanup leaves alone', async (t) => {
  const dir = await isolated(t);
  const library = path.join(dir, 'library');
  const root = path.join(library, 'credentials');
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'dpapi',
    encryptString: (text) => Buffer.from('enc:' + text),
    decryptString: (data) => data.toString().slice(4),
  };
  const vault = credentialVault(root, storage);
  await vault.save({ domain: 'source', provider: 'netease', account: 'default' }, { session: { a: 1 } });
  await mkdir(library, { recursive: true });
  await writeFile(path.join(root, 'music-' + 'a'.repeat(64) + '.secret'), 'old');
  assert.deepEqual(await cleanRetiredMusic(dir), []);
  const left = await readdir(root);
  assert.equal(left.length, 1);
  assert.match(left[0], /^source-[a-f0-9]{64}\.secret$/);
  assert.deepEqual(await vault.read({ domain: 'source', provider: 'netease', account: 'default' }), {
    session: { a: 1 },
  });
  await assert.rejects(vault.save({ domain: 'music', provider: 'x', account: 'y' }, {}), { code: 'invalid' });
});

test('host: the catalogue keeps the songs the lists hold, and a kept song comes back at its own tier', async (t) => {
  const dir = await isolated(t);
  const first = host(t, dir);
  await first.h.signIn('netease');
  await until(() => first.sent.some(([c, d]) => c === 'online:signIn' && d.phase === 'done'));
  const found = (await first.h.search('netease', 'ids:11,12,13', 0)).songs;
  const [a, b, c] = found.map((x) => x.id);
  // favourited (a), in the queue (b), only listed (c)
  first.h.pin([a, b]);
  assert.equal(first.h.has(c), true);
  await new Promise((r) => setTimeout(r, 600));
  await writeFile(path.join(dir, 'queue.json'), JSON.stringify({ q: [b], i: 0 }));
  first.library.listed.add(a);
  // a new start: only what a list holds is kept, and it can be fetched before anything is listed again
  const second = host(t, dir, { vault: first.vault, library: first.library, fake: first.fake });
  const catalogued = await second.h.catalogued();
  assert.deepEqual(catalogued.map((x) => x.title).sort(), ['Song 11', 'Song 12']);
  assert.equal(second.h.has(c), false);
  await second.h.fetchSong(a, 'k1');
  assert.equal(second.library.adopted.get(a).origin.song, '11');
  // dropped from the lists and from the queue: gone from the catalogue at the next start
  first.library.listed.delete(a);
  await writeFile(path.join(dir, 'queue.json'), JSON.stringify({ q: [], i: 0 }));
  const third = host(t, dir, { vault: first.vault, library: first.library, fake: first.fake });
  assert.deepEqual(await third.h.catalogued(), []);
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'online-songs.json'), 'utf8')).songs, {});

  // a song kept before at the standard tier is fetched again at it, whatever the settings say now
  const d = (await third.h.search('netease', 'ids:14', 0)).songs[0].id;
  first.library.origins.set(d, { source: 'netease', song: '14', tier: 'standard', title: 'Song 14', duration: 180 });
  await third.h.fetchSong(d, 'k2');
  assert.equal(first.library.adopted.get(d).origin.tier, 'standard');
});

// 4.0.0-alpha.28: a song plays while it arrives
test('host: a song plays once its opening is here, and its address is renewed on the way', async (t) => {
  const dir = await isolated(t);
  const { h, fake, library, sent } = host(t, dir);
  await h.signIn('netease');
  await until(() => sent.some(([c, d]) => c === 'online:signIn' && d.phase === 'done'));
  const one = (await h.search('netease', 'ids:21', 0)).songs[0];
  // 2.9 MB at 400 KB/s: whole in seven seconds, playable in a fraction of one
  fake.state.rate = 400 * 1024;
  const t0 = Date.now();
  await h.fetchSong(one.id, 's1');
  const ready = Date.now() - t0;
  assert.ok(ready < 2500, 'playable after ' + ready + ' ms');
  const kept = library.adopted.get(one.id);
  assert.equal(kept.arriving, true);
  assert.ok(fs.existsSync(kept.file + '.ranges'), 'the map of what has arrived is beside it');
  // the address expires on the way: a reader waits far ahead, the new fetch is refused and renewed
  const leases = fake.state.leases;
  fake.state.expireBefore = leases + 1;
  fs.writeFileSync(kept.file + '.want-1', String(2_500_000));
  await until(() => fake.state.leases > leases);
  fs.rmSync(kept.file + '.want-1', { force: true });
  fake.state.rate = 0;
  for (let i = 0; i < 40 && !library.arrived.has(one.id); i++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(library.arrived.has(one.id), 'whole');
  assert.ok(!fs.existsSync(kept.file + '.ranges'));
  // (every byte in its place: the file reads back as the CDN's whole)
  assert.ok(
    fs
      .readFileSync(kept.file)
      .equals(
        Buffer.from(
          await (await fake.fetch(kept.origin ? CDN + '/21.mp3?lease=' + fake.state.leases : '')).arrayBuffer(),
        ),
      ),
  );
  assert.ok(
    fake.state.cdnRanges.some(([s]) => s > 0),
    'pieces asked for by range',
  );
});

test('host: the cache keeps to its size, spares songs kept offline, and empties on request', async (t) => {
  const dir = await isolated(t);
  const { h, library, sent, set } = host(t, dir);
  await h.signIn('netease');
  await until(() => sent.some(([c, d]) => c === 'online:signIn' && d.phase === 'done'));
  const songs = (await h.search('netease', 'ids:31,32,33,34', 0)).songs;
  for (const [i, s] of songs.entries()) {
    await h.fetchSong(s.id, 'c' + i);
    await until(() => library.arrived.has(s.id));
    library.played.set(s.id, 1000 + i);
  }
  const size = (await h.cacheUsage()).bytes / songs.length;
  assert.equal((await h.cacheUsage()).songs, 4);
  // kept offline: the oldest played, but spared
  assert.equal(await h.keepOffline(songs[0].id, true), true);
  assert.equal((await h.cacheUsage()).offline, 1);
  // a limit two songs and a half large (in GB, as the settings give it): the least recently played others go
  set({ onlineCache: String((size * 2.5) / 1024 ** 3) });
  h.settingsChanged();
  await until(() => library.gone.size === 2);
  assert.deepEqual([...library.gone].sort(), [songs[1].id, songs[2].id].sort());
  assert.ok(!fs.existsSync(library.adopted.get(songs[1].id).file), 'its file is gone');
  assert.ok(fs.existsSync(library.adopted.get(songs[0].id).file));
  // emptied: all but the one kept offline and the one playing
  set({ onlineCache: '5' });
  await h.fetchSong(songs[1].id, 'again');
  await until(() => library.arrived.has(songs[1].id));
  const left = await h.clearCache([songs[1].id]);
  assert.equal(left.songs, 2);
  assert.ok(library.gone.has(songs[3].id));
  // a song let go plays again: fetched anew
  await h.fetchSong(songs[3].id, 'back');
  assert.ok(!library.gone.has(songs[3].id));
});
