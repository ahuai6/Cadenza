// What can be done with a source's playlist (keep it in the library: followed, or copied once), with a playlist
// followed from a source (sync it, stop following it), and with one song in several places (which version plays,
// telling one apart, or saying songs are one). Following and syncing: electron/playlist-sync.cjs.
import { tx } from '../../i18n';
import { Lib } from '../bridge';
import { lib, toast, trackOf } from '../state';
import { followList, keepVersions, sourceName, syncPlaylist, versionsOf } from '../online';
import { define } from './registry';

/** the library's playlist following this source's playlist, if any */
const following = (source: string, list: string) =>
  lib.get().playlists.find((p) => p.link?.source === source && p.link.list === list);

/* ---------- a source's playlist ---------- */
define({
  id: 'remoteList.follow',
  on: 'remoteList',
  section: 'collect',
  icon: 'refresh',
  label: () => tx('s.ol.follow'),
  when: (t) => !following(t.source, t.list),
  run: (t) => followList(t.source, t.list, t.name, true),
});
define({
  id: 'remoteList.sync',
  on: 'remoteList',
  section: 'collect',
  icon: 'refresh',
  label: () => tx('s.pl.sync'),
  // (followed already: synced again from here as from the library's playlist)
  when: (t, h) => !!following(t.source, t.list) && !!h.confirm,
  run: (t, h) => {
    const p = following(t.source, t.list);
    if (p) return syncPlaylist(p, h.confirm!);
  },
});
define({
  id: 'remoteList.copy',
  on: 'remoteList',
  section: 'collect',
  icon: 'plus',
  label: () => tx('s.ol.copy'),
  run: (t) => followList(t.source, t.list, t.name, false),
});

/* ---------- a playlist followed from a source ---------- */
const linkOf = (id: string) => lib.get().playlists.find((p) => p.id === id && p.link);
define({
  id: 'playlist.sync',
  on: 'playlist',
  section: 'collect',
  icon: 'refresh',
  label: () => tx('s.pl.sync'),
  when: (t, h) => !!linkOf(t.id) && !!h.confirm,
  run: (t, h) => {
    const p = linkOf(t.id);
    if (p) return syncPlaylist(p, h.confirm!);
  },
});
define({
  id: 'playlist.unlink',
  on: 'playlist',
  section: 'collect',
  icon: 'close',
  label: () => tx('s.pl.unlink'),
  when: (t) => !!linkOf(t.id),
  run: async (t) => {
    if (await Lib?.playlist('unlink', t.id)) toast(tx('s.pl.unlink.done', { name: t.name }));
  },
});

/* ---------- one song in several places: the library and sources (electron/versions.cjs) ---------- */
/** where a song is, as the listener knows it: the library's file, or its source's name */
const placeOf = (id: string) => trackOf(id)?.origin?.source ?? 'local';
const placeName = (id: string) => (placeOf(id) === 'local' ? tx('s.twin.local') : sourceName(placeOf(id)));
define({
  id: 'track.version',
  on: 'track',
  section: 'play',
  icon: 'disc',
  label: () => tx('s.twin.version'),
  when: (t) => (versionsOf(t.track.id)?.members.filter((m) => trackOf(m)).length ?? 0) > 1,
  sub: (t) => {
    const v = versionsOf(t.track.id)!;
    // (none chosen: each version plays itself — this one, here)
    const playing = v.chosen ?? t.track.id;
    // (a group the home page found is kept first: the library's lead may differ from the page's, so the version is
    // named by itself — the lead chosen is none chosen)
    const choose = async (m: string) => {
      if (!(await keepVersions(v))) return toast(tx('s.twin.merge.no'));
      await Lib?.twin(m, 'version', m);
    };
    return v.members
      .filter((m) => trackOf(m))
      .map((m) => ({ label: placeName(m), icon: m === playing ? 'check' : undefined, run: () => void choose(m) }));
  },
});
define({
  id: 'track.unpair',
  on: 'track',
  section: 'remove',
  icon: 'close',
  label: () => tx('s.twin.unpair'),
  when: (t) => !!versionsOf(t.track.id),
  run: async (t) => {
    const v = versionsOf(t.track.id)!;
    if ((await keepVersions(v)) && (await Lib?.twin(t.track.id, 'unpair'))) toast(tx('s.twin.unpair.done'));
  },
});
define({
  id: 'tracks.merge',
  on: 'tracks',
  section: 'make',
  icon: 'disc',
  label: () => tx('s.twin.merge'),
  // (songs from different places — one from the library, one from each source — not one song already)
  when: (t) => {
    if (t.ids.length < 2 || t.ids.length > 8 || !t.ids.every((id) => trackOf(id))) return false;
    const lead = versionsOf(t.ids[0])?.lead;
    if (lead && t.ids.every((id) => versionsOf(id)?.lead === lead)) return false;
    return new Set(t.ids.map(placeOf)).size === t.ids.length;
  },
  run: async (t) => {
    toast(tx((await Lib?.twin(t.ids, 'merge')) ? 's.twin.merge.done' : 's.twin.merge.no'));
  },
});
