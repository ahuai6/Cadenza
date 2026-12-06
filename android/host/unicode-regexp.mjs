// Unicode property escapes (\p{…}) spelled out as plain character ranges, for the Android host's bundle: the Node that
// nodejs-mobile ships for Android is built without ICU, so a regular expression naming a Unicode property does not even
// compile there (2026-12-07, on the test phone: "Invalid property name"). The ranges are worked out here, by this
// machine's Node, which has the full Unicode tables: the rewritten expression matches exactly what the original did.

import { parseAst } from 'rolldown/parseAst';

const MAX = 0x10ffff;
const cache = new Map();

/** The ranges of code points `\p{name}` matches, as [from, to] pairs. */
function rangesOf(name) {
  if (cache.has(name)) return cache.get(name);
  const test = new RegExp(`^\\p{${name}}$`, 'u');
  const out = [];
  let start = -1;
  for (let cp = 0; cp <= MAX + 1; cp++) {
    const hit = cp <= MAX && !(cp >= 0xd800 && cp <= 0xdfff) && test.test(String.fromCodePoint(cp));
    if (hit && start < 0) start = cp;
    else if (!hit && start >= 0) {
      out.push([start, cp - 1]);
      start = -1;
    }
  }
  cache.set(name, out);
  return out;
}

const hex = (cp) => `\\u{${cp.toString(16)}}`;
const spell = (ranges) => ranges.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join('');

/** One expression's source with its property escapes spelled out (it must carry the u flag). */
export function spellOut(source) {
  let out = '',
    inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') {
      const m = /^\\([pP])\{([^}]+)\}/.exec(source.slice(i));
      if (m) {
        const ranges = spell(rangesOf(m[2]));
        if (m[1] === 'P' && inClass) throw new Error(`a negated property inside a class is not spelled out: ${source}`);
        out += inClass ? ranges : m[1] === 'P' ? `[^${ranges}]` : `[${ranges}]`;
        i += m[0].length - 1;
        continue;
      }
      out += c + (source[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '[' && !inClass) inClass = true;
    else if (c === ']' && inClass) inClass = false;
    out += c;
  }
  return out;
}

/** Every regular expression literal in `code` that names a Unicode property, spelled out (found by parsing the code,
 *  so a string or a division that looks like one is never touched); how many there were. */
export function spellOutLiterals(code) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === 'Literal' && node.regex && /\\[pP]\{/.test(node.regex.pattern)) {
      if (!node.regex.flags.includes('u'))
        throw new Error(`a property escape without the u flag: /${node.regex.pattern}/`);
      found.push(node);
    }
    for (const key in node) if (key !== 'parent') walk(node[key]);
  };
  walk(parseAst(code));
  let out = code;
  // (from the end, so the earlier positions still hold)
  for (const node of found.sort((a, b) => b.start - a.start))
    out = out.slice(0, node.start) + `/${spellOut(node.regex.pattern)}/${node.regex.flags}` + out.slice(node.end);
  return { code: out, count: found.length };
}
