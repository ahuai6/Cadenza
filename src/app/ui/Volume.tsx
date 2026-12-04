// The app's music volume, for either interface (4.0.0-alpha.33: the space has it too): the slider over the one volume
// the player keeps, or, where Hi-Fi plays bit-perfect, a note that the DAC or the amplifier sets it. Each interface
// gives its own look by class names; what it does is the same.
import { tx } from '../../i18n';
import { player, setVolume } from '../playback/player';
import { settings, useStore } from '../state';
import { Icon } from './icons';
import { kit } from './kit';

export function Volume({
  className,
  fixedClassName,
  size = 17,
}: {
  className?: string;
  fixedClassName?: string;
  size?: number;
}) {
  const v = useStore(player, (x) => x.volume),
    route = useStore(player, (x) => x.route),
    fixedVol = useStore(settings, (x) => x.fixedVolume);
  // bit-perfect output: the volume belongs to the DAC or the amplifier
  if (route === 'hifi' && fixedVol !== false)
    return (
      <span className={fixedClassName} title={tx('s.volFixed')} data-test="volume-fixed">
        <Icon n="volume" size={size} />
        DAC
      </span>
    );
  return (
    <label className={className} title={tx('s.volume')}>
      <Icon n={v > 0 ? 'volume' : 'mute'} size={size} />
      <input
        type="range"
        className={kit.range}
        min="0"
        max="1"
        step="0.01"
        value={v}
        style={{ ['--p' as string]: `${v * 100}%` }}
        onChange={(e) => setVolume(+e.target.value)}
        aria-label={tx('s.volume')}
        data-test="volume"
      />
    </label>
  );
}
