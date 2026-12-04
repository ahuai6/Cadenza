// What a library song misses, looked up by itself (electron/tag-service.cjs, electron/auto-tags.cjs): which answer is
// sure enough, which release is the song's, and when a song is asked about. Every record here is made up.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { pickMusicBrainz, pickNetease, genreName } = require('../../electron/tag-service.cjs');
const { autoTags, due, keyOf } = require('../../electron/auto-tags.cjs');

const q = { title: '晨光', artist: '某歌手', album: '', duration: 200 };
const release = (o: Record<string, unknown>) => ({
  id: 'r1',
  title: '第一张',
  status: 'Official',
  date: '2019-05-01',
  'artist-credit': [{ name: '某歌手' }],
  'release-group': { id: 'g1', 'primary-type': 'Album', 'secondary-types': [] },
  media: [{ position: 1, track: [{ number: '3' }] }],
  ...o,
});
const recording = (o: Record<string, unknown>) => ({
  title: '晨光',
  length: 201000,
  'artist-credit': [{ name: 'Some Singer', artist: { name: 'Some Singer', aliases: [{ name: '某歌手' }] } }],
  releases: [release({})],
  ...o,
});

describe('MusicBrainz', () => {
  it('takes the sure recording’s first studio album, by an alias of its artist', () => {
    const found = pickMusicBrainz(q, [
      recording({
        releases: [
          release({
            id: 'best',
            title: '精选',
            'release-group': { id: 'g2', 'primary-type': 'Album', 'secondary-types': ['Compilation'] },
          }),
          release({
            id: 'single',
            title: '晨光',
            date: '2018-01-01',
            'release-group': { id: 'g3', 'primary-type': 'Single' },
          }),
          release({ id: 'r1' }),
          release({ id: 'reissue', date: '2023-01-01' }),
        ],
      }),
    ]);
    expect(found).toMatchObject({ album: '第一张', year: 2019, track: 3, disc: 1, release: 'r1', releaseGroup: 'g1' });
  });
  it('takes the song’s own album when it has one, and nothing when no release is it', () => {
    const live = release({
      id: 'live',
      title: '现场',
      'release-group': { id: 'g4', 'primary-type': 'Album', 'secondary-types': ['Live'] },
    });
    expect(pickMusicBrainz({ ...q, album: '现场' }, [recording({ releases: [release({}), live] })]).release).toBe(
      'live',
    );
    expect(pickMusicBrainz({ ...q, album: '别的专辑' }, [recording({})])).toBe(null);
  });
  it('takes no recording of another artist, another length or another version', () => {
    expect(pickMusicBrainz(q, [recording({ 'artist-credit': [{ name: '别人' }] })])).toBe(null);
    expect(pickMusicBrainz(q, [recording({ length: 210000 })])).toBe(null);
    expect(pickMusicBrainz(q, [recording({ title: '晨光 (Live)' })])).toBe(null);
  });
});

describe('NetEase', () => {
  const song = {
    name: '晨光',
    ar: [{ name: '某歌手' }],
    al: { name: '第一张', picUrl: 'http://p1.music.126.net/abc/1.jpg' },
    dt: 199000,
    no: 3,
    cd: '01',
    publishTime: Date.UTC(2019, 4, 1),
  };
  it('reads the album, year, numbers and cover of a sure song', () => {
    expect(pickNetease(q, [song])).toMatchObject({
      album: '第一张',
      year: 2019,
      track: 3,
      disc: 1,
      cover: 'https://p1.music.126.net/abc/1.jpg?param=500y500',
    });
  });
  it('takes none of another album than the song’s, nor a cover from elsewhere', () => {
    expect(pickNetease({ ...q, album: '别的' }, [song])).toBe(null);
    expect(pickNetease(q, [{ ...song, al: { ...song.al, picUrl: 'https://evil.example/x.jpg' } }]).cover).toBe('');
  });
});

it('writes genres as tags do', () => {
  expect(genreName('classic rock')).toBe('Classic Rock');
  expect(genreName('j-pop')).toBe('J-Pop');
});

describe('which songs are asked about', () => {
  it('asks again only when nothing was found long ago, or the song’s tags changed; never once cleared', () => {
    const key = keyOf(q);
    expect(due(null, key)).toBe(true);
    expect(due({ key, found: true }, key)).toBe(false);
    expect(due({ key, found: false, at: Date.now() }, key)).toBe(false);
    expect(due({ key, found: false, at: Date.now() - 31 * 24 * 3600e3 }, key)).toBe(true);
    expect(due({ key, found: false, cleared: true, at: 0 }, key)).toBe(false);
    expect(due({ key: 'other', found: true }, key)).toBe(true);
  });
  it('asks one song at a time, a played one first, and keeps only the fields it misses', async () => {
    const asked: string[] = [];
    const kept: Record<string, { values: Record<string, unknown>; picture: unknown }> = {};
    const records: Record<string, unknown> = {};
    const want = { cover: true, album: true, albumArtist: false, year: true, genre: false, track: true, disc: false };
    const driver = autoTags({
      gap: 0,
      enabled: () => true,
      lookup: async (query: { title: string }) => {
        asked.push(query.title);
        return query.title === 'b'
          ? null
          : {
              source: 'MusicBrainz',
              album: 'A',
              albumArtist: 'X',
              year: 2000,
              genre: ['Rock'],
              track: 1,
              disc: 1,
              picture: 'img',
            };
      },
      song: (id: string) => ({ title: id, artist: 'x', album: '', duration: 100, want }),
      record: (id: string) => records[id] || null,
      keep: async (id: string, record: { values: Record<string, unknown> }, picture: unknown) => {
        records[id] = record;
        kept[id] = { values: record.values, picture };
      },
    });
    driver.queue(['a', 'b', 'c']);
    driver.first('c');
    await driver.idle();
    expect(asked).toEqual(['c', 'a', 'b']);
    expect(kept.a).toEqual({ values: { album: 'A', year: 2000, track: 1 }, picture: 'img' });
    expect(records.b).toMatchObject({ found: false });
    driver.queue(['a', 'b', 'c']);
    await driver.idle();
    expect(asked).toHaveLength(3);
    driver.stop();
  });
});
