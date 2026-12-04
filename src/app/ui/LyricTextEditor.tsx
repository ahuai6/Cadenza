import { useRef, useState } from 'react';
import { CueBar, cueKeyDown } from './cues';
import { tx } from '../../i18n';
import { Button, Row, Dropdown, Check, Input, kit } from './kit';
import s from './LyricSources.module.css';

export function LyricTextEditor({
  value,
  update,
  xml,
  label,
  className,
}: {
  value: string;
  update: (text: string) => void;
  xml: boolean;
  label?: string;
  className?: string;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<'find' | 'replace' | null>(null);
  const [shifting, setShifting] = useState(false);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [mode, setMode] = useState('literal');
  const [matchCase, setMatchCase] = useState(false);
  const [whole, setWhole] = useState(false);
  const [shift, setShift] = useState('0');
  const [message, notice] = useState('');
  const [history, setHistory] = useState<{ undo: string[]; redo: string[] }>({ undo: [], redo: [] });
  function edit(next: string) {
    if (next === value) return;
    setHistory({ undo: [...history.undo.slice(-24), value], redo: [] });
    update(next);
  }
  function undo(redo = false) {
    const from = redo ? history.redo : history.undo;
    if (!from.length) return;
    update(from[from.length - 1]);
    setHistory(
      redo
        ? { undo: [...history.undo, value], redo: from.slice(0, -1) }
        : { undo: from.slice(0, -1), redo: [...history.redo, value] },
    );
  }
  function matches() {
    if (!query || query.length > 256) return [];
    try {
      const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern =
        mode === 'regex'
          ? query
          : mode === 'wildcard'
            ? query
                .split(/([*?])/)
                .map((part) => (part === '*' ? '[^\\r\\n]*?' : part === '?' ? '[^\\r\\n]' : escape(part)))
                .join('')
            : escape(query);
      const check = whole ? '(?<![\\p{L}\\p{N}_])(?:' + pattern + ')(?![\\p{L}\\p{N}_])' : pattern;
      return [...value.matchAll(new RegExp(check, matchCase ? 'gu' : 'giu'))].filter((match) => match[0].length);
    } catch {
      notice(tx('ly.badPattern'));
      return null;
    }
  }
  function move(previous: boolean) {
    const el = input.current;
    const hit = matches();
    if (!el || !hit) return;
    const match = previous
      ? (hit.findLast((item) => item.index < el.selectionStart) ?? hit[hit.length - 1])
      : (hit.find((item) => item.index >= el.selectionEnd) ?? hit[0]);
    notice(match ? tx('ly.hits', { n: hit.length }) : tx('ly.noHits'));
    if (match) {
      el.focus();
      el.setSelectionRange(match.index, match.index + match[0].length);
    }
  }
  function replace(scope: 'selected' | 'selection' | 'all') {
    const el = input.current;
    const hit = matches();
    if (!el || !hit) return;
    const selected = hit.filter(
      (item) =>
        scope === 'all' ||
        (scope === 'selection'
          ? item.index >= el.selectionStart && item.index + item[0].length <= el.selectionEnd
          : item.index === el.selectionStart && item.index + item[0].length === el.selectionEnd),
    );
    // LRC timestamps, headers and inline word anchors are deliberately edited by direct input.
    const protectedTokens = xml
      ? []
      : [...value.matchAll(/\[\d+:\d{1,2}(?:[.:]\d+)?\]|<\d+:\d{1,2}(?:[.:]\d+)?>|^\[[A-Za-z]+:[^\r\n\]]*\]/gm)];
    const edits = selected.filter(
      (match) =>
        !protectedTokens.some(
          (token) => token.index < match.index + match[0].length && match.index < token.index + token[0].length,
        ),
    );
    const parts: string[] = [];
    let at = 0;
    for (const match of edits) {
      parts.push(value.slice(at, match.index), replacement);
      at = match.index + match[0].length;
    }
    parts.push(value.slice(at));
    edit(parts.join(''));
    notice(
      tx('ly.replacedN', { n: edits.length }) + (edits.length !== selected.length ? ' ' + tx('ly.keptMarks') : ''),
    );
  }
  return (
    <div
      className={s.textEditor}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !e.ctrlKey || e.altKey) return;
        const key = e.key.toLowerCase();
        if (key === 'f' || key === 'h') {
          e.preventDefault();
          setPanel(key === 'h' ? 'replace' : 'find');
          requestAnimationFrame(() => find.current?.focus());
        } else if (key === 'z' || key === 'y') {
          if (e.target !== input.current) return;
          e.preventDefault();
          undo(key === 'y' || e.shiftKey);
        }
      }}
    >
      <Row>
        <Button size="sm" aria-expanded={!!panel} onClick={() => setPanel(panel ? null : 'replace')}>
          {tx('ly.findReplace')}
        </Button>
        {/* (a bar of its own under the tools, as find and replace is: 4.0.0 phase 7, no longer a fold) */}
        {!xml && (
          <Button size="sm" aria-expanded={shifting} onClick={() => setShifting(!shifting)}>
            {tx('ly.shiftAll')}
          </Button>
        )}
        <Button size="sm" kind="ghost" disabled={!history.undo.length} onClick={() => undo()}>
          {tx('ly.undo')}
        </Button>
        <Button size="sm" kind="ghost" disabled={!history.redo.length} onClick={() => undo(true)}>
          {tx('ly.redo')}
        </Button>
      </Row>
      {panel && (
        <div className={s.findBar}>
          <Row>
            <FindInput inputRef={find} value={query} onChange={setQuery} />
            <Dropdown
              label={tx('ly.matchMode')}
              value={mode}
              options={[
                ['literal', tx('ly.literal')],
                ['wildcard', tx('ly.wildcard')],
                ['regex', tx('ly.regex')],
              ]}
              onChange={setMode}
            />
          </Row>
          <Row>
            <Check label={tx('ly.matchCase')} checked={matchCase} onChange={setMatchCase} />
            <Check label={tx('ly.wholeWord')} checked={whole} onChange={setWhole} />
            <Button size="sm" kind="ghost" onClick={() => move(true)}>
              {tx('ly.prevHit')}
            </Button>
            <Button size="sm" kind="ghost" onClick={() => move(false)}>
              {tx('ly.nextHit')}
            </Button>
          </Row>
          {panel === 'replace' && (
            <>
              <Input label={tx('ly.replaceWith')} value={replacement} onChange={setReplacement} />
              <Row>
                <Button size="sm" onClick={() => replace('selected')}>
                  {tx('ly.replaceOne')}
                </Button>
                <Button size="sm" onClick={() => replace('selection')}>
                  {tx('ly.replaceInSelection')}
                </Button>
                <Button size="sm" onClick={() => replace('all')}>
                  {tx('ly.replaceAll')}
                </Button>
              </Row>
            </>
          )}
          {message && (
            <span role="status" className={s.status}>
              {message}
            </span>
          )}
        </div>
      )}
      {!xml && shifting && (
        <div className={s.findBar}>
          <Row>
            <Input label={tx('ly.shiftMs')} value={shift} onChange={setShift} width={120} />
            <Button
              size="sm"
              disabled={!Number(shift) || !Number.isSafeInteger(Number(shift))}
              onClick={() => {
                let count = 0;
                let negative = false;
                const milliseconds = Number(shift);
                const adjusted = value.replace(
                  /(\[|<)(\d+):(\d{1,2})(?:[.:](\d{1,3}))?(\]|>)/g,
                  (
                    original,
                    open: string,
                    minutes: string,
                    seconds: string,
                    fraction: string | undefined,
                    close: string,
                  ) => {
                    if ((open === '[') !== (close === ']')) return original;
                    const total =
                      (Number(minutes) * 60 + Number(seconds)) * 1000 +
                      Number((fraction ?? '').padEnd(3, '0')) +
                      milliseconds;
                    if (total < 0 || !Number.isSafeInteger(total)) {
                      negative = true;
                      return original;
                    }
                    count++;
                    return (
                      open +
                      String(Math.floor(total / 60000)).padStart(2, '0') +
                      ':' +
                      String(Math.floor(total / 1000) % 60).padStart(2, '0') +
                      '.' +
                      String(total % 1000).padStart(3, '0') +
                      close
                    );
                  },
                );
                if (negative) {
                  notice(tx('ly.shiftRange'));
                  return;
                }
                edit(adjusted);
                notice(tx('ly.shifted', { n: count }));
              }}
            >
              {tx('ly.shiftApply')}
            </Button>
          </Row>
          {message && !panel && (
            <span role="status" className={s.status}>
              {message}
            </span>
          )}
        </div>
      )}
      {!xml && <CueBar target={input} />}
      <label className={kit.field}>
        <span>{label || (xml ? 'TTML XML' : tx('ly.body'))}</span>
        <textarea
          className={className}
          ref={input}
          value={value}
          spellCheck={false}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={
            xml
              ? undefined
              : (e) => {
                  if (!e.nativeEvent.isComposing) cueKeyDown(e);
                }
          }
        />
      </label>
    </div>
  );
}

/** The find field: the shortcut (Ctrl+F) puts the caret in it. */
function FindInput({
  inputRef,
  value,
  onChange,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="text"
      aria-label={tx('ly.find')}
      placeholder={tx('ly.find')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
