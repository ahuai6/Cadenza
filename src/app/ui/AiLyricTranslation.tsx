import { useEffect, useRef, useState } from 'react';
import { addTranslations, isTtml, parseLyrics, readableTtml } from '../../engine';
import { tx } from '../../i18n';
import { LyricAI, type AiEntry, type AiTranslationPreferences, type AiTranslationRow } from '../bridge';
import { canEdit } from '../editing';
import { Button, Note, Row, Dropdown, Disclosure, Check, kit, type Opt } from './kit';
import s from './LyricSources.module.css';

const fresh: Omit<AiEntry, 'id'> & { id?: string; key: string } = {
  name: 'OpenAI',
  provider: 'openai',
  base: '',
  protocol: 'chat',
  model: '',
  timeout: 90000,
  language: 'zh-Hans',
  key: '',
};

export function AiLyricTranslation({
  text,
  context,
  apply,
  stageAuxiliary,
  auxiliaryTargets,
}: {
  text: string;
  context: string;
  apply: (value: string) => void;
  stageAuxiliary?: (value: string, destination: string, replace: boolean) => boolean;
  auxiliaryTargets: { id: string; label: string }[];
}) {
  const api = LyricAI!;
  const [opened, open] = useState(false);
  const [entries, setEntries] = useState<AiEntry[]>([]);
  const [chatgpt, setChatgpt] = useState({ connected: false, inference: false });
  const [entry, setEntry] = useState(fresh);
  const [service, setService] = useState('chatgpt');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [language, setLanguage] = useState('zh-Hans');
  const [instructions, setInstructions] = useState('');
  const [timeout, setTimeout] = useState(90000);
  const preferences = useRef<Record<string, AiTranslationPreferences>>({});
  const native = isTtml(text);
  const [mode, setMode] = useState(native ? 'missing' : 'all');
  const [destination, setDestination] = useState(auxiliaryTargets[0]?.id || '');
  const [replaceAuxiliary, setReplaceAuxiliary] = useState(false);
  const [first, setFirst] = useState(1);
  const [last, setLast] = useState(1);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [draft, setDraft] = useState<{
    text: string;
    language: string;
    rows: AiTranslationRow[];
    replace: boolean;
    stamps: string[];
    lineCount: number;
  } | null>(null);
  const current = useRef(text);
  const request = useRef(0);
  const selection = useRef(service);

  useEffect(() => {
    current.current = text;
    request.current++;
    void api.cancel();
    setDraft(null);
    setBusy((value) => (value === 'translate' ? '' : value));
    return () => {
      request.current++;
      void api.cancel();
    };
  }, [api, text]);
  useEffect(
    () => () => {
      void api.cancelSignIn();
    },
    [api],
  );

  async function refresh(restore = false) {
    const state = await api.state();
    if (state.ok) {
      setEntries(state.value.entries);
      setChatgpt(state.value.chatgpt);
      preferences.current = state.value.preferences.byService;
      if (restore) choose(state.value.preferences.service, state.value.entries);
    } else setNotice(state.why);
  }
  async function control(name: string, action: () => Promise<{ ok: boolean; why?: string }>) {
    setBusy(name);
    setNotice('');
    try {
      const result = await action();
      if (!result.ok) setNotice(result.why || 'network');
      await refresh();
    } catch {
      setNotice('network');
    } finally {
      setBusy('');
    }
  }
  function choose(id: string, options = entries) {
    selection.current = id;
    setService(id);
    setModels([]);
    const selected = options.find((item) => item.id === id);
    const saved = preferences.current[id];
    setModel(saved?.model ?? selected?.model ?? '');
    setLanguage(saved?.language ?? selected?.language ?? 'zh-Hans');
    setInstructions(saved?.instructions ?? '');
    setTimeout(saved?.timeout ?? selected?.timeout ?? 90000);
  }
  async function translate() {
    const source = native ? readableTtml(text) : [];
    if (!source || !canEdit()) return;
    const timed = !native && /^\[(?:\d+:\d+|\d+,\d+\])/m.test(text);
    const lines = native
      ? source
          .filter((row) => row.kind === 'main')
          .map((row) => ({ label: row.label, text: row.slots.map((part) => part.value).join(''), stamp: '' }))
      : timed
        ? parseLyrics(text).lines.map((row) => {
            const ms = Math.max(0, Math.round(row.t * 1000));
            const stamp =
              '[' +
              Math.floor(ms / 60000) +
              ':' +
              String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
              '.' +
              String(ms % 1000).padStart(3, '0') +
              ']';
            return { label: null, text: row.text, stamp };
          })
        : text.split(/\r?\n/).map((value) => ({ label: null, text: value, stamp: '' }));
    const existing = new Set(
      source
        .filter((row) => row.kind === 'translation' && row.lang.toLowerCase() === language.toLowerCase())
        .map((row) => row.label)
        .filter(Boolean),
    );
    const rows = lines.flatMap((row, index) => {
      const value = row.text;
      if (
        !value.trim() ||
        (mode === 'missing' && existing.has(row.label)) ||
        (mode === 'range' && (index + 1 < first || index + 1 > last))
      )
        return [];
      return [{ id: 'line-' + index, text: value }];
    });
    if (!rows.length) {
      setNotice('empty');
      return;
    }
    const run = ++request.current;
    setBusy('translate');
    setDraft(null);
    setNotice('');
    try {
      const contextText = [context, ...lines.map((row) => row.text)].join('\n').slice(0, 15000);
      const result = await api.translate({
        service,
        model,
        language,
        instructions,
        timeout,
        context: contextText,
        rows,
      });
      if (run !== request.current || current.current !== text || !canEdit()) return;
      if (!result.ok) setNotice(result.why === 'timeout' ? 'request-timeout' : result.why);
      else {
        const byId = new Map(result.value.map((row) => [row.id, row]));
        setDraft({
          text,
          language,
          rows: rows.map(({ id }) => byId.get(id)!),
          replace: mode !== 'missing',
          stamps: lines.map((line) => line.stamp),
          lineCount: lines.length,
        });
      }
    } catch {
      if (run === request.current) setNotice('network');
    } finally {
      if (run === request.current) setBusy('');
    }
  }
  const dis = !!busy;
  return (
    <Disclosure
      className={s.ai}
      title={tx('lyricAi.title')}
      onToggle={(on) => {
        if (on && !opened) {
          open(true);
          void refresh(true).catch(() => setNotice('network'));
        }
      }}
    >
      {opened && (
        <div className={s.ai} data-test="lyric-ai">
          <Disclosure title={tx('lyricAi.settings')}>
            <Row>
              <Button size="sm" disabled={dis} onClick={() => void control('login', () => api.signIn())}>
                Continue with ChatGPT
              </Button>
              {busy === 'login' && (
                <Button size="sm" kind="ghost" onClick={() => void api.cancelSignIn()}>
                  {tx('lyricAi.cancel')}
                </Button>
              )}
              {chatgpt.connected && (
                <Button
                  disabled={dis}
                  size="sm"
                  kind="ghost"
                  onClick={() => void control('logout', () => api.signOut())}
                >
                  {tx('lyricAi.logout')}
                </Button>
              )}
            </Row>
            <Note>
              {tx(
                chatgpt.inference
                  ? 'lyricAi.allowed'
                  : chatgpt.connected
                    ? 'lyricAi.plan-access'
                    : 'lyricAi.disconnected',
              )}
            </Note>
            <fieldset disabled={dis}>
              <b>{tx('lyricAi.api')}</b>
              <Row>
                <Field label={tx('lyricAi.configuration')}>
                  <Dropdown
                    label={tx('lyricAi.configuration')}
                    value={entry.id || ''}
                    options={[['', tx('lyricAi.new')], ...entries.map(({ id, name }) => [id, name] as Opt)]}
                    onChange={(v) => {
                      const selected = entries.find((item) => item.id === v);
                      setEntry(selected ? { ...selected, key: '' } : fresh);
                    }}
                  />
                </Field>
                <Field label={tx('lyricAi.service')}>
                  <Dropdown
                    label={tx('lyricAi.service')}
                    value={entry.provider}
                    options={[
                      ['openai', 'OpenAI'],
                      ['deepseek', 'DeepSeek'],
                      ['compatible', 'OpenAI-compatible'],
                    ]}
                    onChange={(v) => {
                      if (entry.id) return;
                      const provider = v as AiEntry['provider'];
                      setEntry({
                        ...fresh,
                        provider,
                        name: provider === 'openai' ? 'OpenAI' : provider === 'deepseek' ? 'DeepSeek' : '',
                        model: provider === 'deepseek' ? 'deepseek-flash' : '',
                      });
                    }}
                  />
                </Field>
              </Row>
              <Field label={tx('lyricAi.name')}>
                <input
                  maxLength={80}
                  value={entry.name}
                  onChange={(event) => setEntry({ ...entry, name: event.target.value })}
                />
              </Field>
              {entry.provider === 'compatible' && (
                <Row>
                  <Field label="Base URL">
                    <input
                      type="url"
                      value={entry.base}
                      onChange={(event) => setEntry({ ...entry, base: event.target.value })}
                    />
                  </Field>
                  <Field label="API">
                    <Dropdown
                      label="API"
                      value={entry.protocol}
                      options={[
                        ['chat', 'Chat Completions'],
                        ['responses', 'Responses'],
                      ]}
                      onChange={(v) => setEntry({ ...entry, protocol: v as AiEntry['protocol'] })}
                    />
                  </Field>
                </Row>
              )}
              <Field label="API Key">
                <input
                  type="password"
                  autoComplete="off"
                  maxLength={4096}
                  value={entry.key}
                  onChange={(event) => setEntry({ ...entry, key: event.target.value })}
                />
              </Field>
              <Row>
                <Field label={tx('lyricAi.model')}>
                  <input
                    maxLength={120}
                    value={entry.model}
                    onChange={(event) => setEntry({ ...entry, model: event.target.value })}
                  />
                </Field>
                <Field label={tx('lyricAi.language')}>
                  <input
                    maxLength={30}
                    value={entry.language}
                    onChange={(event) => setEntry({ ...entry, language: event.target.value })}
                  />
                </Field>
                <Field label={tx('lyricAi.timeout')}>
                  <input
                    type="number"
                    min={10}
                    max={180}
                    value={entry.timeout / 1000}
                    onChange={(event) => setEntry({ ...entry, timeout: +event.target.value * 1000 })}
                  />
                </Field>
              </Row>
              <Row>
                <Button
                  size="sm"
                  disabled={!entry.name.trim() || (!entry.id && !entry.key)}
                  onClick={() => {
                    const payload = entry;
                    setEntry({ ...entry, key: '' });
                    void control('save', async () => {
                      const result = await api.save(payload);
                      if (result.ok) {
                        setEntry({ ...result.value, key: '' });
                        choose(result.value.id, [...entries.filter(({ id }) => id !== result.value.id), result.value]);
                      }
                      return result;
                    });
                  }}
                >
                  {tx('lyricAi.save')}
                </Button>
                {entry.id && (
                  <Button
                    size="sm"
                    kind="danger"
                    onClick={() =>
                      void control('remove', async () => {
                        const result = await api.remove(entry.id!);
                        if (result.ok) {
                          setEntry(fresh);
                          if (service === entry.id) choose('chatgpt');
                        }
                        return result;
                      })
                    }
                  >
                    {tx('lyricAi.remove')}
                  </Button>
                )}
              </Row>
            </fieldset>
          </Disclosure>
          <fieldset disabled={dis}>
            <Row>
              <Field label={tx('lyricAi.service')}>
                <Dropdown
                  label={tx('lyricAi.service')}
                  value={service}
                  options={[['chatgpt', 'ChatGPT'], ...entries.map(({ id, name }) => [id, name] as Opt)]}
                  onChange={(v) => choose(v)}
                />
              </Field>
              <Field label={tx('lyricAi.model')}>
                {models.length > 0 ? (
                  <Dropdown
                    label={tx('lyricAi.model')}
                    value={models.includes(model) ? model : ''}
                    options={[
                      ...(models.includes(model) ? [] : [['', model || tx('lyricAi.model')] as Opt]),
                      ...models.map((id) => [id, id] as Opt),
                    ]}
                    onChange={setModel}
                  />
                ) : (
                  <input maxLength={120} value={model} onChange={(event) => setModel(event.target.value)} />
                )}
              </Field>
            </Row>
            <Row>
              <Button
                size="sm"
                kind="ghost"
                onClick={() =>
                  void control('models', async () => {
                    const result = await api.models(service);
                    if (result.ok && selection.current === service) {
                      setModels(result.value);
                      if (!model) setModel(result.value[0] || '');
                      setNotice('connection-ok');
                    }
                    return result;
                  })
                }
              >
                {tx('lyricAi.models')}
              </Button>
            </Row>
            <Row>
              <Field label={tx('lyricAi.language')}>
                <input maxLength={30} value={language} onChange={(event) => setLanguage(event.target.value)} />
              </Field>
              <Field label={tx('lyricAi.range')}>
                <Dropdown
                  label={tx('lyricAi.range')}
                  value={mode}
                  options={[
                    ...(native ? [['missing', tx('lyricAi.missing')] as Opt] : []),
                    ['all', tx('lyricAi.all')],
                    ['range', tx('lyricAi.range')],
                  ]}
                  onChange={setMode}
                />
              </Field>
            </Row>
            {mode === 'range' && (
              <Row>
                <Field label={tx('lyricAi.first')}>
                  <input type="number" min={1} value={first} onChange={(event) => setFirst(+event.target.value)} />
                </Field>
                <Field label={tx('lyricAi.last')}>
                  <input type="number" min={first} value={last} onChange={(event) => setLast(+event.target.value)} />
                </Field>
              </Row>
            )}
            <Field label={tx('lyricAi.instructions')}>
              <input maxLength={1500} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
            </Field>
            <Row>
              <Field label={tx('lyricAi.timeout')}>
                <input
                  type="number"
                  min={10}
                  max={180}
                  value={timeout / 1000}
                  onChange={(event) => setTimeout(Number(event.target.value) * 1000)}
                />
              </Field>
            </Row>
            <Row>
              <Button
                size="sm"
                kind="ghost"
                onClick={() =>
                  void control('preferences', () =>
                    api.preferences({ service, model, language, instructions, timeout }),
                  )
                }
              >
                {tx('lyricAi.saveDefaults')}
              </Button>
            </Row>
          </fieldset>
          <Note>{tx('lyricAi.privacy')}</Note>
          <Row>
            <Button size="sm" kind="primary" disabled={dis || !model.trim()} onClick={() => void translate()}>
              {tx('lyricAi.translate')}
            </Button>
            {busy === 'translate' && (
              <Button size="sm" kind="ghost" onClick={() => void api.cancel()}>
                {tx('lyricAi.cancel')}
              </Button>
            )}
          </Row>
          {notice && (
            <div role="status">
              <Note>
                {tx('lyricAi.' + notice) === 'lyricAi.' + notice
                  ? tx('lyricAi.failed') + ' (' + notice + ')'
                  : tx('lyricAi.' + notice)}
              </Note>
            </div>
          )}
          {draft && (
            <div className={s.ai}>
              {!native && (
                <Row>
                  <Field label={tx('lyricAi.target')}>
                    <Dropdown
                      label={tx('lyricAi.target')}
                      value={destination}
                      options={auxiliaryTargets.map((item) => [item.id, item.label] as Opt)}
                      onChange={setDestination}
                    />
                  </Field>
                  <Check
                    label={tx('lyricAi.replaceAuxiliary')}
                    checked={replaceAuxiliary}
                    onChange={setReplaceAuxiliary}
                  />
                </Row>
              )}
              <div className={s.aiRows}>
                {draft.rows.map((row) => (
                  <label className={s.aiRow} key={row.id}>
                    <small>{Number(row.id.slice(5)) + 1}</small>
                    <input
                      value={row.translation}
                      maxLength={4000}
                      onChange={(event) => {
                        const translation = event.target.value;
                        setDraft({
                          ...draft,
                          rows: draft.rows.map((item) => (item.id === row.id ? { ...item, translation } : item)),
                        });
                      }}
                    />
                  </label>
                ))}
              </div>
              <Row>
                <Button
                  size="sm"
                  kind="primary"
                  disabled={draft.text !== text || draft.rows.some((row) => !row.translation.trim())}
                  onClick={() => {
                    if (!canEdit() || draft.text !== current.current) return;
                    if (!native) {
                      const translated = new Map(draft.rows.map((row) => [Number(row.id.slice(5)), row.translation]));
                      const value = Array.from(
                        { length: draft.lineCount },
                        (_, index) => draft.stamps[index] + (translated.get(index) || ''),
                      ).join('\n');
                      if (stageAuxiliary?.(value, destination, replaceAuxiliary)) setDraft(null);
                      else setNotice('auxiliary-exists');
                      return;
                    }
                    const result = addTranslations(
                      text,
                      draft.language,
                      draft.rows.map((row) => ({
                        row: Number(row.id.slice(5)),
                        translation: row.translation,
                      })),
                      'translation',
                      draft.replace,
                    );
                    if (result?.added) {
                      apply(result.text);
                      setDraft(null);
                      setNotice('applied');
                    } else setNotice('unchanged');
                  }}
                >
                  {tx('lyricAi.apply')}
                </Button>
                <Button size="sm" kind="ghost" onClick={() => setDraft(null)}>
                  {tx('lyricAi.cancel')}
                </Button>
              </Row>
            </div>
          )}
        </div>
      )}
    </Disclosure>
  );
}
/** A label over its control, as the kit's fields are. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className={kit.field}>
      <span>{label}</span>
      {children}
    </label>
  );
}
