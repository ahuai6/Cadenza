// Connecting an online source with the listener's own account, as a dialog (either interface): the source's QR code,
// to scan with its phone app and confirm there; what the sign-in is waiting for; a new code once one expires. A source
// whose own clients sign in by phone (caps.phone) offers that too: a code texted to the number, typed here. The
// sign-in itself runs in the main process (electron/online.cjs); this only shows where it stands.
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { tx, has } from '../../i18n';
import { toast, useStore } from '../state';
import { online, signIn, cancelSignIn, sourceName, whyText, phoneCode, phoneSignIn, OnlineError } from '../online';
import { Button, Input } from './kit';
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
  const [byPhone, setByPhone] = useState(false);
  const phone = useStore(online, (x) => !!x.sources.find((y) => y.id === m.source)?.caps.phone);
  if (byPhone) return <PhoneSignIn source={m.source} back={() => (setByPhone(false), void signIn(m.source))} />;
  return <QrSignIn source={m.source} phone={phone ? () => setByPhone(true) : undefined} />;
}

function QrSignIn({ source, phone }: { source: string; phone?: () => void }) {
  const m = { source };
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
        {phone && (
          <Button kind="ghost" className={s.other} onClick={phone} data-test="online-signin-phone">
            {tx('s.ol.phone.use')}
          </Button>
        )}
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

/** how long before another code may be asked for (s; the sources' own wait is about this) */
const RESEND_S = 60;
/**
 * A phone sign-in: the number, a code texted to it, the sign-in with that code. Mainland numbers only, as the sources
 * take them here. What failed is said under the fields; the QR code is one click back.
 */
function PhoneSignIn({ source, back }: { source: string; back: () => void }) {
  const name = sourceName(source);
  const [number, setNumber] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'' | 'send' | 'sign'>('');
  const [sent, setSent] = useState(false);
  const [wait, setWait] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  const digits = number.replace(/[\s-]/g, '');
  const valid = /^1\d{10}$/.test(digits);
  const failed = (e: unknown) => setNote(whyText(e instanceof OnlineError ? e.why : 'service'));
  const send = async () => {
    if (!valid) return setNote(whyText('sms-number'));
    setBusy('send');
    setNote(null);
    try {
      await phoneCode(source, digits);
      setSent(true);
      setWait(RESEND_S);
      setNote(tx('s.ol.phone.sent'));
    } catch (e) {
      failed(e);
    } finally {
      setBusy('');
    }
  };
  const go = async () => {
    if (!sent || !code.trim() || busy) return;
    setBusy('sign');
    setNote(null);
    try {
      await phoneSignIn(source, digits, code);
      closeDialog(true);
    } catch (e) {
      failed(e);
      setBusy('');
    }
  };
  return (
    <>
      <DialogHead title={tx('s.ol.qr.title', { name })} />
      <div className={s.phone} data-test="online-signin-by-phone">
        <div className={s.row}>
          <Input
            label={tx('s.ol.phone.number')}
            value={number}
            onChange={setNumber}
            onEnter={() => void send()}
            inputMode="tel"
            autoComplete="tel-national"
            className={s.grow}
          />
          <Button onClick={() => void send()} disabled={!!busy || wait > 0} data-test="online-phone-send">
            {wait > 0 ? tx('s.ol.phone.wait', { n: wait }) : tx(sent ? 's.ol.phone.resend' : 's.ol.phone.send')}
          </Button>
        </div>
        <Input
          label={tx('s.ol.phone.code')}
          value={code}
          onChange={setCode}
          onEnter={() => void go()}
          inputMode="numeric"
          autoComplete="one-time-code"
        />
        <p className={d.help} role="status">
          {note ?? tx('s.ol.phone.d')}
        </p>
      </div>
      <footer className={d.foot}>
        <Button kind="ghost" className={s.other} onClick={back}>
          {tx('s.ol.phone.qr')}
        </Button>
        <Button kind="ghost" onClick={() => closeDialog(false)}>
          {tx('s.cancel')}
        </Button>
        <Button
          kind="primary"
          onClick={() => void go()}
          disabled={!sent || !code.trim() || !!busy}
          data-test="online-phone-sign-in"
        >
          {tx(busy === 'sign' ? 's.ol.phone.signing' : 's.ol.phone.signIn')}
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
