// The app's own settings, in the order they are looked for: appearance, music folders, the picture, the sound, online
// sources, the desktop lyrics, the system; then, folded, the diagnostics and the stored data. What acts in one view is set
// in that view (4.0.0 phase 7): the effect lyrics' captions and the MV's look in the effect view's song panel.
// On a phone the same parts are a menu first, each opened on a page of its own (the listener, 2026-12-07): the same
// rows as the desktop's, only laid out for the hand.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { tx, LANGS, currentLang, words, type Lang } from '../../i18n';
import { UI_FONTS, applyUiFont } from '../uifont';
import {
  Backup,
  D,
  pickSavePath,
  Lib,
  Online,
  type BackupFile,
  Sync,
  type SyncState,
  type OnlineCache,
  type Settings,
} from '../bridge';
import { applyBackup, backupFile } from '../backup';
import { backupName, readBackup } from '../backup-format';
import { player } from '../playback/projection';
import { settings, lib, useStore, remember, keep, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Toggle, Note, Dropdown, Disclosure, Input, splitNote, usePresence, option } from '../ui/kit';
import { hifi, refresh as hifiRefresh } from '../playback/hifi';
import { DEBUG } from '../../engine';
import { setLang, setSettings } from '../actions/settings';
import { askConfirm } from './Modals';
import { readAllRhythmsAgain, clearStoredData, resetEverything } from '../actions/data';
import type { SettingKey } from '../settings/schema';
import { SettingField as SharedField } from '../ui/SettingField';
import { AudioOutField } from '../ui/AudioOutField';
import { viewTop } from '../ui/rows-window';
import { form, usePhone } from '../form';
import { go, onPageStep } from '../actions/boot';
import { online, sourceName, signOut } from '../online';
import { connectSource } from '../ui/OnlineSignIn';
import { selection, startSelect } from '../selection';
import { OFFLINE_LIST } from '../commands/library';
import { TrackList } from './Library';
import { About } from './About';
import { startTour } from './tour-state';
import s from './Settings.module.css';

export function SettingsView() {
  const st = useStore(settings),
    folders = useStore(lib, (x) => x.folders);
  useEffect(() => {
    D?.settings().then((v) => settings.set(v));
  }, []);
  const set = setSettings;
  const [adv, setAdv] = useState(() => remember('setAdv', false));
  const advanced = usePresence(adv);
  const phone = usePhone(),
    hasOnline = useStore(online, (x) => x.sources.length > 0);
  // (what the desktop's window does — starting with the system, the tray — has no place on a phone; its lyrics over
  // other windows do: over other apps, DeskOverlay)
  const desktop = st.platform !== 'android';
  const [part, setPart] = useState<Part | null>(() => {
    const w = wanted;
    wanted = null;
    return phone ? w : null;
  });
  useEffect(() => {
    const f = (p: Part) => {
      wanted = null;
      setPart(p);
    };
    wants.add(f);
    return () => void wants.delete(f);
  }, []);
  // (back — Esc, a phone's back — from a part to the list of parts)
  useEffect(() => {
    if (!part) return;
    return onPageStep(() => {
      setPart(null);
      return true;
    });
  }, [part]);
  const parts = PARTS.filter(([k]) => (k !== 'online' || hasOnline) && (desktop || k !== 'system'));
  const root = useRef<HTMLDivElement>(null);
  // (each step in or out starts at the top of its page)
  useLayoutEffect(() => {
    root.current?.closest<HTMLElement>('[data-scroll]')?.scrollTo({ top: 0 });
  }, [part]);
  if (phone && !part) return <PartsMenu parts={parts} open={setPart} box={root} />;
  const shown = (id: Part) => !phone || id === part;
  const number = phone ? parts.findIndex(([k]) => k === part) : 0;
  return (
    <div className={s.settings} ref={root}>
      {!phone && <SettingsIndex />}
      <Shown.Provider value={shown}>
        <div
          key={part ?? ''}
          className={s.doc + ' stagger'}
          style={number > 0 ? { counterReset: `grp ${number}` } : undefined}
        >
          {phone ? (
            <button type="button" className={s.back} data-test="settings-back" onClick={() => setPart(null)}>
              <Icon n="chevronLeft" size={18} />
              {tx('s.settings')}
            </button>
          ) : (
            <header className={s.head}>
              <h1 className="display">{tx('s.settings')}</h1>
            </header>
          )}
          <Group title={tx('s.set.look')} id="look">
            <SettingField k="theme" />
            <Field label={tx('s.set.uiFont')}>
              <Dropdown
                label={tx('s.set.uiFont')}
                value={st.uiFont || 'default'}
                options={Object.keys(UI_FONTS).map((k) => option(k, 's.set.uiFont.' + k))}
                onChange={async (v) => {
                  await applyUiFont(currentLang(), v, words(currentLang()));
                  set({ uiFont: v });
                }}
              />
            </Field>
            <Field label={tx('s.set.lang')}>
              <Dropdown
                label={tx('s.set.lang')}
                value={currentLang()}
                onChange={(v) => setLang(v as Lang)}
                options={LANGS.map(([v, n]) => [v, n])}
              />
            </Field>
          </Group>
          <Group title={tx('s.set.folders')} help={tx('s.set.watchHelp')} id="folders">
            <div className={s.folders}>
              {folders.map((f) => (
                <div key={f} className={s.folder}>
                  <Icon n="folder" size={18} />
                  <span title={f}>{f}</span>
                  <Button kind="ghost" size="sm" onClick={() => Lib!.removeFolder(f).then((v) => lib.set(v))}>
                    {tx('s.set.remove')}
                  </Button>
                </div>
              ))}
            </div>
            <div className={s.btns}>
              <Button kind="primary" size="sm" icon="plus" onClick={() => Lib!.addFolder().then((v) => lib.set(v))}>
                {tx('s.addFolder')}
              </Button>
              <Button size="sm" icon="refresh" onClick={() => Lib!.rescan()}>
                {tx('s.set.rescan')}
              </Button>
            </div>
            <SettingField k="scanOnLaunch" />
          </Group>
          {/* (the picture: how it is drawn, its size, its frame rate — the listener's to choose, out of the fold since
            4.0.0 phase 7) */}
          <Group title={tx('s.set.perf')} help={tx('s.set.scaleHelp')} id="perf">
            <SettingField k="gfx" />
            <Note>
              {tx('s.set.gfx.' + (st.gfx === 'optimized' || st.gfx === 'lite' ? st.gfx : 'default') + 'Help')}
            </Note>
            <SettingField k="scale" />
            <SettingField k="fps" />
            <Note>
              <Icon n="alert" size={14} /> {tx('s.set.photosens')}
            </Note>
          </Group>
          <AudioGroup st={st} />
          <OnlineGroup />
          <Group title={tx('s.set.desk')} help={tx('s.set.desk.help')} id="desk">
            <SettingField k="deskLyrics" />
            <SettingField k="deskLock" />
            <SettingField k="deskSize" />
          </Group>
          {desktop && (
            <Group title={tx('s.set.system2')} id="system">
              {st.platform !== 'linux' && <SettingField k="openAtLogin" />}
              <SettingField k="closeToTray" />
            </Group>
          )}
          <BackupGroup />
          {/* what most people never need: the diagnostics and the stored data. One press away, and it stays open once
            opened */}
          {!phone && (
            <button
              type="button"
              className={s.adv}
              aria-expanded={adv}
              data-test="advanced"
              onClick={() => {
                setAdv(!adv);
                keep('setAdv', !adv);
              }}
            >
              <span>
                <b>{tx('s.set.advanced')}</b>
                <small>{tx('s.set.advancedHelp')}</small>
              </span>
              <Icon n="chevronDown" size={18} />
            </button>
          )}
          {(advanced.shown || part === 'advanced') && (
            <div
              className={s.advancedBody}
              data-presence=""
              data-closing={advanced.closing || undefined}
              inert={advanced.closing}
            >
              <Group title={tx('s.set.diag')} help={tx('s.set.diagHelp')} id="advanced">
                <SettingField k="perfHud" />
                <SettingField k="debugLog" />
                {st.debugLog && (
                  <div>
                    <Button size="sm" icon="download" onClick={() => saveDebugLog(st.version || '')}>
                      {tx('s.set.debugExport')}
                    </Button>
                  </div>
                )}
              </Group>
              <DataGroup />
            </div>
          )}
          <Group title={tx('s.set.about')} id="about">
            <About version={st.version || ''} />
            {/* (the tour of the interface again: the first start's, Tour.tsx) */}
            <div className={s.tourAgain}>
              <Button size="sm" onClick={startTour} data-test="tour-again">
                {tx('tour.again')}
              </Button>
            </div>
          </Group>
        </div>
      </Shown.Provider>
    </div>
  );
}

/** The settings' parts, in the page's order, by the id their groups carry: on a phone, the menu's rows. */
const PARTS = [
  ['look', 's.set.look'],
  ['folders', 's.set.folders'],
  ['perf', 's.set.perf'],
  ['audio', 's.set.audio'],
  ['online', 's.ol.group'],
  ['desk', 's.set.desk'],
  ['system', 's.set.system2'],
  ['backup', 's.bk.group'],
  ['advanced', 's.set.advanced'],
  ['about', 's.set.about'],
] as const;
type Part = (typeof PARTS)[number][0];
/** the most frames the settings page is waited for before its group is scrolled to */
const SEEK_FRAMES = 60;
/** a part asked for before the page was there to open it (a phone), and the page's ear while it is */
let wanted: Part | null = null;
const wants = new Set<(p: Part) => void>();
/** Open the settings at one of their parts (OnlineHint: the sources): on a phone that part's own page, on the desktop
 *  the page scrolled to it. */
export function openSettingsAt(part: Part) {
  go('settings');
  if (form.get().phone) {
    wanted = part;
    wants.forEach((f) => f(part));
    return;
  }
  let frames = 0;
  const seek = () => {
    const group = document.querySelector<HTMLElement>(`[data-group="${part}"]`);
    if (group)
      group.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    else if (++frames < SEEK_FRAMES) requestAnimationFrame(seek);
  };
  requestAnimationFrame(seek);
}
/** Which groups this page shows (a phone: the one part opened; the desktop: all). */
const Shown = createContext<(id: Part) => boolean>(() => true);

/** A phone's settings, first: the parts as a menu, numbered as the desktop's index numbers them. */
function PartsMenu({
  parts,
  open,
  box,
}: {
  parts: (typeof PARTS)[number][];
  open: (p: Part) => void;
  box: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className={s.settings} ref={box}>
      <div className={s.doc + ' stagger'}>
        <header className={s.head}>
          <h1 className="display">{tx('s.settings')}</h1>
        </header>
        <ol className={s.menu} data-test="settings-menu" data-acrylic="">
          {parts.map(([k, label], i) => (
            <li key={k}>
              <button type="button" data-test={'settings-part-' + k} onClick={() => open(k)}>
                <span>{String(i + 1).padStart(2, '0')}</span>
                <b>{tx(label)}</b>
                <Icon n="chevronRight" size={18} />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
// the library's stored data: caches (rhythm analyses, thumbnails, loudness) cleared, every song analysed again, or
// everything reset (the app starts afresh)
function DataGroup() {
  const ask = (k: string, danger = false) =>
    askConfirm(tx(`s.set.data.${k}`), tx(`s.set.data.${k}Ask`), tx(`s.set.data.${k}Yes`), danger);
  return (
    <Group title={tx('s.set.data')} help={tx('s.set.dataHelp')} id="advanced">
      <div className={s.btns}>
        <Button size="sm" icon="refresh" onClick={async () => (await ask('reanalyze')) && readAllRhythmsAgain()}>
          {tx('s.set.data.reanalyze')}
        </Button>
        <Button size="sm" onClick={async () => (await ask('caches')) && clearStoredData()}>
          {tx('s.set.data.caches')}
        </Button>
        <Button
          size="sm"
          kind="danger"
          icon="trash"
          onClick={async () => (await ask('reset', true)) && resetEverything()}
        >
          {tx('s.set.data.reset')}
        </Button>
      </div>
    </Group>
  );
}
// the output: standard (the page's Web Audio) or Hi-Fi passthrough (the native player, WASAPI exclusive — shared only
// where the device refuses it — the volume left to the DAC); the device it plays on; the volume balance
function AudioGroup({ st }: { st: Settings }) {
  const h = useStore(hifi),
    on = st.audioOut === 'hifi',
    set = setSettings;
  useEffect(() => {
    hifiRefresh();
  }, []);
  const rates: number[] | null = h.caps && h.caps.rates && h.caps.rates.length ? h.caps.rates : null;
  const khz = (r: number) => (r / 1000).toFixed(r % 1000 ? 1 : 0);
  // (a phone's devices are the USB ones alone, the first of them standing for none chosen — a list only for two or more)
  const phone = st.platform === 'android';
  const devices: [string, string][] = phone
    ? h.devices.map((d) => [d.id, d.name])
    : [['', tx('s.set.device.def')], ...h.devices.map((d) => [d.id, d.name] as [string, string])];
  const device =
    phone && !h.devices.some((d) => d.id === st.audioDevice) ? (h.devices[0]?.id ?? '') : st.audioDevice || '';
  return (
    <Group title={tx('s.set.audio')} help={tx('s.set.audioHelp')} id="audio">
      <AudioOutField
        frame={({ label, help, children }) => (
          <>
            <Field label={label}>
              <div className={s.segWrap}>{children}</div>
            </Field>
            {help && <Note>{help}</Note>}
          </>
        )}
      />
      {on && h.supported && (
        <>
          {(!phone || devices.length > 1) && (
            <Field label={tx('s.set.device')}>
              <Dropdown
                label={tx('s.set.device')}
                value={device}
                onChange={(v) => set({ audioDevice: v })}
                options={devices}
              />
            </Field>
          )}
          <Note>
            {!h.running
              ? tx('s.set.hifiStart')
              : h.caps && !rates
                ? tx(h.caps.why === 'exclusive-not-allowed' ? 's.set.noExclAllowed' : 's.set.noExcl')
                : h.caps
                  ? `${h.caps.name}${rates ? ' · ' + tx('s.set.rates', { r: rates.map(khz).join(' / ') + ' kHz' }) : ''}`
                  : ''}
          </Note>
          {/* (a phone whose audio system offers no untouched path: what Hi-Fi does there instead) */}
          {h.caps?.why === 'no-bit-perfect' && <Note>{tx('s.set.noBitPerfect')}</Note>}
          {/* (DoP: the desktop's own player only — a phone's Hi-Fi goes through the system) */}
          {!phone && <SettingField k="dsdDop" />}
          {/* (a phone: the app's own USB driver, untouched on any phone) */}
          {phone && <SettingField k="usbDirect" />}
        </>
      )}
      <SettingField k="volBalance" />
      {st.volBalance !== false && on && h.supported && h.hw && (
        <Note>{tx(h.hw.supported ? 's.set.balanceHw' : 's.set.balanceNoHw')}</Note>
      )}
    </Group>
  );
}
// a group: its title and what it is for on the left, its controls on the right, a hairline above (`id`: its part, the
// phone's menu row and what openSettingsAt names)
function Group({ title, help, id, children }: { title: string; help?: string; id: Part; children: ReactNode }) {
  if (!useContext(Shown)(id)) return null;
  return (
    <section className={s.group} data-group={id}>
      <header>
        <h2>{title}</h2>
        {help && <Note>{help}</Note>}
      </header>
      <div className={s.body} data-acrylic="">
        {children}
      </div>
    </section>
  );
}
/** Accounts and sources: each online source, turned on or off, its account (connect, disconnect), and the quality songs
 *  are fetched at. Its note says what an unofficial interface means. */
function OnlineGroup() {
  const sources = useStore(online, (x) => x.sources);
  const st = useStore(settings);
  if (!sources.length) return null;
  return (
    <Group title={tx('s.ol.group')} help={tx('s.ol.group.d')} id="online">
      {sources.map((src) => {
        const name = sourceName(src.id);
        const key = ('src' + src.id[0].toUpperCase() + src.id.slice(1)) as SettingKey;
        return (
          <div key={src.id} className={s.source} data-test={'source-' + src.id}>
            <Toggle
              label={name}
              help={tx('s.ol.' + src.id + '.d')}
              on={!!st[key]}
              set={(v) => setSettings({ [key]: v } as Partial<Settings>)}
            />
            {src.on && (
              <div className={s.account}>
                {src.account?.avatar ? (
                  <img src={src.account.avatar} alt="" className={s.avatar} />
                ) : (
                  <span className={s.avatar} aria-hidden="true">
                    <Icon n="user" size={16} />
                  </span>
                )}
                <span className={s.who}>
                  <b>
                    {src.status === 'connected' && src.account ? src.account.name : tx('s.ol.status.' + src.status)}
                  </b>
                  <small>
                    {src.status === 'connected'
                      ? [
                          tx('s.ol.status.connected'),
                          src.account?.member === true
                            ? tx('s.ol.member')
                            : src.account?.member === false && tx('s.ol.notMember'),
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : name}
                  </small>
                </span>
                {src.status === 'connected' ? (
                  <Button size="sm" kind="ghost" onClick={() => void signOut(src.id).catch(() => {})}>
                    {tx('s.ol.disconnect')}
                  </Button>
                ) : (
                  <Button size="sm" kind="primary" onClick={() => connectSource(src.id)} data-test="source-connect">
                    {tx(src.status === 'expired' ? 's.ol.reconnect' : 's.ol.connect')}
                  </Button>
                )}
              </div>
            )}
            {src.on && src.status === 'connected' && !src.kept && <Note>{tx('s.ol.notKept.d')}</Note>}
          </div>
        );
      })}
      <SettingField k="autoFill" />
      <div className={s.btns}>
        <Button size="sm" data-test="clear-filled" onClick={() => void clearFilled()}>
          {tx('s.filled.clearAll')}
        </Button>
      </div>
      {sources.some((x) => x.on) && (
        <>
          <SettingField k="onlineTier" />
          <SettingField k="onlineCache" />
          <OnlineCacheRow />
          <OfflineSongs />
        </>
      )}
    </Group>
  );
}
/** Backup and sync: the listener's devices kept in step (device-sync.cjs) — this one among them, the others and how
 *  each is doing, a device added by a code or joined — and a backup file written or read (backup.ts), shown counted and
 *  applied only once confirmed. */
function BackupGroup() {
  const [state, setState] = useState<SyncState | null>(null);
  const [inviting, setInviting] = useState<{ code: string; addrs: string[] } | null>(null);
  const [joining, setJoining] = useState(false);
  const [found, setFound] = useState<{ name: string; addr: string }[] | null>(null);
  const [addr, setAddr] = useState('');
  const [code, setCode] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void Sync?.state().then(setState);
    return Sync?.onState((s) => {
      setState(s);
      if (!s.invite) setInviting(null);
    });
  }, []);
  // (a code shown stops with the page: nothing answers it once the listener has left)
  useEffect(() => () => void Sync?.invite(false).catch(() => {}), []);
  if (!Backup) return null;
  const B = Backup;
  const exportFile = async () => {
    const b = await backupFile();
    const path = await pickSavePath(backupName(), 'json').catch(() => null);
    if (!path) return;
    try {
      await D!.saveText(path, JSON.stringify(b, null, 1));
      toast(tx('x.savedTo', { path }));
    } catch {
      toast(tx('x.unavail'));
    }
  };
  const importFile = async () => {
    const r = await B.open().catch(() => null);
    if (!r) return;
    if (!r.ok) return toast(tx('s.bk.why.' + r.why));
    await offer(r.value);
  };
  const invite = async (on: boolean) => {
    setJoining(false);
    const r = await Sync?.invite(on).catch(() => null);
    setInviting(on && r ? { code: r.code, addrs: r.addrs } : null);
  };
  const find = async () => {
    setFound(null);
    const list = (await Sync?.nearby().catch(() => [])) || [];
    setFound(list);
    if (list.length === 1 && !addr) setAddr(list[0].addr);
  };
  const openJoin = () => {
    void invite(false);
    setJoining(true);
    setWhy('');
    void find();
  };
  const join = async () => {
    setBusy(true);
    setWhy('');
    const r = await Sync?.join(addr.trim(), code.replace(/\s+/g, '')).catch(() => null);
    setBusy(false);
    if (!r) return setWhy(tx('s.bk.why.network'));
    if (!r.ok) return setWhy(tx('s.bk.why.' + r.why));
    setJoining(false);
    setCode('');
    toast(tx('s.sy.joined'));
  };
  const syncNow = async () => {
    setBusy(true);
    await Sync?.now().catch(() => null);
    setBusy(false);
  };
  const remove = async (id: string, name: string) => {
    const me = id === state?.me;
    const ok = me
      ? await askConfirm(tx('s.sy.leave'), tx('s.sy.leaveAsk'), tx('s.sy.leave'))
      : await askConfirm(tx('s.sy.removeTitle', { name }), tx('s.sy.removeAsk'), tx('s.sy.remove'));
    if (ok) await Sync?.remove(id).catch(() => null);
  };
  const status = (d: SyncState['devices'][number]) =>
    d.error && d.near
      ? tx('s.sy.failed')
      : !d.near
        ? tx('s.sy.away')
        : d.synced
          ? tx('s.sy.synced', {
              time: new Date(d.synced).toLocaleTimeString(currentLang(), { hour: '2-digit', minute: '2-digit' }),
            })
          : tx('s.sy.near');
  return (
    <Group title={tx('s.bk.group')} help={tx('s.bk.group.d')} id="backup">
      {Sync && (
        <div className={s.devices} data-test="sync">
          <h3>{tx('s.sy.devices')}</h3>
          {state?.on && (
            <ul className={s.deviceList}>
              <li>
                <Icon n="check" size={16} />
                <span>
                  <b>{state.name}</b>
                  <small>{tx('s.sy.thisDevice')}</small>
                </span>
              </li>
              {state.devices.map((d) => (
                <li key={d.id} data-near={d.near || undefined}>
                  <i className={s.dot} aria-hidden />
                  <span>
                    <b>{d.name}</b>
                    <small>{status(d)}</small>
                  </span>
                  <Button kind="ghost" size="sm" onClick={() => void remove(d.id, d.name)}>
                    {tx('s.sy.remove')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {!state?.on && <Note>{tx('s.sy.devices.d')}</Note>}
          {inviting ? (
            <div className={s.share} data-test="sync-invite">
              <span className={s.shareLabel}>{tx('s.bk.code')}</span>
              <b className={s.shareCode}>{inviting.code.slice(0, 3) + ' ' + inviting.code.slice(3)}</b>
              <Note>{tx('s.sy.inviting')}</Note>
              {!!inviting.addrs.length && (
                <span className={s.shareAddr}>{tx('s.bk.addrIs', { addr: inviting.addrs.join(' · ') })}</span>
              )}
              <div className={s.btns}>
                <Button size="sm" onClick={() => void invite(false)}>
                  {tx('s.sy.stopAdding')}
                </Button>
              </div>
            </div>
          ) : (
            <div className={s.btns}>
              <Button size="sm" icon="plus" onClick={() => void invite(true)}>
                {tx('s.sy.add')}
              </Button>
              {!state?.on && (
                <Button size="sm" aria-expanded={joining} onClick={openJoin}>
                  {tx('s.sy.join')}
                </Button>
              )}
              {state?.on && (
                <>
                  <Button size="sm" icon="refresh" disabled={busy} onClick={() => void syncNow()}>
                    {tx('s.sy.now')}
                  </Button>
                  <Button kind="ghost" size="sm" onClick={() => void remove(state.me, state.name)}>
                    {tx('s.sy.leave')}
                  </Button>
                </>
              )}
            </div>
          )}
          {joining && !inviting && (
            <div className={s.share} data-test="sync-join">
              <Note>{tx('s.sy.join.d')}</Note>
              {found === null ? (
                <Note>{tx('s.bk.finding')}</Note>
              ) : found.length ? (
                <div className={s.btns}>
                  {found.map((d) => (
                    <Button
                      key={d.addr}
                      size="sm"
                      kind={addr === d.addr ? 'primary' : undefined}
                      onClick={() => setAddr(d.addr)}
                    >
                      {d.name}
                    </Button>
                  ))}
                </div>
              ) : (
                <Note>{tx('s.bk.none')}</Note>
              )}
              <div className={s.shareForm}>
                <Input label={tx('s.bk.addr')} value={addr} onChange={setAddr} placeholder="192.168.1.2:50000" />
                <Input label={tx('s.bk.code')} value={code} onChange={setCode} onEnter={() => void join()} />
              </div>
              <div className={s.btns}>
                <Button
                  size="sm"
                  kind="primary"
                  disabled={busy || !addr.trim() || code.replace(/\s+/g, '').length !== 6}
                  onClick={() => void join()}
                >
                  {tx('s.sy.joinGo')}
                </Button>
                <Button size="sm" disabled={found === null} onClick={() => void find()}>
                  {tx('s.bk.find')}
                </Button>
                <Button kind="ghost" size="sm" onClick={() => setJoining(false)}>
                  {tx('s.sy.cancel')}
                </Button>
              </div>
              {why && <Note>{why}</Note>}
            </div>
          )}
        </div>
      )}
      <div className={s.devices}>
        <h3>{tx('s.bk.file')}</h3>
        <div className={s.btns}>
          <Button size="sm" icon="download" data-test="backup-export" onClick={() => void exportFile()}>
            {tx('s.bk.export')}
          </Button>
          <Button size="sm" data-test="backup-import" onClick={() => void importFile()}>
            {tx('s.bk.import')}
          </Button>
        </div>
        <Note>{tx('s.bk.fileNote')}</Note>
      </div>
    </Group>
  );
}
/** A backup read, counted for the listener, applied once confirmed. Answers whether it was applied. */
async function offer(b: BackupFile) {
  const sum = readBackup(b);
  if (!sum) {
    toast(tx('s.bk.why.format'));
    return false;
  }
  const date = sum.at ? new Date(sum.at).toLocaleDateString(currentLang()) : '';
  const what = (
    [
      ['settings', sum.settings],
      ['styles', sum.styles],
      ['playlists', sum.playlists],
      ['songs', sum.favorites + sum.added],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([k, n]) => tx('s.bk.n.' + k, { n }))
    .join(tx('s.bk.sep'));
  const body = tx('s.bk.askBody', { from: sum.from || tx('s.bk.otherDevice'), date, what });
  if (!(await askConfirm(tx('s.bk.ask'), body, tx('s.bk.apply')))) return false;
  const r = await applyBackup(b);
  if (!r) {
    toast(tx('s.bk.why.format'));
    return false;
  }
  toast(r.missing ? tx('s.bk.appliedMissing', { n: r.missing }) : tx('s.bk.applied'));
  return true;
}
/** everything looked up by itself let go (lyrics, covers, tags), once the listener says so */
async function clearFilled() {
  if (!(await askConfirm(tx('s.filled.clearAll'), tx('s.filled.clearAllAsk'), tx('s.filled.clearAllYes'), true)))
    return;
  if (await Lib?.clearFilled().catch(() => false)) toast(tx('s.filled.cleared'));
}
/** what the online songs take on this computer, and emptying it (the songs kept offline, and the one playing, stay) */
function OnlineCacheRow() {
  const [usage, setUsage] = useState<OnlineCache | null>(null);
  const limit = useStore(settings, (x) => x.onlineCache);
  useEffect(() => {
    let live = true;
    const read = () => void Online?.cacheUsage().then((r) => live && r.ok && setUsage(r.value));
    read();
    // (it grows as songs arrive and shrinks as the cache is kept to its size)
    const off = lib.subscribe((a, b) => a.online !== b.online && read());
    return () => {
      live = false;
      off();
    };
  }, [limit]);
  const clear = async () => {
    if (!(await askConfirm(tx('s.ol.cache.clear'), tx('s.ol.cache.clearAsk'), tx('s.ol.cache.clearYes')))) return;
    const playing = player.get().id;
    const r = await Online?.clearCache(playing ? [playing] : []).catch(() => null);
    if (r?.ok) setUsage(r.value);
  };
  return (
    <div className={s.cacheRow} data-test="online-cache">
      <span>
        {usage
          ? tx(usage.offline ? 's.ol.cache.usedOffline' : 's.ol.cache.used', {
              size: sizeText(usage.bytes),
              n: usage.songs,
              k: usage.offline,
            })
          : ' '}
      </span>
      <Button size="sm" onClick={() => void clear()} disabled={!usage || usage.songs === usage.offline}>
        {tx('s.ol.cache.clear')}
      </Button>
    </div>
  );
}
/** The songs kept offline, folded under the space the online songs take: played from here, or chosen several at once
 *  and let go (the library's list and its choosing bar, in the list's own place, OFFLINE_LIST). Shown while there are
 *  any. */
function OfflineSongs() {
  const tracks = useStore(lib, (x) => x.tracks),
    online = useStore(lib, (x) => x.online),
    // (in the library or only kept by the online page: both, once each)
    kept = useMemo(() => {
      const seen = new Set<string>();
      return [...tracks, ...(online ?? [])].filter((t) => t.origin?.offline && !seen.has(t.id) && !!seen.add(t.id));
    }, [tracks, online]),
    choosing = useStore(selection, (x) => x.owner !== null);
  if (!kept.length) return null;
  return (
    <Disclosure className={s.offline} title={tx('s.ol.offline.list')} note={tx('s.tracks', { n: kept.length })}>
      {!choosing && (
        <div className={s.offlineTools}>
          {/* (the list below is the page's own while it is open: choosing starts in it) */}
          <Button size="sm" kind="ghost" icon="select" data-test="offline-select" onClick={() => startSelect()}>
            {tx('s.select')}
          </Button>
        </div>
      )}
      <TrackList tracks={kept} primary playlist={OFFLINE_LIST} />
    </Disclosure>
  );
}
/** a size as people read it: MB below a gigabyte, else GB with one decimal */
const sizeText = (bytes: number) =>
  bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB';
/** The settings' parts, numbered, down the left: read from the page's own groups (a new group shows here by itself); the
 *  one in view marked, a click scrolls to it. */
function SettingsIndex() {
  const [items, setItems] = useState<string[]>([]),
    [cur, setCur] = useState(0),
    box = useRef<HTMLElement>(null),
    pinned = useRef<number | null>(null);
  const groups = () => [...(box.current?.parentElement?.querySelectorAll<HTMLElement>('[data-group]') || [])];
  useLayoutEffect(() => {
    const read = () => setItems(groups().map((g) => g.querySelector('h2')?.textContent || ''));
    read();
    const mo = new MutationObserver(read);
    if (box.current?.parentElement)
      mo.observe(box.current.parentElement, { childList: true, subtree: true, characterData: true });
    // (the one whose heading has passed the top; at the very bottom — where the last ones can never reach the top — the
    // last; and one picked from here stays marked until the page is scrolled by hand)
    const sc = box.current?.closest<HTMLElement>('[data-scroll]');
    const onScroll = () => {
      if (pinned.current != null) {
        setCur(pinned.current);
        return;
      }
      const gs = groups(),
        top = (sc ? viewTop(sc) : 0) + 120;
      let k = 0;
      gs.forEach((g, i) => {
        if (g.getBoundingClientRect().top <= top) k = i;
      });
      if (sc && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) k = gs.length - 1;
      setCur(Math.max(0, k));
    };
    const byHand = () => {
      pinned.current = null;
    };
    onScroll();
    sc?.addEventListener('scroll', onScroll, { passive: true });
    for (const e of ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const)
      sc?.addEventListener(e, byHand, { passive: true });
    return () => {
      mo.disconnect();
      sc?.removeEventListener('scroll', onScroll);
      for (const e of ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const) sc?.removeEventListener(e, byHand);
    };
  }, []);
  return (
    <nav className={s.index} ref={box} aria-label={tx('s.settings')}>
      <ol>
        {items.map((t, i) => (
          <li key={i}>
            <button
              type="button"
              aria-current={i === cur || undefined}
              onClick={() => {
                pinned.current = i;
                setCur(i);
                groups()[i]?.scrollIntoView({
                  block: 'start',
                  behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                });
              }}
            >
              <span>{String(i + 1).padStart(2, '0')}</span>
              {t}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className={s.field}>
    <span title={splitNote(label)[1] || undefined}>{splitNote(label)[0]}</span>
    {children}
  </div>
);

/** The debug log as a text file the listener saves (and sends): the setup, the events, the frames. */
function saveDebugLog(version: string) {
  DEBUG.setup.version = version;
  DEBUG.setup.saved = new Date().toISOString();
  const blob = new Blob([DEBUG.text()], { type: 'text/plain' }),
    a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cadenza-debug-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** A setting drawn from its declaration, in this page's row. */
const SettingField = ({ k }: { k: SettingKey }) => (
  <SharedField k={k} frame={({ label, children }) => <Field label={label}>{children}</Field>} />
);
