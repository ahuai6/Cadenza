// What a backup is and what it holds, read without the rest of the app (backup.ts makes and applies one; the unit test
// reads this alone).
import type { BackupFile } from './bridge';
import { SCHEMA, allowed, type SettingKey } from './settings/schema';

/** the backup's shape; one written by a later build with a larger number is refused */
export const BACKUP_FORMAT = 1;

/** the settings a backup carries: all but this device's own */
export const PORTABLE_KEYS = (Object.keys(SCHEMA) as SettingKey[]).filter(
  (k) => !(SCHEMA[k] as { device?: true }).device,
);

/** The file name a backup is offered under (its date). */
export function backupName(at = new Date()) {
  const d = (n: number) => String(n).padStart(2, '0');
  return `cadenza-backup-${at.getFullYear()}-${d(at.getMonth() + 1)}-${d(at.getDate())}.json`;
}

/** What a backup holds, counted, for the listener to look at before applying it. */
export interface BackupSummary {
  from: string;
  at: number;
  settings: number;
  styles: number;
  playlists: number;
  favorites: number;
  added: number;
}
const listOf = (v: unknown, key: string): unknown[] => {
  const x = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : null;
  return Array.isArray(x) ? x : [];
};
/** Can this build read it (its shape, its version), and what does it hold. */
export function readBackup(b: BackupFile | null | undefined): BackupSummary | null {
  if (!b || b.cadenza !== 'backup' || !(b.format >= 1 && b.format <= BACKUP_FORMAT)) return null;
  if (!b.settings || typeof b.settings !== 'object') return null;
  return {
    from: typeof b.from === 'string' ? b.from : '',
    at: Number(b.at) || 0,
    settings: PORTABLE_KEYS.filter((k) => Object.hasOwn(b.settings, k) && allowed(k, b.settings[k])).length,
    styles: (Array.isArray(b.themes) ? b.themes.length : 0) + (Array.isArray(b.motions) ? b.motions.length : 0),
    playlists: listOf(b.library, 'playlists').length,
    favorites: listOf(b.library, 'favorites').length,
    added: listOf(b.library, 'added').length,
  };
}

/** `mine` with `theirs` laid over it by id: one of theirs replaces one of mine of the same id, the rest are added. */
export function mergeById<T extends { id: string }>(mine: T[], theirs: unknown): T[] {
  if (!Array.isArray(theirs)) return mine;
  const valid = theirs.filter(
    (x): x is T =>
      !!x &&
      typeof x === 'object' &&
      typeof (x as T).id === 'string' &&
      typeof (x as { name?: unknown }).name === 'string',
  );
  const byId = new Map(valid.map((x) => [x.id, x]));
  const out = mine.map((x) => byId.get(x.id) ?? x);
  for (const x of valid) if (!mine.some((m) => m.id === x.id)) out.push(x);
  return out;
}
