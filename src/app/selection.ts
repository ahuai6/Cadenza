// Choosing several songs of a list at once (选择, 4.0.0: the listener's wish), for either interface's lists. One list
// chooses at a time — the list that asked (views/Library.tsx TrackList: its own id) — and the songs chosen are kept in
// the list's order. What can be done with them is the registry's (commands/library.ts, target 'tracks'); deleting
// depends on the list (selectionDelete).
import { createStore } from '../core/emitter';

export const selection = createStore({
  /** the list choosing, or null */
  owner: null as string | null,
  /** the songs chosen */
  ids: [] as string[],
});

/** the lists that may be asked to start choosing from a page's own button (PlayButtons), newest last */
const primary: string[] = [];
export function registerPrimary(owner: string) {
  primary.push(owner);
  return () => {
    const i = primary.lastIndexOf(owner);
    if (i >= 0) primary.splice(i, 1);
    if (selection.get().owner === owner) endSelect();
  };
}
/** the page's main list (the newest registered), or null */
export const mainList = () => primary.at(-1) ?? null;
/** Start choosing in a list (the page's main list when none is named), with these songs chosen. */
export function startSelect(owner = primary.at(-1), ids: string[] = []) {
  if (!owner) return;
  selection.set({ owner, ids });
}
export const endSelect = () => selection.set({ owner: null, ids: [] });
export const choosing = (owner: string) => selection.get().owner === owner;

/** One song chosen or let go. */
export function toggleChosen(id: string, on = !selection.get().ids.includes(id)) {
  const ids = selection.get().ids.filter((x) => x !== id);
  selection.set({ ids: on ? [...ids, id] : ids });
}
/** Every song of the list chosen, or those not chosen (inverted); in the list's order. */
export const chooseAll = (list: string[]) => selection.set({ ids: list.slice() });
export function invertChosen(list: string[]) {
  const was = new Set(selection.get().ids);
  selection.set({ ids: list.filter((id) => !was.has(id)) });
}
/** The songs between two of the list (both ends included) chosen with those chosen already. */
export function chooseRange(list: string[], from: number, to: number) {
  const [a, b] = from < to ? [from, to] : [to, from],
    have = new Set(selection.get().ids);
  for (let i = a; i <= b; i++) if (list[i]) have.add(list[i]);
  selection.set({ ids: list.filter((id) => have.has(id)) });
}
