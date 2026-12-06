// The one song read with its drum stem: the playing one, while the effect lyrics show it in a theme whose picture reads
// its drum hits (render/engines.ts styleReadsDrums: Tempera's ink flash). Every other reading takes the beats alone —
// as Folia does, which separates only the track an effect on the screen reads (4.0.0, the listener: the whole library
// was separated, 4-30 s a song). The picture is watched as it is drawn: once it is not, the song is let go.
import { styleReadsDrums } from '../../engine';
import { engine } from './stage';
import { setDrumsFor } from './analysis';

/** how long after the last frame of such a picture its song is let go (the effect lyrics closed, the theme changed) */
const LET_GO_MS = 2000;
let letGo = 0;
let seen: { style: unknown; reads: boolean } | null = null;
engine.on('frame', () => {
  const s = engine.session;
  if (!s || engine.view !== 'effect') return;
  // (styles are replaced, never changed in place: read once per style)
  if (seen?.style !== s.style) seen = { style: s.style, reads: styleReadsDrums(s.style) };
  const stems = s.analysis?.stems;
  if (!seen.reads || stems === 'drums' || stems === 'drumless') return;
  setDrumsFor(s.spec.key);
  clearTimeout(letGo);
  letGo = window.setTimeout(() => setDrumsFor(null), LET_GO_MS);
});
