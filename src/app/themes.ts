// Saved custom themes: kept with the library (kept.ts), shared by the workshop and every song's panel.
import { createStore } from '../core/emitter';
import { visualPreset, type Style } from '../theme/style';
import { useStore } from './state';
import { kept, setKept } from './kept';
import { canEdit } from './editing';

export interface SavedTheme {
  id: string;
  name: string;
  style: unknown;
}
export const themes = createStore({ list: kept<SavedTheme[]>('themes', []) });
const persist = () => setKept('themes', themes.get().list);
export const useThemes = () => useStore(themes, (x) => x.list);
/** Save a style under a name: over the theme it came from, or as a new one. Returns its id. */
export function saveTheme(st: Style, name: string, asNew: boolean): string | null {
  if (!canEdit()) return null;
  const list = themes.get().list.slice(),
    id = !asNew && st.id && list.some((t) => t.id === st.id) ? st.id : 't' + Date.now().toString(36);
  const entry = { id, name, style: visualPreset({ ...st, id, name, preset: 'custom' }) };
  const i = list.findIndex((t) => t.id === id);
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  themes.set({ list });
  persist();
  return id;
}
export function renameTheme(id: string, name: string) {
  const n = name.trim();
  if (!canEdit() || !n) return;
  themes.set({
    list: themes
      .get()
      .list.map((t) => (t.id === id ? { ...t, name: n, style: { ...(t.style as object), name: n } } : t)),
  });
  persist();
}
export function deleteTheme(id: string) {
  if (!canEdit()) return;
  themes.set({ list: themes.get().list.filter((t) => t.id !== id) });
  persist();
}
