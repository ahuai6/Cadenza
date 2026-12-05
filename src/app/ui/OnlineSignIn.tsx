// Connecting an online source with the listener's own account, as a dialog (either interface): the source's QR code,
// to scan with its phone app and confirm there; what the sign-in is waiting for; a new code once one expires. The
// sign-in itself runs in the main process (electron/online.cjs); this only shows where it stands.
import { useEffect, useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { tx, has } from '../../i18n';
import { toast, useStore } from '../state';
import { online, signIn, cancelSignIn, sourceName, whyText } from '../online';
import { Button } from './kit';
import { openDialog, closeDialog, DialogHead, addDialogs } from './dialogs';
import d from './dialogs.module.css';
import s from './OnlineSignIn.module.css';
import './OnlineSyncAsk';

/** Connect a source: the dialog opens with its code; closed before the phone confirms, the sign-in is given up. */
export async function connectSource(source: string) {
  void signIn(source);
  const done = await openDialog<boolean>({ kind: 'onlineSignIn', source });
  if (!done) cancelSignIn(source);
  else {
    online.set({ signIn: null });
    toast(tx('s.ol.connected.msg', { name: sourceName(source) }));
    // (then whether to sync the account's playlists to the library: ui/OnlineSyncAsk.tsx)
    if (online.get().sources.find((x) => x.id === source)?.caps.playlists)
      await openDialog({ kind: 'onlineSyncAsk', source });
  }
}

function SignInDialog({ m }: { m: { source: string } }) {
  const state = useStore(online, (x) => x.signIn);
  const name = sourceName(m.source);
  const phase = state?.source === m.source ? state.phase : 'code';
  useEffect(() => {
    if (phase === 'done') closeDialog(true);
  }, [phase]);
  const url = state?.source === m.source ? state.url : undefined,
    image = state?.source === m.source ? state.image : undefined;
  return (
    <>
      <DialogHead title={tx('s.ol.qr.title', { name })} />
      <div className={s.body} data-test="online-signin" data-phase={phase}>
        <div
          className={s.code}
          data-dim={phase === 'expired' || phase === 'failed' || phase === 'scanned' || undefined}
        >
          {image ? (
            <img className={s.qr} src={image} alt={tx('s.ol.qr.title', { name })} />
          ) : url ? (
            <QrCode text={url} />
          ) : (
            <span className={s.wait}>{tx('s.ol.qr.wait')}</span>
          )}
        </div>
        <p className={d.help}>
          {phase === 'scanned'
            ? tx('s.ol.qr.scanned')
            : phase === 'expired'
              ? tx('s.ol.qr.expired')
              : phase === 'failed'
                ? whyText(state?.why || 'service')
                : // (a source whose code another app scans says which: QQ's is scanned with the phone's QQ)
                  tx(has('s.ol.' + m.source + '.qr') ? 's.ol.' + m.source + '.qr' : 's.ol.qr.d', { name })}
        </p>
      </div>
      <footer className={d.foot}>
        {(phase === 'expired' || phase === 'failed') && (
          <Button kind="primary" icon="refresh" onClick={() => void signIn(m.source)}>
            {phase === 'expired' ? tx('s.ol.qr.refresh') : tx('s.ol.retry')}
          </Button>
        )}
        <Button kind="ghost" onClick={() => closeDialog(false)}>
          {tx('s.cancel')}
        </Button>
      </footer>
    </>
  );
}

/** A QR code, dark modules on a white tile in either theme (scanners read dark on light), with its quiet zone. */
function QrCode({ text }: { text: string }) {
  const { n, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let p = '';
    for (let r = 0; r < count; r++)
      for (let c = 0; c < count; c++) if (qr.isDark(r, c)) p += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { n: count + 8, path: p };
  }, [text]);
  return (
    <svg className={s.qr} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={text}>
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

addDialogs({ onlineSignIn: SignInDialog });
