// The listener's devices kept as one (settings › Backup and sync): devices added to one another once, by a code, then
// kept in step whenever they are on the same network — the settings (all but a device's own), the saved looks and
// motion styles, the favourites, the online songs added to the library, the playlists, the sources' sign-ins, and the
// devices themselves. A change on one reaches the others as it is made; one removed on one is removed on the others.
//
// Each of those is an item ("set:theme", "fav:<song>", "pl:<playlist>", "acc:<source>", "dev:<device>"…), stamped with
// when it last changed and on which device; two devices meeting give each other their items and each keeps, item by
// item, the later one (the device's id breaks a tie), so the devices agree whatever order they meet in. A device finds
// its own changes by comparing what it has with the stamps it keeps (detect). A song is named by what every device can
// find it by (library.cjs refKey); one a device does not have is kept in its stamps and passed on, never dropped.
//
// The devices share one key, given to a device when it is added (sealed for it: prefs-share.cjs), kept in the system's
// credential store; every exchange is encrypted with it. A device removed is refused by the others (its "dev:" item
// removed); it forgets the key when it hears so. On the network: each device answers on a port of its own and says so
// by a UDP broadcast (DISCOVERY_PORT) now and then; a device added while one shows a code answers that code once.
const http = require('node:http');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { replace } = require('./library-storage.cjs');
const { proofOf, pairKey, DISCOVERY_PORT, ASK, ANSWER, broadcastOf, parseAddress } = require('./prefs-share.cjs');

const BEACON = 'cadenza-sync/1';
/** how often a device says it is here (ms) */
const BEACON_MS = 30_000;
/** after a change, how long more changes are waited for before they are sent (ms) */
const SETTLE_MS = 1500;
/** how often a device looks for changes of its own nobody told it of (ms) */
const SWEEP_MS = 60_000;
/** a device not heard from for this long is not on the network (ms) */
const AWAY_MS = 100_000;
/** how long a code stays good (ms), and wrong codes before it is let go */
const INVITE_MS = 10 * 60_000;
const MAX_TRIES = 5;
/** the most an exchange may weigh (bytes) */
const MAX_BYTES = 32 * 1024 * 1024;
/** how far apart two devices' clocks may be for an exchange to be taken (ms) */
const SKEW_MS = 15 * 60_000;
const REQUEST_MS = 20_000;
const VAULT = { domain: 'sync', provider: 'group', account: 'default' };

const hash = (v) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(v ?? null))
    .digest('base64')
    .slice(0, 22);
/** item a after item b (later, or as late and from the larger device id) */
const after = (a, b) => !b || a.t > b.t || (a.t === b.t && a.d > b.d);

function seal(key, value, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
function unseal(key, bytes, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString('utf8'));
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (b) => {
      size += b.length;
      if (size > max) req.destroy(new Error('too large'));
      else parts.push(b);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
function post({ host, port }, pathname, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host,
        port,
        path: pathname,
        method: 'POST',
        headers: { ...headers, 'content-length': body.length },
        timeout: REQUEST_MS,
      },
      (res) => {
        readBody(res, MAX_BYTES).then((b) => resolve({ status: res.statusCode, body: b }), reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * `o`:
 *   dir             where the stamps are kept (the profile's library/sync)
 *   vault           the credential store (the devices' key)
 *   name()          this device's name
 *   addresses()     its IPv4 networks; listening(on) the platform's step around hearing broadcasts
 *   portable        the settings carried, with what each may be (settings.portable.json)
 *   settings()      the settings now; saveSettings(patch) changes them
 *   kept            what the listener keeps (kept.cjs): read(key), write(key, value)
 *   library         library.cjs (syncView, syncApply, refKey, refResolver, onListsChanged)
 *   online          online.cjs (signInsOut, signInsIn, signOut)
 *   send(ch, d)     tell the page: sync:state (the devices), sync:applied (settings and kept items changed here)
 */
function createDeviceSync(o) {
  const stateFile = path.join(o.dir, 'state.json');
  let me = null;
  /** { [item]: { t, d, h, v } }: when each item last changed, where, the hash of its value, and the value */
  let stamps = {};
  let lastT = 0;
  /** the devices' shared key, and the group's id (null: this device is not synced with any) */
  let group = null;
  /** devices seen on the network: { [id]: { host, port, seen, synced, error } } */
  const near = new Map();
  let server = null,
    udp = null,
    port = 0,
    beaconTimer = null,
    sweepTimer = null,
    settleTimer = null;
  let invite = null;
  let started = false;
  // (what reads or changes the stamps runs one at a time; an exchange holds it only around its own reading and taking in,
  // never across the network, where the other device may be waiting on its own)
  let busy = Promise.resolve();
  const locked = (f) => {
    const run = busy.then(f);
    busy = run.catch((e) => console.warn('[sync]', e?.message || e));
    return run;
  };

  const tick = () => (lastT = Math.max(Date.now(), lastT + 1));
  let writing = null,
    dirty = false;
  function saveState() {
    dirty = true;
    writing ??= (async () => {
      while (dirty) {
        dirty = false;
        await fs.promises.mkdir(o.dir, { recursive: true });
        await replace(stateFile, JSON.stringify({ me, stamps })).catch((e) => console.warn('[sync] state', e.message));
      }
      writing = null;
    })();
  }

  /* ---------- the items ---------- */
  /** The items as they are here: { [item]: value }, and what names each song in a list here. */
  async function snapshot() {
    const items = {};
    const st = o.settings();
    for (const k of Object.keys(o.portable)) items['set:' + k] = st[k];
    for (const [key, prefix] of [
      ['themes', 'th:'],
      ['motions', 'mo:'],
    ]) {
      const list = (await o.kept.read(key).catch(() => null)) || [];
      if (Array.isArray(list)) for (const x of list) if (typeof x?.id === 'string') items[prefix + x.id] = x;
    }
    const view = o.library.syncView();
    // (a song in a list here named by the key it already has in the stamps, when one of them names it: two devices that
    // know the same song by its content and by its names keep one item for it)
    const resolve = o.library.refResolver();
    const known = new Map();
    for (const [k, s] of Object.entries(stamps))
      if ((k.startsWith('fav:') || k.startsWith('add:')) && s.v) {
        const id = resolve(s.v);
        if (id) known.set(k.slice(0, 4) + id, k);
      }
    const refOf = new Map();
    for (const [prefix, list] of [
      ['fav:', view.favorites],
      ['add:', view.added],
    ])
      for (const { id, ref } of list) {
        const key = known.get(prefix + id) || prefix + o.library.refKey(ref);
        items[key] = stamps[key]?.v || ref;
        refOf.set(id, stamps[key]?.v || ref);
      }
    for (const p of view.playlists) {
      const before = stamps['pl:' + p.gid]?.v;
      // (each song by the ref the playlist's stamp already names it by, where it does; the songs of its stamp this
      // device does not have kept in it, where they were)
      const theirs = new Map();
      for (const ref of before?.tracks || []) {
        const id = resolve(ref);
        if (id && !theirs.has(id)) theirs.set(id, ref);
      }
      const tracks = p.ids.map((id) => theirs.get(id) || refOf.get(id) || o.library.portableRef(id));
      const missing = (before?.tracks || []).filter((ref) => !resolve(ref));
      items['pl:' + p.gid] = {
        name: p.name,
        created: p.created,
        link: p.link,
        tracks: [...tracks, ...missing],
      };
    }
    for (const x of await o.online.signInsOut().catch(() => []))
      items['acc:' + x.source] = { session: x.session, account: x.account };
    return items;
  }
  /** what an item says, with the parts no device needs to compare left out (a playlist's songs as this device sees them) */
  const comparable = (key, v, resolve) =>
    key.startsWith('pl:') && v ? { ...v, tracks: v.tracks.map((r) => resolve(r) || o.library.refKey(r)) } : v;

  /** Stamp what changed here since the last look. Answers whether anything did. */
  async function detect() {
    const items = await snapshot();
    const resolve = o.library.refResolver();
    let changed = false;
    for (const [key, v] of Object.entries(items)) {
      const s = stamps[key];
      const h = hash(comparable(key, v, resolve));
      if (s && s.h === h) continue;
      stamps[key] = { t: tick(), d: me.id, h, v: key.startsWith('acc:') ? null : v };
      changed = true;
    }
    for (const [key, s] of Object.entries(stamps)) {
      if (key in items || s.h === hash(null) || key.startsWith('set:') || key.startsWith('dev:')) continue;
      // (a song this device does not have is not one it took out. What came from another device and could not be taken
      // here — a sign-in to a source this device does not have — was stamped as absent, and is passed over above)
      if ((key.startsWith('fav:') || key.startsWith('add:')) && !resolve(s.v)) continue;
      stamps[key] = { t: tick(), d: me.id, h: hash(null), v: null };
      changed = true;
    }
    // (this device among the devices once it is in a group; one it left or was taken out of says so, and stays so)
    if (group && !stamps['dev:' + me.id]) {
      stamps['dev:' + me.id] = { t: tick(), d: me.id, h: hash({ name: o.name() }), v: { name: o.name() } };
      changed = true;
    }
    if (changed) saveState();
    return changed;
  }

  /** The items to give another device (the sign-ins as they are now, never kept in the stamps' file). */
  async function outgoing() {
    const out = {};
    const signIns = new Map(
      (await o.online.signInsOut().catch(() => [])).map((x) => [x.source, { session: x.session, account: x.account }]),
    );
    for (const [key, s] of Object.entries(stamps)) {
      const v = key.startsWith('acc:') ? (s.h === hash(null) ? null : signIns.get(key.slice(4)) || null) : s.v;
      out[key] = { t: s.t, d: s.d, v };
    }
    return out;
  }

  /** Another device's items taken in: the later of each kept, and applied here. Answers whether anything changed. */
  async function merge(theirs) {
    const win = [];
    for (const [key, r] of Object.entries(theirs || {})) {
      if (!r || !Number.isFinite(r.t) || typeof r.d !== 'string' || !/^[a-z]{2,3}:/.test(key)) continue;
      if (after(r, stamps[key])) win.push([key, r]);
    }
    if (!win.length) return false;
    const resolve0 = o.library.refResolver();
    const patch = {};
    const keptLists = {};
    const lists = { favorites: [], added: [], playlists: [] };
    const refs = [];
    const signIns = [],
      signOuts = [];
    let left = false;
    for (const [key, r] of win) {
      const old = stamps[key]?.v;
      if (key.startsWith('set:')) {
        const k = key.slice(4);
        if (allowed(o.portable[k], r.v)) patch[k] = r.v;
      } else if (key.startsWith('th:') || key.startsWith('mo:')) {
        const list = key.startsWith('th:') ? 'themes' : 'motions';
        keptLists[list] ??= ((await o.kept.read(list).catch(() => null)) || []).slice();
        const id = key.slice(3);
        const at = keptLists[list].findIndex((x) => x?.id === id);
        if (r.v && typeof r.v === 'object' && r.v.id === id) {
          if (at >= 0) keptLists[list][at] = r.v;
          else keptLists[list].push(r.v);
        } else if (!r.v && at >= 0) keptLists[list].splice(at, 1);
      } else if (key.startsWith('fav:') || key.startsWith('add:')) {
        const ref = r.v || old;
        if (ref) refs.push(ref);
        (key.startsWith('fav:') ? lists.favorites : lists.added).push([ref, !!r.v]);
      } else if (key.startsWith('pl:')) {
        if (r.v) refs.push(...(r.v.tracks || []));
        lists.playlists.push([key.slice(3), r.v]);
      } else if (key.startsWith('acc:')) {
        if (r.v) signIns.push({ source: key.slice(4), session: r.v.session, account: r.v.account });
        else signOuts.push(key.slice(4));
      } else if (key === 'dev:' + me.id && !r.v) left = true;
    }
    // (the online songs among them catalogued first, then each ref found here)
    await o.library.syncApply({}, refs);
    const resolve = refs.length ? o.library.refResolver() : resolve0;
    const ids = (pairs) => pairs.map(([ref, on]) => [ref && resolve(ref), on]).filter(([id]) => id);
    await o.library.syncApply({
      favorites: ids(lists.favorites),
      added: ids(lists.added),
      playlists: lists.playlists.map(([gid, v]) => [
        gid,
        v && typeof v === 'object' && Array.isArray(v.tracks)
          ? { name: v.name, created: v.created, link: v.link, ids: v.tracks.map(resolve).filter(Boolean) }
          : null,
      ]),
    });
    for (const [list, value] of Object.entries(keptLists)) await o.kept.write(list, value);
    if (Object.keys(patch).length) o.saveSettings(patch);
    if (signIns.length) await o.online.signInsIn(signIns, { replace: true }).catch(() => {});
    for (const source of signOuts) await o.online.signOut(source).catch(() => {});
    for (const [key, r] of win) {
      const v = key.startsWith('acc:') ? null : r.v;
      stamps[key] = { t: r.t, d: r.d, h: key.startsWith('acc:') ? hash(null) : null, v };
      lastT = Math.max(lastT, r.t);
    }
    // (the hashes of what was applied, as this device now reads it: what it could not take is not a change of its own)
    const now = await snapshot();
    const resolveNow = o.library.refResolver();
    for (const [key] of win) {
      const value = key in now ? now[key] : null;
      stamps[key].h = hash(comparable(key, value, resolveNow));
    }
    saveState();
    if (Object.keys(patch).length || Object.keys(keptLists).length)
      o.send('sync:applied', { settings: Object.keys(patch), kept: keptLists });
    if (left) await leave(false);
    return true;
  }

  function allowed(spec, v) {
    if (!spec) return false;
    if (spec.kind === 'toggle') return typeof v === 'boolean';
    if (spec.kind === 'choice') return spec.options.includes(v);
    if (spec.kind === 'range') return typeof v === 'number' && v >= spec.min && v <= spec.max;
    return typeof v === 'string';
  }

  /* ---------- the devices ---------- */
  const members = () =>
    Object.entries(stamps)
      .filter(([k, s]) => k.startsWith('dev:') && s.v)
      .map(([k, s]) => ({ id: k.slice(4), name: String(s.v.name || '') }));
  function state() {
    const now = Date.now();
    return {
      on: !!group,
      me: me?.id || '',
      name: o.name(),
      devices: members()
        .filter((d) => d.id !== me?.id)
        .map((d) => {
          const n = near.get(d.id);
          return {
            id: d.id,
            name: d.name,
            near: !!n && now - n.seen < AWAY_MS,
            synced: n?.synced || 0,
            error: n?.error || null,
          };
        }),
      invite: invite ? { code: invite.code, until: invite.until } : null,
    };
  }
  const tell = () => o.send('sync:state', state());

  async function exchange(id) {
    const n = near.get(id);
    if (!group || !n?.port) return;
    try {
      const items = await locked(async () => (await detect(), outgoing()));
      const body = seal(group.key, { at: Date.now(), items }, `${group.id}|${me.id}`);
      const headers = { 'x-cadenza-group': group.id, 'x-cadenza-from': me.id, 'x-cadenza-port': String(port) };
      const r = await post(n, '/sync', headers, body);
      if (r.status !== 200) throw new Error('refused ' + r.status);
      const answer = unseal(group.key, r.body, `${group.id}|${id}`);
      await locked(() => merge(answer.items));
      n.synced = Date.now();
      n.error = null;
    } catch (e) {
      n.error = String(e.message || e).slice(0, 80);
    }
    tell();
  }
  async function exchangeAll() {
    const ids = [...near].filter(([id, n]) => Date.now() - n.seen < AWAY_MS && members().some((d) => d.id === id));
    await Promise.all(ids.map(([id]) => exchange(id)));
  }

  /** Something changed here: once things settle, told to the devices on the network. */
  function poke() {
    if (!group || !started) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(async () => {
      if (await locked(detect).catch(() => false)) await exchangeAll();
    }, SETTLE_MS);
  }

  /* ---------- the network ---------- */
  async function answer(req, res) {
    const url = new URL(req.url || '/', 'http://x');
    try {
      if (req.method === 'POST' && url.pathname === '/sync') {
        const from = String(req.headers['x-cadenza-from'] || '');
        if (!group || req.headers['x-cadenza-group'] !== group.id || !members().some((d) => d.id === from))
          return res.writeHead(403).end();
        const body = unseal(group.key, await readBody(req, MAX_BYTES), `${group.id}|${from}`);
        if (Math.abs(Date.now() - body.at) > SKEW_MS) return res.writeHead(409).end();
        const out = await locked(async () => {
          await detect();
          await merge(body.items);
          return seal(group.key, { at: Date.now(), items: await outgoing() }, `${group.id}|${me.id}`);
        });
        const n = near.get(from) || { seen: 0 };
        n.host = req.socket.remoteAddress?.replace(/^::ffff:/, '');
        n.port = Number(req.headers['x-cadenza-port']) || n.port || 0;
        n.seen = Date.now();
        n.synced = Date.now();
        n.error = null;
        near.set(from, n);
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(out);
        tell();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/join') return await welcome(req, res);
      res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  }

  /** A device asking to be added, with this device's code: given the group's key, sealed for it. */
  async function welcome(req, res) {
    const s = invite;
    const ask = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
    const given = Buffer.from(String(ask.proof || ''), 'base64');
    const right = s ? proofOf(s.code, String(ask.key || '')) : Buffer.alloc(32);
    if (!s || given.length !== right.length || !crypto.timingSafeEqual(given, right) || typeof ask.id !== 'string') {
      res.writeHead(403).end();
      if (s && ++s.tries >= MAX_TRIES) stopInvite();
      return;
    }
    const theirs = crypto.createPublicKey({ key: Buffer.from(ask.key, 'base64'), format: 'der', type: 'spki' });
    const mine = crypto.generateKeyPairSync('x25519');
    const k = pairKey(mine.privateKey, theirs, s.code);
    if (!group) await makeGroup();
    // (the new device among the devices, from now on: the others hear of it with the next exchange)
    await locked(async () => {
      stamps['dev:' + ask.id] = {
        t: tick(),
        d: me.id,
        h: hash({ name: String(ask.name || '').slice(0, 80) }),
        v: { name: String(ask.name || '').slice(0, 80) },
      };
      saveState();
    });
    const sealed = seal(k, { group: group.id, key: group.key.toString('base64'), id: me.id, name: o.name() }, 'join');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        k: mine.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        sealed: sealed.toString('base64'),
      }),
    );
    near.set(ask.id, {
      host: req.socket.remoteAddress?.replace(/^::ffff:/, ''),
      port: Number(ask.port) || 0,
      seen: Date.now(),
    });
    stopInvite();
    tell();
  }

  async function makeGroup() {
    group = { id: crypto.randomBytes(9).toString('base64url'), key: crypto.randomBytes(32) };
    await o.vault.save(VAULT, { id: group.id, key: group.key.toString('base64') });
    await listen();
  }

  function beacon(to) {
    if (!udp || !group) return;
    const msg = Buffer.from(JSON.stringify({ m: BEACON, g: group.id, id: me.id, port, b: to ? 0 : 1 }));
    if (to) udp.send(msg, DISCOVERY_PORT, to, () => {});
    else
      void Promise.resolve(o.addresses())
        .catch(() => [])
        .then((nets) => {
          for (const t of new Set(['255.255.255.255', ...(nets || []).map(broadcastOf)]))
            udp?.send(msg, DISCOVERY_PORT, t, () => {});
        });
  }
  function heard(msg, from) {
    const text = msg.toString();
    if (text === ASK) {
      if (invite)
        udp.send(Buffer.from(JSON.stringify({ m: ANSWER, name: o.name(), port })), from.port, from.address, () => {});
      return;
    }
    let v;
    try {
      v = JSON.parse(text);
    } catch {
      return;
    }
    if (v?.m !== BEACON || !group || v.g !== group.id || v.id === me.id || !Number.isInteger(v.port)) return;
    const n = near.get(v.id) || { synced: 0 };
    const fresh = !n.seen || Date.now() - n.seen > AWAY_MS;
    Object.assign(n, { host: from.address, port: v.port, seen: Date.now() });
    near.set(v.id, n);
    // (a device that has just come: it hears of this one at once, and the two exchange)
    if (v.b) beacon(from.address);
    if (fresh || Date.now() - n.synced > BEACON_MS * 2) void exchange(v.id);
    else tell();
  }

  /** Answer on the network: while this device is synced, or while it shows a code. */
  async function listen() {
    if (server) return;
    server = http.createServer((req, res) => void answer(req, res));
    server.headersTimeout = 10_000;
    server.requestTimeout = 60_000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '0.0.0.0', resolve);
    });
    port = server.address().port;
    try {
      await Promise.resolve(o.listening?.(true));
      const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      u.on('message', heard);
      u.on('error', () => {});
      await new Promise((resolve, reject) => {
        u.once('error', reject);
        u.bind(DISCOVERY_PORT, () => {
          u.setBroadcast(true);
          resolve();
        });
      });
      udp = u;
    } catch {
      /* found by address only */
    }
    beacon();
    beaconTimer = setInterval(() => beacon(), BEACON_MS);
    sweepTimer = setInterval(() => poke(), SWEEP_MS);
  }
  function quiet() {
    clearInterval(beaconTimer);
    clearInterval(sweepTimer);
    clearTimeout(settleTimer);
    server?.close();
    server?.closeAllConnections?.();
    server = null;
    try {
      udp?.close();
    } catch {
      /* closed */
    }
    udp = null;
    void Promise.resolve(o.listening?.(false)).catch(() => {});
  }

  function stopInvite() {
    clearTimeout(invite?.timer);
    invite = null;
    if (!group) quiet();
    tell();
  }

  /* ---------- what the page asks ---------- */
  return {
    async start() {
      try {
        const saved = JSON.parse(await fs.promises.readFile(stateFile, 'utf8'));
        me = saved.me;
        stamps = saved.stamps || {};
      } catch {
        /* first run */
      }
      me ??= { id: crypto.randomBytes(9).toString('base64url') };
      for (const s of Object.values(stamps)) lastT = Math.max(lastT, s.t || 0);
      const g = await o.vault.read(VAULT).catch(() => null);
      if (g?.id && g.key) group = { id: g.id, key: Buffer.from(g.key, 'base64') };
      started = true;
      saveState();
      o.library.onListsChanged(poke);
      if (group) {
        await listen().catch((e) => console.warn('[sync] listen', e.message));
        poke();
      }
    },
    poke,
    state,
    /** Show a code another device is added with (null: stop showing it). */
    async invite(on) {
      if (!on) return stopInvite(), null;
      await listen();
      clearTimeout(invite?.timer);
      invite = {
        code: String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'),
        tries: 0,
        until: Date.now() + INVITE_MS,
        timer: setTimeout(stopInvite, INVITE_MS),
      };
      tell();
      return {
        code: invite.code,
        until: invite.until,
        addrs: (await o.addresses().catch(() => [])).map((a) => `${a.address}:${port}`),
      };
    },
    /** The devices showing a code on this device's networks: { name, addr }[]. */
    async nearby() {
      const nets = (await Promise.resolve(o.addresses()).catch(() => [])) || [];
      const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const found = new Map();
      u.on('message', (msg, from) => {
        try {
          const v = JSON.parse(msg.toString());
          if (v?.m === ANSWER && Number.isInteger(v.port) && !(invite && v.port === port))
            found.set(`${from.address}:${v.port}`, {
              name: String(v.name || from.address).slice(0, 80),
              addr: `${from.address}:${v.port}`,
            });
        } catch {
          /* not ours */
        }
      });
      u.on('error', () => {});
      try {
        await new Promise((resolve, reject) => {
          u.once('error', reject);
          u.bind(0, resolve);
        });
        u.setBroadcast(true);
        for (const t of new Set(['255.255.255.255', ...nets.map(broadcastOf)]))
          u.send(Buffer.from(ASK), DISCOVERY_PORT, t, () => {});
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } finally {
        try {
          u.close();
        } catch {
          /* closed */
        }
      }
      return [...found.values()];
    },
    /** Join the devices of the one at `addr` showing `code`: this device takes their settings and lists, and gives them
     *  what only it has. { ok } or { ok: false, why }. */
    async join(addr, code) {
      const at = parseAddress(addr);
      code = String(code || '').replace(/\s+/g, '');
      if (!at) return { ok: false, why: 'address' };
      if (!/^\d{6}$/.test(code)) return { ok: false, why: 'code' };
      await listen();
      const mine = crypto.generateKeyPairSync('x25519');
      const key = mine.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      let r;
      try {
        r = await post(
          at,
          '/join',
          { 'content-type': 'application/json' },
          Buffer.from(
            JSON.stringify({ key, proof: proofOf(code, key).toString('base64'), id: me.id, name: o.name(), port }),
          ),
        );
      } catch {
        if (!group) quiet();
        return { ok: false, why: 'network' };
      }
      if (r.status === 403) return { ok: false, why: 'code' };
      if (r.status !== 200) return { ok: false, why: 'network' };
      let given;
      try {
        const a = JSON.parse(r.body.toString('utf8'));
        const theirs = crypto.createPublicKey({ key: Buffer.from(a.k, 'base64'), format: 'der', type: 'spki' });
        given = unseal(pairKey(mine.privateKey, theirs, code), Buffer.from(a.sealed, 'base64'), 'join');
      } catch {
        return { ok: false, why: 'format' };
      }
      await locked(async () => {
        group = { id: given.group, key: Buffer.from(given.key, 'base64') };
        await o.vault.save(VAULT, { id: group.id, key: given.key });
        // (joining, this device takes the others' settings and lists: its own stamps date from before any of theirs;
        // what only it has still reaches them)
        await detect();
        for (const s of Object.values(stamps)) s.t = 0;
        stamps['dev:' + me.id] = { t: tick(), d: me.id, h: hash({ name: o.name() }), v: { name: o.name() } };
        stamps['dev:' + given.id] = {
          t: 0,
          d: '',
          h: hash({ name: given.name }),
          v: { name: String(given.name || '') },
        };
        saveState();
      });
      near.set(given.id, { host: at.host, port: at.port, seen: Date.now(), synced: 0 });
      beacon();
      await exchange(given.id);
      tell();
      return { ok: true };
    },
    /** Exchange with every device on the network now. */
    async now() {
      beacon();
      await locked(detect);
      await exchangeAll();
      return state();
    },
    /** Take a device out of the devices (this one: this device leaves them). */
    async remove(id) {
      if (!group) return state();
      if (id === me.id) return leave(true);
      await locked(async () => {
        stamps['dev:' + id] = { t: tick(), d: me.id, h: hash(null), v: null };
        saveState();
      });
      // (the device taken out hears it first, while it is still near: it is not among the devices any more after)
      await exchange(id);
      near.delete(id);
      await exchangeAll();
      tell();
      return state();
    },
    close() {
      quiet();
      return writing ?? Promise.resolve();
    },
  };

  /** This device out of the devices: the key forgotten; what it has stays. `tellOthers`: the others hear first. */
  async function leave(tellOthers) {
    if (tellOthers) {
      await locked(async () => {
        stamps['dev:' + me.id] = { t: tick(), d: me.id, h: hash(null), v: null };
        saveState();
      });
      await exchangeAll();
    }
    group = null;
    near.clear();
    for (const k of Object.keys(stamps)) if (k.startsWith('dev:')) delete stamps[k];
    saveState();
    await o.vault.remove(VAULT).catch(() => {});
    if (!invite) quiet();
    tell();
    return state();
  }
}

module.exports = { createDeviceSync };
