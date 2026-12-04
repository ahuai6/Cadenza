// What can be done with a source's playlist (keep it in the library: followed, or copied once), with a playlist
// followed from a source (sync it, stop following it), and with a library song that has a twin on a source (which of
// them plays, or telling them apart). Following and syncing: electron/playlist-sync.cjs.
import { tx } from '../../i18n';
import { Lib } from '../bridge';
import { lib, toast, trackOf } from '../state';
import { followList, sourceName, syncPlaylist } from '../online';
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

/* ---------- a library song with a twin on a source ---------- */
const twinOf = (id: string) => lib.get().twins?.[id];
define({
  id: 'track.version',
  on: 'track',
  section: 'play',
  icon: 'disc',
  label: () => tx('s.twin.version'),
  when: (t) => !!twinOf(t.track.id) && !!trackOf(twinOf(t.track.id)!.online),
  sub: (t) => {
    const twin = twinOf(t.track.id)!;
    const source = trackOf(twin.online)?.origin?.source ?? '';
    const choose = (v: 'online' | 'local') => () => void Lib?.twin(t.track.id, 'version', v);
    return [
      { label: tx('s.twin.local'), icon: twin.version ? undefined : 'check', run: choose('local') },
      { label: sourceName(source), icon: twin.version === 'online' ? 'check' : undefined, run: choose('online') },
    ];
  },
});
define({
  id: 'track.unpair',
  on: 'track',
  section: 'remove',
  icon: 'close',
  label: () => tx('s.twin.unpair'),
  when: (t) => !!twinOf(t.track.id),
  run: async (t) => {
    if (await Lib?.twin(t.track.id, 'unpair')) toast(tx('s.twin.unpair.done'));
  },
});
