// Stylesheet rules that cost the whole page: checked over every stylesheet in src.
import { it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const sheets = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sheets(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [],
  );

// (4.0.0 phase 5: `:root:has(.space-root)` made every text change anywhere — the playing time, each second — restyle
// all of the document's elements, 17-32 ms a time, in the classic interface too. A `:has()` on the root, html or body
// may look only at direct children (`:has(> …)`); anything deeper is keyed on an attribute the root carries instead.)
it('no :has() on the root looks deeper than its direct children', () => {
  const bad: string[] = [];
  for (const file of sheets(join(__dirname, '../../src'))) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(
      /(?:^|[\s,{}])(:root|html|body)((?:\[[^\]]*\]|[.#][\w-]+|:(?!has\()[\w-]+(?:\([^)]*\))?)*):has\(\s*([^)]*)/g,
    ))
      if (!m[3].startsWith('>')) bad.push(`${file}: ${m[0].trim()}`);
  }
  expect(bad).toEqual([]);
});
