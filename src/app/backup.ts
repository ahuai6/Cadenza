// A backup of what the listener has made Cadenza theirs with, for another device of theirs or for later (settings ›
// Backup and sync): the settings (not those of this device alone: SCHEMA's `device`), the saved looks and motion styles,
// and, from the host, the lists — favourites, the online songs added to the library, the playlists, followed ones with
// their link (no sign-ins: those go only to the listener's devices kept in step, device-sync.cjs). Applying one replaces
// the settings it holds and merges the rest: nothing of this device's is removed. The host reads it (electron/prefs-share.cjs, host-core.cjs prefs:*); what it holds is checked by backup-format.ts.
import { Backup, type BackupFile } from './bridge';
import { allowed } from './settings/schema';
import { BACKUP_FORMAT, PORTABLE_KEYS, mergeById, readBackup } from './backup-format';
import { settings } from './state';
import { setLang, setSettings } from './actions/settings';
import { themes, type SavedTheme } from './themes';
import { motions, type SavedMotionEntry } from './motions';
import { tookKept } from './kept';
import { applyUiFont } from './uifont';
import { LANGS, currentLang, words, type Lang } from '../i18n';

/** The page's part of a backup: the settings and the saved looks and motion styles. */
function backupPart(): Omit<BackupFile, 'library'> {
  const st = settings.get() as unknown as Record<string, unknown>;
  return {
    cadenza: 'backup',
    format: BACKUP_FORMAT,
    version: String(st.version || ''),
    at: Date.now(),
    from: '',
    settings: Object.fromEntries(PORTABLE_KEYS.map((k) => [k, st[k]])),
    themes: themes.get().list,
    motions: motions.get().list,
  };
}

/** A whole backup for a file: the page's part and the host's lists (no sign-ins). */
export async function backupFile(): Promise<BackupFile> {
  const host = await Backup?.library().catch(() => null);
  return { ...backupPart(), from: host?.from || '', library: host?.library };
}

/** What applying a backup did. */
export interface BackupResult {
  settings: number;
  lists: number;
  songs: number;
  missing: number;
}

/** Apply a backup (one `readBackup` accepted). */
export async function applyBackup(b: BackupFile): Promise<BackupResult | null> {
  if (!Backup || !readBackup(b)) return null;
  const st = settings.get() as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of PORTABLE_KEYS)
    if (Object.hasOwn(b.settings, k) && allowed(k, b.settings[k]) && b.settings[k] !== st[k]) patch[k] = b.settings[k];
  const changed = Object.keys(patch).length;
  // (the language and the interface's typeface take effect as the settings page sets them, not only saved)
  const lang = patch.lang as string | undefined;
  delete patch.lang;
  if (typeof patch.uiFont === 'string') await applyUiFont(currentLang(), patch.uiFont, words(currentLang()));
  if (Object.keys(patch).length) await setSettings(patch);
  if (lang && LANGS.some(([v]) => v === lang)) await setLang(lang as Lang);
  const themeList = mergeById<SavedTheme>(themes.get().list, b.themes);
  const motionList = mergeById<SavedMotionEntry>(motions.get().list, b.motions);
  const r = await Backup.adopt({
    lists: b.library,
    kept: { themes: themeList, motions: motionList },
  }).catch(() => null);
  if (!r) return null;
  themes.set({ list: themeList });
  motions.set({ list: motionList });
  tookKept('themes', themeList);
  tookKept('motions', motionList);
  return { settings: changed, ...r };
}
