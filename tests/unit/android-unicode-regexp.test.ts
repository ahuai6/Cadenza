// The Android host's Node has no ICU, so its bundle spells Unicode property escapes out as ranges
// (android/host/unicode-regexp.mjs). The spelled-out expression must match exactly what the original does, for every
// code point; and only real regular expression literals are rewritten.
import { describe, it, expect } from 'vitest';
import { spellOut, spellOutLiterals } from '../../android/host/unicode-regexp.mjs';

const PATTERNS = [
  String.raw`[\p{P}\p{Z}]`,
  String.raw`[\p{P}\p{S}\s]+`,
  String.raw`(^|[\s-])(\p{Ll})`,
  String.raw`\P{L}`,
  String.raw`a\p{Script=Han}b?`,
];

describe("the Android bundle's Unicode property escapes (android/host/unicode-regexp.mjs)", () => {
  it('match what the original matches, code point by code point', () => {
    for (const source of PATTERNS) {
      const spelled = spellOut(source);
      expect(spelled).not.toMatch(/\\[pP]\{/);
      const before = new RegExp(`^(?:${source})$`, 'u'),
        after = new RegExp(`^(?:${spelled})$`, 'u');
      const differ: number[] = [];
      for (let cp = 0; cp <= 0x10ffff; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        const ch = String.fromCodePoint(cp);
        const text = source.startsWith('a') ? `a${ch}` : source.startsWith('(') ? ` ${ch}` : ch;
        if (before.test(text) !== after.test(text)) differ.push(cp);
      }
      expect(differ.slice(0, 5), source).toEqual([]);
    }
  });

  it('rewrites only regular expression literals, never text that looks like one', () => {
    const code = String.raw`const a = "/[\\p{L}]/u";
const r = /[\p{L}]+/gu;
const d = 4 / 2 / 1;
`;
    const { code: out, count } = spellOutLiterals(code);
    expect(count).toBe(1);
    expect(out).toContain(String.raw`"/[\\p{L}]/u"`);
    expect(out).toContain('const d = 4 / 2 / 1;');
    expect(out).toMatch(/const r = \/\[\\u\{41\}/);
  });
});
