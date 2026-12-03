// Where an online song comes from, beside its quality: the source's short name, with a dot once it is kept on this
// computer (cached: it plays without asking the source again). Nothing for a library song.
import { tx } from '../../i18n';
import type { Track } from '../bridge';
import { sourceName } from '../online';
import s from './SourceTag.module.css';

export function SourceTag({ t, look = 'text' }: { t: Track; look?: 'text' | 'glass' }) {
  if (!t.origin) return null;
  const kept = !t.remote;
  const what = [sourceName(t.origin.source), kept && tx('s.ol.kept')].filter(Boolean).join(' · ');
  return (
    <span className={s.src} data-look={look} data-kept={kept || undefined} title={what} aria-label={what}>
      {tx('s.ol.' + t.origin.source + '.short')}
    </span>
  );
}
