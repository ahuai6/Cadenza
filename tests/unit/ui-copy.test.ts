import { readFileSync } from 'node:fs';
import { globSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The interface's own rules (docs/DESIGN.md 共用控件; docs/COPY.md): every choice from a list is the kit's Dropdown and
// every part that opens is its Disclosure — never the system's <select> or <details>, which look like nothing else in
// the app (a white list on a dark panel, a bare triangle); and every word on screen comes from the dictionary.
// Phase 6 (4.0.0-alpha.18): the lyric editor, the AI translation and the background work panel had both.

const FILES = globSync('src/app/**/*.{ts,tsx}').map((f) => f.replace(/\\/g, '/'));
/** Text that is data, not words of the interface: the letters a pinyin index files under, the fonts' preview samples,
 *  the workshop's example lyrics (lyrics are content), a library's labels when none are given (the caller gives them). */
const DATA = [
  'src/app/letters.ts',
  'src/app/words.ts',
  'src/app/lyric-words.ts',
  'src/app/lyric-editor-words.ts',
  'src/app/space/i18n.ts',
];
const DATA_LINES: [string, RegExp][] = [
  ['src/app/space/SpaceShell.tsx', /^\['(serif|notosans|sansmed)',/],
  ['src/app/views/workshop/Workshop.tsx', /^<pre>\{'\[/],
  // (typed since 4.0.0-alpha.36, when a followed playlist's label was added: the same fallback words)
  ['src/app/space/data.ts', /^labels(: Labels)? = \{ favorites:/],
  // (4.0.0-alpha.23: the pinyin boundaries the letter rail files Chinese titles by — collation data, never shown)
  ['src/app/ui/initials.ts', /^const BOUNDS = Array\.from\('/],
];
const code = (line: string) => line.replace(/\/\/.*$/, '').trim();
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

/** Words of the dictionary that are names (an option, a setting, a button, a page) rather than sentences: short, no
 *  sentence punctuation, not a description (`.d`) or a help text. A name carries no bracket (docs/COPY.md 文案标准). */
const DICT = JSON.parse(readFileSync('src/i18n/dict.json', 'utf8')).dict as Record<string, Record<string, string>>;
const SENTENCE_KEY = /(\.d|help|Help|note|Note|hint|tip|desc|privacy|msg|fail|err|done|saved)$/;
describe('interface rules', () => {
  it('uses the kit for lists and disclosures, not the system controls', () => {
    const found = FILES.filter((f) => f.endsWith('.tsx')).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((l, i) => [f + ':' + (i + 1), l] as const)
        .filter(([, l]) => !isComment(l) && /<(select|details|summary)\b/.test(l))
        .map(([at]) => at),
    );
    expect(found).toEqual([]);
  });
  it('has no words written into the code past the dictionary', () => {
    const found = FILES.filter((f) => !DATA.includes(f)).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((l, i) => [f + ':' + (i + 1), l] as const)
        .filter(([, l]) => !isComment(l) && /[぀-ヿ一-鿿]/.test(code(l)))
        .filter(([at, l]) => !DATA_LINES.some(([file, re]) => at.startsWith(file + ':') && re.test(l.trim())))
        .map(([at, l]) => at + '  ' + l.trim().slice(0, 60)),
    );
    expect(found).toEqual([]);
  });
  it('names no bracket: a name is a name, what it means is its description', () => {
    const found = Object.entries(DICT).flatMap(([lang, words]) =>
      Object.entries(words)
        .filter(([k, v]) => !SENTENCE_KEY.test(k) && v.length <= 40 && !/[。；.!?！？]\s*$|[。；]/.test(v))
        .filter(([, v]) => /[（(][^）)]{2,}[）)]/.test(v))
        .map(([k, v]) => lang + ' ' + k + '  ' + v),
    );
    expect(found).toEqual([]);
  });
});
