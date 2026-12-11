// The settings of a lyric video, shared by a song's panel (in the effect view) and the workshop. Every pane works on a
// Session through `edit`, so the session replans what a change affects and the caller keeps the change (bound to the
// song, or in the workshop's project). The effect list is built from the effect registry: a new effect module with a
// parameter schema shows up here with its own controls, without touching this file.
import { useEffect, useRef, useState } from 'react';
import { tx } from '../../i18n';
import type { Engine, Session } from '../../engine';
import { exportVideo, estimate, blobSink } from '../../engine';
import {
  PRESETS,
  KNOBS,
  MACROS,
  MOTIONS,
  pairedMotion,
  KNOB_REBUILD,
  PAIRINGS,
  isPairing,
  motionOf,
  presetStyle,
  type Style,
} from '../../theme/style';
import {
  effects,
  effect,
  effectSupported,
  layoutOf,
  cameraPrograms,
  transitions,
  LYRIC_TYPES,
  ENGINE_PARAMS,
  type EffectParam as Param,
  type EngineParam,
} from '../../engine';
import { desktop, offerFile, pickSavePath, fileSink, D } from '../bridge';
import { remember, keep, toast, openMenu } from '../state';
import { menuFor } from '../commands';
import { Icon } from '../ui/icons';
import { Button, Section, Row, Select, Slider, Check, TextField, Note, kit, option, type Opt } from '../ui/kit';
import { ColorField } from '../ui/color';
import { FontPicker } from '../ui/fonts';
import { useThemes, saveTheme, deleteTheme } from '../themes';
import { useMotions, saveMotion, deleteMotion } from '../motions';
import { pauseAnalysis } from '../playback/analysis';
import { canEdit, useEditing, useEditingDraft } from '../editing';
import { EditControls, EditRequired } from '../ui/EditModeButton';
import type { PresetChoice } from '../preset-choice';
import s from './panes.module.css';

export type Edit = (fn: (s: Session) => unknown) => void;
export interface PaneProps {
  s: Session;
  edit: Edit;
  ctx: 'song' | 'workshop';
  choose?: (choice: PresetChoice) => void;
  draftKey?: string;
}
export const BG_STYLES = [
  'cover',
  'vinyl',
  'liquid',
  'gothic',
  'stage',
  'minimal',
  'solid',
  'bokeh',
  'geo',
  'f-common',
  'f-latent',
  'f-sora',
  'f-monet',
  'f-nomand',
  'video',
];
const COVER_EDGE = ['album', 'float', 'blend'],
  ASPECTS: [string, string][] = [
    ['16:9', 'aspect.169'],
    ['9:16', 'aspect.916'],
    ['1:1', 'aspect.11'],
    ['4:5', 'aspect.45'],
    ['fill', 'aspect.fill'],
  ];
const TIN = ['mix', 'blur', 'drift', 'rise', 'track', 'pop'];
const f2 = (v: number) => (+v).toFixed(2),
  fmtK = (v: number) => `${(+v).toFixed(2)}×`;
const opts = (list: string[], prefix: string): Opt[] => list.map((v) => option(v, prefix + v));

/** A theme of one's own, as the looks are shown: the mark of the look it was made from, in its own accent on its own
 *  ground (never a strip of colour blocks) */
const ThemeMark = ({ st }: { st: Partial<Style> }) => (
  <span
    className={s.lookIcon}
    data-own=""
    aria-hidden="true"
    style={{ '--own-bg': st.bg, '--own-bg2': st.bg2, '--own-ink': st.accent } as React.CSSProperties}
  >
    <Icon n={LOOK_ICON[st.from || st.bgStyle || ''] || 'palette'} size={30} />
  </span>
);
const LOOK_ICON: Record<string, string> = {
  cover: 'image',
  vinyl: 'disc',
  liquid: 'liquid',
  gothic: 'arch',
  video: 'film',
};
/** Making one's own theme from the one shown: it is named first and saved under that name as it is made (4.0.0: an
 *  unnamed copy was made at once, and saved as "untitled" or not at all). */
function CreateOwnTheme({ edit }: Pick<PaneProps, 'edit'>) {
  const [naming, setNaming] = useState(false),
    [name, setName] = useState('');
  if (!naming)
    return (
      <Row>
        <Button size="sm" data-test="theme-from" onClick={() => setNaming(true)}>
          {tx('th.from')}
        </Button>
      </Row>
    );
  const create = () => {
    const n = name.trim();
    if (!n || !canEdit()) return;
    let made = false;
    edit((x) => {
      x.makeCustom();
      const id = saveTheme(x.style, n, true);
      if (!id) return;
      x.style.id = id;
      x.style.name = n;
      x.style.edited = false;
      made = true;
    });
    if (made) toast(tx('th.saved', { name: n }));
  };
  return (
    <>
      <TextField label={tx('th.name')} value={name} onCommit={setName} onInputChange={setName} />
      <Row>
        <Button kind="primary" size="sm" data-test="theme-create" disabled={!name.trim()} onClick={create}>
          {tx('th.create')}
        </Button>
        <Button kind="ghost" size="sm" onClick={() => setNaming(false)}>
          {tx('s.cancel')}
        </Button>
      </Row>
    </>
  );
}
/** The presets, the saved custom themes, and the theme being edited (save, save as, delete). */
export function ThemePane({
  s: ss,
  edit,
  ctx,
  choose,
  draftKey = ss.spec.key,
  looks = ctx !== 'song',
}: PaneProps & { looks?: boolean }) {
  const st = ss.style,
    custom = st.preset === 'custom',
    saved = useThemes();
  const [name, setName, clearName] = useEditingDraft(
    'theme-name:' + draftKey + ':' + (st.id || ''),
    () => st.name || '',
  );
  const editing = useEditing();
  const isSaved = custom && !!st.id && saved.some((t) => t.id === st.id);
  // (a song's themes are chosen whole on the theme page — the looks are not offered apart there; the workshop's are)
  const presets = !looks ? [] : ctx === 'song' ? ['cover', 'vinyl', 'liquid', 'gothic'] : Object.keys(PRESETS);
  // (back to what a new song gets: a theme as it comes, locked)
  const resetCover = () => edit((x) => x.resetStyle());
  // (one's own theme has a name: none to save under, nothing is saved)
  const save = (asNew: boolean) => {
    const n = name.trim();
    if (!n) return;
    const id = saveTheme(st, n, asNew);
    if (!id) return;
    clearName(n);
    edit((x) => {
      x.style.id = id;
      x.style.name = n;
      x.style.edited = false;
    });
    toast(tx('th.saved', { name: n }));
  };
  return (
    <Section
      title={tx(looks ? 'th.h' : 'th.mine')}
      note={!custom && ctx === 'workshop' ? tx('th.locked') : tx(looks ? 'th.help' : 'th.mineHelp')}
    >
      <div className={s.presets}>
        {presets.map((k) => (
          <button
            key={k}
            type="button"
            className={s.preset}
            aria-pressed={custom ? st.from === k && !st.id && !st.edited : st.preset === k}
            onClick={() => choose?.({ kind: 'look', id: k })}
          >
            {/* (a look is known by its mark, not by colours: every look takes its colours from the cover) */}
            <span className={s.lookIcon} aria-hidden="true">
              <Icon n={LOOK_ICON[k] || 'palette'} size={30} />
            </span>
            <span>{tx('preset.' + k)}</span>
          </button>
        ))}
        {saved.map((t) => (
          <button
            key={t.id}
            type="button"
            className={s.preset}
            aria-pressed={custom && st.id === t.id}
            onClick={() => choose?.({ kind: 'theme', id: t.id })}
            // (its menu without choosing it first: rename, delete — commands/themes.ts)
            onContextMenu={(e) => {
              const items = menuFor({ kind: 'theme', id: t.id, name: t.name });
              if (items.length) openMenu(e, items);
            }}
          >
            <ThemeMark st={t.style as Style} />
            <span>{t.name}</span>
          </button>
        ))}
        {editing && custom && !isSaved && st.edited && (
          <button type="button" className={s.preset} aria-pressed="true">
            <ThemeMark st={st} />
            <span>{tx('th.unsaved')}</span>
          </button>
        )}
      </div>
      <EditControls>
        {!custom && <CreateOwnTheme edit={edit} />}
        {custom && (
          <>
            <TextField label={tx('th.name')} value={name} onCommit={setName} onInputChange={setName} />
            <Row>
              <Button kind="primary" size="sm" disabled={!name.trim()} onClick={() => save(false)}>
                {tx('th.save')}
              </Button>
              {isSaved && (
                <Button size="sm" disabled={!name.trim()} onClick={() => save(true)}>
                  {tx('th.saveAs')}
                </Button>
              )}
              {isSaved && (
                <Button
                  kind="ghost"
                  size="sm"
                  onClick={() => {
                    if (!canEdit()) return;
                    const n = st.name || '';
                    deleteTheme(st.id!);
                    clearName('');
                    edit((x) => {
                      x.style.id = null;
                      x.style.name = '';
                    });
                    toast(tx('th.deleted', { name: n }));
                  }}
                >
                  {tx('th.del')}
                </Button>
              )}
            </Row>
          </>
        )}
        {ctx === 'song' && (
          <Row>
            <Button
              kind="ghost"
              size="sm"
              onClick={() => {
                resetCover();
                toast(tx('s.resetCover'));
              }}
            >
              {tx('s.resetCover')}
            </Button>
          </Row>
        )}
      </EditControls>
    </Section>
  );
}
/** The backdrop, the frame and the colours. */
export function LookPane({ s: ss, edit, ctx, media }: PaneProps & { media?: React.ReactNode }) {
  const st = ss.style,
    custom = st.preset === 'custom',
    set = (k: string, v: unknown) => edit((x) => x.setStyle(k, v));
  return (
    <>
      {(custom || media || st.bgStyle === 'cover' || ctx === 'workshop') && (
        <Section
          title={tx('s.sec.bg')}
          note={ctx === 'song' && st.bgStyle === 'cover' ? tx('s.coverFromMeta') : undefined}
        >
          {custom && (
            <Select
              label={tx('bg')}
              value={st.bgStyle}
              options={opts(
                BG_STYLES.filter((v) => ctx === 'workshop' || v !== 'video'),
                'bg.',
              )}
              onChange={(v) => set('bgStyle', v)}
            />
          )}
          {media}
          {st.bgStyle === 'solid' && (
            <Slider
              label={tx('vd.dark')}
              min={0}
              max={0.9}
              step={0.05}
              value={st.solidDark ?? 0}
              format={f2}
              onChange={(v) => set('solidDark', v)}
            />
          )}
          {st.bgStyle === 'cover' && (
            <>
              <Select
                label={tx('cv.edge')}
                value={st.coverEdge || 'album'}
                options={opts(COVER_EDGE, 'cv.')}
                onChange={(v) => set('coverEdge', v)}
              />
              <Slider
                label={tx('cv.blur')}
                min={0}
                max={1}
                step={0.05}
                value={st.coverBlur ?? 0}
                format={f2}
                onChange={(v) => set('coverBlur', v)}
              />
              <Slider
                label={tx('cv.size')}
                min={0.3}
                max={0.9}
                step={0.05}
                value={st.coverSize ?? 0.6}
                format={f2}
                onChange={(v) => set('coverSize', v)}
              />
            </>
          )}
          {custom && <BackdropParams s={ss} edit={edit} />}
          {ctx === 'workshop' && (
            <Row>
              <Select
                label={tx('aspect')}
                value={st.aspect}
                options={ASPECTS.map(([v, k]) => [v, tx(k)])}
                onChange={(v) => set('aspect', v)}
              />
              <Select
                label={tx('aa')}
                value={st.aa || 'off'}
                options={opts(['off', 'ssaa', 'ssaa3'], 'aa.')}
                onChange={(v) => set('aa', v)}
              />
            </Row>
          )}
          {ctx === 'workshop' && <Note>{tx('aa.help')}</Note>}
        </Section>
      )}
      {custom && (
        <Section title={tx('col.h')}>
          <Row>
            <Button size="sm" onClick={() => edit((x) => x.coverPalette())} disabled={!ss.cover}>
              {tx('cv.pal')}
            </Button>
          </Row>
          <div className={s.colors}>
            {(['bg', 'bg2', 'text', 'accent', 'flash'] as const).map((k) => (
              <ColorField
                key={k}
                label={tx('col.' + k)}
                value={st[k]}
                cover={ss.spec.coverUrl || null}
                onChange={(v) => set(k, v)}
              />
            ))}
          </div>
        </Section>
      )}
    </>
  );
}
export function TextPane({ s: ss, edit }: PaneProps) {
  const st = ss.style,
    custom = st.preset === 'custom',
    KN = Object.fromEntries(KNOBS.map(([k, , mn, mx, sp]) => [k, { mn, mx, sp }]));
  return (
    <Section title={tx('font')} note={custom ? tx('font.help') : undefined}>
      {custom && (
        <div className={kit.field}>
          <label>{tx('font')}</label>
          <FontPicker
            label={tx('font')}
            value={st.font}
            text={ss.doc.lines.map((L) => L.text).join('')}
            onChange={(v) => edit((x) => x.setStyle('font', v))}
          />
        </div>
      )}
      <Slider
        label={tx('k.size')}
        min={KN.size.mn}
        max={KN.size.mx}
        step={KN.size.sp}
        value={st.k.size}
        format={fmtK}
        home={1}
        onCommit={(v) => edit((x) => x.setKnob('size', v))}
      />
      {custom && (
        <Row>
          <Button
            kind="ghost"
            size="sm"
            onClick={() =>
              edit((x) => {
                x.setStyle('font', presetStyle(x.style.from).font);
                x.setKnob('size', 1);
              })
            }
          >
            {tx('reset.font')}
          </Button>
        </Row>
      )}
    </Section>
  );
}
/** Each motion style drawn as the path its camera takes, small, on its card. */
const GLYPHS: Record<string, string> = {
  story: 'M2 14C10 14 14 4 22 4s12 10 20 10',
  waltz: 'M2 9c4-7 8-7 10 0s6 7 10 0 6-7 10 0 6 7 10 0',
  groove: 'M2 14h8l3-11 4 14 3-10h22',
  close: 'M15 2h14v14H15zM3 6h5v6H3zM36 6h5v6h-5z',
  float: 'M15 9a7 7 0 1 0 14 0a7 7 0 1 0-14 0M6 13h.01M38 4h.01',
  stage: 'M8 7h28M12 12h20',
  // (a printed layout: columns of type beside a rule and a mark)
  sonnet: 'M6 3v12M11 3v8M17 9h20M17 13h12M38 3l3 3',
  // (colour blocks, one cut through, hatched)
  tempera: 'M4 3h16v12H4zM24 6h16v9H24zM8 7l4 4M12 7l4 4M30 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  // (a firework opening above its trail, a smaller one beside it)
  // (a beam falling from a lamp onto a line of type)
  // (a page of type, one line being printed with a cursor)
  // (a wheel with its hub at the left, two lines of type along its arc)
  pendolo: 'M4 22a10 10 0 1 0 20 0a10 10 0 1 0-20 0M14 22h.01M28 14h12M30 22h10M28 30h8',
  // (two chat bubbles, one from each side, each with its avatar dot)
  cappella: 'M6 34a3 3 0 1 0 0-.1M12 26h14a4 4 0 0 1 0 8H12zM38 18a3 3 0 1 0 0-.1M32 10H18a4 4 0 0 0 0 8h14z',
  // (words scattered at different sizes and tilts, the middle one largest)
  cadenze: 'M8 12l8-2M14 22h18M30 30l7 2M10 32l6-3M30 12h6',
  // (a tilted ring with a glyph mark at its front and a short axis through it)
  claddagh: 'M8 22c4-10 20-16 28-10s-4 14-16 14S4 30 8 22zM22 10v14',
  // (two plain rows and a slanted one between them, its letters stepping up and down)
  tilt: 'M10 4h24M12 9l2-3M17 11l2-3M22 9l2-3M27 11l2-3M12 15h20',
  // (three centred lines, the middle one full)
  still: 'M12 5h20M6 9h32M13 13h18',
  // (rows of a line stepping down left and right, a guide line under the lit one)
  partita: 'M8 4h14M20 9h16M10 14h12M8 16h16M7 12v4',
  // (scattered words of a line, one larger and lit with a halo)
  classic: 'M4 12h6M13 6h12M28 13h8M19 6m-8 0a8 6 0 1 0 16 0a8 6 0 1 0-16 0',
  // (a winding path into the distance, a line of text standing on it)
  diorama: 'M4 16c8-2 10-6 16-6s8-4 16-6M10 9h8M22 6h6M30 3h4',
  // (a little shop front under an awning, a lit sign, rain falling)
  machi: 'M8 16V8h16v8M6 8l3-4h14l3 4M13 16v-4h4v4M30 3v13M28 5h6v4h-6M36 4l-2 4M39 7l-2 4',
  // (an ink blob beside a halftone of dots and a stroke)
  metaphor: 'M12 9a6 6 0 1 1-.1 0M24 6h1M28 6h1M32 6h1M24 10h1M28 10h1M32 10h1M24 14h1M28 14h1M6 3l34 12',
  // (a window pane, a word wiped through the fog, drops running down)
  nebbia: 'M6 2h32v14H6zM11 8c2-3 4 3 6 0s4 3 6 0M33 5v3M29 10v2M35 11v3',
  fume: 'M6 3h32v13H6zM10 7h14M10 10h20M10 13h9M30 7h4M21 13v-2',
  lumiere: 'M20 2h4M22 2L12 15M22 2l10 13M14 15h16M18 11h.01M26 9h.01',
  hanabi:
    'M22 17V9M22 5V2M22 5l-3-2.5M22 5l3-2.5M22 5l-3.5 1.5M22 5l3.5 1.5M33 8v-2M33 8l-2 1M33 8l2 1M33 8v2M12 10h.01M8 6h.01',
};
function MotionGlyph({ id }: { id: string }) {
  return (
    <svg
      width="58"
      height="24"
      viewBox="0 0 44 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={GLYPHS[id] || GLYPHS.story} />
    </svg>
  );
}
const GROUPS = [...new Set(KNOBS.map((k) => k[1]))];
/** A knob's slider: its look follows the drag, what the plan reads of it is taken once it is let go. */
const knob = (edit: Edit, k: string) => ({
  onChange: (v: number) => edit((x) => x.setKnob(k, v, true)),
  onCommit: KNOB_REBUILD[k] ? (v: number) => edit((x) => x.setKnob(k, v)) : undefined,
});
/** The motion style (風格) with the one that fits this song marked, five knobs to tune it, and everything in detail
 *  under 進階 (the camera, lyric type, entrance, exit and the detailed knobs the five multiply). */
/** part: 'tiles' — only the motion styles to pick from (the simple page); 'rest' — everything else (its Advanced) */
export function MotionPane({
  s: ss,
  edit,
  choose,
  part,
  draftKey = ss.spec.key,
}: PaneProps & { part?: 'tiles' | 'pick' | 'rest' }) {
  const st = ss.style,
    custom = st.preset === 'custom',
    set = (k: string, v: unknown) => edit((x) => x.setStyle(k, v));
  const cur = motionOf(st),
    name = (id: string) => tx('mo.' + id),
    // (the director's styles only: Folia's come with their themes — 4.0.0 — and a world of its own keeps its own)
    builtIn = Object.keys(MOTIONS).filter((id) => !MOTIONS[id].engine),
    mine = useMotions().filter((m) => !m.motion.engine),
    paired = pairedMotion(st);
  const own = st.motionId ? mine.find((m) => m.id === st.motionId) : undefined;
  const [mName, setMName, clearName] = useEditingDraft(
    'motion-name:' + draftKey + ':' + (st.motionId || ''),
    () => st.motionName || '',
  );
  // (one's own style has a name: none to save under, nothing is saved)
  const saveMine = (asNew: boolean) => {
    const n = mName.trim();
    if (!n) return;
    const id = saveMotion(st, n, asNew);
    if (!id) return;
    clearName(n);
    edit((x) => {
      x.style.motionId = id;
      x.style.motionName = n;
    });
    toast(tx('mo.saved', { name: n }));
  };
  const delMine = () => {
    if (!canEdit() || !own) return;
    deleteMotion(own.id);
    clearName('');
    edit((x) => {
      x.style.motionId = null;
      x.style.motionName = '';
    });
    toast(tx('mo.deleted', { name: own.name }));
  };
  const resetGroup = (g: string) =>
    edit((x) => {
      for (const [k, gg] of KNOBS) if (gg === g && k !== 'size') x.setKnob(k, 1);
    });
  const resetTune = () =>
    edit((x) => {
      for (const [k] of MACROS) x.setKnob(k, 1);
    });
  // (all back to the motion style as it comes: its own settings, every knob at 1)
  const resetAll = () =>
    edit((x) => {
      x.applyMotion(motionOf(x.style));
      for (const [k] of [...KNOBS, ...MACROS]) if (k !== 'size') x.setKnob(k, 1);
      x.setStyle('trans', 'auto');
      x.setStyle('transFx', 'frost');
      x.setStyle('future', 'dim');
    });
  return (
    <>
      {/* (a style is chosen for one's own theme only: a theme as it comes is locked — 4.0.0, choosing one made the theme
          one's own unasked) */}
      <fieldset disabled={!custom} className={s.set}>
        {paired && part !== 'rest' && <Section title={tx('mo.style')} note={tx('mo.paired')} />}
        {!paired && part === 'pick' && (
          <Section title={tx('mo.style')} note={tx('mo.pickHelp')}>
            <Select
              bare
              label={tx('mo.style')}
              value={own ? 'mine:' + own.id : cur}
              options={[
                ...builtIn.map((id) => [id, name(id)] as [string, string]),
                ...mine.map((m) => ['mine:' + m.id, m.name] as [string, string]),
              ]}
              onChange={(v) =>
                choose?.(v.startsWith('mine:') ? { kind: 'saved-motion', id: v.slice(5) } : { kind: 'motion', id: v })
              }
            />
            <Note>{own ? tx('mo.mineFit', { name: name(own.motion.base) }) : tx('mo.' + cur + '.fit')}</Note>
          </Section>
        )}
        {!paired && part === 'tiles' && (
          <Section title={tx('mo.builtin')} note={tx('mo.help')}>
            <div className={s.motions} role="radiogroup" aria-label={tx('mo.style')}>
              {builtIn.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  className={s.motion}
                  aria-checked={!own && cur === id}
                  onClick={() => choose?.({ kind: 'motion', id })}
                >
                  <MotionGlyph id={id} />
                  <span>{name(id)}</span>
                </button>
              ))}
            </div>
            <Note>{own ? tx('mo.mineFit', { name: name(own.motion.base) }) : tx('mo.' + cur + '.fit')}</Note>
          </Section>
        )}
        {!paired && custom && part !== 'rest' && (
          <Section title={tx('mo.mine')} note={tx('mo.mineHelp')}>
            {part === 'tiles' && !!mine.length && (
              <div className={s.motions} role="radiogroup" aria-label={tx('mo.mine')}>
                {mine.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    className={s.motion + ' ' + s.mine}
                    aria-checked={own?.id === m.id}
                    onClick={() => choose?.({ kind: 'saved-motion', id: m.id })}
                  >
                    <span>{m.name}</span>
                    <small>{tx('mo.basedOn', { name: name(m.motion.base) })}</small>
                  </button>
                ))}
              </div>
            )}
            <EditControls>
              <TextField label={tx('mo.name')} value={mName} onCommit={setMName} onInputChange={setMName} />
              <Row>
                <Button kind="primary" size="sm" disabled={!mName.trim()} onClick={() => saveMine(!own)}>
                  {tx(own ? 'mo.save' : 'mo.saveNew')}
                </Button>
                {own && (
                  <Button size="sm" disabled={!mName.trim()} onClick={() => saveMine(true)}>
                    {tx('mo.saveAs')}
                  </Button>
                )}
                {own && (
                  <Button kind="ghost" size="sm" onClick={delMine}>
                    {tx('mo.del')}
                  </Button>
                )}
              </Row>
            </EditControls>
          </Section>
        )}
        {part !== 'tiles' && part !== 'pick' && (
          <>
            {st.engine && ENGINE_PARAMS[st.engine as keyof typeof ENGINE_PARAMS] ? (
              <EngineSection s={ss} edit={edit} group="style" />
            ) : (
              <>
                <Section
                  title={tx('mo.tune')}
                  note={tx('help.knobs')}
                  action={
                    <Button kind="ghost" size="sm" onClick={resetTune}>
                      {tx('reset.group')}
                    </Button>
                  }
                >
                  {MACROS.map(([k, mn, mx, sp]) => (
                    <Slider
                      key={k}
                      label={tx('km.' + k)}
                      min={mn}
                      max={mx}
                      step={sp}
                      value={st.k[k] ?? 1}
                      format={fmtK}
                      home={1}
                      {...knob(edit, k)}
                    />
                  ))}
                </Section>
                <Section title={tx('adv.motion')} note={tx('adv.help')}>
                  {
                    <>
                      {/* (two choices to a row, each pair of one kind: the camera, the passages, the words) */}
                      <Row>
                        <Select
                          label={tx('cut')}
                          value={st.cut}
                          options={cameraPrograms().map((c) => option(c.id, c.label))}
                          onChange={(v) => set('cut', v)}
                        />
                        <Select
                          label={tx('flash')}
                          value={st.flashMode}
                          options={opts(['color', 'invert'], 'flash.')}
                          onChange={(v) => set('flashMode', v)}
                        />
                      </Row>
                      <Row>
                        <Select
                          label={tx('trans')}
                          value={st.trans || 'auto'}
                          options={opts(['auto', 'off'], 'trans.')}
                          onChange={(v) => set('trans', v)}
                        />
                        <Select
                          label={tx('trf')}
                          value={st.transFx || 'frost'}
                          options={transitions().map((t) => option(t.id, t.label))}
                          onChange={(v) => set('transFx', v)}
                        />
                      </Row>
                      <Row>
                        <Select
                          label={tx('ltype')}
                          value={st.ltype || 'flow'}
                          options={opts(Object.keys(LYRIC_TYPES), 'lt.')}
                          onChange={(v) => set('ltype', v)}
                        />
                        <Select
                          label={tx('future')}
                          value={st.future}
                          options={opts(['dim', 'hide'], 'future.')}
                          onChange={(v) => set('future', v)}
                        />
                      </Row>
                      <Row>
                        <Select
                          label={tx('tin')}
                          value={st.tin || 'mix'}
                          options={opts(TIN, 'tin.')}
                          onChange={(v) => set('tin', v)}
                        />
                        <Select
                          label={tx('tout')}
                          value={st.tout === 'drift' || st.tout === 'spread' ? st.tout : 'none'}
                          options={opts(['none', 'drift', 'spread'], 'tout.')}
                          onChange={(v) => set('tout', v)}
                        />
                      </Row>
                      {GROUPS.map((g) => (
                        <Section
                          key={g}
                          title={tx(g)}
                          action={
                            <Button kind="ghost" size="sm" onClick={() => resetGroup(g)}>
                              {tx('reset.group')}
                            </Button>
                          }
                          note={g === 'grp.triggers' ? tx('help.triggers') : undefined}
                        >
                          {KNOBS.filter(([k, gg]) => gg === g && k !== 'size').map(([k, , mn, mx, sp]) => (
                            <Slider
                              key={k}
                              label={tx('k.' + k)}
                              min={mn}
                              max={mx}
                              step={sp}
                              value={st.k[k]}
                              format={fmtK}
                              home={1}
                              {...knob(edit, k)}
                            />
                          ))}
                        </Section>
                      ))}
                      <Row>
                        <Button size="sm" onClick={resetAll}>
                          {tx('reset.all')}
                        </Button>
                      </Row>
                    </>
                  }
                </Section>
              </>
            )}
          </>
        )}
      </fieldset>
    </>
  );
}
// effects drawn as companions of a backdrop or of another effect (they follow it, not a switch of their own)
/** The look and the style (外觀與風格) in four tabs: 外觀 — the looks and one's own themes, the backdrop (`media`: what
 *  else goes with it, the MV), the colours and the type; 風格 — the motion styles, built in and one's own; 進階 — what a
 *  style is made of: its own settings (a Folia style's), the tuning, the camera, the transitions and every knob; 特效 —
 *  the effects. Any look goes with any style, and any effect with both. */
/** The themes (主題): a look and a style chosen together, as each was made to go (theme/style.ts PAIRINGS) — the
 *  director's and Folia's. The look and style tabs adjust what is chosen here. */
export function PairingPane({ s: ss, choose }: PaneProps) {
  const st = ss.style;
  return (
    <Section title={tx('pair.h')} note={tx('pair.help')}>
      <div className={s.motions} role="radiogroup" aria-label={tx('pair.h')}>
        {PAIRINGS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            className={s.motion + ' ' + s.pairing}
            aria-checked={isPairing(st, p)}
            data-test={'pairing-' + p.id}
            onClick={() => choose?.({ kind: 'pairing', id: p.id })}
          >
            <MotionGlyph id={p.motion} />
            <span>{tx('mo.' + p.motion)}</span>
            <small>{p.bg ? tx('pair.folia') : tx('preset.' + p.look)}</small>
          </button>
        ))}
      </div>
    </Section>
  );
}
/** The pages a song's (and the workshop's) picture is set on, each a page of its own in the panel's side rail: 主题 —
 *  the themes, built in (the director's and Folia's pairings) and one's own; 画面 — the backdrop, the colours, the type
 *  (and `media`, the MV); 动态 — the motion style, its tuning, the camera, the transitions and every knob; 特效 — the
 *  effects. A theme sets them all; the other three adjust it. */
export const STYLE_PARTS = ['theme', 'look', 'motion', 'fx'] as const;
export type StylePartId = (typeof STYLE_PARTS)[number];
export function StylePart({ part, media, ...p }: PaneProps & { part: StylePartId; media?: React.ReactNode }) {
  // (the theme as it comes is not changed in place: adjusting it starts one's own copy of it. Said once, at the head of
  // what it locks, with the way out beside it — 4.0.0 phase 7: a bare button sat against the next heading on one page,
  // halfway down another, and over its own note on a third)
  const adjust = part !== 'theme' && !p.s.custom && (
    <EditControls>
      <div className={s.lock} data-test="preset-lock">
        <p>{tx('th.locked')}</p>
        <CreateOwnTheme edit={p.edit} />
      </div>
    </EditControls>
  );
  return (
    <>
      {part !== 'theme' && <EditRequired />}
      {part === 'theme' && (
        <>
          {p.ctx === 'song' && <PairingPane {...p} />}
          <ThemePane {...p} />
        </>
      )}
      {part === 'look' && (
        <>
          {adjust}
          <EditControls>
            <LookPane {...p} media={media} />
            <TextPane {...p} />
          </EditControls>
        </>
      )}
      {part === 'motion' && (
        <>
          {/* (a theme as it comes: the notice at the head, as on the other pages — the style it has shown under it, and
              its make, greyed, would be a wall of knobs all at 1.00: the notice stands for it) */}
          {adjust}
          <MotionPane {...p} part="pick" />
          {p.s.custom && (
            <EditControls>
              <MotionPane {...p} part="rest" />
            </EditControls>
          )}
        </>
      )}
      {part === 'fx' && (
        <>
          {adjust}
          <EditControls>
            <EffectsPane {...p} />
          </EditControls>
        </>
      )}
    </>
  );
}
const COMPANIONS = new Set(['gothic-chains', 'geo-front', 'glass-shards', 'feathers-fg', 'mv']);
/** The effects in groups: the air of the picture, the screen's own texture, the lyrics' own, and the ones made for a
 *  backdrop (they work on any; their group says which they were made for). Anything new lands in the last. */
const FX_GROUPS: [string, string[]][] = [
  ['fxg.ambience', ['motes', 'feathers', 'stars', 'rings', 'eq', 'grid']],
  ['fxg.screen', ['grain', 'vignette', 'scan', 'chroma', 'glitch', 'invgeo', 'finish', 'sheet']],
  ['fxg.lyrics', ['frame', 'wordring', 'glyph', 'afterimage']],
  ['fxg.gothic', ['glass']],
  ['fxg.vinyl', ['doors', 'lines', 'wires', 'shards']],
];
export function EffectsPane({ s: ss, edit }: PaneProps) {
  const st = ss.style,
    custom = st.preset === 'custom',
    owner = layoutOf(st),
    list = effects('effect').filter((e) => !COMPANIONS.has(e.id)),
    known = new Set(FX_GROUPS.flatMap((g) => g[1]));
  const groups: [string, typeof list][] = [
    ...FX_GROUPS.map(
      ([g, ids]) => [g, ids.map((id) => list.find((e) => e.id === id)).filter(Boolean)] as [string, typeof list],
    ),
    ['fxg.other', list.filter((e) => !known.has(e.id))],
  ];
  return (
    <>
      <fieldset disabled={!custom} className={s.set}>
        {st.engine && <EngineSection s={ss} edit={edit} group="fx" />}
        {/* (a world of its own — a Folia style — has its own finishing only: Cadenza's effects are not mixed into it) */}
        {groups
          .filter(([, es]) => owner === 'director' && es.length)
          .map(([g, es]) => (
            <Section key={g} title={tx(g)}>
              <div className={s.fxList}>
                {es.map((e) => {
                  const available = effectSupported(e, owner);
                  const on = available && !!st.fx[e.id];
                  return (
                    <div key={e.id} className={s.fx} data-on={on} data-unavailable={!available}>
                      <Check
                        label={tx(e.label)}
                        checked={on}
                        disabled={!available}
                        onChange={(v) => edit((x) => x.setEffect(e.id, v))}
                      />
                      {on &&
                        (e.params || []).map((p) => (
                          <ParamControl
                            key={p.key}
                            p={p}
                            value={st.fxp?.[e.id]?.[p.key] ?? p.def}
                            onChange={(v) => edit((x) => x.setEffectParam(e.id, p.key, v, true))}
                            onCommit={(v) => edit((x) => x.setEffectParam(e.id, p.key, v))}
                          />
                        ))}
                    </div>
                  );
                })}
              </div>
            </Section>
          ))}
      </fieldset>
    </>
  );
}
/** The chosen backdrop's own settings (Folia's backgrounds have them), shown under it. */
function BackdropParams({ s: ss, edit }: Pick<PaneProps, 's' | 'edit'>) {
  const st = ss.style,
    e = effect(st.bgStyle),
    vals = st.fxp?.[st.bgStyle] || {};
  if (!e?.params?.length) return null;
  const val = (p: Param) => vals[p.key] ?? p.def;
  return (
    <>
      {e.params
        .filter((p) => !p.showIf || val(e.params!.find((q) => q.key === p.showIf![0])!) === p.showIf[1])
        .map((p) => (
          <ParamControl
            key={p.key}
            p={p}
            value={val(p)}
            onChange={(v) => edit((x) => x.setEffectParam(e.id, p.key, v, true))}
            onCommit={(v) => edit((x) => x.setEffectParam(e.id, p.key, v))}
          />
        ))}
      <Row>
        <Button
          size="sm"
          kind="ghost"
          onClick={() =>
            edit((x) => {
              for (const p of e.params!) x.setEffectParam(e.id, p.key, p.def);
            })
          }
        >
          {tx('reset.group')}
        </Button>
      </Row>
    </>
  );
}
/** A lyric engine's own settings (a Folia style's): 'style' ones under the style's Advanced, 'fx' with the effects. */
export function EngineSection({ s: ss, edit, group }: Pick<PaneProps, 's' | 'edit'> & { group: 'style' | 'fx' }) {
  const st = ss.style,
    id = st.engine as keyof typeof ENGINE_PARAMS,
    list = (ENGINE_PARAMS[id] || []).filter((p) => p.group === group),
    vals = st.engp?.[id] || {},
    val = (p: EngineParam) => vals[p.key] ?? p.def;
  if (!list.length) return null;
  const reset = () =>
    edit((x) => {
      for (const p of list) x.setEngineParam(id, p.key, p.def);
    });
  return (
    <Section
      title={tx(group === 'fx' ? 'eng.fxTitle' : 'eng.title', { name: tx('mo.' + id) })}
      note={tx(group === 'fx' ? 'eng.fxHelp' : 'eng.help')}
      action={
        <Button kind="ghost" size="sm" onClick={reset}>
          {tx('reset.group')}
        </Button>
      }
    >
      {list
        .filter((p) => !p.when || !!(vals[p.when] ?? list.find((q) => q.key === p.when)?.def))
        .map((p) => (
          <ParamControl
            key={p.key}
            p={p}
            value={val(p)}
            onChange={(v) => edit((x) => x.setEngineParam(id, p.key, v))}
            onCommit={(v) => edit((x) => x.setEngineParam(id, p.key, v))}
          />
        ))}
    </Section>
  );
}
function ParamControl({
  p,
  value,
  onChange,
  onCommit,
}: {
  p: Param;
  value: number | string | boolean;
  onChange: (v: number | string | boolean) => void;
  onCommit: (v: number | string | boolean) => void;
}) {
  if (p.kind === 'toggle') return <Check label={tx(p.label)} checked={!!value} onChange={onCommit} />;
  if (p.kind === 'select')
    return (
      <Select
        label={tx(p.label)}
        value={String(value)}
        options={(p.options || []).map(([v, k]) => option(v, k))}
        onChange={onCommit}
      />
    );
  return (
    <Slider
      label={tx(p.label)}
      min={p.min ?? 0}
      max={p.max ?? 1}
      step={p.step ?? 0.05}
      value={+value}
      format={f2}
      onChange={onChange}
      onCommit={onCommit}
    />
  );
}
const SONG_FIELDS = ['title', 'composer', 'lyricist', 'artist'] as const;
export function EndPane({ s: ss, edit }: PaneProps) {
  const G = ss.spec.song;
  return (
    <Section note={tx('end.help')}>
      <Check label={tx('end.on')} checked={G.on} onChange={(v) => edit((x) => x.setSong({ on: v }))} />
      {SONG_FIELDS.map((k) => (
        <TextField
          key={k}
          label={tx('end.' + k)}
          value={G[k] || ''}
          onCommit={(v) => edit((x) => x.setSong({ [k]: v }))}
        />
      ))}
      {/* (the director's ending comes within the song's own music — 4.0.0 phase 7 — so its length is the music's that is
          left; a length of its own only for a world of its own, or words without audio) */}
      {(layoutOf(ss.style) === 'own' || !ss.spec.audio) && (
        <Slider
          label={tx('end.len')}
          min={2}
          max={8}
          step={0.5}
          value={ss.endLen}
          format={(v) => (+v).toFixed(1) + ' s'}
          onCommit={(v) => edit((x) => x.setTiming({ endLen: v }))}
        />
      )}
    </Section>
  );
}

/* ---------- export ---------- */
const EXPORT = {
  res: [
    ['720', '720p'],
    ['1080', '1080p'],
    ['1440', '1440p'],
    ['2160', '2160p'],
  ] as [string, string][],
  fps: [
    ['30', '30 fps'],
    ['60', '60 fps'],
  ] as [string, string][],
  quality: ['q1', 'q2', 'q3', 'q4', 'q5'],
  codec: ['auto', 'hevc', 'avc'],
};
/** an export is running (dialogs around it stay open) */
export let exportBusy = false;
const defaults = { res: '1080', fps: '30', quality: 'q1', codec: 'auto', captions: true, audio: true };
/** aspect: the frame shape, chosen here too (a library song's: the app's own setting; the workshop sets it in its look) */
export function ExportPanel({
  engine,
  s: ss,
  before,
  aspect,
}: {
  engine: Engine;
  s: Session;
  before?: () => void | Promise<void>;
  aspect?: { value: string; options: string[]; set: (v: string) => void };
}) {
  const [o, setO] = useState(() => ({ ...defaults, ...remember('export', {}) }));
  const [busy, setBusy] = useState(false),
    [msg, setMsg] = useState(''),
    [saved, setSaved] = useState<{ path?: string; blob?: Blob; name?: string } | null>(null);
  const bar = useRef<HTMLDivElement>(null),
    live = useRef<HTMLSpanElement>(null),
    sig = useRef<AbortController | null>(null);
  useEffect(() => () => sig.current?.abort(), []);
  const set = (k: string, v: unknown) =>
    setO((p) => {
      const n = { ...p, [k]: v };
      keep('export', n);
      return n;
    });
  const est = estimate(ss, { res: +o.res, fps: +o.fps, quality: o.quality }, engine.viewAspect());
  const start = async () => {
    if (busy) {
      sig.current?.abort();
      return;
    }
    if (exportBusy) return;
    exportBusy = true;
    const job = new AbortController();
    sig.current = job;
    setBusy(true);
    setMsg('');
    setSaved(null);
    let held = false;
    try {
      await before?.();
      if (job.signal.aborted) return;
      const name = `${
        (ss.spec.song.title || 'cadenza')
          .trim()
          .replace(/[\\/:*?"<>|\s]+/g, '-')
          .slice(0, 60) || 'cadenza'
      }-${est.w}x${est.h}.mp4`;
      const path = desktop ? await pickSavePath(name, 'mp4') : null;
      if ((desktop && !path) || job.signal.aborted) return;
      held = true;
      pauseAnalysis(true);
      const r = await exportVideo(engine, ss, {
        res: +o.res,
        fps: +o.fps,
        quality: o.quality,
        codec: o.codec as 'auto',
        captions: o.captions,
        audio: o.audio,
        signal: job.signal,
        sink: path ? fileSink(path) : blobSink(),
        onProgress: (phase, i, n) => {
          bar.current?.style.setProperty('--k', String(n ? i / n : 0));
          if (live.current)
            live.current.textContent =
              phase === 'render'
                ? tx('x.render', { i: Math.max(1, i), n })
                : phase === 'audio'
                  ? tx('x.audio')
                  : phase === 'video'
                    ? tx('x.vprep')
                    : '';
        },
      });
      if (live.current) live.current.textContent = '';
      if (!r.ok) {
        setMsg(tx(r.reason || 'x.fail', { e: r.e || '' }));
        return;
      }
      const done =
        tx('x.done', {
          w: r.w!,
          h: r.h!,
          aud: tx(r.audio!),
          mb: ((r.size || 0) / 1048576).toFixed(1),
          sec: (r.sec || 0).toFixed(1),
        }) + ` ${r.codec}, ${r.mbps} Mbps.`;
      if (path) {
        setSaved({ path });
        setMsg(done + ' ' + tx('x.savedTo', { path }));
      } else {
        const blob = (r.result as { blob: Blob }).blob;
        setSaved({ blob, name: r.name });
        setMsg(done);
        await offerFile(r.name!, blob);
      }
    } catch (error) {
      setMsg(tx('x.fail', { e: String((error as Error)?.message || error) }));
    } finally {
      setBusy(false);
      sig.current = null;
      exportBusy = false;
      if (held) pauseAnalysis(false);
      bar.current?.style.setProperty('--k', '0');
    }
  };
  return (
    <div className={s.export}>
      <Note>
        {tx('x.info', {
          w: est.w,
          h: est.h,
          dur: est.dur.toFixed(1),
          aud: tx(est.audio ? 'x.info.aud' : 'x.info.noaud'),
        })}{' '}
        {tx('x.size', { mbps: est.mbps.toFixed(0), mb: est.mb })}
      </Note>
      <fieldset disabled={busy} className={s.set}>
        {aspect && (
          <Select
            label={tx('aspect')}
            value={aspect.value}
            options={aspect.options.map((a) => [a, a])}
            onChange={aspect.set}
          />
        )}
        <Row>
          <Select label={tx('x.res')} value={o.res} options={EXPORT.res} onChange={(v) => set('res', v)} />
          <Select label={tx('x.fps')} value={o.fps} options={EXPORT.fps} onChange={(v) => set('fps', v)} />
        </Row>
        <Row>
          <Select
            label={tx('x.q')}
            value={o.quality}
            options={EXPORT.quality.map((v, i) => option(v, 'x.q.' + (i + 1)))}
            onChange={(v) => set('quality', v)}
          />
          <Select
            label={tx('x.codec')}
            value={o.codec}
            options={[option('auto', 'x.codec.auto'), ['hevc', 'H.265 / HEVC'], ['avc', 'H.264 / AVC']]}
            onChange={(v) => set('codec', v)}
          />
        </Row>
        <Check label={tx('x.cap')} checked={o.captions} onChange={(v) => set('captions', v)} />
        {ss.audio && <Check label={tx('x.aud')} checked={o.audio} onChange={(v) => set('audio', v)} />}
      </fieldset>
      <Note>{tx('x.cap.note')}</Note>
      <div className={s.xbar} ref={bar} aria-hidden="true">
        <i />
      </div>
      <p className={s.status} role="status" aria-live="polite">
        <span ref={live} />
        {msg}
      </p>
      <Row>
        <Button kind="primary" onClick={start}>
          {tx(busy ? 'x.cancel' : 'x.go')}
        </Button>
        {saved?.blob && <Button onClick={() => offerFile(saved.name!, saved.blob!)}>{tx('x.save')}</Button>}
        {saved?.path && D?.showItem && <Button onClick={() => D?.showItem?.(saved.path!)}>{tx('x.show')}</Button>}
      </Row>
    </div>
  );
}
