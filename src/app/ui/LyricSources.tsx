// A song's lyrics: which of its sources plays, what each holds, a search for more, and — in the edit mode — a draft of
// the chosen source edited line by line (its times, its words and their own times; for TTML also its language tracks),
// or as text, then written back to that source. Every control here is one of the shared kit's; every word goes through
// the dictionary (lyric-words.ts).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  addTranslations,
  appendTtmlLine,
  applyTimedTtmlText,
  emptyTtml,
  ttmlWithTracks,
  mergeAuxiliaryLyrics,
  openTtml,
  readableTtml,
  removeTtmlLanguage,
  replaceTtmlTrack,
  timedTtmlText,
  importTargets,
  importSources,
  alignImport,
  applyImport,
  type ImportSource,
  type ImportMatch,
  updateTtml,
  isTtml,
  ttmlTracks,
  ttmlTime,
  parseLrcRows,
  editLrc,
  wordFormat,
  backToWordFormat,
  READING_MARK,
  addLrcRow,
  removeLrcRow,
  lrcRowText,
  isLrcTime,
  withLrcLines,
  asTimedLrc,
  dropCompanionCredits,
  dropCredits,
} from '../../engine';
import { currentLang, has, tx } from '../../i18n';
import {
  Lib,
  LyricAI,
  type LyricField,
  type LyricSources,
  type LyricTarget,
  type LyricTracks,
  type LyricsFound,
} from '../bridge';
import { canEdit, stageLyricDraft, useEditing, useEditingDraft } from '../editing';
import {
  commitLyricField,
  lyricWhy,
  previewLyrics,
  resetLyricPreview,
  switchLyricSource,
} from '../playback/lyric-edit';
import { engine } from '../playback/stage';
import { WordTimeBar, lrcTimeText, ttmlTimeText } from './WordTimeBar';
import { player } from '../playback/projection';
import { lib, openMenu, trackOf, useStore } from '../state';
import { AiLyricTranslation } from './AiLyricTranslation';
import { EditRequired } from './EditModeButton';
import { LyricTextEditor } from './LyricTextEditor';
import { Button, Note, Row, Dropdown, Input, Seg, Check, IconButton, Badge, TextArea, type Opt } from './kit';
import { sourceName } from '../online';
import s from './LyricSources.module.css';

type Aux = 'translation' | 'transliteration';
const AUX: Aux[] = ['translation', 'transliteration'];
const auxOptions = (): [Aux, string][] => AUX.map((k) => [k, tx('ly.' + k)]);

/** A lyric text's format, read from the text as the main process reads it (library.cjs, documentFormat). */
export function lyricFormat(text: string): LyricTarget['format'] {
  const t = text.replace(/^﻿/, '');
  if (isTtml(t)) return 'ttml';
  if (/^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(t)) return 'yrc';
  if (/^\[\d+,\d+\]<\d+,\d+,\d+>/m.test(t)) return 'krc';
  return 'lrc';
}
/** Where a lyric of a format can be kept: in the song's file (a tag) or in a lyrics file beside it. A place that already
 *  holds lyrics of the same format is written over; else a new one of that format; a tag that takes any format (an
 *  ID3 USLT, an MP4 ©lyr) also does. (A place is fixed to one format — FLAC's TTML field takes TTML only — so the
 *  place follows the lyrics, never the other way: an LRC written to a TTML place was refused, 4.0.0-alpha.19.) */
/** `kept`: kept in Cadenza, no music file changed (LyricTarget.kept): a library song's own copy, an online song's own
 *  lyrics files (which then are its `file` too). */
export type LyricPlace = 'tag' | 'file' | 'kept';
export function lyricPlace(data: LyricSources, format: LyricTarget['format'], place: LyricPlace) {
  const inFile = (id: string) => id.startsWith('sidecar:');
  const at = (item: LyricTarget) =>
    place === 'kept'
      ? !!item.kept
      : place === 'file'
        ? inFile(item.id)
        : !inFile(item.id) && !item.id.startsWith('kept:');
  const here = (item: LyricTarget) => at(item) && !/translation|transliteration|download/.test(item.id);
  const anyFormat = (id: string) => /^(mp4:0|id3:)/.test(id);
  const fields = data.fields.filter((f) => f.writable && here(f));
  const field =
    fields.find((f) => f.id === data.primary && f.format === format) ??
    fields.find((f) => f.format === format) ??
    fields.find((f) => anyFormat(f.id));
  if (field)
    return { id: field.id, label: field.label, revision: field.revision as string | undefined, kept: !!field.kept };
  const target = data.targets.find((t) => here(t) && (t.format === format || t.format === 'either'));
  return target
    ? { id: target.id, label: target.label, revision: undefined as string | undefined, kept: !!target.kept }
    : null;
}

/** `quiet`: chosen for the listener (a search's first result), not by them — not brought into view */
type Choice = { kind: 'field'; id: string; quiet?: boolean } | { kind: 'hit'; id: string; quiet?: boolean };

/** A lyric source's name: its file's, or for an online song's own lyrics as its source gave them, the source's name
 *  (with "translation" or "reading" for those). */
/** The tracks lyrics carry besides their lines, as a card's tags: a translation, a reading — given beside them (an
 *  online result's), or inside a TTML (AMLL's lines carry theirs; they went unsaid, 4.0.0 phase 7). */
function trackTags(text: string, translation = false, reading = false) {
  const inside = isTtml(text) ? ttmlTracks(text) : { translation: false, reading: false };
  return [
    ...(translation || inside.translation ? [tx('ly.translation')] : []),
    ...(reading || inside.reading ? [tx('ly.transliteration')] : []),
  ];
}
function fieldLabel(f: { id: string; label: string }) {
  // (an online song's own source's, and lyrics found by themselves — electron/auto-lyrics.cjs — both by the source they
  // are from: an online source's name in the listener's language, another's — AMLL, LRCLIB — as it is called; found
  // lyrics are no longer marked "matched", 4.0.0: the same source read twice over)
  // (a library song's own copy kept in Cadenza: named as that, not by its file)
  if (f.id.startsWith('kept:')) return tx('ly.kept');
  const m = /^(platform|auto):(.+)$/.exec(f.id);
  if (!m) return f.label;
  const from = f.label.split(' · ')[0],
    name = /^[a-z]+$/.test(from) && has('s.ol.' + from) ? sourceName(from) : from;
  return m[2] === 'translation' || m[2] === 'transliteration' ? name + ' · ' + tx('ly.' + m[2]) : name;
}

/** A platform's lyrics, and lyrics found by themselves, without the credits at their top (src/lyrics/credits.ts), as
 *  they play: shown, heard and edited so (4.0.0: the panel showed them, and an edit kept them, the listener). The
 *  listener's own lyrics are never changed. */
function withoutCredits(data: LyricSources, title?: string, artist?: string): LyricSources {
  const auto = (id: string) => /^(platform|auto):/.test(id);
  // (the lyrics of each source's family as they were and as kept, for its translation and reading: the lines before
  // the first sung one were the credits' — dropCompanionCredits)
  const main = data.fields.find((f) => auto(f.id) && !/translation|transliteration/.test(f.id) && f.format === 'lrc');
  const kept = main && dropCredits(main.text, title, artist);
  return {
    ...data,
    fields: data.fields.map((f) => {
      if (!auto(f.id)) return f;
      const own = dropCredits(f.text, title, artist);
      const companion = /translation|transliteration/.test(f.id) && main && kept !== undefined;
      return { ...f, text: companion ? dropCompanionCredits(own, main.text, kept) : own };
    }),
  };
}
/** A translation and a reading laid into lyrics line by line (lrc-rows withLrcLines: each under its own line, the
 *  reading marked as one), as they play; word-timed lyrics are read as their timed LRC first. */
function laidIn(text: string, translation?: string, reading?: string) {
  const extras = [
    [translation, false],
    [reading, true],
  ].filter((x): x is [string, boolean] => !!x[0]);
  if (!extras.length) return text;
  return extras.reduce((lrc, [extra, r]) => withLrcLines(lrc, extra, { reading: r }).text, asTimedLrc(text));
}
/** a source's translation or reading kept beside its lyrics (an online song's platform, lyrics found by themselves) */
const COMPANION = /^(platform|auto):(translation|transliteration)$/;
/** Those laid into their source's lyrics, shown, heard and edited with them line by line — never offered as lyrics of
 *  their own (4.0.0: they stood in the list as two more lyrics, each line apart from its line, the listener). `tracks`:
 *  what each source's lyrics now carry, for their card's tags. The fields stay, as places to write to. */
function withCompanions(data: LyricSources) {
  const tracks = new Map<string, { translation: boolean; reading: boolean }>();
  const fields = data.fields.map((f) => {
    const m = /^(platform|auto):/.exec(f.id);
    if (!m || COMPANION.test(f.id) || f.format === 'ttml') return f;
    const of = (kind: string) => data.fields.find((c) => c.id === m[1] + ':' + kind)?.text || undefined;
    const translation = of('translation'),
      reading = of('transliteration');
    if (!translation && !reading) return f;
    tracks.set(f.id, { translation: !!translation, reading: !!reading });
    return { ...f, text: laidIn(f.text, translation, reading) };
  });
  return { data: { ...data, fields }, tracks };
}
function hitWithoutCredits(item: LyricsFound, title?: string, artist?: string): LyricsFound {
  const drop = (text?: string) => (text ? dropCredits(text, title, artist) : text);
  const synced = drop(item.synced),
    beside = (text?: string) => {
      const own = drop(text);
      return own && item.synced && synced !== undefined ? dropCompanionCredits(own, item.synced, synced) : own;
    };
  return {
    ...item,
    synced,
    plain: drop(item.plain),
    translation: beside(item.translation),
    transliteration: beside(item.transliteration),
  };
}

/** A song's lyrics: the ones that play, the ones it has (each a choice), lyrics found online on request — the chosen
 *  one's lines, its tracks and what can be done with it under them — and, below all of it, the editor. */
/** The lyrics' pages: which lyrics play (the song's own, found online, and the captions' switches beside them), the
 *  draft being edited, and its translations (4.0.0 phase 7: once one page, the editing and the translating in folds) */
export type LyricPage = 'choose' | 'edit' | 'translate';
let lastPage: LyricPage = 'choose';
export function LyricSourcesEditor({ id, extras }: { id: string; extras?: Partial<Record<LyricPage, ReactNode>> }) {
  const [view, setView] = useState<ReturnType<typeof withCompanions> | null>();
  const data = view === undefined ? undefined : view && view.data;
  const [selected, choose] = useState('');
  const [picked, pick] = useState<Choice | null>(null);
  const [hits, setHits] = useState<LyricsFound[]>([]);
  const [message, notice] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage0] = useState<LyricPage>(lastPage),
    setPage = (p: LyricPage) => setPage0((lastPage = p));
  // (what is being heard for now, by its choice; it ends when the panel closes — a preview is for while choosing)
  const [listening, setListening] = useState('');
  const heard = useRef(false);
  useEffect(
    () => () => {
      if (heard.current) void resetLyricPreview(id).catch(() => {});
    },
    [id],
  );
  const editing = useEditing();
  // (a library song or an online one: read again when its lyrics change)
  const library = useStore(lib, () => trackOf(id)?.lyricsRevision);
  const replaced = useStore(lib, () => !!trackOf(id)?.origin?.replaced);
  const request = useRef(0);
  async function reload() {
    const run = ++request.current;
    const next = await Lib?.lyricSources(id).catch(() => null);
    if (run === request.current)
      setView(next && withCompanions(withoutCredits(next, trackOf(id)?.title, trackOf(id)?.artist)));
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
  // (lyrics with no line to show are not offered: they cannot play — electron/library.cjs leaves them out too)
  const own = data.fields.filter((f) => hasLines(f.text) && !COMPANION.test(f.id));
  const choice: Choice | null =
    picked && (picked.kind === 'hit' ? hits.some((h) => h.id === picked.id) : own.some((f) => f.id === picked.id))
      ? picked
      : data.primary && own.some((f) => f.id === data.primary)
        ? { kind: 'field', id: data.primary }
        : own[0]
          ? { kind: 'field', id: own[0].id }
          : null;
  // the editor's source: what it was last set to, or the chosen lyrics' own, or the one that plays
  const options = [...data.fields, ...data.targets];
  // (lyrics kept in Cadenza are one place to the listener, whatever their format — a draft goes to the format it is in,
  // retarget below: one new one is offered, none once some are there; and a file's empty translation and reading
  // fields are where the translation page writes, not lyrics to start — 4.1.0: three "Cadenza" entries and the tags'
  // own names, the listener)
  const keptNew = data.fields.some((f) => f.id.startsWith('kept:'))
    ? null
    : (data.targets.find((t) => t.id === 'kept:lrc') ?? data.targets.find((t) => t.id.startsWith('kept:')));
  const offered = options.filter(
    (item) =>
      !COMPANION.test(item.id) &&
      ('revision' in item ||
        ((!item.id.startsWith('kept:') || item === keptNew) && !/translation|transliteration/.test(item.id)) ||
        // (…unless the translation page has just put a translation there, and the editor is on it)
        (item.id === selected && /translation|transliteration/.test(item.id))),
  );
  const target =
    options.find((field) => field.id === selected) ??
    (choice?.kind === 'field' ? options.find((f) => f.id === choice.id) : undefined) ??
    options.find((field) => field.id === data.primary) ??
    offered[0];
  const field = data.fields.find((field) => field.id === target?.id);
  // (a source's translation and reading are edited with its lyrics, line by line: not as sources of their own)
  const sourceOptions: Opt[] = offered.map((item) => [
    item.id,
    fieldLabel(item),
    undefined,
    'revision' in item
      ? item.format.toUpperCase() + (item.id === data.primary ? ' · ' + tx('ly.playing') : '')
      : tx('ly.new'),
  ]);
  // (a draft whose lyrics are of another format than its source takes: kept, in a source that takes them)
  const retarget = (value: string, prefer?: LyricPlace) => {
    const near: LyricPlace =
        prefer ?? (target?.kept ? 'kept' : target && target.id.startsWith('sidecar:') ? 'file' : 'tag'),
      format = lyricFormat(value),
      // (a file or the song itself only in edit mode; lyrics kept in Cadenza always)
      places: LyricPlace[] = editing ? [near, near === 'tag' ? 'file' : 'tag', 'kept'] : ['kept'],
      place = places.map((p) => lyricPlace(data, format, p)).find((p) => p !== null);
    if (!place) return false;
    if (!stageLyricDraft('lyric-source:' + id + ':' + place.id + ':' + (place.revision ?? 'new'), value, place.kept))
      return false;
    choose(place.id);
    notice(
      tx(place.kept && !trackOf(id)?.origin ? 'ly.draftKept' : prefer ? 'ly.draftFor' : 'ly.retargeted', {
        format: format.toUpperCase(),
        name: fieldLabel(place),
      }),
    );
    return true;
  };
  // (the chosen lyrics — their lines, their tracks, what can be done with them — under the group they are in)
  const choiceKey = choice ? choice.kind + ':' + choice.id : '';
  const listen = (text: string | null) => {
    if (text === null) {
      setListening('');
      heard.current = false;
      void resetLyricPreview(id)
        .then(() => notice(tx('ly.previewEnded')))
        .catch(() => notice(tx('ly.restoreFailed')));
      return;
    }
    void previewLyrics(id, text)
      .then((ok) => {
        if (!ok) return notice(tx('ly.songChanged'));
        heard.current = true;
        setListening(choiceKey);
        notice(tx('ly.listening'));
      })
      .catch(() => notice(tx('ly.previewFailed')));
  };
  // (editing the chosen lyrics: the song's own in their own source where it can be written — a file only in edit mode;
  // any other — found ones, a platform's, a file while edit mode is off — in a draft kept in Cadenza, saved and used
  // without edit mode: 4.0.0, the listener could edit found lyrics but had nowhere to keep them)
  const edit = (text: string) => {
    const own = choice?.kind === 'field' ? data.fields.find((f) => f.id === choice.id) : undefined;
    if (own?.writable && (editing || own.kept)) {
      choose(own.id);
      notice('');
    } else if (!retarget(text, 'kept')) return notice(tx('ly.noPlace', { format: lyricFormat(text).toUpperCase() }));
    setPage('edit');
  };
  const chosen = choice && (
    <LyricChoice
      key={choiceKey}
      reveal={choice === picked && !picked.quiet}
      id={id}
      data={data}
      field={choice.kind === 'field' ? own.find((f) => f.id === choice.id) : undefined}
      hit={choice.kind === 'hit' ? hits.find((h) => h.id === choice.id) : undefined}
      busy={busy}
      setBusy={setBusy}
      notice={notice}
      reload={reload}
      listening={listening === choiceKey}
      listen={listen}
      edit={edit}
    />
  );
  return (
    <div className={s.editor}>
      <div className={s.pages}>
        <Seg
          fit
          size="sm"
          value={page}
          onChange={setPage}
          options={[
            ['choose', tx('ly.page.choose')],
            ['edit', tx('ly.page.edit')],
            ['translate', tx('ly.page.translate')],
          ]}
        />
      </div>
      {page === 'choose' && extras?.choose}
      {page === 'choose' && data.errors.length > 0 && (
        <Note>{tx('ly.someUnread', { list: data.errors.join(', ') })}</Note>
      )}
      {/* (an online song fetched again as another recording: what was timed on the old one is to be checked) */}
      {page === 'choose' && replaced && <Note>{tx('s.ol.replaced.d')}</Note>}
      {/* the song's own lyrics, each a choice */}
      <section className={s.group} aria-label={tx('ly.onSong')} hidden={page !== 'choose'}>
        <h4 className={s.kicker}>{tx('ly.onSong')}</h4>
        {own.length ? (
          <div className={s.choices} role="radiogroup" aria-label={tx('ly.onSong')}>
            {own.map((f) => (
              <ChoiceCard
                key={f.id}
                on={choice?.kind === 'field' && choice.id === f.id}
                onPick={() => {
                  pick({ kind: 'field', id: f.id });
                  notice('');
                }}
                title={fieldLabel(f)}
                tags={[
                  f.format.toUpperCase(),
                  ...trackTags(f.text, view?.tracks.get(f.id)?.translation, view?.tracks.get(f.id)?.reading),
                  ...(f.id === data.primary ? [tx('ly.playing')] : []),
                ]}
                text={f.text}
              />
            ))}
          </div>
        ) : (
          <Note>{tx('ly.none')}</Note>
        )}
      </section>
      {/* lyrics found online — only when asked for */}
      {/* (hidden, not taken away, on the other pages: a search made stays) */}
      <section className={s.group} aria-label={tx('ly.online')} hidden={page !== 'choose'}>
        <h4 className={s.kicker}>{tx('ly.online')}</h4>
        <LyricLookup
          id={id}
          found={(items) => {
            setHits(items);
            // (the first chosen, quietly: the results are brought into view, their first at the top — LyricLookup — not
            // the chosen lyrics below them, 4.0.0: a search scrolled the panel down past its results, the listener)
            if (items[0]) pick({ kind: 'hit', id: items[0].id, quiet: true });
          }}
          picked={choice?.kind === 'hit' ? choice.id : ''}
          onPick={(item) => {
            pick({ kind: 'hit', id: item.id });
            notice('');
          }}
        />
      </section>
      {/* the chosen lyrics — the song's own or found — in one place under both lists, so a search's results coming in (its
          first one chosen) add their cards above them instead of moving them from one list to the other, and the found
          ones sit right under the song's own (4.0.0: they stood under the chosen lyrics' long list, the listener) */}
      {page === 'choose' && chosen}
      {message && <Note>{message}</Note>}
      {/* (the editor is edit mode's, as every editing is: off, its pages say so — the listener, 4.0.0) */}
      {page !== 'choose' && !editing && <EditRequired />}
      {page !== 'choose' &&
        editing &&
        (!options.length ? null : (
          <>
            <Dropdown
              label={tx('ly.editSource')}
              value={
                target && !offered.includes(target) && target.id.startsWith('kept:') && keptNew
                  ? keptNew.id
                  : target?.id || ''
              }
              options={sourceOptions}
              onChange={(v) => {
                if (busy) return;
                choose(v);
                notice('');
              }}
            />
            {target && (
              <LyricDraft
                key={id + ':' + target.id + ':' + (field?.revision ?? 'new')}
                part={page === 'translate' ? 'translate' : 'edit'}
                id={id}
                target={target}
                field={field}
                fields={data.fields}
                busy={busy}
                setBusy={setBusy}
                retarget={retarget}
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
                  // (kept in Cadenza: saved is what plays now — library.cjs makes them the song's lyrics)
                  notice(tx(target.kept ? 'ly.nowUsed' : 'ly.saved'));
                }}
              />
            )}
          </>
        ))}
      {page === 'edit' && editing && extras?.edit}
    </div>
  );
}

/** One of the lyrics to choose from: its name, its tags, its first lines. */
function ChoiceCard({
  on,
  onPick,
  title,
  sub,
  tags,
  text,
}: {
  on: boolean;
  onPick: () => void;
  title: string;
  sub?: string;
  tags: string[];
  text: string;
}) {
  const first = useMemo(() => firstLines(text, 2), [text]);
  return (
    <button type="button" role="radio" aria-checked={on} className={s.choice} onClick={onPick}>
      <span className={s.choiceHead}>
        <b>{title}</b>
        {sub && <span>{sub}</span>}
      </span>
      <span className={s.hitTags}>
        {tags.map((t) => (
          <Badge key={t}>{t}</Badge>
        ))}
      </span>
      {first && <span className={s.choiceText}>{first}</span>}
    </button>
  );
}
/** A lyric text's first lines, as they read. */
function firstLines(text: string, n: number) {
  if (isTtml(text))
    return (readableTtml(text) ?? [])
      .filter((row) => row.kind === 'main')
      .slice(0, n)
      .map((row) => row.slots.map((slot) => slot.value).join(''))
      .join(' / ');
  return parseLrcRows(asTimedLrc(text))
    .rows.filter((row) => row.raw === undefined && !row.sub && lrcRowText(row).trim())
    .slice(0, n)
    .map(lrcRowText)
    .join(' / ');
}

type Track = 'main' | 'translation' | 'transliteration' | 'both' | string;
type Aux2 = 'translation' | 'transliteration';
/** a TTML track's choice as a dropdown holds it: every language ('*'), none ('-'), or one ('=' and its tag) */
const ALL = '*',
  NONE = '-';
const choiceOf = (v: string | null | undefined) => (v === undefined ? ALL : v === null ? NONE : '=' + v);
const tracksOf = (translation: string, transliteration: string): LyricTracks => {
  const one = (c: string) => (c === ALL ? undefined : c === NONE ? null : c.slice(1));
  return { translation: one(translation), transliteration: one(transliteration) };
};
/** A language tag as the listener reads it, in the interface's language ("中文（简体）", "日语（拉丁字母）"); a tag
 *  the browser does not know, as written; none written: said so. */
function languageName(tag: string) {
  if (!tag) return tx('ly.langUnmarked');
  try {
    return new Intl.DisplayNames([currentLang()], { type: 'language' }).of(tag) || tag;
  } catch {
    return tag;
  }
}
/** The chosen lyrics: their lines with the tracks asked for, and what can be done with them — one main action (the
 *  song's own: use them for playback; found online: keep them in the song and use them), a preview that is on or off
 *  (it ends with the panel), and editing these very lyrics. */
function LyricChoice({
  id,
  data,
  field,
  hit,
  busy,
  setBusy,
  notice,
  reload,
  listening,
  listen,
  edit,
  reveal,
}: {
  id: string;
  data: LyricSources;
  field?: LyricField;
  hit?: LyricsFound;
  busy: boolean;
  setBusy: (v: boolean) => void;
  notice: (m: string) => void;
  reload: () => Promise<unknown>;
  /** whether these lyrics are the ones being heard for now */
  listening: boolean;
  listen: (text: string | null) => void;
  /** open the editor on these lyrics (the song's own: their source; found online: a draft where they would be kept) */
  edit: (text: string) => void;
  /** chosen by the listener just now (not the lyrics that play, as the panel opens): brought into view */
  reveal: boolean;
}) {
  const editing = useEditing();
  const base = field?.text ?? hit?.synced ?? hit?.plain ?? '';
  const ttml = isTtml(base);
  // (found lyrics come with what they have: the original, its translation and its reading; without a reading the
  // original and its translation; without a translation the original alone — 4.0.0-alpha.32, the listener's order)
  const [track, setTrack] = useState<Track>(
    ttml ? '' : hit?.translation && hit?.transliteration ? 'both' : hit?.translation ? 'translation' : 'main',
  );
  // a TTML's translation and reading, each chosen apart: every language, none, or one (the ones chosen to show for
  // these lyrics, if they were — library.cjs setLyricTracks)
  const saved = field && data.tracks?.source === field.id ? data.tracks : undefined;
  const [shown, setShown] = useState<Record<Aux2, string>>({
    translation: choiceOf(saved?.translation),
    transliteration: choiceOf(saved?.transliteration),
  });
  // (an online song's audio is the source's, kept in the cache: its lyrics are kept in a file beside it)
  const online = !!trackOf(id)?.origin;
  const [place, setPlace] = useState<LyricPlace>(online ? 'file' : 'tag');
  // the tracks there are: a TTML's language tracks; an online result's translation and reading, either or both
  const ttmlLanguages = useMemo(() => {
    const out: Record<Aux2, string[]> = { translation: [], transliteration: [] };
    if (!ttml) return out;
    for (const row of readableTtml(base) ?? [])
      if ((row.kind === 'translation' || row.kind === 'transliteration') && !out[row.kind].includes(row.lang))
        out[row.kind].push(row.lang);
    return out;
  }, [ttml, base]);
  // an online result's translation and reading, each shown or not
  const withTranslation = track === 'translation' || track === 'both',
    withReading = track === 'transliteration' || track === 'both',
    setTracks = (t: boolean, r: boolean) =>
      setTrack(t && r ? 'both' : t ? 'translation' : r ? 'transliteration' : 'main');
  const text = useMemo(() => {
    if (ttml) return ttmlWithTracks(base, tracksOf(shown.translation, shown.transliteration));
    // (laid in as lines of the lyric's own LRC, the reading marked as one: it was laid in as a second translation)
    return laidIn(
      base,
      track === 'translation' || track === 'both' ? hit?.translation : undefined,
      track === 'transliteration' || track === 'both' ? hit?.transliteration : undefined,
    );
  }, [base, ttml, track, hit, shown]);
  // (the lyrics just chosen come into view: they lie below both lists, and one chosen far up a list left them, and
  // their "use", out of sight — 4.0.0, the listener)
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // (not as the panel opens on the lyrics that play: only a choice brings them into view)
    if (!reveal) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    // (once, as they come: a choice makes them anew)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** a TTML track chosen: the preview follows; for the lyrics that play, playback too, at once (no file changed) */
  function chooseShown(kind: Aux2, value: string) {
    const next = { ...shown, [kind]: value };
    setShown(next);
    if (field && isPrimary) void Lib?.setLyricTracks(id, field.id, tracksOf(next.translation, next.transliteration));
  }
  const format = lyricFormat(text);
  const dest = hit ? lyricPlace(data, format, place) : null;
  const isPrimary = !!field && field.id === data.primary;
  async function use() {
    if (!field || busy) return;
    setBusy(true);
    try {
      if (!(await switchLyricSource(id, field.id))) notice(tx('ly.switchFailed'));
      else {
        // (a TTML's tracks as chosen here go with it)
        if (ttml) await Lib?.setLyricTracks(id, field.id, tracksOf(shown.translation, shown.transliteration));
        notice(tx('ly.nowUsed'));
      }
      await reload();
    } catch {
      notice(tx('ly.switchFailed'));
    } finally {
      setBusy(false);
    }
  }
  /** found lyrics played as they are chosen here, kept in the profile only (electron/library.cjs useFoundLyrics): no
   *  edit mode, as no file is changed */
  async function useHit() {
    if (!hit || busy) return;
    setBusy(true);
    try {
      const withTranslation = track === 'translation' || track === 'both',
        withReading = track === 'transliteration' || track === 'both';
      const ok = await Lib?.useFoundLyrics(id, {
        ...hit,
        // (found lyrics in TTML: kept with the tracks chosen here only)
        synced: ttml && hit.synced ? text : hit.synced,
        translation: withTranslation ? hit.translation : undefined,
        transliteration: withReading ? hit.transliteration : undefined,
      });
      listen(null);
      notice(tx(ok ? 'ly.nowUsed' : 'ly.switchFailed'));
      await reload();
    } catch {
      notice(tx('ly.switchFailed'));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!dest || busy || !canEdit()) return;
    setBusy(true);
    try {
      const r = await commitLyricField(id, { source: dest.id, revision: dest.revision, text });
      if (!r.ok) {
        notice(tx('ly.saveFailed', { why: lyricWhy(r.why) }));
        return;
      }
      // (what was kept is what plays: the lyrics were chosen to be the song's)
      const fresh = await Lib?.lyricSources(id).catch(() => null);
      const kept = fresh?.fields.find((f) => f.id === dest.id || f.label === dest.label);
      if (kept && kept.id !== fresh?.primary) await switchLyricSource(id, kept.id);
      listen(null);
      await reload();
      notice(tx('ly.keptAs', { name: dest.label }));
    } catch {
      notice(tx('ly.saveFailed', { why: tx('ly.why.other') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section ref={box} className={s.chosen + ' enter'} aria-label={tx('ly.chosen')}>
      {ttml
        ? (ttmlLanguages.translation.length > 0 || ttmlLanguages.transliteration.length > 0) && (
            <div className={s.tracks}>
              {(['translation', 'transliteration'] as const).map(
                (kind) =>
                  ttmlLanguages[kind].length > 0 && (
                    // (named on the block, not only to a screen reader: the two choosers looked alike)
                    <label key={kind} className={s.trackField}>
                      <span>{tx('ly.' + kind)}</span>
                      <Dropdown
                        id={'ly-track-pick-' + kind}
                        label={tx('ly.' + kind)}
                        value={
                          shown[kind] === ALL && ttmlLanguages[kind].length === 1
                            ? '=' + ttmlLanguages[kind][0]
                            : shown[kind]
                        }
                        options={[
                          ...ttmlLanguages[kind].map((lang) => ['=' + lang, languageName(lang)] as Opt),
                          // (every language at once only where there are several)
                          ...(ttmlLanguages[kind].length > 1 ? [[ALL, tx('ly.trackAll')] as Opt] : []),
                          [NONE, tx('ly.trackNone')] as Opt,
                        ]}
                        onChange={(v) => chooseShown(kind, v)}
                      />
                    </label>
                  ),
              )}
            </div>
          )
        : (hit?.translation || hit?.transliteration) && (
            // (found lyrics' translation and reading, each on or off: two short switches — 4.0.0: four segments named
            // for every mix, the last cut off in a narrow panel, the listener)
            <div className={s.trackChecks} role="group" aria-label={tx('ly.track')}>
              <span>{tx('ly.track')}</span>
              {hit?.translation && (
                <Check
                  label={tx('ly.translation')}
                  checked={withTranslation}
                  onChange={(v) => setTracks(v, withReading)}
                />
              )}
              {hit?.transliteration && (
                <Check
                  label={tx('ly.transliteration')}
                  checked={withReading}
                  onChange={(v) => setTracks(withTranslation, v)}
                />
              )}
            </div>
          )}
      <div className={s.actions}>
        {field &&
          (isPrimary ? (
            <Badge>{tx('ly.playing')}</Badge>
          ) : (
            <Button kind="primary" size="sm" disabled={busy} onClick={() => void use()}>
              {tx('ly.use')}
            </Button>
          ))}
        {hit &&
          (editing ? (
            <>
              <Button kind="primary" size="sm" disabled={busy || !dest} onClick={() => void save()}>
                {tx('ly.saveUse')}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void useHit()}>
                {tx('ly.use')}
              </Button>
            </>
          ) : (
            <Button kind="primary" size="sm" disabled={busy} onClick={() => void useHit()}>
              {tx('ly.use')}
            </Button>
          ))}
        <Button size="sm" aria-pressed={listening} onClick={() => listen(listening ? null : text)}>
          {tx(listening ? 'ly.listenEnd' : 'ly.listen')}
        </Button>
        {editing && (
          <Button size="sm" kind="ghost" icon="pencil" onClick={() => edit(text)}>
            {tx('ly.editThis')}
          </Button>
        )}
      </div>
      {hit && editing && (
        <div className={s.keep}>
          <Seg
            size="sm"
            label={tx('ly.place')}
            value={place}
            onChange={setPlace}
            options={[
              ['tag', tx('ly.place.tag')],
              ['file', tx('ly.place.file')],
            ]}
          />
          <Note>
            {dest
              ? tx('ly.keepWhere', { name: dest.label })
              : online && place === 'tag'
                ? tx('ly.noTagOnline')
                : tx('ly.noPlace', { format: format.toUpperCase() })}
          </Note>
        </div>
      )}
      {hit && !editing && <Note>{tx('ly.keepNeedsEdit')}</Note>}
      {/* (the lines last: long lyrics kept the actions out of sight below them — 4.0.0, the listener) */}
      <LyricLines text={text} />
    </section>
  );
}

/** A source's lines as they read — each line's time and its text; a translation or a reading of a line under it —
 *  never the file's own markup. */
function lyricLines(text: string) {
  if (isTtml(text)) {
    // (each line followed by its own translations and readings, wherever the file keeps them; those of no line last)
    const rows = (readableTtml(text) ?? []).map((row, i) => ({
      at: row.begin ?? '',
      text: row.slots.map((slot) => slot.value).join(''),
      sub: row.kind !== 'main',
      order: (row.line < 0 ? Infinity : row.line) * 2 + (row.kind === 'main' ? 0 : 1),
      i,
    }));
    return rows.sort((a, b) => a.order - b.order || a.i - b.i);
  }
  return parseLrcRows(asTimedLrc(text))
    .rows.filter((row) => row.raw === undefined)
    .map((row) => ({ at: row.times[0] ?? '', text: lrcRowText(row), sub: !!row.sub }));
}
/** Whether lyrics have a line with words in it. */
const hasLines = (text: string) => lyricLines(text).some((line) => !!line.text.trim());
function LyricLines({ text }: { text: string }) {
  const lines = useMemo(() => lyricLines(text), [text]);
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

/** Lyrics found for this song: each result a card — where it is from, how it is timed — to hear for a moment, or
 *  (in a draft) to take as the draft, or to lay its translation into a TTML draft. */
function LyricLookup({
  id,
  matchTrack,
  found,
  picked,
  onPick,
}: {
  id: string;
  matchTrack?: (original: string, auxiliary: string, kind: Aux) => void;
  /** (as choices: the results are handed up, and the chosen one is shown by the one who asked) */
  found?: (items: LyricsFound[]) => void;
  picked?: string;
  onPick?: (item: LyricsFound) => void;
}) {
  const track = trackOf(id);
  const [title, setTitle] = useState(track?.title ?? '');
  const [artist, setArtist] = useState(track?.artist ?? '');
  const [result, setResult] = useState<Awaited<ReturnType<NonNullable<typeof Lib>['searchLyrics']>>>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0),
    results = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      request.current++;
      void Lib?.cancelLyricSearch();
    },
    [],
  );
  // (a search's results come into view with their first at the top of the panel)
  useLayoutEffect(() => {
    if (!result.length) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    results.current?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  }, [result]);
  const search = async () => {
    if (busy || !title.trim()) return;
    const run = ++request.current;
    setBusy(true);
    setResult([]);
    setNote('');
    try {
      const got = await Lib!.searchLyrics({
        title,
        artist,
        album: track?.album,
        duration: track?.duration,
        isrc: track?.isrc?.[0],
      });
      // (a platform's credits at the top are not offered, as they do not play: lyric-text.ts takes them off)
      const items = got.map((item) => hitWithoutCredits(item, track?.title, track?.artist));
      if (run === request.current) {
        setResult(items);
        found?.(items.filter((item) => item.synced || item.plain));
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
      {onPick && result.length > 0 && (
        <div ref={results} className={s.choices + ' stagger'} role="radiogroup" aria-label={tx('ly.online')}>
          {result.map((item) => {
            const text = item.synced || item.plain;
            if (!text) return null;
            return (
              <ChoiceCard
                key={item.id}
                on={picked === item.id}
                onPick={() => onPick(item)}
                title={item.title}
                sub={item.artist}
                tags={[
                  item.source,
                  item.format.toUpperCase(),
                  tx('lyricLookup.' + item.precision),
                  ...trackTags(item.synced ?? '', !!item.translation, !!item.transliteration),
                  ...item.warnings.map((warning) => tx('lyricLookup.' + warning)),
                ]}
                text={text}
              />
            );
          })}
        </div>
      )}
      {!onPick &&
        result.map((item) => {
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
              {matchTrack && (
                <Row>
                  {(
                    [
                      ['translation', item.translation],
                      ['transliteration', item.transliteration],
                    ] as const
                  ).map(
                    ([kind, value]) =>
                      value && (
                        <Button key={kind} size="sm" onClick={() => canEdit() && matchTrack(text, value, kind)}>
                          {tx('lyricLookup.take.' + kind)}
                        </Button>
                      ),
                  )}
                </Row>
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
  wrap,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  mono?: boolean;
  width?: number | string;
  className?: string;
  /** a whole line's text: it wraps and grows with its words, never running under the row's tools (4.0.0 phase 7: a
   *  long line — a list of credits — ran on under them); Enter still commits */
  wrap?: boolean;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (wrap)
    return (
      <textarea
        aria-label={label}
        className={s.textWrap + (className ? ' ' + className : '')}
        value={v}
        rows={1}
        spellCheck={false}
        onChange={(e) => setV(e.target.value.replace(/\r?\n/g, ' '))}
        onBlur={() => v !== value && onCommit(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === 'Escape') {
            setV(value);
            e.currentTarget.blur();
          }
        }}
      />
    );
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

/**
 * Of a draft of the song playing, the line being sung now: the index of the latest start at or before the song's time
 * (-1: another song, or before the first). Read off the engine's frames, but set only when it changes.
 */
function usePlayingLine(id: string, starts: (number | null)[]) {
  const [now, setNow] = useState(-1);
  const key = starts.join(',');
  useEffect(() => {
    const at = (t: number) => {
      let best = -1;
      starts.forEach((start, i) => {
        if (start != null && start <= t + 0.05 && (best < 0 || start >= starts[best]!)) best = i;
      });
      return best;
    };
    return engine.on('tick', (p) => setNow(player.get().shownId === id && p.session ? at(p.t) : -1));
  }, [id, key]);
  return now;
}
/** An LRC draft, line by line: each line's time and its text — words timed one by one shown as words, their times
 *  under them when asked for — and lines added or taken away. Tags such as [ti:…] are kept as they are. A platform's
 *  word-timed YRC or KRC is edited as the timed LRC it plays as and written back in its own format (4.0.0 phase 7:
 *  once its lines showed only as text that could not be changed). */
function LrcRows({
  id,
  text: source,
  update: write,
  notice,
}: {
  id: string;
  text: string;
  update: (v: string) => void;
  notice: (m: string) => void;
}) {
  const dialect = useMemo(() => wordFormat(source), [source]);
  const text = useMemo(() => (dialect ? asTimedLrc(source) : source), [source, dialect]);
  const update = (lrc: string) => write(dialect ? backToWordFormat(lrc, source, asTimedLrc) : lrc);
  const { rows } = useMemo(() => parseLrcRows(text), [text]);
  const starts = rows.map((row) => (row.raw === undefined && !row.sub && row.times[0] ? ttmlTime(row.times[0]) : null));
  const now = usePlayingLine(id, starts);
  // (a line's span on its word bar: to the next line's start, or a little past its last word's)
  const lineEnd = (i: number) => {
    const next = starts.slice(i + 1).find((t) => t != null && t > (starts[i] ?? 0));
    if (next != null) return next;
    const last = Math.max(starts[i] ?? 0, ...rows[i].words.map((w) => (w.at ? (ttmlTime(w.at) ?? 0) : 0)));
    return last + 1.5;
  };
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
            <div
              key={i}
              className={s.row}
              data-sub={row.sub || undefined}
              data-now={i === now || undefined}
              role="listitem"
            >
              {/* (the time, and how many more it has, are one column: a row is always time, words, tools) */}
              <span className={s.when}>
                <CommitField
                  mono
                  label={tx('ly.lineTime', { n: i + 1 })}
                  value={row.times[0] ?? ''}
                  onCommit={(v) => put(editLrc(text, { row: i, time: 0, value: v }))}
                />
                {row.times.length > 1 && <Badge>+{row.times.length - 1}</Badge>}
                {row.mark && <Badge>{row.mark === READING_MARK ? tx('ly.transliteration') : row.mark}</Badge>}
              </span>
              <div className={s.words}>
                {!timed ? (
                  <CommitField
                    wrap
                    label={tx('ly.lineText', { n: i + 1 })}
                    value={row.words[0]?.text ?? ''}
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
                {times && timed && (
                  <WordTimeBar
                    line={i + 1}
                    words={row.words.map((w, k) => ({
                      text: w.text,
                      t: w.at ? ttmlTime(w.at) : k === 0 && row.times[0] ? ttmlTime(row.times[0]) : null,
                    }))}
                    start={(row.times[0] && ttmlTime(row.times[0])) || 0}
                    end={lineEnd(i)}
                    onMove={(k, t) =>
                      put(
                        row.words[k].at || k > 0
                          ? editLrc(text, { row: i, word: k, at: lrcTimeText(t) })
                          : editLrc(text, { row: i, time: 0, value: lrcTimeText(t) }),
                      )
                    }
                  />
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
  id,
  text,
  update,
  notice,
  lane,
  setLane,
}: {
  id: string;
  text: string;
  update: (v: string) => void;
  notice: (m: string) => void;
  lane: string;
  setLane: (v: string) => void;
}) {
  const rows = useMemo(() => readableTtml(text) ?? [], [text]);
  const now = usePlayingLine(
    id,
    rows.map((row) => (row.kind === 'main' && row.begin ? ttmlTime(row.begin) : null)),
  );
  // a word's start moved on the bar: written as its begin; the word before it, if it ended where this one began, ends
  // where it begins now
  const moveWord = (i: number, slot: number, t: number) => {
    const row = rows[i],
      part = row.slots[slot],
      before = row.slots[slot - 1];
    let next = updateTtml(text, i, { time: 'begin', value: ttmlTimeText(t, part.begin ?? ''), word: slot });
    if (before?.timing && before.end && part.begin && ttmlTime(before.end) === ttmlTime(part.begin))
      next = updateTtml(next, i, { time: 'end', value: ttmlTimeText(t, before.end), word: slot - 1 });
    put(next);
  };
  const lanes = Array.from(new Set(rows.map((row) => row.kind + ':' + row.lang)));
  const [times, showTimes] = useState(false);
  const [lineStart, setLineStart] = useState('0s');
  const [findLine, setFindLine] = useState('');
  const [replaceLine, setReplaceLine] = useState('');
  const [removeLane, setRemoveLane] = useState(false);
  // (the track's less used tools, from its ⋯ menu: each a bar under the tools while it is wanted — 4.0.0 phase 7, once
  // folds below the lines)
  const [tool, setTool] = useState<'' | 'find' | 'add'>('');
  const aux = /^(translation|transliteration):/.test(lane);
  const [newRole, setNewRole] = useState<Aux>('translation');
  const [newLang, setNewLang] = useState('zh-Hans');
  const [newRow, setNewRow] = useState('0');
  const [newText, setNewText] = useState('');
  const laneName = (name: string) => (name === 'main:' ? tx('ly.mainTrack') : name);
  const put = (next: string) => (next === text ? notice(tx('ly.badTime')) : update(next));
  return (
    <div className={s.rowsBox} data-test="ttml-rows">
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
        <IconButton
          n="more"
          size="sm"
          label={tx('s.more')}
          data-test="ttml-more"
          onClick={(e) =>
            openMenu(e, [
              { label: tx('ly.findReplace'), icon: 'search', run: () => setTool('find') },
              { label: tx('ly.addAux'), icon: 'plus', run: () => setTool('add') },
              aux && '-',
              aux && { label: tx('ly.removeTrack'), icon: 'trash', danger: true, run: () => setRemoveLane(true) },
            ])
          }
        />
      </Row>
      {removeLane && aux && (
        <Row>
          <Note>{tx('ly.removeTrack')}</Note>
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
          <Button size="sm" kind="ghost" onClick={() => setRemoveLane(false)}>
            {tx('s.cancel')}
          </Button>
        </Row>
      )}
      {tool === 'find' && (
        <div className={s.findRow}>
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
          <IconButton n="close" size="sm" label={tx('s.close')} onClick={() => setTool('')} />
        </div>
      )}
      {tool === 'add' && (
        <div className={s.toolBar}>
          <Row>
            <Seg size="sm" value={newRole} onChange={setNewRole} options={auxOptions()} />
            <Input label={tx('ly.langCode')} value={newLang} onChange={setNewLang} width={110} />
            <IconButton n="close" size="sm" label={tx('s.close')} onClick={() => setTool('')} />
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
                setTool('');
              }}
            >
              {tx('ly.addToDraft')}
            </Button>
          </Row>
        </div>
      )}
      <div className={s.rows} role="list" aria-label={tx('ly.lines')}>
        {rows.map(
          (row, i) =>
            row.kind + ':' + row.lang === lane && (
              <div
                key={i}
                className={s.row}
                role="listitem"
                data-now={
                  (row.kind === 'main' ? i === now : row.line >= 0 && rows[now]?.line === row.line) || undefined
                }
              >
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
                          wrap={row.slots.length <= 1}
                          label={tx('ly.wordText', { n: i + 1, k: slot + 1 })}
                          value={part.value}
                          width={row.slots.length > 1 ? Math.max(3, [...part.value].length + 1) + 'ch' : undefined}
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
                  {times && row.kind === 'main' && row.slots.filter((p) => p.timing && p.begin).length > 1 && (
                    <WordTimeBar
                      line={i + 1}
                      words={row.slots.map((p) => ({
                        text: p.value,
                        t: p.timing && p.begin ? ttmlTime(p.begin) : null,
                      }))}
                      start={(row.begin && ttmlTime(row.begin)) || 0}
                      end={
                        (row.end && ttmlTime(row.end)) ||
                        Math.max(...row.slots.map((p) => (p.end ? (ttmlTime(p.end) ?? 0) : 0))) ||
                        (row.begin ? (ttmlTime(row.begin) ?? 0) + 3 : 3)
                      }
                      onMove={(slot, t) => moveWord(i, slot, t)}
                    />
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
      ) : null}
    </div>
  );
}

type Mode = 'rows' | 'text' | 'timed';
/** The way each source's draft was last edited (line by line, as text…): a draft drawn again — the edit mode turned
 *  off and on, the panel opened again — comes back the way it was left, not reset to its lines. */
const lastModes = new Map<string, Mode>();
/** The language a TTML writes a lane (its translations or its readings) in already: the first it has, '' for none. */
function laneLanguage(text: string, lane: Aux) {
  return readableTtml(text)?.find((row) => row.kind === lane && row.lang)?.lang ?? '';
}
/** A lookup's hit as one text to take from: its translation (or reading) laid under the lines it belongs to, where
 *  both are LRC, so the lines pair by their words as well as by their times. */
function onlineText(found: { original: string; auxiliary: string }, lane: Aux) {
  if (!found.auxiliary.trim()) return found.original;
  if (!isTtml(found.original)) {
    const laid = withLrcLines(found.original, found.auxiliary, { reading: lane === 'transliteration' });
    if (laid.added) return laid.text;
  }
  return found.auxiliary;
}

function LyricDraft({
  part,
  id,
  target,
  field,
  fields,
  busy,
  setBusy,
  saved,
  stageTranslation,
  translationTargets,
  retarget,
}: {
  /** which page it is shown on: its lines and text, or its translations */
  part: 'edit' | 'translate';
  id: string;
  /** keep lyrics of another format than this source takes in a source that takes them (false: there is none) */
  retarget: (value: string) => boolean;
  target: LyricTarget;
  field?: LyricField;
  fields: LyricField[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  saved: () => Promise<void>;
  stageTranslation?: (value: string, destination: string, replace: boolean) => boolean;
  translationTargets: LyricTarget[];
}) {
  const editing = useEditing();
  const original = field?.text ?? (target.format === 'ttml' ? emptyTtml : '');
  const [text, setText, clear] = useEditingDraft(
    'lyric-source:' + id + ':' + target.id + ':' + (field?.revision ?? 'new'),
    () => original,
    !!target.kept,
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
    !!target.kept,
  );
  const [lane, setLane] = useState('main:');
  const [undo, setUndo] = useState<string[]>([]);
  const [redo, setRedo] = useState<string[]>([]);
  const [message, notice] = useState('');
  const [reference, setReference] = useState('');
  const [remoteReference, setRemoteReference] = useState<{ original: string; auxiliary: string } | null>(null);
  const [paste, setPaste] = useState('');
  const [role, setRole] = useState<Aux>('translation');
  // (the language a TTML takes them in: the one it has for that lane already, unless the listener writes another)
  const [language, setLanguage] = useState<string | null>(null);
  const [plan, setPlan] = useState<{
    sources: ImportSource[];
    matches: ImportMatch[];
    picks: (number | null)[];
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ttml = isTtml(text);
  const writable = field?.writable ?? true;
  const targets = useMemo(() => (part === 'translate' ? importTargets(text, role) : []), [part, text, role]);
  const lang = language ?? ((ttml && laneLanguage(text, role)) || 'zh-Hans');
  const sourceChoices = useMemo<Opt[]>(
    () => [
      ['', tx('ly.keepLine')],
      ...(plan?.sources ?? []).map((src, j) => [String(j), src.text ? src.value + ' · ' + src.text : src.value] as Opt),
    ],
    [plan?.sources],
  );
  /** the lyrics the chosen reference holds */
  function referenceText() {
    if (reference === '@online') return remoteReference ? onlineText(remoteReference, role) : '';
    if (reference === '@paste') return paste;
    return fields.find((f) => f.id === reference)?.text ?? '';
  }
  function matchWith(other: string, lane: Aux) {
    const lines = lane === role ? targets : importTargets(text, lane);
    const sources = importSources(other, lane, lines);
    if (!sources.length) {
      setPlan(null);
      return notice(tx('ly.nothingBrought'));
    }
    const matches = alignImport(lines, sources);
    setPlan({ sources, matches, picks: matches.map((m) => m.source) });
    notice('');
  }
  /** the draft with the picked lines' translations (or readings) in place of their own */
  function replaced() {
    if (!plan) return null;
    const result = applyImport(
      text,
      role,
      lang,
      plan.picks.map((j) => (j === null ? null : plan.sources[j].value)),
    );
    if (!result) notice(tx('ly.applyFailed'));
    return result;
  }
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
    notice('');
  }
  // (lyrics of another format than the source takes go to a source that takes them: never written where they would be
  // refused, never shown or checked as a format they are not)
  const fits = (value: string) => target.format === 'either' || lyricFormat(value) === target.format;
  function take(value: string) {
    if (fits(value) || !value.trim()) return update(value);
    if (!retarget(value))
      notice(tx('ly.formatMismatch', { name: fieldLabel(target), format: target.format.toUpperCase() }));
  }
  async function mutate(next: string | null) {
    if (busy || (!canEdit() && !target.kept) || !writable) return;
    if (next !== null && !fits(next)) {
      notice(tx('ly.formatMismatch', { name: fieldLabel(target), format: target.format.toUpperCase() }));
      return;
    }
    if (next !== null && ttml && !openTtml(next)) {
      notice(tx('ly.badXml'));
      return;
    }
    setBusy(true);
    try {
      const result = await commitLyricField(
        id,
        { source: target.id, revision: field?.revision, text: next },
        !!target.kept,
      );
      if (!result.ok) {
        notice(tx('ly.writeFailedWhy', { why: lyricWhy(result.why) }));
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
        <b>{fieldLabel(target)}</b>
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
      {part === 'edit' && (
        <>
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
            <LyricTextEditor value={text} update={update} xml={ttml} />
          ) : ttml ? (
            <TtmlRows id={id} text={text} update={update} notice={notice} lane={lane} setLane={setLane} />
          ) : (
            <LrcRows id={id} text={text} update={update} notice={notice} />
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
                  if (imported !== null && run === editorRun.current && (canEdit() || target.kept)) take(imported);
                } catch {
                  if (run === editorRun.current) notice(tx('ly.importFailed'));
                }
              }}
            >
              {tx('ly.import')}
            </Button>
            {/* (a copy written where the listener picks, and bound to the song: edit mode's) */}
            {editing && (
              <Button
                size="sm"
                icon="download"
                onClick={async () => {
                  if (ttml && !openTtml(text)) return notice(tx('ly.badXml'));
                  try {
                    const done = await Lib!.exportLyrics(id, text);
                    if (done === 'bound') {
                      await saved();
                      await resetLyricPreview(id);
                    }
                    if (done) notice(tx(done === 'bound' ? 'ly.exportedBound' : 'ly.exported'));
                  } catch {
                    notice(tx('ly.exportFailed'));
                  }
                }}
              >
                {tx('ly.export')}
              </Button>
            )}
          </Row>
        </>
      )}
      {/* the translations: from lyrics found online, from the song's other sources or pasted text, or written by an AI */}
      {part === 'translate' && writable && targets.length > 0 && (
        <section className={s.group} aria-label={tx('ly.fromOnline')}>
          <h4 className={s.kicker}>{tx('ly.fromOnline')}</h4>
          <LyricLookup
            id={id}
            matchTrack={(original, auxiliary, kind) => {
              const found = { original, auxiliary };
              setRemoteReference(found);
              setReference('@online');
              setRole(kind);
              matchWith(onlineText(found, kind), kind);
            }}
          />
        </section>
      )}
      {part === 'translate' && writable && targets.length > 0 && (
        <section className={s.group} aria-label={tx('ly.borrow')}>
          <h4 className={s.kicker}>{tx('ly.borrow')}</h4>
          <Note>{tx('ly.borrow.d')}</Note>
          <Dropdown
            label={tx('ly.reference')}
            value={reference}
            options={[
              ['', tx('ly.pickSource')],
              ...(remoteReference ? [['@online', tx('lyricLookup.onlineReference')] as Opt] : []),
              ...fields.filter((f) => f.id !== target.id && f.text?.trim()).map((f) => [f.id, f.label] as Opt),
              ['@paste', tx('ly.pasted')],
            ]}
            onChange={(v) => {
              setReference(v);
              setPlan(null);
            }}
          />
          {reference === '@paste' && (
            <TextArea
              label={tx('ly.pasteHere')}
              placeholder={tx('ly.pasteHere')}
              value={paste}
              onChange={(v) => {
                setPaste(v);
                setPlan(null);
              }}
              rows={6}
            />
          )}
          <Row>
            <Seg
              size="sm"
              value={role}
              onChange={(v) => {
                setRole(v);
                setPlan(null);
              }}
              options={auxOptions()}
            />
            {ttml && <Input label={tx('ly.langCode')} value={lang} onChange={setLanguage} width={110} />}
          </Row>
          <Row>
            <Button
              size="sm"
              disabled={!reference || (reference === '@paste' && !paste.trim())}
              onClick={() => matchWith(referenceText(), role)}
            >
              {tx('ly.matchPreview')}
            </Button>
          </Row>
          {plan && (
            <>
              <Note>
                {tx('ly.matched', {
                  n: plan.picks.filter((j) => j !== null).length,
                  of: targets.filter((line) => line.text).length,
                })}
              </Note>
              <ol className={s.plan}>
                {targets.map((line, k) => {
                  // (a line with no words, an instrumental gap, has nothing to translate)
                  if (!line.text) return null;
                  const pick = plan.picks[k];
                  const how =
                    pick === null ? undefined : pick === plan.matches[k]?.source ? plan.matches[k].evidence : undefined;
                  return (
                    <li key={k} className={s.planRow}>
                      <small>
                        {line.at === null ? '—' : line.at.toFixed(2) + ' s'} · {line.text}
                        {how && <Badge>{tx('ly.by.' + how)}</Badge>}
                      </small>
                      {line.current && <span className={pick === null ? undefined : s.planOld}>{line.current}</span>}
                      <Dropdown
                        wide
                        label={tx('ly.lineN', { n: k + 1 })}
                        value={pick === null ? '' : String(pick)}
                        options={sourceChoices}
                        onChange={(v) =>
                          setPlan({
                            ...plan,
                            picks: plan.picks.map((j, n) => (n === k ? (v === '' ? null : Number(v)) : j)),
                          })
                        }
                      />
                    </li>
                  );
                })}
              </ol>
              <Row>
                <Button
                  size="sm"
                  disabled={!plan.picks.some((j) => j !== null)}
                  onClick={() => {
                    const next = replaced();
                    if (!next) return;
                    update(next.text);
                    notice(tx('ly.linesReplaced', { n: next.changed }));
                  }}
                >
                  {tx('ly.replaceDraft')}
                </Button>
                <Button
                  size="sm"
                  kind="primary"
                  disabled={!plan.picks.some((j) => j !== null)}
                  onClick={() => {
                    const next = replaced();
                    if (next) void mutate(next.text);
                  }}
                >
                  {tx(target.kept ? 'ly.replaceUse' : 'ly.replaceWrite')}
                </Button>
              </Row>
            </>
          )}
        </section>
      )}
      {part === 'translate' && (ttml || (stageTranslation && translationTargets.length)) && writable && LyricAI && (
        <AiLyricTranslation
          text={text}
          context={[trackOf(id)?.title, trackOf(id)?.artist, trackOf(id)?.album].filter(Boolean).join(' / ')}
          apply={update}
          stageAuxiliary={stageTranslation}
          auxiliaryTargets={translationTargets}
        />
      )}
      {part === 'translate' && !((ttml || (stageTranslation && translationTargets.length)) && writable) && (
        <Note>{tx('ly.noTranslate')}</Note>
      )}
      {/* writing back: to this source alone */}
      <div className={s.draftFoot}>
        <Button kind="primary" disabled={!writable || (!!field && text === original)} onClick={() => mutate(text)}>
          {/* (kept in Cadenza: what is saved plays — library.cjs makes it the song's lyrics) */}
          {target.kept ? tx('ly.saveUse') : tx('ly.write', { name: target.label })}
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
        {part === 'edit' && field?.writable && (
          <Button kind="danger" size="sm" onClick={() => setConfirmDelete(!confirmDelete)}>
            {tx('ly.delete')}
          </Button>
        )}
      </div>
      {part === 'edit' && confirmDelete && (
        <Row>
          <Note>{tx('ly.deleteOnly', { name: fieldLabel(target) })}</Note>
          <Button kind="danger" size="sm" onClick={() => mutate(null)}>
            {tx('ly.confirmDelete')}
          </Button>
        </Row>
      )}
      {message && <Note>{message}</Note>}
    </fieldset>
  );
}
