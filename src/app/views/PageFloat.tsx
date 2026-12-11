// Two round buttons at the foot of the page's right edge, over what scrolls: back to the top (once the page is scrolled
// a screen down), and to the playing song (when a list on the page has it and its row is out of view). Each comes in
// only while it would do something.
import { useEffect, useState } from 'react';
import { tx } from '../../i18n';
import { ui, lib, useStore } from '../state';
import { player } from '../playback/player';
import { Icon } from '../ui/icons';
import { locatePlaying, playingPlace } from './Library';
import s from './PageFloat.module.css';

/** how far the page is scrolled before the way back up is offered: a third of a screen (it was most of one, and on a
 *  short page that came only near its end — 4.0.0-alpha.24) */
const AWAY = 0.33;

export function PageFloat({ scroller }: { scroller: React.RefObject<HTMLElement | null> }) {
  const [up, setUp] = useState(false),
    [toSong, setToSong] = useState(false);
  const page = useStore(ui, (x) => x.page),
    open = useStore(ui, (x) => x.layer === 'none');
  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    let frame = 0,
      settle = 0;
    const read = () => {
      frame = 0;
      // (nothing to offer while the page is covered — the playing page, the poster wall —: read again when it is not)
      if (ui.get().layer !== 'none' || ui.get().page === 'wall') return;
      setUp(sc.scrollTop > sc.clientHeight * AWAY);
      setToSong(playingPlace() === 'away');
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    // (a change of page, shelf or song: read again once the page has turned)
    const soon = () => {
      later();
      clearTimeout(settle);
      settle = window.setTimeout(later, 450);
    };
    read();
    sc.addEventListener('scroll', later, { passive: true });
    const offs = [
      ui.subscribe((a, b) => {
        if (
          a.page !== b.page ||
          a.section !== b.section ||
          a.detail !== b.detail ||
          a.search !== b.search ||
          a.layer !== b.layer
        )
          soon();
      }),
      player.subscribe((a, b) => {
        if (a.id !== b.id) soon();
      }),
      // (the library's own changes only once they settle: the rhythm read in the background changes it several times a
      // second, and each read here lays the page out)
      lib.subscribe((a, b) => {
        if (a.tracks !== b.tracks || a.favorites !== b.favorites || a.playlists !== b.playlists) {
          clearTimeout(settle);
          settle = window.setTimeout(later, 450);
        }
      }),
    ];
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      sc.removeEventListener('scroll', later);
      offs.forEach((off) => off());
    };
  }, [scroller]);
  if (page === 'workshop') return null;
  return (
    <div className={s.float} inert={!open} data-test="page-float">
      <button
        type="button"
        className={s.btn}
        data-shown={toSong || undefined}
        tabIndex={toSong ? 0 : -1}
        aria-hidden={!toSong || undefined}
        aria-label={tx('s.locate')}
        title={tx('s.locate')}
        onClick={locatePlaying}
      >
        <Icon n="locate" size={18} />
      </button>
      <button
        type="button"
        className={s.btn}
        data-shown={up || undefined}
        tabIndex={up ? 0 : -1}
        aria-hidden={!up || undefined}
        aria-label={tx('s.toTop')}
        title={tx('s.toTop')}
        data-test="to-top"
        onClick={() => toTop(scroller.current)}
      >
        <Icon n="chevronUp" size={18} />
      </button>
    </div>
  );
}
/** Back to the top of the page, smoothly unless motion is reduced. */
export function toTop(sc: HTMLElement | null) {
  sc?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
