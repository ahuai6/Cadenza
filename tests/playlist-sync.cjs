// A source's playlist kept in the library (electron/playlist-sync.cjs): the three-way merge of a followed playlist,
// pairing a source's songs with the library's (twins), and following, previewing and applying a sync against stand-ins
// for the online host and the library. Made-up songs only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { merge, pairUp, createPlaylistSync } = require('../electron/playlist-sync.cjs');

test('merge: the source adds and removes, the listener left the playlist alone', () => {
  const r = merge({ base: ['a', 'b', 'c'], remote: ['a', 'x', 'c', 'y'], local: ['a', 'b', 'c'] });
  assert.deepEqual(r.tracks, ['a', 'x', 'c', 'y']);
  assert.deepEqual(r.added, ['x', 'y']);
  assert.deepEqual(r.removed, ['b']);
});

test('merge: what the listener did stays (added, removed, reordered)', () => {
  // the listener moved c first, removed b, added their own song L; the source added x after a and removed nothing
  const r = merge({ base: ['a', 'b', 'c'], remote: ['a', 'x', 'b', 'c'], local: ['c', 'L', 'a'] });
  // b stays removed (the listener's), x comes in after its neighbour a, L and the order stay
  assert.deepEqual(r.tracks, ['c', 'L', 'a', 'x']);
  assert.deepEqual(r.added, ['x']);
  assert.deepEqual(r.removed, []);
});

test('merge: a song the source removed goes only where it came from the source', () => {
  // L came from the source (it is in base) and the source removed it: it goes; M the listener added and the source
  // never had: it stays
  const r = merge({ base: ['a', 'L'], remote: ['a'], local: ['a', 'L', 'M'] });
  assert.deepEqual(r.tracks, ['a', 'M']);
  assert.deepEqual(r.removed, ['L']);
});

test('merge: new songs with no neighbour here go before the next one, else at the end', () => {
  assert.deepEqual(merge({ base: ['b'], remote: ['x', 'b'], local: ['b'] }).tracks, ['x', 'b']);
  assert.deepEqual(merge({ base: ['a'], remote: ['x', 'y'], local: ['L'] }).tracks, ['L', 'x', 'y']);
  // added on both sides: once
  assert.deepEqual(merge({ base: [], remote: ['a'], local: ['a'] }).tracks, ['a']);
});

test('merge: an entry that is a library song stands for its twin on the source', () => {
  const twins = { L1: 'a' };
  const r = merge({
    base: ['a', 'b'],
    remote: ['b', 'c'],
    local: ['L1', 'b'],
    keyOf: (id) => twins[id] || id,
    entryOf: (id) => (id === 'c' ? 'L3' : id),
  });
  // a was removed at the source: its library twin L1 goes; c comes in as the library's L3
  assert.deepEqual(r.tracks, ['b', 'L3']);
  assert.deepEqual(r.removed, ['a']);
});

test('pairUp: same title, an artist in common, close lengths, exactly one fit', () => {
  const own = [
    { id: 'L1', title: 'Paper Lantern', artist: 'Ink & Clay', duration: 201 },
    { id: 'L2', title: 'Northbound!', artist: 'Mara Vale', duration: 180 },
    { id: 'L3', title: 'Twice', artist: 'Oda', duration: 150 },
    { id: 'L4', title: 'Twice', artist: 'Oda', duration: 151 },
    { id: 'L5', title: 'Long Way', artist: 'Teo', duration: 300 },
  ];
  const songs = [
    { id: 'a', title: 'paper  lantern', artist: 'Clay / Ink', duration: 202 },
    { id: 'b', title: 'Northbound', artist: 'Mara Vale feat. Someone', duration: 181 },
    { id: 'c', title: 'Twice', artist: 'Oda', duration: 150 },
    { id: 'd', title: 'Long Way', artist: 'Teo', duration: 290 },
    { id: 'e', title: 'Paper Lantern', artist: 'Other', duration: 201 },
  ];
  const r = pairUp(songs, own, {});
  // a: the credit split differently, the same artists; b: punctuation and a featured artist
  assert.equal(r.get('a'), 'L1');
  assert.equal(r.get('b'), 'L2');
  // c: two library songs fit, none chosen; d: ten seconds apart; e: no artist in common
  assert.equal(r.has('c'), false);
  assert.equal(r.has('d'), false);
  assert.equal(r.has('e'), false);
});

test('pairUp: pairs kept, pairs told apart, one library song for one source song', () => {
  const own = [{ id: 'L1', title: 'Song', artist: 'A', duration: 100 }];
  const twice = [
    { id: 'a', title: 'Song', artist: 'A', duration: 100 },
    { id: 'b', title: 'Song', artist: 'A', duration: 100 },
  ];
  assert.deepEqual([...pairUp(twice, own, {})], [['a', 'L1']]);
  assert.deepEqual([...pairUp(twice, own, { L1: { apart: ['a'] } })], [['b', 'L1']]);
  // kept: a was paired before; while L1 is here it stays, when it is gone the song comes in as itself
  assert.deepEqual([...pairUp(twice, own, { L1: { online: 'a' } })], [['a', 'L1']]);
  assert.deepEqual([...pairUp(twice, own, { L1: { online: 'a' } }, () => false)], []);
});

/** stand-ins for the online host and the library, with a source playlist that changes between reads */
function standIns(remote) {
  const songs = (ids) => ids.map((id) => ({ id, title: 'T' + id, artist: 'A', album: '', duration: 100 }));
  const state = { remote, playlists: new Map(), twins: {} };
  const online = {
    playlistSongs: async (source, list) => {
      assert.equal(source, 'src');
      assert.equal(list, 'L');
      return songs(state.remote);
    },
    describe: (id) => songs([id])[0],
  };
  const library = {
    matchLocal: (s) => new Map(s.filter((x) => x.id === 'm').map((x) => [x.id, 'LOCAL'])),
    keyOf: (id) => (id === 'LOCAL' ? 'm' : id),
    keepPlaylist: ({ name, tracks, twins, link }) => {
      const id = 'p' + (state.playlists.size + 1);
      state.playlists.set(id, { name, tracks, link });
      for (const [k, v] of twins) state.twins[v] = k;
      return id;
    },
    linkedPlaylist: (id) => {
      const p = state.playlists.get(id);
      return p?.link ? { tracks: p.tracks.slice(), link: { ...p.link, base: p.link.base.slice() } } : null;
    },
    syncedPlaylist: (id, { tracks, base, at }) => {
      const p = state.playlists.get(id);
      p.tracks = tracks;
      p.link = { ...p.link, base, at };
      return true;
    },
  };
  return { state, online, library };
}

test('follow, preview, apply: the listener sees the change first, their own edits stay', async () => {
  const { state, online, library } = standIns(['a', 'm', 'b']);
  let clock = 1000;
  const sync = createPlaylistSync({ online, library, now: () => clock });
  const id = await sync.take('src', 'L', 'Mine', true);
  const p = state.playlists.get(id);
  // m is a song of the library: the playlist holds the library's song
  assert.deepEqual(p.tracks, ['a', 'LOCAL', 'b']);
  assert.deepEqual(p.link, { source: 'src', list: 'L', base: ['a', 'm', 'b'], at: 1000 });
  assert.equal(state.twins.LOCAL, 'm');

  // the listener removes b; the source adds c and removes a
  p.tracks = ['a', 'LOCAL'];
  state.remote = ['m', 'b', 'c'];
  clock = 2000;
  const shown = await sync.preview(id);
  assert.deepEqual(
    shown.added.map((s) => s.id),
    ['c'],
  );
  assert.deepEqual(
    shown.removed.map((s) => s.id),
    ['a'],
  );
  // nothing is written before the yes
  assert.deepEqual(p.tracks, ['a', 'LOCAL']);
  // a stale token writes nothing
  assert.equal(sync.apply(id, 'nope'), false);
  assert.equal(sync.apply(id, shown.token), true);
  assert.deepEqual(state.playlists.get(id).tracks, ['LOCAL', 'c']);
  assert.deepEqual(state.playlists.get(id).link.base, ['m', 'b', 'c']);
  assert.equal(state.playlists.get(id).link.at, 2000);
  // a token is used once
  assert.equal(sync.apply(id, shown.token), false);
});

test('copy: a playlist of the library like any other, not followed', async () => {
  const { state, online, library } = standIns(['a', 'b']);
  const sync = createPlaylistSync({ online, library });
  const id = await sync.take('src', 'L', 'Copy', false);
  assert.equal(state.playlists.get(id).link, null);
  await assert.rejects(sync.preview(id));
});

/* ---------- one song in several places (electron/versions.cjs, 2026-12-08) ---------- */
const { groupUp, leadsOf, sameSong } = require('../electron/versions.cjs');
const song = (id, place, title = 'Paper Moon', artist = 'Ada Ink', duration = 200) => ({
  id,
  place,
  title,
  artist,
  duration,
});
const sorted = (groups) => groups.map((g) => [...g].sort()).sort();

test('sameSong: names compared loosely, an artist in common, lengths within 3 s', () => {
  assert.ok(sameSong(song('a', 'x'), song('b', 'y', 'paper  moon!', 'Bo Lake / Ada Ink', 202.5)));
  assert.ok(!sameSong(song('a', 'x'), song('b', 'y', 'Paper Moon', 'Bo Lake')));
  assert.ok(!sameSong(song('a', 'x'), song('b', 'y', 'Paper Moon', 'Ada Ink', 204)));
  // (a length not known does not stand in the way)
  assert.ok(sameSong(song('a', 'x'), song('b', 'y', 'Paper Moon', 'Ada Ink', 0)));
});

test('groupUp: a library song and the same song on two sources, or on two sources with no file', () => {
  const songs = [
    song('L', 'local'),
    song('n', 'netease', undefined, undefined, 201),
    song('q', 'qq', undefined, undefined, 199),
  ];
  assert.deepEqual(sorted(groupUp(songs, {})), [['L', 'n', 'q']]);
  assert.deepEqual(sorted(groupUp(songs.slice(1), {})), [['n', 'q']]);
  // the same answer whatever order the songs come in
  assert.deepEqual(sorted(groupUp([...songs].reverse(), {})), [['L', 'n', 'q']]);
  // other songs are not taken in
  assert.deepEqual(groupUp([song('n', 'netease'), song('q', 'qq', 'Other Song')], {}), []);
});

test('groupUp: one version from each place, nothing told apart, existing groups grow', () => {
  // two versions from the same source: one joins (the first by id), the other stays alone
  const twice = [song('L', 'local'), song('n1', 'netease'), song('n2', 'netease')];
  assert.deepEqual(sorted(groupUp(twice, {})), [['L', 'n1']]);
  // two songs of the library are never one
  assert.deepEqual(groupUp([song('L1', 'local'), song('L2', 'local')], {}), []);
  // told apart, either way round
  const two = [song('L', 'local'), song('n', 'netease')];
  assert.deepEqual(groupUp(two, { L: { apart: ['n'] } }), []);
  assert.deepEqual(groupUp(two, { n: { apart: ['L'] } }), []);
  // a pair a followed playlist made takes in a third place's version; a song already in a group is not asked again
  const twins = { L: { online: 'n' } };
  assert.deepEqual(sorted(groupUp([...two, song('k', 'kugou')], twins)), [['L', 'k', 'n']]);
  assert.deepEqual(groupUp(two, twins), []);
  assert.deepEqual(
    [...leadsOf({ L: { online: 'n', others: ['k'] }, x: { apart: ['y'] } })],
    [
      ['L', 'L'],
      ['n', 'L'],
      ['k', 'L'],
    ],
  );
});
