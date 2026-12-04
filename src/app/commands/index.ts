// The commands: the registry, with every command defined (importing this is what defines them).
import './library';
import './online';
export { applies, commandsFor, label, menuFor, run, setHost, type Host, type Target } from './registry';
export { addToPlaylist, renamePlaylist } from './library';
