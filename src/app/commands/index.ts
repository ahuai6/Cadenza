// The commands: the registry, with every command defined (importing this is what defines them).
import './library';
import './online';
import './playback';
import './themes';
export {
  applies,
  commandForKey,
  commandsFor,
  iconOf,
  label,
  menuFor,
  run,
  setHost,
  type Host,
  type Target,
  type Where,
} from './registry';
export { PLAYER } from './playback';
export { addToPlaylist, renamePlaylist } from './library';
