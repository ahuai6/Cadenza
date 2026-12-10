// The same song in several places: a file of the library and the same recording on one or more online sources, or the
// same recording on several sources with no file at all (2026-12-08, the listener: merging is not only a library song
// and its twin from a followed playlist). Kept in the library's `twins` map (library.cjs), keyed by the group's lead —
// the library's song when there is one, else the version that came first:
//
//   db.twins[lead] = { online?, others?: [ids], version?: 'online' | id, apart?: [ids] }
//
// `online` is the version a followed playlist pairs with a library song (playlist-sync.cjs pairUp; the shape of
// 4.0.0-alpha.34), `others` every further version, `version` the one chosen to play ('online' as before: `online`), and
// `apart` the songs told apart from this one (`apart` may stand alone, on a song in no group). A song is in one group
// at most, and a group holds one version from each place (the library counts as one place).
//
// Two songs are taken for the same recording by what they say of themselves: the same title, an artist in common, and
// lengths within TWIN_SECONDS — and only where exactly one group or song fits, so that nothing is merged on a guess.

/** two recordings further apart in length than this are not the same one (seconds) */
const TWIN_SECONDS = 3;

/** a name as compared: its letters and digits, in lower case */
const nameKey = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
/** the artists named in a credit, each as compared */
const artistKeys = (s) =>
  String(s || '')
    .split(/\s*(?:[/,;&、，／＆]|\bfeat\.?|\bft\.)\s*/i)
    .map(nameKey)
    .filter(Boolean);

/** Whether two songs ({ title, artist, duration }) say they are the same recording. */
function sameSong(a, b) {
  const k = nameKey(a.title);
  if (!k || k !== nameKey(b.title)) return false;
  const artists = artistKeys(b.artist);
  if (!artistKeys(a.artist).some((x) => artists.includes(x))) return false;
  return !a.duration || !b.duration || Math.abs(a.duration - b.duration) <= TWIN_SECONDS;
}

/** a group's songs, its lead first */
const membersOf = (lead, entry) => [lead, ...(entry?.online ? [entry.online] : []), ...(entry?.others || [])];
/** whether an entry makes a group (more than its lead) */
const isGroup = (entry) => !!(entry?.online || entry?.others?.length);

/** Each grouped song's lead: { [song]: lead }. */
function leadsOf(twins) {
  const out = new Map();
  for (const [lead, entry] of Object.entries(twins)) {
    if (!isGroup(entry)) continue;
    for (const id of membersOf(lead, entry)) out.set(id, lead);
  }
  return out;
}

/** whether two songs were told apart (either way round) */
const toldApart = (twins, a, b) =>
  !!(Object.hasOwn(twins, a) && twins[a].apart?.includes(b)) ||
  !!(Object.hasOwn(twins, b) && twins[b].apart?.includes(a));

/**
 * The groups these songs make, with the groups there are: songs ({ id, place, title, artist, duration }, `place` the
 * library's 'local' or a source's id) are taken into the groups and ungrouped songs they fit — all of them, when no two
 * of those hold a version from the same place, none holds one from the song's own place, and none of their songs was
 * told apart from it (two versions from one place fitting is a guess, and nothing is merged on a guess). Answers the
 * groups that changed or came to be, each as its songs: [[id, …], …] (an existing group with all its songs, and the
 * new). Songs not given are left as they are; the result is the same whatever the order of `songs`.
 */
function groupUp(songs, twins) {
  const info = new Map(songs.map((s) => [s.id, s]));
  const leads = leadsOf(twins);
  /** the songs of each group as it grows, by a key: its lead, or the first song of a new one */
  const groups = new Map();
  const keyOf = new Map();
  for (const [id, lead] of leads) {
    keyOf.set(id, lead);
    if (!groups.has(lead)) groups.set(lead, new Set());
    groups.get(lead).add(id);
  }
  const membersAt = (key) => groups.get(key) || new Set([key]);
  const placesAt = (key) => [...membersAt(key)].map((id) => info.get(id)?.place).filter(Boolean);
  const byTitle = new Map();
  for (const s of songs) {
    const k = nameKey(s.title);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(s);
  }
  const changed = new Set();
  // (the library's songs first, then by id: the same answer for the same songs, whatever order they came in)
  const order = [...songs].sort(
    (a, b) => Number(b.place === 'local') - Number(a.place === 'local') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const s of order) {
    if (keyOf.has(s.id)) continue;
    const targets = new Set();
    for (const t of byTitle.get(nameKey(s.title)) || []) {
      if (t.id === s.id || t.place === s.place || !sameSong(s, t)) continue;
      targets.add(keyOf.get(t.id) ?? t.id);
    }
    if (!targets.size) continue;
    const places = [s.place, ...[...targets].flatMap(placesAt)];
    if (new Set(places).size !== places.length) continue;
    const members = [s.id, ...[...targets].flatMap((key) => [...membersAt(key)])];
    if (members.some((a, i) => members.slice(i + 1).some((b) => toldApart(twins, a, b)))) continue;
    // (the key kept: a group's lead before a song's own id, then the first by id)
    const [key] = [...targets].sort((a, b) => Number(leads.has(b)) - Number(leads.has(a)) || (a < b ? -1 : 1));
    for (const other of targets)
      if (other !== key) {
        groups.delete(other);
        changed.delete(other);
      }
    const set = new Set(members);
    groups.set(key, set);
    for (const m of set) keyOf.set(m, key);
    changed.add(key);
  }
  return [...changed].map((key) => [...groups.get(key)]);
}

module.exports = { TWIN_SECONDS, nameKey, artistKeys, sameSong, membersOf, isGroup, leadsOf, toldApart, groupUp };
