// Settings › About: the version and the licence, what is free and what the online services' own terms govern, the
// projects Cadenza stands on, the appreciation codes and the list of those who supported it.
//
// The appreciation codes are pictures put in src/app/assets/support/ (any .png or .jpg there, in the order of their
// names); with none there the part shows its words only. The supporters are src/app/sponsors.ts.
import { tx } from '../../i18n';
import { Disclosure } from '../ui/kit';
import { SPONSORS } from '../sponsors';
import s from './About.module.css';

const SOURCE = 'https://github.com/ahuai6/Cadenza';
/** the year the copyright line names */
const YEAR = 2026;

/** The appreciation codes, by file name (bundled with the page). */
const CODES = Object.entries(
  import.meta.glob<string>('../assets/support/*.{png,jpg,jpeg,webp}', {
    eager: true,
    query: '?url',
    import: 'default',
  }),
)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, url]) => url);

/** What Cadenza is built with, grouped by what it does here (names as their projects write them). */
const CREDITS: { group: string; items: { name: string; by?: string; url: string; licence: string }[] }[] = [
  {
    group: 'ab.t.visual',
    items: [
      { name: 'Folia', by: 'chthollyphile', url: 'https://github.com/chthollyphile/folia-major', licence: 'AGPL-3.0' },
      { name: 'PixiJS', url: 'https://pixijs.com', licence: 'MIT' },
      { name: 'three.js', url: 'https://threejs.org', licence: 'MIT' },
      { name: 'Paper Shaders', url: 'https://github.com/paper-design/shaders', licence: 'Apache-2.0' },
      { name: 'Pretext', by: 'Cheng Lou', url: 'https://github.com/chenglou/pretext', licence: 'MIT' },
    ],
  },
  {
    group: 'ab.t.rhythm',
    items: [
      { name: 'Beat This!', by: 'CPJKU', url: 'https://github.com/CPJKU/beat_this', licence: 'MIT' },
      { name: 'HTDemucs', by: 'Meta', url: 'https://github.com/facebookresearch/demucs', licence: 'MIT' },
      { name: 'ONNX Runtime', by: 'Microsoft', url: 'https://onnxruntime.ai', licence: 'MIT' },
    ],
  },
  {
    group: 'ab.t.sound',
    items: [
      { name: 'Symphonia', url: 'https://github.com/pdeljanov/Symphonia', licence: 'MPL-2.0' },
      { name: 'Rubato', url: 'https://github.com/HEnquist/rubato', licence: 'MIT' },
      { name: 'music-metadata', url: 'https://github.com/Borewit/music-metadata', licence: 'MIT' },
      { name: 'node-taglib-sharp', url: 'https://github.com/benrr101/node-taglib-sharp', licence: 'LGPL-2.1' },
      { name: 'Mediabunny', url: 'https://mediabunny.dev', licence: 'MPL-2.0' },
    ],
  },
  {
    group: 'ab.t.text',
    items: [
      { name: 'jieba', url: 'https://github.com/fxsjy/jieba', licence: 'MIT' },
      { name: 'BudouX', by: 'Google', url: 'https://github.com/google/budoux', licence: 'Apache-2.0' },
      { name: 'OpenCC', url: 'https://github.com/nk2028/opencc-js', licence: 'Apache-2.0' },
      { name: 'Fontsource', url: 'https://fontsource.org', licence: 'OFL-1.1' },
    ],
  },
  {
    group: 'ab.t.data',
    items: [
      { name: 'LRCLIB', url: 'https://lrclib.net', licence: '' },
      { name: 'MusicBrainz', url: 'https://musicbrainz.org', licence: '' },
      { name: 'Cover Art Archive', url: 'https://coverartarchive.org', licence: '' },
    ],
  },
  {
    group: 'ab.t.platform',
    items: [
      { name: 'Electron', url: 'https://www.electronjs.org', licence: 'MIT' },
      { name: 'React', url: 'https://react.dev', licence: 'MIT' },
      { name: 'nodejs-mobile', url: 'https://github.com/nodejs-mobile/nodejs-mobile', licence: 'MIT' },
      {
        name: 'AndroidX Media3',
        by: 'Google',
        url: 'https://developer.android.com/media/media3',
        licence: 'Apache-2.0',
      },
    ],
  },
];

/** The about part's content (Settings wraps it in its group). */
export function About({ version }: { version: string }) {
  return (
    <div className={s.about}>
      <div className={s.head}>
        <b className="display">Cadenza</b>
        <span>{tx('ab.version', { v: version })}</span>
      </div>
      <p className={s.text}>
        {tx('ab.copyright', { y: YEAR })}{' '}
        <a href={SOURCE} target="_blank" rel="noreferrer">
          {tx('ab.source')}
        </a>
      </p>
      <p className={s.text}>{tx('ab.free')}</p>
      <p className={s.text}>{tx('ab.online')}</p>

      <section className={s.part} aria-label={tx('ab.thanks')}>
        <h3>{tx('ab.thanks')}</h3>
        <p className={s.note}>{tx('ab.thanks.d')}</p>
        <div className={s.credits}>
          {CREDITS.map((c) => (
            <div key={c.group} className={s.creditGroup}>
              <h4>{tx(c.group)}</h4>
              <ul>
                {c.items.map((it) => (
                  <li key={it.name}>
                    <a href={it.url} target="_blank" rel="noreferrer">
                      {it.name}
                    </a>
                    {it.by && <span className={s.by}>{it.by}</span>}
                    {it.licence && <small>{it.licence}</small>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className={s.part} aria-label={tx('ab.support')}>
        <h3>{tx('ab.support')}</h3>
        <p className={s.note}>{tx('ab.support.d')}</p>
        {CODES.length > 0 && (
          <div className={s.codes}>
            {CODES.map((url) => (
              <img key={url} src={url} alt={tx('ab.support.code')} draggable={false} />
            ))}
          </div>
        )}
      </section>

      <Disclosure
        className={s.sponsors}
        title={tx('ab.sponsors')}
        note={SPONSORS.length ? tx('ab.sponsors.n', { n: SPONSORS.length }) : undefined}
      >
        {SPONSORS.length ? (
          <ul className={s.sponsorList}>
            {SPONSORS.map((p, i) => (
              <li key={i}>
                <span>{p.name}</span>
                {p.note && <small>{p.note}</small>}
              </li>
            ))}
          </ul>
        ) : (
          <p className={s.note}>{tx('ab.sponsors.none')}</p>
        )}
      </Disclosure>
    </div>
  );
}
