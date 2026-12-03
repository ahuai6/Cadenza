import { describe, expect, it } from 'vitest';
import { initialOf, railOrder, RAIL } from '../../src/app/ui/initials';

describe('the letter a title is filed under', () => {
  it('files Latin letters by their plain capital, accents and full width aside', () => {
    expect(['apple', 'Zoo', 'Élan', 'Ｂｅｅ', '"Quoted"', '  spaced'].map(initialOf)).toEqual([
      'A',
      'Z',
      'E',
      'B',
      'Q',
      'S',
    ]);
  });
  it('files Chinese characters by the first letter of their pinyin', () => {
    const want: Record<string, string> = {
      阿: 'A',
      八: 'B',
      晨: 'C',
      电: 'D',
      二: 'E',
      飞: 'F',
      光: 'G',
      海: 'H',
      家: 'J',
      卡: 'K',
      玲: 'L',
      米: 'M',
      你: 'N',
      欧: 'O',
      朋: 'P',
      七: 'Q',
      日: 'R',
      水: 'S',
      他: 'T',
      晚: 'W',
      香: 'X',
      夜: 'Y',
      周: 'Z',
    };
    expect(Object.keys(want).map((c) => initialOf(c + '的歌'))).toEqual(Object.values(want));
  });
  it('files digits, kana and other scripts under #, last on the rail', () => {
    expect(['1999', 'さくら', '사랑', ''].map(initialOf)).toEqual(['#', '#', '#', '#']);
    expect(railOrder('#')).toBe(RAIL.length - 1);
    expect(railOrder('A')).toBe(0);
  });
});
