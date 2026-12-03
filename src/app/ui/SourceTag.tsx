// Where an online song comes from, beside its quality: the source's short name, with a dot once it is kept on this
// computer (cached: it plays without asking the source again). Nothing for a library song.
import { tx } from '../../i18n';
import type { Track } from '../bridge';
import { sourceName } from '../online';
import s from './SourceTag.module.css';

export function SourceTag({ t, look = 'text' }: { t: Track; look?: 'text' | 'glass' }) {
  if (!t.origin) return null;
  // (whole on this computer: not one never fetched, let go from the cache, or still arriving)
  const kept = !t.remote && !t.origin.gone && !t.origin.arriving;
  const what = [
    sourceName(t.origin.source),
    t.origin.arriving ? tx('s.ol.arriving') : kept && tx('s.ol.kept'),
    t.origin.offline && tx('s.ol.offlineTag'),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span
      className={s.src}
      data-source=""
      data-look={look}
      data-kept={kept || undefined}
      title={what}
      aria-label={what}
    >
      {tx('s.ol.' + t.origin.source + '.short')}
    </span>
  );
}
