// The app's own settings, in the order they are looked for: appearance, music folders, the picture, the sound, online
// sources, the desktop lyrics, the system; then, folded, the diagnostics and the stored data. What acts in one view is set
// in that view (4.0.0 phase 7): the effect lyrics' captions and the MV's look in the effect view's song panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { tx, LANGS, currentLang, words, type Lang } from '../../i18n';
import { UI_FONTS, applyUiFont } from '../uifont';
import { D, Lib, Online, type OnlineCache, type Settings } from '../bridge';
import { player } from '../playback/projection';
import { settings, lib, useStore, remember, keep, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Seg, Toggle, Note, Dropdown, Disclosure, splitNote, usePresence, option } from '../ui/kit';
import { hifi, refresh as hifiRefresh } from '../playback/hifi';
import { DEBUG } from '../../engine';
import { setLang, setSettings } from '../actions/settings';
import { askConfirm } from './Modals';
import { readAllRhythmsAgain, clearStoredData, resetEverything } from '../actions/data';
import type { SettingKey } from '../settings/schema';
import { SettingField as SharedField } from '../ui/SettingField';
import { viewTop } from '../ui/rows-window';
import { online, sourceName, signOut } from '../online';
import { connectSource } from '../ui/OnlineSignIn';
import { selection, startSelect } from '../selection';
import { OFFLINE_LIST } from '../commands/library';
import { TrackList } from './Library';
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
  return (
    <div className={s.settings}>
      <SettingsIndex />
      <div className={s.doc + ' stagger'}>
        <header className={s.head}>
          <h1 className="display">{tx('s.settings')}</h1>
        </header>
        <Group title={tx('s.set.look')}>
          <SettingField k="theme" />
          {st.theme !== 'dark' && <SettingField k="tone" />}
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
        <Group title={tx('s.set.folders')} help={tx('s.set.watchHelp')}>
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
        <Group title={tx('s.set.perf')} help={tx('s.set.scaleHelp')}>
          <SettingField k="gfx" />
          <Note>{tx('s.set.gfx.' + (st.gfx === 'optimized' || st.gfx === 'lite' ? st.gfx : 'default') + 'Help')}</Note>
          <SettingField k="scale" />
          <SettingField k="fps" />
          <Note>
            <Icon n="alert" size={14} /> {tx('s.set.photosens')}
          </Note>
        </Group>
        <AudioGroup st={st} />
        <OnlineGroup />
        <Group title={tx('s.set.desk')} help={tx('s.set.desk.help')}>
          <SettingField k="deskLyrics" />
          <SettingField k="deskLock" />
          <SettingField k="deskSize" />
        </Group>
        <Group title={tx('s.set.system2')}>
          {st.platform !== 'linux' && <SettingField k="openAtLogin" />}
          <SettingField k="closeToTray" />
        </Group>
        {/* what most people never need: the diagnostics and the stored data. One press away, and it stays open once
            opened */}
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
        {advanced.shown && (
          <div
            className={s.advancedBody}
            data-presence=""
            data-closing={advanced.closing || undefined}
            inert={advanced.closing}
          >
            <Group title={tx('s.set.diag')} help={tx('s.set.diagHelp')}>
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
        <Group title={tx('s.set.about')}>
          <Note>{tx('s.set.aboutText', { v: st.version || '' })}</Note>
        </Group>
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
    <Group title={tx('s.set.data')} help={tx('s.set.dataHelp')}>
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
  return (
    <Group title={tx('s.set.audio')} help={tx('s.set.audioHelp')}>
      <Field label={tx('s.set.out')}>
        <div className={s.segWrap}>
          <Seg
            size="sm"
            fit
            value={on ? 'hifi' : 'standard'}
            onChange={(v) => {
              if (v === 'hifi' && !h.supported) return;
              set({ audioOut: v });
            }}
            options={[option('standard', 's.set.out.std'), option('hifi', 's.set.out.hifi')]}
          />
        </div>
      </Field>
      {!h.supported && <Note>{tx('s.set.hifiNo')}</Note>}
      {on && h.supported && (
        <>
          <Field label={tx('s.set.device')}>
            <Dropdown
              label={tx('s.set.device')}
              value={st.audioDevice || ''}
              onChange={(v) => set({ audioDevice: v })}
              options={[['', tx('s.set.device.def')], ...h.devices.map((d) => [d.id, d.name] as [string, string])]}
            />
          </Field>
          <Note>
            {!h.running
              ? tx('s.set.hifiStart')
              : h.caps && !rates
                ? tx(h.caps.why === 'exclusive-not-allowed' ? 's.set.noExclAllowed' : 's.set.noExcl')
                : h.caps
                  ? `${h.caps.name}${rates ? ' · ' + tx('s.set.rates', { r: rates.map(khz).join(' / ') + ' kHz' }) : ''}`
                  : ''}
          </Note>
        </>
      )}
      <SettingField k="volBalance" />
      {st.volBalance !== false && on && h.supported && h.hw && (
        <Note>{tx(h.hw.supported ? 's.set.balanceHw' : 's.set.balanceNoHw')}</Note>
      )}
    </Group>
  );
}
// a group: its title and what it is for on the left, its controls on the right, a hairline above (`id`: a group the
// app may open the settings at, showGroup)
const Group = ({ title, help, id, children }: { title: string; help?: string; id?: string; children: ReactNode }) => (
  <section className={s.group} data-group={id ?? ''}>
    <header>
      <h2>{title}</h2>
      {help && <Note>{help}</Note>}
    </header>
    <div className={s.body}>{children}</div>
  </section>
);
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
