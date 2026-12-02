// The documents point at what is there: every relative link in the docs, CLAUDE.md, the README and the project skill
// names a file that exists (and a heading in it, where the link names one); every suite the test runner declares is
// described in docs/TESTING.md.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const ROOT = resolve(__dirname, '../..');
function markdown(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return markdown(p);
    return f.endsWith('.md') ? [p] : [];
  });
}
const FILES = [
  ...markdown(join(ROOT, 'docs')),
  join(ROOT, 'CLAUDE.md'),
  join(ROOT, 'README.md'),
  join(ROOT, '.claude/skills/cadenza/SKILL.md'),
].filter(existsSync);

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens (CJK kept). */
const anchor = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()<>.,:;!?'"“”‘’「」『』（）、，。：；！？／/\\|@#$%^&+=]/g, '')
    .replace(/\s/g, '-');
const anchors = new Map<string, Set<string>>();
function anchorsOf(file: string) {
  let a = anchors.get(file);
  if (!a) {
    a = new Set();
    for (const m of readFileSync(file, 'utf8').matchAll(/^#{1,6}\s+(.+)$/gm)) a.add(anchor(m[1]));
    anchors.set(file, a);
  }
  return a;
}

describe('documents', () => {
  it('link only to files and headings that exist', () => {
    const broken: string[] = [];
    for (const file of FILES) {
      const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = m[1];
        if (/^(https?:|mailto:|#$)/.test(href)) continue;
        const [path, hash] = href.split('#');
        const target = path ? resolve(dirname(file), decodeURI(path)) : file;
        const where = relative(ROOT, file);
        if (!existsSync(target)) broken.push(`${where} → ${href}`);
        else if (hash && target.endsWith('.md') && !anchorsOf(target).has(decodeURI(hash).toLowerCase()))
          broken.push(`${where} → ${href} (no such heading)`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('describe every suite the test runner declares', () => {
    const all = readFileSync(join(ROOT, 'scripts/check.mjs'), 'utf8');
    // (the suites' list only: the quick steps are described by their commands)
    const runner = all.slice(all.indexOf('const SUITES'), all.indexOf('const BUILDS'));
    const ids = [...runner.matchAll(/\bid: '([\w-]+)',\s*cmd:/g)].map((m) => m[1]);
    const testing = readFileSync(join(ROOT, 'docs/TESTING.md'), 'utf8');
    expect(ids.length).toBeGreaterThan(20);
    expect(ids.filter((id) => !testing.includes('`' + id + '`'))).toEqual([]);
  });
});
