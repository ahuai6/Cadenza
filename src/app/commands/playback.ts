// The player's own commands: play or pause, the song before and after, how the queue moves on. Every control that
// does one of these — the classic player's buttons, the space's player card, the media keys, a keyboard shortcut —
// runs the command; none calls the player itself.
import { tx } from '../../i18n';
import { MODES, MODE_ICON, next, player, prev, setMode, toggle } from '../playback/player';
import { define } from './registry';

/** The player as a command's target (it has nothing more to say: the commands read the player's state). */
export const PLAYER = { kind: 'player' } as const;

const playing = () => player.get().intent;

define({
  id: 'player.toggle',
  on: 'player',
  section: 'play',
  icon: () => (playing() ? 'pause' : 'play'),
  label: () => tx(playing() ? 's.pause' : 's.play'),
  keys: ['Space', 'MediaPlayPause'],
  run: () => toggle(),
});
define({
  id: 'player.prev',
  on: 'player',
  section: 'play',
  icon: 'prev',
  label: () => tx('s.prev'),
  keys: ['MediaTrackPrevious'],
  run: () => prev(),
});
define({
  id: 'player.next',
  on: 'player',
  section: 'play',
  icon: 'next',
  label: () => tx('s.next'),
  keys: ['MediaTrackNext'],
  run: () => next(),
});
define({
  id: 'player.mode',
  on: 'player',
  section: 'play',
  icon: () => MODE_ICON[player.get().mode],
  label: () => tx('s.mode.' + player.get().mode),
  // (one press steps to the next way: in order, round)
  run: () => {
    const m = player.get().mode;
    setMode(MODES[(MODES.indexOf(m) + 1) % MODES.length]);
  },
});
