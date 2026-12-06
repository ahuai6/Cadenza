import { describe, expect, it } from 'vitest';
import { dropCompanionCredits, dropCredits, isCredit } from '../../src/lyrics/credits';

// (made-up lyrics and names: no song's real text)
describe('credits at the top of a platform’s lyrics', () => {
  it('takes off the run of credits and the title line, and stops at the first sung line', () => {
    const lrc = [
      '[ti:晨光]',
      '[00:00.00]晨光 - 测试乐团',
      '[00:01.00]词：某人',
      '[00:02.00]曲 : 另一人',
      '[00:03.00]编曲：第三人',
      '[00:04.00]制作人：第四人',
      '[00:05.00]Mixing Engineer: Someone',
      '[00:06.00]未经著作权人许可，不得翻唱、翻录或使用',
      '[00:07.00]',
      '[00:12.00]清晨的光落在窗边',
      '[00:16.00]我说：别走',
      '[00:20.00]词：这一行已是歌词之后',
    ].join('\n');
    expect(dropCredits(lrc, '晨光').split('\n')).toEqual([
      '[ti:晨光]',
      '[00:07.00]',
      '[00:12.00]清晨的光落在窗边',
      '[00:16.00]我说：别走',
      '[00:20.00]词：这一行已是歌词之后',
    ]);
  });

  it('takes off credits written with a space after the stamp and around the colon, as one source gives them', () => {
    const lrc = ['[00:00.00] 作词 : 某作者', '[00:00.00] 作曲 : 某作者', '[00:12.34]第一句', '[00:15.00]第二句'].join(
      '\n',
    );
    expect(dropCredits(lrc, '别的歌名')).toBe('[00:12.34]第一句\n[00:15.00]第二句');
  });

  it('reads word-timed lines without their stamps, and YRC’s JSON credits', () => {
    const yrc = [
      '{"t":0,"c":[{"tx":"作词: "},{"tx":"某人"}]}',
      '{"t":1000,"c":[{"tx":"作曲: "},{"tx":"某人"}]}',
      '[3000,800](3000,400,0)清(3400,400,0)晨',
    ].join('\n');
    expect(dropCredits(yrc)).toBe('[3000,800](3000,400,0)清(3400,400,0)晨');
    const kar = '[00:01.00]<00:01.00>作曲<00:01.50>：某人\n[00:05.00]<00:05.00>清晨<00:05.60>的光';
    expect(dropCredits(kar)).toBe('[00:05.00]<00:05.00>清晨<00:05.60>的光');
  });

  it('leaves lyrics with no credits, a sung line with a colon, and all-credit lyrics as they are', () => {
    const plain = '[00:01.00]我说：别走\n[00:03.00]清晨的光';
    expect(dropCredits(plain)).toBe(plain);
    const only = '[00:01.00]作词：某人\n[00:02.00]作曲：某人';
    expect(dropCredits(only)).toBe(only);
    expect(isCredit('Composer: Someone')).toBe(true);
    expect(isCredit('Lyrics by: Someone')).toBe(true);
    expect(isCredit('作詞：誰か')).toBe(true);
    // (4.0.0: "beat: …" stayed at the top of a song's lyrics, the listener)
    expect(isCredit('beat: someone')).toBe(true);
    expect(isCredit('Beat by: someone')).toBe(true);
    expect(isCredit('翻译：某人')).toBe(true);
    expect(isCredit('Prod. by: someone')).toBe(true);
    expect(isCredit('他说：我们走吧')).toBe(false);
    expect(isCredit('晨光 - 测试乐团', '别的歌')).toBe(false);
  });

  // (4.0.0: a source's title and singer run together stopped the cut at its first line, and the translation kept the
  // credits' lines — "TITLE -", "//", a notice of the translation's rights — the listener)
  it('takes off a title and singer run together, a translation-rights notice, and the translation of the credits', () => {
    const lrc = [
      '[00:00.00]はるのあさテスト楽団',
      '[00:01.00]词：某作者',
      '[00:02.00]曲：某作者',
      '[00:03.00]编曲：某作者',
      '[00:12.00]春の朝に',
      '[00:16.00]歩いていく',
    ].join('\n');
    const kept = dropCredits(lrc, 'はるのあさ', 'テスト楽団');
    expect(kept).toBe('[00:12.00]春の朝に\n[00:16.00]歩いていく');
    const translation = [
      '[00:00.00]SPRING MORNING -',
      '[00:00.50]某公司享有本翻译作品的著作权',
      '[00:01.00]//',
      '[00:02.00]//',
      '[00:12.00]在春天的早晨',
      '[00:16.00]一路走去',
    ].join('\n');
    expect(dropCompanionCredits(dropCredits(translation, 'はるのあさ', 'テスト楽団'), lrc, kept)).toBe(
      '[00:12.00]在春天的早晨\n[00:16.00]一路走去',
    );
    // (lyrics that lost nothing keep their companions whole)
    expect(dropCompanionCredits(translation, kept, kept)).toBe(translation);
    expect(isCredit('某公司享有本翻译作品的著作权')).toBe(true);
    expect(isCredit('//')).toBe(false);
    // (the title written otherwise than the library has it: the first line naming the singer, credits after it)
    expect(dropCredits(lrc, 'SPRING MORNING', 'テスト楽団')).toBe(kept);
    // (a first line naming the singer with no credits after it is sung: kept)
    expect(dropCredits('[00:01.00]テスト楽団の歌\n[00:05.00]春の朝に', 'x', 'テスト楽団')).toBe(
      '[00:01.00]テスト楽団の歌\n[00:05.00]春の朝に',
    );
  });
});
