// A song's lyrics: which of its sources plays, what each holds, a search for more, and — in the edit mode — a draft of
// the chosen source edited line by line (its times, its words and their own times; for TTML also its language tracks),
// or as text, then written back to that source. Every control here is one of the shared kit's; every word goes through
// the dictionary (lyric-words.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addTranslations,
  appendTtmlLine,
  applyTimedTtmlText,
  emptyTtml,
  keepTtmlLanguage,
  mergeAuxiliaryLyrics,
  openTtml,
  readableTtml,
  removeTtmlLanguage,
  replaceTtmlTrack,
  timedTtmlText,
  translationPlan,
  updateTtml,
  isTtml,
  parseLrcRows,
  editLrc,
  addLrcRow,
  removeLrcRow,
  lrcRowText,
  isLrcTime,
} from '../../engine';
import { tx } from '../../i18n';
import { Lib, LyricAI, type LyricField, type LyricSources, type LyricTarget } from '../bridge';
import { canEdit, stageLyricDraft, useEditing, useEditingDraft } from '../editing';
import { commitLyricField, previewLyrics, resetLyricPreview, switchLyricSource } from '../playback/lyric-edit';
import { lib, trackOf, useStore } from '../state';
import { AiLyricTranslation } from './AiLyricTranslation';
import { LyricTextEditor } from './LyricTextEditor';
import {
  Button,
  Note,
  Row,
  Dropdown,
  Disclosure,
  Input,
  Seg,
  Check,
  IconButton,
  Badge,
  TextArea,
  type Opt,
} from './kit';
import s from './LyricSources.module.css';

type Aux = 'translation' | 'transliteration';
const AUX: Aux[] = ['translation', 'transliteration'];
const auxOptions = (): [Aux, string][] => AUX.map((k) => [k, tx('ly.' + k)]);

export function LyricSourcesEditor({ id }: { id: string }) {
  const [data, setData] = useState<LyricSources | null>();
  const [selected, choose] = useState('');
  const [message, notice] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = useEditing();
  const library = useStore(lib, (value) => value.tracks.find((track) => track.id === id)?.lyricsRevision);
  const request = useRef(0);
  async function reload() {
    const run = ++request.current;
    const next = await Lib?.lyricSources(id).catch(() => null);
    if (run === request.current) setData(next ?? null);
    return next;
  }
  useEffect(() => {
    void reload();
    return () => {
      request.current++;
    };
  }, [id, library]);
  if (data === undefined) return <Note>{tx('s.searching')}</Note>;
  if (!data) return <Note>{tx('ly.unreadable')}</Note>;
  const options = [...data.fields, ...data.targets];
  const target =
    options.find((field) => field.id === selected) ?? options.find((field) => field.id === data.primary) ?? options[0];
  const field = data.fields.find((field) => field.id === target?.id);
  const sourceOptions: Opt[] = options.map((item) => [
    item.id,
    item.label,
    undefined,
    'revision' in item
      ? item.format.toUpperCase() + (item.id === data.primary ? ' · ' + tx('ly.playing') : '')
      : tx('ly.new'),
  ]);
  return (
    <div className={s.editor}>
      {/* the source: which one, and making it the one that plays */}
      <div className={s.sourceBar}>
        <Dropdown
          label={tx('ly.source')}
          value={target?.id || ''}
          options={sourceOptions}
          onChange={(v) => {
            if (busy) return;
            choose(v);
            notice('');
          }}
        />
        {field && field.id !== data.primary && (
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                if (!(await switchLyricSource(id, field.id))) notice(tx('ly.switchFailed'));
                await reload();
              } catch {
                notice(tx('ly.switchFailed'));
              } finally {
                setBusy(false);
              }
            }}
          >
            {tx('ly.use')}
          </Button>
        )}
      </div>
      {data.errors.length > 0 && <Note>{tx('ly.someUnread', { list: data.errors.join(', ') })}</Note>}
      {message && <Note>{message}</Note>}
      {field && !editing && <LyricLines text={field.text} />}
      {field && <LyricSourcePreview key={id + ':' + field.revision} id={id} field={field} fields={data.fields} />}
      {!editing && (
        <Disclosure title={tx('ly.search')}>
          <LyricLookup id={id} />
        </Disclosure>
      )}
      {target && editing && (
        <LyricDraft
          key={id + ':' + target.id + ':' + (field?.revision ?? 'new')}
          id={id}
          target={target}
          field={field}
          fields={data.fields}
          busy={busy}
          setBusy={setBusy}
          translationTargets={options
            .filter(
              (item) =>
                item.id === 'sidecar:translation' ||
                item.id === 'new:translation' ||
                (item.id.startsWith('flac:') && item.label.toUpperCase() === 'LYRICS_TRANSLATION'),
            )
            .filter((item) => !('writable' in item) || item.writable === true)}
          stageTranslation={
            field && !/translation/i.test(field.id)
              ? (value, destination, replace) => {
                  const existing = data.fields.find((item) => item.id === destination);
                  const revised = existing ? mergeAuxiliaryLyrics(existing.text, value, replace) : value;
                  if (
                    revised === null ||
                    !stageLyricDraft(
                      'lyric-source:' + id + ':' + destination + ':' + (existing?.revision ?? 'new'),
                      revised,
                    )
                  )
                    return false;
                  choose(destination);
                  notice(tx('lyricAi.applied'));
                  return true;
                }
              : undefined
          }
          saved={async () => {
            await reload();
            notice(tx('ly.saved'));
          }}
        />
      )}
    </div>
  );
}

/** A source's lines as they read — each line's time and its text; a translation or a reading of a line under it —
 *  never the file's own markup. */
function LyricLines({ text }: { text: string }) {
  const lines = useMemo(() => {
    if (isTtml(text))
      return (readableTtml(text) ?? []).map((row) => ({
        at: row.begin ?? '',
        text: row.slots.map((slot) => slot.value).join(''),
        sub: row.kind !== 'main',
      }));
    return parseLrcRows(text)
      .rows.filter((row) => row.raw === undefined)
      .map((row) => ({ at: row.times[0] ?? '', text: lrcRowText(row), sub: !!row.sub }));
  }, [text]);
  if (!lines.length) return <Note>{tx('ly.noLines')}</Note>;
  return (
    <ol className={s.read} aria-label={tx('ly.lines')}>
      {lines.map((line, i) => (
        <li key={i} data-sub={line.sub || undefined}>
          <time>{line.sub ? '' : line.at}</time>
          <span>{line.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** Hear a source for a moment without choosing it: as it is, one TTML language track alone, or a TTML source with
 *  an LRC source's lines laid in as its translation or reading. */
function LyricSourcePreview({ id, field, fields }: { id: string; field: LyricField; fields: LyricField[] }) {
  const [auxiliary, setAuxiliary] = useState('');
  const [role, setRole] = useState<Aux>('translation');
  const [track, setTrack] = useState('');
  const [message, notice] = useState('');
  const ttml = field.format === 'ttml';
  const rows = useMemo(() => (ttml ? readableTtml(field.text) : null), [ttml, field.text]);
  const tracks = Array.from(
    new Set(
      rows
        ?.filter((row) => row.kind === 'translation' || row.kind === 'transliteration')
        .map((row) => row.kind + ':' + row.lang),
    ),
  );
  const lrcs = fields.filter((item) => item.format === 'lrc');
  async function preview() {
    let text = field.text;
    if (auxiliary) {
      const source = fields.find((item) => item.id === auxiliary);
      if (!source) return;
      const plan = translationPlan(text, source.text);
      const result = addTranslations(text, 'und-x-preview', plan.rows, role);
      if (!result?.added) {
        notice(tx('ly.noMatch'));
        return;
      }
      text = result.text;
      if (result.added < plan.rows.length) notice(tx('ly.partly', { n: result.added }));
    } else if (track) {
      const [kind, lang] = track.split(':');
      text = keepTtmlLanguage(text, kind, lang);
    }
    if ((await previewLyrics(id, text)) && !auxiliary) notice(tx('ly.previewing'));
  }
  return (
    <Disclosure title={tx('ly.preview')} note={tx('ly.previewNote')}>
      {ttml && tracks.length > 0 && (
        <Dropdown
          label={tx('ly.track')}
          value={track}
          options={[['', tx('ly.allTracks')], ...tracks.map((item) => [item, item] as Opt)]}
          onChange={setTrack}
        />
      )}
      {ttml && lrcs.length > 0 && (
        <Row>
          <Dropdown
            label={tx('ly.auxSource')}
            value={auxiliary}
            options={[['', tx('ly.noAux')], ...lrcs.map((item) => [item.id, item.label] as Opt)]}
            onChange={setAuxiliary}
          />
          {auxiliary && <Seg size="sm" value={role} onChange={setRole} options={auxOptions()} />}
        </Row>
      )}
      <Row>
        <Button size="sm" onClick={() => void preview().catch(() => notice(tx('ly.previewFailed')))}>
          {tx('ly.previewGo')}
        </Button>
        <Button
          size="sm"
          kind="ghost"
          onClick={() =>
            void resetLyricPreview(id)
              .then(() => notice(tx('ly.previewEnded')))
              .catch(() => notice(tx('ly.restoreFailed')))
          }
        >
          {tx('ly.previewEnd')}
        </Button>
      </Row>
      {message && <Note>{message}</Note>}
    </Disclosure>
  );
}

/** Lyrics found for this song: each result a card — where it is from, how it is timed — to hear for a moment, or
 *  (in a draft) to take as the draft, or to lay its translation into a TTML draft. */
function LyricLookup({
  id,
  useDraft,
  matchTrack,
}: {
  id: string;
  useDraft?: (value: string) => void;
  matchTrack?: (original: string, auxiliary: string, kind: Aux) => void;
}) {
  const track = trackOf(id);
  const [title, setTitle] = useState(track?.title ?? '');
  const [artist, setArtist] = useState(track?.artist ?? '');
  const [result, setResult] = useState<Awaited<ReturnType<NonNullable<typeof Lib>['searchLyrics']>>>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
      void Lib?.cancelLyricSearch();
    },
    [],
  );
  const search = async () => {
    if (busy || !title.trim()) return;
    const run = ++request.current;
    setBusy(true);
    setResult([]);
    setNote('');
    try {
      const items = await Lib!.searchLyrics({
        title,
        artist,
        album: track?.album,
        duration: track?.duration,
        isrc: track?.isrc?.[0],
      });
      if (run === request.current) {
        setResult(items);
        setNote(items.length ? '' : tx('ly.notFound'));
      }
    } catch {
      if (run === request.current) setNote(tx('ly.searchFailed'));
    } finally {
      if (run === request.current) setBusy(false);
    }
  };
  return (
    <div className={s.lookup}>
      <div className={s.lookupForm}>
        <Input label={tx('ly.title')} value={title} onChange={setTitle} onEnter={search} />
        <Input label={tx('ly.artist')} value={artist} onChange={setArtist} onEnter={search} />
        {busy ? (
          <Button
            size="sm"
            onClick={() => {
              request.current++;
              void Lib!.cancelLyricSearch();
              setBusy(false);
            }}
          >
            {tx('lyricAi.cancel')}
          </Button>
        ) : (
          <Button size="sm" kind="primary" disabled={!title.trim()} onClick={search}>
            {tx('ly.searchGo')}
          </Button>
        )}
      </div>
      {busy && <Note>{tx('s.searching')}</Note>}
      {result.map((item) => {
        const text = item.synced || item.plain;
        if (!text) return null;
        return (
          <article key={item.id} className={s.hit}>
            <header>
              <b>{item.title}</b>
              <span>{item.artist}</span>
            </header>
            <div className={s.hitTags}>
              <Badge>{item.source}</Badge>
              <Badge>{item.format.toUpperCase()}</Badge>
              <Badge>{tx('lyricLookup.' + item.precision)}</Badge>
              {item.duration > 0 && <Badge>{Math.round(item.duration) + ' s'}</Badge>}
            </div>
            {(item.album || item.warnings.length > 0) && (
              <Note>
                {[item.album, ...item.warnings.map((warning) => tx('lyricLookup.' + warning))]
                  .filter(Boolean)
                  .join(' · ')}
              </Note>
            )}
            <Disclosure title={tx('ly.showText')}>
              <LyricLines text={text} />
            </Disclosure>
            {(
              [
                ['translation', item.translation],
                ['transliteration', item.transliteration],
              ] as const
            ).map(
              ([kind, value]) =>
                value && (
                  <Disclosure key={kind} title={tx('lyricLookup.' + kind)}>
                    <LyricLines text={value} />
                    {matchTrack && (
                      <Row>
                        <Button size="sm" onClick={() => canEdit() && matchTrack(text, value, kind)}>
                          {tx('lyricLookup.matchTrack')}
                        </Button>
                      </Row>
                    )}
                  </Disclosure>
                ),
            )}
            <Row>
              <Button
                size="sm"
                onClick={() =>
                  void previewLyrics(id, text)
                    .then((ok) => setNote(ok ? tx('ly.previewingHit') : tx('ly.songChanged')))
                    .catch(() => setNote(tx('ly.previewFailed')))
                }
              >
                {tx('ly.previewGo')}
              </Button>
              <Button
                size="sm"
                kind="ghost"
                onClick={() =>
                  void resetLyricPreview(id)
                    .then(() => setNote(tx('ly.previewEnded')))
                    .catch(() => setNote(tx('ly.restoreFailed')))
                }
              >
                {tx('ly.previewEnd')}
              </Button>
              {useDraft && (
                <Button size="sm" kind="primary" onClick={() => canEdit() && useDraft(text)}>
                  {tx('ly.useDraft')}
                </Button>
              )}
            </Row>
          </article>
        );
      })}
      {note && <Note>{note}</Note>}
    </div>
  );
}

/** A text field that hands its value over once it is left or Enter is pressed (one change in the draft's history per
 *  edit, not one a key). */
function CommitField({
  label,
  value,
  onCommit,
  mono,
  width,
  className,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  mono?: boolean;
  width?: number | string;
  className?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      type="text"
      aria-label={label}
      className={(mono ? s.time : s.text) + (className ? ' ' + className : '')}
      value={v}
      spellCheck={false}
      style={width != null ? { width } : undefined}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setV(value);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** An LRC draft, line by line: each line's time and its text — words timed one by one shown as words, their times
 *  under them when asked for — and lines added or taken away. Tags such as [ti:…] are kept as they are. */
function LrcRows({ text, update, notice }: { text: string; update: (v: string) => void; notice: (m: string) => void }) {
  const { rows } = useMemo(() => parseLrcRows(text), [text]);
  const [times, showTimes] = useState(false);
  const [first, setFirst] = useState('00:00.00');
  const lyric = rows.some((row) => row.raw === undefined);
  const put = (next: string) => (next === text ? notice(tx('ly.badTime')) : update(next));
  return (
    <div className={s.rowsBox}>
      <Row>
        <Check label={tx('ly.wordTimes')} checked={times} onChange={showTimes} />
      </Row>
      <div className={s.rows} role="list" aria-label={tx('ly.lines')}>
        {rows.map((row, i) => {
          if (row.raw !== undefined)
            return row.raw.trim() ? (
              <div key={i} className={s.tagRow} role="listitem">
                {row.raw}
              </div>
            ) : null;
          const timed = row.words.length > 1 || row.words.some((w) => w.at);
          return (
            <div key={i} className={s.row} data-sub={row.sub || undefined} role="listitem">
              <CommitField
                mono
                label={tx('ly.lineTime', { n: i + 1 })}
                value={row.times[0] ?? ''}
                onCommit={(v) => put(editLrc(text, { row: i, time: 0, value: v }))}
              />
              {row.times.length > 1 && <Badge>+{row.times.length - 1}</Badge>}
              <div className={s.words}>
                {!timed ? (
                  <CommitField
                    label={tx('ly.lineText', { n: i + 1 })}
                    value={row.words[0]?.text ?? ''}
                    width="100%"
                    onCommit={(v) => update(editLrc(text, { row: i, text: v }))}
                  />
                ) : (
                  row.words.map((w, k) => (
                    <span key={k} className={s.word}>
                      <CommitField
                        label={tx('ly.wordText', { n: i + 1, k: k + 1 })}
                        value={w.text}
                        width={Math.max(3, [...w.text].length + 1) + 'ch'}
                        onCommit={(v) => update(editLrc(text, { row: i, word: k, text: v }))}
                      />
                      {times && w.at && (
                        <CommitField
                          mono
                          className={s.wordTime}
                          label={tx('ly.wordTime', { n: i + 1, k: k + 1 })}
                          value={w.at}
                          onCommit={(v) => put(editLrc(text, { row: i, word: k, at: v }))}
                        />
                      )}
                    </span>
                  ))
                )}
              </div>
              <span className={s.rowTools}>
                <IconButton
                  n="plus"
                  size="sm"
                  label={tx('ly.addAfter')}
                  onClick={() => update(addLrcRow(text, i, row.times[0] ?? '00:00.00'))}
                />
                <IconButton
                  n="trash"
                  size="sm"
                  label={tx('ly.removeLine')}
                  onClick={() => update(removeLrcRow(text, i))}
                />
              </span>
            </div>
          );
        })}
      </div>
      {!lyric && (
        <Row>
          <CommitField mono label={tx('ly.newTime')} value={first} onCommit={setFirst} />
          <Button
            size="sm"
            onClick={() =>
              isLrcTime(first) ? update(addLrcRow(text, rows.length - 1, first)) : notice(tx('ly.badTime'))
            }
          >
            {tx('ly.addLine')}
          </Button>
        </Row>
      )}
    </div>
  );
}

/** A TTML draft, line by line on one language track at a time: the lines' times, their words and the words' own times;
 *  find and replace on the track, a track added or taken away, a line added. */
function TtmlRows({
  text,
  update,
  notice,
  lane,
  setLane,
}: {
  text: string;
  update: (v: string) => void;
  notice: (m: string) => void;
  lane: string;
  setLane: (v: string) => void;
}) {
  const rows = useMemo(() => readableTtml(text) ?? [], [text]);
  const lanes = Array.from(new Set(rows.map((row) => row.kind + ':' + row.lang)));
  const [times, showTimes] = useState(false);
  const [lineStart, setLineStart] = useState('0s');
  const [findLine, setFindLine] = useState('');
  const [replaceLine, setReplaceLine] = useState('');
  const [removeLane, setRemoveLane] = useState(false);
  const [newRole, setNewRole] = useState<Aux>('translation');
  const [newLang, setNewLang] = useState('zh-Hans');
  const [newRow, setNewRow] = useState('0');
  const [newText, setNewText] = useState('');
  const laneName = (name: string) => (name === 'main:' ? tx('ly.mainTrack') : name);
  const put = (next: string) => (next === text ? notice(tx('ly.badTime')) : update(next));
  return (
    <div className={s.rowsBox}>
      <Row>
        <Dropdown
          label={tx('ly.track')}
          value={lane}
          options={lanes.map((name) => [name, laneName(name)] as Opt)}
          onChange={(v) => {
            setLane(v);
            setRemoveLane(false);
          }}
        />
        <Check label={tx('ly.wordTimes')} checked={times} onChange={showTimes} />
      </Row>
      <div className={s.rows} role="list" aria-label={tx('ly.lines')}>
        {rows.map(
          (row, i) =>
            row.kind + ':' + row.lang === lane && (
              <div key={i} className={s.row} role="listitem">
                {row.kind === 'main' ? (
                  <span className={s.span}>
                    {(['begin', 'end'] as const).map((time) => (
                      <CommitField
                        key={time}
                        mono
                        label={tx(time === 'begin' ? 'ly.begin' : 'ly.end', { n: i + 1 })}
                        value={row[time] ?? ''}
                        onCommit={(v) => put(updateTtml(text, i, { time, value: v }))}
                      />
                    ))}
                  </span>
                ) : (
                  <small className={s.label}>{row.label || i + 1}</small>
                )}
                <div className={s.words}>
                  {(row.slots.length ? row.slots : [{ value: '', begin: null, end: null, timing: false }]).map(
                    (part, slot) => (
                      <span key={slot} className={s.word}>
                        <CommitField
                          label={tx('ly.wordText', { n: i + 1, k: slot + 1 })}
                          value={part.value}
                          width={row.slots.length > 1 ? Math.max(3, [...part.value].length + 1) + 'ch' : '100%'}
                          onCommit={(v) => update(updateTtml(text, i, { slot, value: v }))}
                        />
                        {times &&
                          part.timing &&
                          (['begin', 'end'] as const).map((time) => (
                            <CommitField
                              key={time}
                              mono
                              className={s.wordTime}
                              label={tx(time === 'begin' ? 'ly.wordBegin' : 'ly.wordEnd', { n: i + 1, k: slot + 1 })}
                              value={part[time] ?? ''}
                              onCommit={(v) => put(updateTtml(text, i, { time, value: v, word: slot }))}
                            />
                          ))}
                      </span>
                    ),
                  )}
                </div>
              </div>
            ),
        )}
      </div>
      {lane === 'main:' ? (
        <Row>
          <CommitField mono label={tx('ly.newTime')} value={lineStart} onCommit={setLineStart} />
          <Button
            size="sm"
            onClick={() => {
              const updated = appendTtmlLine(text, lineStart);
              if (updated === text) notice(tx('ly.badTime'));
              else update(updated);
            }}
          >
            {tx('ly.addLine')}
          </Button>
        </Row>
      ) : (
        /^(translation|transliteration):/.test(lane) && (
          <Row>
            <Button size="sm" kind="danger" onClick={() => setRemoveLane(!removeLane)}>
              {tx('ly.removeTrack')}
            </Button>
            {removeLane && (
              <Button
                size="sm"
                kind="danger"
                onClick={() => {
                  const [k, locale] = lane.split(':');
                  update(removeTtmlLanguage(text, k, locale));
                  setLane('main:');
                  setRemoveLane(false);
                  notice(tx('ly.trackRemoved'));
                }}
              >
                {tx('ly.confirmRemove')}
              </Button>
            )}
          </Row>
        )
      )}
      <Disclosure title={tx('ly.findReplace')}>
        <div className={s.lookupForm}>
          <Input label={tx('ly.find')} value={findLine} onChange={setFindLine} />
          <Input label={tx('ly.replaceWith')} value={replaceLine} onChange={setReplaceLine} />
          <Button
            size="sm"
            disabled={!findLine}
            onClick={() => {
              const [kind, locale] = lane.split(':');
              const updated = replaceTtmlTrack(text, kind, locale, findLine, replaceLine);
              update(updated);
              notice(updated === text ? tx('ly.noHits') : tx('ly.replaced'));
            }}
          >
            {tx('ly.replaceTrack')}
          </Button>
        </div>
      </Disclosure>
      <Disclosure title={tx('ly.addAux')}>
        <Row>
          <Seg size="sm" value={newRole} onChange={setNewRole} options={auxOptions()} />
          <Input label={tx('ly.langCode')} value={newLang} onChange={setNewLang} width={110} />
        </Row>
        <Dropdown
          label={tx('ly.forLine')}
          value={newRow}
          options={rows
            .filter((row) => row.kind === 'main')
            .map(
              (row, index) =>
                [String(index), (row.begin ?? '—') + ' · ' + row.slots.map((p) => p.value).join('')] as Opt,
            )}
          onChange={setNewRow}
        />
        <Input label={tx('ly.auxText')} value={newText} onChange={setNewText} />
        <Row>
          <Button
            size="sm"
            disabled={!newText}
            onClick={() => {
              const result = addTranslations(text, newLang, [{ row: Number(newRow), translation: newText }], newRole);
              if (!result) return notice(tx('ly.checkLang'));
              if (!result.added) return notice(tx('ly.auxExists'));
              update(result.text);
              setLane(newRole + ':' + newLang);
              setNewText('');
            }}
          >
            {tx('ly.addToDraft')}
          </Button>
        </Row>
      </Disclosure>
    </div>
  );
}

type Mode = 'rows' | 'text' | 'timed';
/** The way each source's draft was last edited (line by line, as text…): a draft drawn again — the edit mode turned
 *  off and on, the panel opened again — comes back the way it was left, not reset to its lines. */
const lastModes = new Map<string, Mode>();
function LyricDraft({
  id,
  target,
  field,
  fields,
  busy,
  setBusy,
  saved,
  stageTranslation,
  translationTargets,
}: {
  id: string;
  target: LyricTarget;
  field?: LyricField;
  fields: LyricField[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  saved: () => Promise<void>;
  stageTranslation?: (value: string, destination: string, replace: boolean) => boolean;
  translationTargets: LyricTarget[];
}) {
  const original = field?.text ?? (target.format === 'ttml' ? emptyTtml : '');
  const [text, setText, clear] = useEditingDraft(
    'lyric-source:' + id + ':' + target.id + ':' + (field?.revision ?? 'new'),
    () => original,
  );
  const modeKey = id + ':' + target.id,
    [mode, setMode0] = useState<Mode>(() => lastModes.get(modeKey) ?? 'rows'),
    setMode = (m: Mode) => {
      lastModes.set(modeKey, m);
      setMode0(m);
    };
  const [timedText, setTimedText, clearTimed, syncTimed] = useEditingDraft(
    'lyric-source:timed:' + id + ':' + target.id + ':' + (field?.revision ?? 'new'),
    () => timedTtmlText(original),
  );
  const [lane, setLane] = useState('main:');
  const [undo, setUndo] = useState<string[]>([]);
  const [redo, setRedo] = useState<string[]>([]);
  const [message, notice] = useState('');
  const [migrate, setMigrate] = useState(false);
  const [reference, setReference] = useState('');
  const [remoteReference, setRemoteReference] = useState<{ original: string; auxiliary: string } | null>(null);
  const [role, setRole] = useState<Aux>('translation');
  const [language, setLanguage] = useState('zh-Hans');
  const [plan, setPlan] = useState<ReturnType<typeof translationPlan> | null>(null);
  const [extraRows, setExtraRows] = useState<Record<number, number>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ttml = isTtml(text);
  const writable = field?.writable ?? true;
  const editorRun = useRef(0);
  useEffect(
    () => () => {
      editorRun.current++;
      setBusy(false);
    },
    [setBusy],
  );
  function update(value: string) {
    if (value === text) return;
    setUndo([...undo.slice(-39), text]);
    setRedo([]);
    setText(value);
    setPlan(null);
    setExtraRows({});
    notice('');
  }
  async function mutate(next: string | null) {
    if (busy || !canEdit() || !writable) return;
    if (next !== null && (ttml || target.format === 'ttml') && !openTtml(next)) {
      notice(tx('ly.badXml'));
      return;
    }
    setBusy(true);
    try {
      const result = await commitLyricField(id, { source: target.id, revision: field?.revision, text: next });
      if (!result.ok) {
        notice(tx('ly.writeFailedWhy', { why: result.why ?? '' }));
        return;
      }
      clear(next ?? '');
      clearTimed(timedTtmlText(next ?? ''));
      await saved();
    } catch {
      notice(tx('ly.writeFailed'));
    } finally {
      setBusy(false);
    }
  }
  const modes: [Mode, string][] = [
    ['rows', tx('ly.byLine')],
    ['text', tx(ttml ? 'ly.asXml' : 'ly.asText')],
    ...(ttml ? [['timed', tx('ly.asTimed')] as [Mode, string]] : []),
  ];
  return (
    <fieldset className={s.draft} disabled={busy}>
      <header className={s.draftHead}>
        <b>{target.label}</b>
        {!writable && <Badge>{tx('ly.readOnly')}</Badge>}
        <span className={s.draftTools}>
          <IconButton
            n="prev"
            size="sm"
            label={tx('ly.undo')}
            disabled={!undo.length}
            onClick={() => {
              setRedo([...redo, text]);
              setText(undo[undo.length - 1]);
              setUndo(undo.slice(0, -1));
              setPlan(null);
            }}
          />
          <IconButton
            n="next"
            size="sm"
            label={tx('ly.redo')}
            disabled={!redo.length}
            onClick={() => {
              setUndo([...undo, text]);
              setText(redo[redo.length - 1]);
              setRedo(redo.slice(0, -1));
              setPlan(null);
            }}
          />
        </span>
      </header>
      <Seg
        fit
        size="sm"
        value={mode}
        onChange={(m) => {
          if (m === 'timed') syncTimed(timedTtmlText(text));
          setMode(m);
        }}
        options={modes}
      />
      {mode === 'timed' && ttml ? (
        <>
          <Note>{tx('ly.timedHelp')}</Note>
          <TextArea label={tx('ly.asTimed')} value={timedText} onChange={setTimedText} rows={12} />
          <Row>
            <Button
              size="sm"
              onClick={() => {
                const next = applyTimedTtmlText(text, timedText);
                if (next === null) return notice(tx('ly.timedFailed'));
                update(next);
                clearTimed(timedTtmlText(next));
                setMode('rows');
                notice(tx('ly.timedApplied'));
              }}
            >
              {tx('ly.timedApply')}
            </Button>
            <Button size="sm" kind="ghost" onClick={() => clearTimed(timedTtmlText(text))}>
              {tx('ly.timedRestore')}
            </Button>
          </Row>
        </>
      ) : mode === 'text' ? (
        <LyricTextEditor value={text} update={update} xml={ttml || target.format === 'ttml'} />
      ) : ttml ? (
        <TtmlRows text={text} update={update} notice={notice} lane={lane} setLane={setLane} />
      ) : (
        <LrcRows text={text} update={update} notice={notice} />
      )}
      <Row>
        {!field && target.format === 'either' && (
          <Button size="sm" onClick={() => update(ttml ? '' : emptyTtml)}>
            {tx(ttml ? 'ly.newLrc' : 'ly.newTtml')}
          </Button>
        )}
        <Button
          size="sm"
          icon="folder"
          onClick={async () => {
            const run = editorRun.current;
            try {
              const imported = await Lib!.importLyricsFile();
              if (imported !== null && run === editorRun.current && canEdit()) update(imported);
            } catch {
              if (run === editorRun.current) notice(tx('ly.importFailed'));
            }
          }}
        >
          {tx('ly.import')}
        </Button>
        <Button
          size="sm"
          icon="download"
          onClick={async () => {
            if ((ttml || target.format === 'ttml') && !openTtml(text)) return notice(tx('ly.badXml'));
            try {
              if (await Lib!.exportLyrics(id, text)) notice(tx('ly.exported'));
            } catch {
              notice(tx('ly.exportFailed'));
            }
          }}
        >
          {tx('ly.export')}
        </Button>
      </Row>
      <Disclosure title={tx('ly.search')}>
        <LyricLookup
          id={id}
          useDraft={update}
          matchTrack={
            ttml && writable
              ? (original, auxiliary, kind) => {
                  setRemoteReference({ original, auxiliary });
                  setReference('@online');
                  setRole(kind);
                  setPlan(translationPlan(text, original, auxiliary));
                  setMigrate(true);
                }
              : undefined
          }
        />
      </Disclosure>
      {ttml && (remoteReference || fields.some((f) => f.format === 'lrc')) && (
        <Disclosure title={tx('ly.migrate')} open={migrate} onToggle={setMigrate}>
          <Dropdown
            label={tx('ly.reference')}
            value={reference}
            options={[
              ['', tx('ly.pickSource')],
              ...(remoteReference ? [['@online', tx('lyricLookup.onlineReference')] as Opt] : []),
              ...fields.filter((f) => f.format === 'lrc').map((f) => [f.id, f.label] as Opt),
            ]}
            onChange={(v) => {
              setReference(v);
              setPlan(null);
            }}
          />
          <Row>
            <Seg size="sm" value={role} onChange={setRole} options={auxOptions()} />
            <Input label={tx('ly.langCode')} value={language} onChange={setLanguage} width={110} />
          </Row>
          <Row>
            <Button
              size="sm"
              disabled={!reference}
              onClick={() =>
                setPlan(
                  reference === '@online' && remoteReference
                    ? translationPlan(text, remoteReference.original, remoteReference.auxiliary)
                    : translationPlan(text, fields.find((f) => f.id === reference)?.text ?? ''),
                )
              }
            >
              {tx('ly.matchPreview')}
            </Button>
          </Row>
          {plan && (
            <>
              <Note>
                {tx('ly.matched', { n: plan.rows.filter((row) => row.row != null).length, of: plan.rows.length })}
              </Note>
              <ol className={s.plan}>
                {plan.rows.map((match, i) => {
                  const anchors = plan.anchors.map(
                    (anchor, row) =>
                      [
                        String(row),
                        (match.suggested.includes(row) ? tx('ly.suggested') + ' · ' : '') +
                          (anchor.time ?? '—') +
                          ' · ' +
                          anchor.text,
                      ] as Opt,
                  );
                  return (
                    <li key={i}>
                      <small>
                        {match.line} · {match.time.toFixed(2)} s
                      </small>
                      <span>{match.translation}</span>
                      <Dropdown
                        label={tx('ly.matchFor', { n: i + 1 })}
                        value={match.row == null ? '' : String(match.row)}
                        options={[['', tx('ly.skip')], ...anchors]}
                        onChange={(v) =>
                          setPlan({
                            ...plan,
                            rows: plan.rows.map((item, n) =>
                              n === i ? { ...item, row: v === '' ? null : Number(v) } : item,
                            ),
                          })
                        }
                      />
                      <Dropdown
                        label={tx('ly.alsoFor', { n: i + 1 })}
                        value={String(extraRows[i] ?? -1)}
                        options={[['-1', tx('ly.noSecond')], ...anchors.map(([v, l]) => [v, l] as Opt)]}
                        onChange={(v) => setExtraRows({ ...extraRows, [i]: Number(v) })}
                      />
                    </li>
                  );
                })}
              </ol>
              <Row>
                <Button
                  size="sm"
                  onClick={() => {
                    const matches = plan.rows.flatMap((row, index) =>
                      extraRows[index] >= 0 ? [row, { ...row, row: extraRows[index] }] : [row],
                    );
                    const result = addTranslations(text, language, matches, role);
                    if (!result) return notice(tx('ly.applyFailed'));
                    update(result.text);
                    notice(tx('ly.applied', { n: result.added }));
                  }}
                >
                  {tx('ly.addToDraft')}
                </Button>
              </Row>
            </>
          )}
        </Disclosure>
      )}
      {(ttml || (stageTranslation && translationTargets.length)) && writable && LyricAI && (
        <AiLyricTranslation
          text={text}
          context={[trackOf(id)?.title, trackOf(id)?.artist, trackOf(id)?.album].filter(Boolean).join(' / ')}
          apply={update}
          stageAuxiliary={stageTranslation}
          auxiliaryTargets={translationTargets}
        />
      )}
      {/* writing back: to this source alone */}
      <div className={s.draftFoot}>
        <Button kind="primary" disabled={!writable || (!!field && text === original)} onClick={() => mutate(text)}>
          {tx('ly.write', { name: target.label })}
        </Button>
        {text !== original && (
          <Button
            kind="ghost"
            onClick={() => {
              clear();
              setPlan(null);
              notice('');
            }}
          >
            {tx('edit.discard')}
          </Button>
        )}
        {field?.writable && (
          <Button kind="danger" size="sm" onClick={() => setConfirmDelete(!confirmDelete)}>
            {tx('ly.delete')}
          </Button>
        )}
      </div>
      {confirmDelete && (
        <Row>
          <Note>{tx('ly.deleteOnly', { name: target.label })}</Note>
          <Button kind="danger" size="sm" onClick={() => mutate(null)}>
            {tx('ly.confirmDelete')}
          </Button>
        </Row>
      )}
      {message && <Note>{message}</Note>}
    </fieldset>
  );
}
