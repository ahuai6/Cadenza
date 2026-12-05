// The window's own buttons (small window on top, full screen, minimise, maximise, close): the title bar's, and the
// playing page's own bar's while the page covers the window.
import { tx } from '../../i18n';
import { winOp } from '../bridge';
import { ui, useStore } from '../state';
import { Icon } from '../ui/icons';

export function WindowButtons({ className }: { className?: string }) {
  const st = useStore(ui, (x) => x.win);
  // (a host with no window of its own to work: no buttons)
  if (!winOp) return null;
  const op = winOp;
  return (
    <div className={className}>
      {/* the small window on top: the app stays in the foreground (Windows throttles a background app's Bluetooth audio) */}
      <button
        type="button"
        aria-pressed={!!st.mini}
        title={tx(st.mini ? 's.unmini' : 's.mini')}
        aria-label={tx(st.mini ? 's.unmini' : 's.mini')}
        onClick={() => op('mini')}
      >
        <Icon n="pip" size={16} />
      </button>
      <button
        type="button"
        title={tx(st.full ? 's.unfullscreen' : 's.fullscreen')}
        aria-label={tx(st.full ? 's.unfullscreen' : 's.fullscreen')}
        onClick={() => op('full')}
      >
        <Icon n={st.full ? 'unfull' : 'full'} size={16} />
      </button>
      {!st.full && (
        <>
          <button type="button" title={tx('s.min')} aria-label={tx('s.min')} onClick={() => op('min')}>
            <Icon n="min" size={16} />
          </button>
          <button
            type="button"
            title={tx(st.max ? 's.restore' : 's.max')}
            aria-label={tx(st.max ? 's.restore' : 's.max')}
            onClick={() => op('max')}
          >
            <Icon n={st.max ? 'restore' : 'max'} size={15} />
          </button>
          <button type="button" data-close title={tx('s.quit')} aria-label={tx('s.quit')} onClick={() => op('close')}>
            <Icon n="close" size={16} />
          </button>
        </>
      )}
    </div>
  );
}
