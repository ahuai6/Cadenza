// Once, on the first start: where the online sources are turned on. The online page is in the title bar only once a
// source is on, so nothing on screen would otherwise say they are there (the listener's wish, 4.0.0). A small card
// under the settings button; closed by its own button, a click elsewhere or Escape, or by going to the settings, and
// never shown again — nor once a source is on.
import { useEffect, useState } from 'react';
import { tx } from '../../i18n';
import { ui, settings, useStore, remember, keep } from '../state';
import { online } from '../online';
import { Button, IconButton, Popover } from '../ui/kit';
import { go } from '../actions/boot';
import s from './OnlineHint.module.css';

/** how long after the start the card comes: the library is drawn first, and the card does not arrive with it */
const DUE_MS = 1600;
/** the most frames the settings page is waited for before its group is scrolled to */
const SEEK_FRAMES = 60;
const SEEN = 'onlineHint';

/** Open the settings at their accounts and sources (Settings.tsx, the group whose id is "online"). */
function openOnlineSettings() {
  go('settings');
  let frames = 0;
  const seek = () => {
    const group = document.querySelector<HTMLElement>('[data-group="online"]');
    if (group)
      group.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    else if (++frames < SEEK_FRAMES) requestAnimationFrame(seek);
  };
  requestAnimationFrame(seek);
}

export function OnlineHint({ anchor }: { anchor: React.RefObject<HTMLElement | null> }) {
  // (the sources are read from the host at the start: none listed yet means not read yet, not none on)
  const hints = useStore(settings, (x) => x.hints === true),
    known = useStore(online, (x) => x.sources.length > 0),
    anyOn = useStore(online, (x) => x.sources.some((src) => src.on)),
    page = useStore(ui, (x) => x.page),
    clear = useStore(ui, (x) => x.layer === 'none'),
    [seen, setSeen] = useState(() => remember(SEEN, false)),
    [due, setDue] = useState(false);
  const done = () => {
    keep(SEEN, true);
    setSeen(true);
  };
  useEffect(() => {
    const t = setTimeout(() => setDue(true), DUE_MS);
    return () => clearTimeout(t);
  }, []);
  // (a source turned on, or the settings opened, by whatever way: the card has nothing left to say)
  useEffect(() => {
    if (!seen && (anyOn || (due && page === 'settings'))) done();
  }, [anyOn, due, page, seen]);
  const open = hints && due && known && !seen && !anyOn && page !== 'settings' && clear;
  return (
    <Popover open={open} anchor={anchor} onClose={done} label={tx('s.ol.hint')} width={300}>
      <div className={s.hint} data-test="online-hint">
        <header>
          <b>{tx('s.ol.hint')}</b>
          <IconButton n="close" size="sm" label={tx('s.close')} onClick={done} />
        </header>
        <p>{tx('s.ol.hint.d')}</p>
        <Button
          kind="primary"
          size="sm"
          icon="settings"
          onClick={() => {
            done();
            openOnlineSettings();
          }}
        >
          {tx('s.openSettings')}
        </Button>
      </div>
    </Popover>
  );
}
