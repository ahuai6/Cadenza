// Every action a user can take on something in the library, and on the player itself, defined once: its name, its
// icon, when it applies, what it does, the keys that take it. A context menu, a row of buttons, the space's cards, the
// media keys — each asks the registry what can be done with what it shows, and runs it; none writes the action again.
// A new action is one `define` (commands/library.ts, commands/playback.ts).
//
// Some actions need the interface to ask or to show something (a name for a playlist, the tag editor). The interface in
// use says what it can do (`setHost`); an action whose need it cannot meet does not apply there.
import type { Track } from '../bridge';
import type { MenuItem } from '../state';
import { canEdit } from '../editing';

/** What an action is taken on. */
export type Target =
  /** one song, among the songs it is listed with (which play on after it); `playlist`: the playlist it is listed in;
   *  `owner`: the list it is shown in, when that list can choose several (selection.ts) */
  | { kind: 'track'; track: Track; list: Track[]; playlist?: string; owner?: string }
  /** several songs as one thing: an album, an artist, a genre, a selection (`chosen`: picked in a list — selection.ts — `playlist`: the one they are
   *  picked in) */
  | { kind: 'tracks'; ids: string[]; playlist?: string; chosen?: boolean }
  | { kind: 'playlist'; id: string; name: string; ids: string[] }
  /** a playlist of an online source's account, as the online page lists it */
  | { kind: 'remoteList'; source: string; list: string; name: string }
  /** one of the listener's own saved themes (themes.ts), as the theme page lists it */
  | { kind: 'theme'; id: string; name: string }
  /** the player itself: play or pause, the song before or after, how the queue moves on (commands/playback.ts) */
  | { kind: 'player' };
export type Kind = Target['kind'];
type Of<K extends Kind> = Extract<Target, { kind: K }>;

/** What the interface in use can do for an action. */
export interface Host {
  /** ask for a line of text (null: cancelled) */
  ask?(title: string, label: string, value: string): Promise<string | null | undefined>;
  /** ask for a yes or no (false: no, or cancelled); `danger`: the yes undoes nothing (drawn as a warning) */
  confirm?(title: string, text: string, yes: string, danger?: boolean): Promise<boolean | null | undefined>;
  editTags?(t: Track): void;
  exportVideo?(t: Track, list: Track[]): void;
  toWorkshop?(t: Track): void;
  /** go to where a song belongs: an album's or an artist's page of the library, or a search of an online source */
  show?(w: Where): void;
}
/** Where a song's album or artist is: its page in the library (`key`: the library's key for the name), or a search of
 *  the song's online source for it. */
export type Where = { kind: 'album' | 'artist'; key: string } | { source: string; q: string };
let host: Host = {};
export function setHost(h: Host) {
  host = h;
}

export interface Command<K extends Kind = Kind> {
  id: string;
  on: K;
  /** commands of one section stay together (a menu draws a line between sections); within it, in the order defined */
  section: 'play' | 'go' | 'collect' | 'make' | 'remove';
  /** its icon (one that changes with what it would do now — play or pause — is a function) */
  icon: string | ((t: Of<K>) => string);
  /** the keys that take it (KeyboardEvent.code), where the interface listens for them */
  keys?: string[];
  danger?: boolean;
  editing?: true;
  label(t: Of<K>): string;
  /** does it apply to this, in this interface? (always, if not said) */
  when?(t: Of<K>, h: Host): boolean;
  run?(t: Of<K>, h: Host): unknown;
  /** in place of `run`: the choices it opens into (null: none to choose between here — it runs) */
  sub?(t: Of<K>, h: Host): (MenuItem | '-')[] | null;
}
const SECTIONS: Command['section'][] = ['play', 'go', 'collect', 'make', 'remove'];
const all: Command[] = [];
export function define<K extends Kind>(c: Command<K>) {
  if (all.some((x) => x.id === c.id)) throw new Error(`command defined twice: ${c.id}`);
  all.push(c as unknown as Command);
}

/** The commands that apply to a target, in order. */
export function commandsFor(t: Target): Command[] {
  return SECTIONS.flatMap((s) =>
    all.filter(
      (c) =>
        c.on === t.kind && c.section === s && (!c.editing || canEdit()) && (c.when ? c.when(t as never, host) : true),
    ),
  );
}
/** Whether one command applies to a target (a button shows or hides by it). */
export function applies(id: string, t: Target): boolean {
  return commandsFor(t).some((c) => c.id === id);
}
/** Run one command on a target (nothing happens if it does not apply). */
export function run(id: string, t: Target): unknown {
  const c = commandsFor(t).find((x) => x.id === id);
  return c?.run?.(t as never, host);
}
/** A command's name for a target (a button's label, a tooltip). */
export function label(id: string, t: Target): string {
  const c = all.find((x) => x.id === id && x.on === t.kind);
  return c ? c.label(t as never) : '';
}
/** A command's icon for a target. */
export function iconOf(id: string, t: Target): string {
  const c = all.find((x) => x.id === id && x.on === t.kind);
  return !c ? '' : typeof c.icon === 'function' ? c.icon(t as never) : c.icon;
}
/** The command a key takes on a target, if one does and it applies (null: the key is not a command's). */
export function commandForKey(code: string, t: Target): string | null {
  return commandsFor(t).find((c) => c.keys?.includes(code))?.id ?? null;
}
/** A target's context menu: its commands, a line between sections. `omit`: commands a place has no use for (the playing
 *  page's own song is not played again). */
export function menuFor(t: Target, omit: readonly string[] = []): (MenuItem | '-')[] {
  const out: (MenuItem | '-')[] = [];
  let last: string | null = null;
  for (const c of commandsFor(t)) {
    if (omit.includes(c.id)) continue;
    if (last && last !== c.section) out.push('-');
    last = c.section;
    const sub = c.sub?.(t as never, host);
    out.push({
      label: c.label(t as never),
      icon: typeof c.icon === 'function' ? c.icon(t as never) : c.icon,
      danger: c.danger,
      ...(sub ? { sub } : { run: () => void run(c.id, t) }),
    });
  }
  return out;
}
