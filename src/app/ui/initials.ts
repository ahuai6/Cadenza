// The letter a title or a name is filed under, for the songs' letter rail: A to Z, Chinese characters by the first
// letter of their pinyin, everything else (digits, kana, other scripts) under '#'. Pinyin comes from the zh collation
// the browser already has: a character is filed under the last of these boundary characters it sorts after.
const BOUNDS = Array.from('阿八嚓哒妸发旮哈讥咔垃呣拏噢妑七呥仨他屲夕丫帀');
const LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
/** The rail's order: the letters, then '#' (as a phone's contacts are). */
export const RAIL = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#'];
const HAN = /\p{Script=Han}/u,
  LEAD = /^[^\p{L}\p{N}]+/u;
let zh: Intl.Collator | null = null;
const memo = new Map<string, string>();

export function initialOf(text: string): string {
  const known = memo.get(text);
  if (known) return known;
  // (full-width letters and accented ones as their plain letter; quotes, brackets and spaces in front skipped)
  const c = Array.from(text.normalize('NFKD').replace(LEAD, ''))[0] || '';
  let k = '#';
  if (/[A-Za-z]/.test(c)) k = c.toUpperCase();
  else if (HAN.test(c)) {
    zh ??= new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });
    for (let i = BOUNDS.length - 1; i >= 0; i--)
      if (zh.compare(c, BOUNDS[i]) >= 0) {
        k = LETTERS[i];
        break;
      }
  }
  if (memo.size > 20000) memo.clear();
  memo.set(text, k);
  return k;
}
/** Where a letter goes on the rail (letters first, '#' last). */
export const railOrder = (k: string) => (k === '#' ? 26 : k.charCodeAt(0) - 65);
