// Once a source is connected: whether to sync the account's playlists to the library (the listener's wish, 4.0.0). Not
// syncing leaves them on the online page as they are. Syncing asks which: none is chosen for the listener — each one
// picked is followed (electron/playlist-sync.cjs: synced again when asked), as "Sync to library" on one does.
import { useEffect, useState } from 'react';
import { tx } from '../../i18n';
import type { OnlineList } from '../bridge';
import { lib, useStore } from '../state';
import { followLists, isFollowed, OnlineError, playlists, sourceName, whyText } from '../online';
import { Button, Check, Note } from './kit';
import { DialogHead, addDialogs, closeDialog } from './dialogs';
import d from './dialogs.module.css';
import s from './OnlineSyncAsk.module.css';

function SyncAskDialog({ m }: { m: { source: string } }) {
  const name = sourceName(m.source);
  const [step, setStep] = useState<'ask' | 'pick'>('ask'),
    [lists, setLists] = useState<OnlineList[] | null>(null),
    [why, setWhy] = useState(''),
    [picked, setPicked] = useState<Set<string>>(() => new Set()),
    [busy, setBusy] = useState(false);
  // (the library's playlists change as each one is followed: those followed already show as such)
  useStore(lib, (x) => x.playlists);
  useEffect(() => {
    if (step !== 'pick') return;
    let live = true;
    playlists(m.source)
      .then((all) => live && setLists(all))
      .catch((e: unknown) => live && setWhy(whyText(e instanceof OnlineError ? e.why : 'service')));
    return () => {
      live = false;
    };
  }, [step, m.source]);
  const open = (lists || []).filter((x) => !isFollowed(m.source, x.id)),
    chosen = open.filter((x) => picked.has(x.id));
  const toggle = (id: string, on: boolean) =>
    setPicked((was) => {
      const next = new Set(was);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const sync = async () => {
    setBusy(true);
    await followLists(
      m.source,
      chosen.map((x) => ({ id: x.id, name: x.name })),
    );
    setBusy(false);
    closeDialog(true);
  };
  if (step === 'ask')
    return (
      <>
        <DialogHead title={tx('s.ol.syncAsk', { name })} />
        <p className={d.help}>{tx('s.ol.syncAsk.d')}</p>
        <footer className={d.foot}>
          <Button kind="ghost" onClick={() => closeDialog(false)}>
            {tx('s.ol.syncAsk.no')}
          </Button>
          <Button kind="primary" data-test="sync-ask-yes" onClick={() => setStep('pick')}>
            {tx('s.ol.syncAsk.yes')}
          </Button>
        </footer>
      </>
    );
  return (
    <>
      <DialogHead title={tx('s.ol.syncAsk.pick')} />
      {why ? (
        <Note>{why}</Note>
      ) : !lists ? (
        <Note>{tx('s.ol.loading')}</Note>
      ) : !lists.length ? (
        <Note>{tx('s.ol.lists.none')}</Note>
      ) : (
        <>
          <div className={s.lists} data-test="sync-ask-lists">
            {lists.map((x) => {
              const done = isFollowed(m.source, x.id);
              return (
                <div key={x.id} className={s.item} data-done={done || undefined}>
                  <Check
                    label={x.name}
                    checked={done || picked.has(x.id)}
                    disabled={done || busy}
                    onChange={(v) => toggle(x.id, v)}
                  />
                  <small>{done ? tx('s.ol.syncAsk.followed') : tx('s.ol.syncAsk.count', { n: x.count })}</small>
                </div>
              );
            })}
          </div>
        </>
      )}
      <footer className={d.foot}>
        {/* (on the footer's left: choosing all, or none, beside the way out and the sync) */}
        {open.length > 1 && (
          <span className={s.lead}>
            <Button
              kind="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setPicked(chosen.length === open.length ? new Set() : new Set(open.map((x) => x.id)))}
            >
              {tx(chosen.length === open.length ? 's.ol.syncAsk.none' : 's.ol.syncAsk.all')}
            </Button>
          </span>
        )}
        <Button kind="ghost" disabled={busy} onClick={() => closeDialog(false)}>
          {tx('s.cancel')}
        </Button>
        <Button kind="primary" data-test="sync-ask-go" disabled={!chosen.length || busy} onClick={() => void sync()}>
          {tx('s.ol.syncAsk.go', { n: chosen.length })}
        </Button>
      </footer>
    </>
  );
}

addDialogs({ onlineSyncAsk: SyncAskDialog });
