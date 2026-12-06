// What can be done with one of the listener's own themes from its card's menu, without choosing it first (4.0.0, the
// listener): rename it, delete it. Both change what is saved, so both are the edit mode's, as the theme page's own
// buttons are.
import { tx } from '../../i18n';
import { toast } from '../state';
import { deleteTheme, renameTheme } from '../themes';
import { player } from '../playback/player';
import { editSong } from '../playback/song-data';
import { define } from './registry';

/** the song open on the theme it acts on: its style follows (its name, or no longer being that theme) */
const shownOn = (id: string) => player.get().session?.style.id === id;
define({
  id: 'theme.rename',
  on: 'theme',
  section: 'collect',
  icon: 'type',
  editing: true,
  label: () => tx('s.rename'),
  when: (_t, h) => !!h.ask,
  run: async (t, h) => {
    const n = (await h.ask!(tx('s.rename'), tx('th.name'), t.name))?.trim();
    if (!n || n === t.name) return;
    renameTheme(t.id, n);
    if (shownOn(t.id))
      editSong((x) => {
        x.style.name = n;
      });
  },
});
define({
  id: 'theme.delete',
  on: 'theme',
  section: 'remove',
  icon: 'trash',
  danger: true,
  editing: true,
  label: () => tx('th.del'),
  // (asked first where the interface can ask: a theme is the listener's own work, and nothing brings it back)
  run: async (t, h) => {
    if (
      h.confirm &&
      !(await h.confirm(tx('th.deleteAsk', { name: t.name }), tx('th.deleteText'), tx('s.delete'), true))
    )
      return;
    deleteTheme(t.id);
    if (shownOn(t.id))
      editSong((x) => {
        x.style.id = null;
        x.style.name = '';
      });
    toast(tx('th.deleted', { name: t.name }));
  },
});
