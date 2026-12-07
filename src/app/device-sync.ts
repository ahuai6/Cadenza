// What another of the listener's devices changed, applied here as this device's own change would be (the host has
// saved it already: electron/device-sync.cjs): the language and the interface's typeface take effect, the picture's
// configuration and the volume balance follow, the saved looks and motion styles are what the lists show.
import { D, Sync } from './bridge';
import { settings } from './state';
import { setLang as setI18n, LANGS, words, currentLang, type Lang } from '../i18n';
import { applyUiFont } from './uifont';
import { applyEngineConfig } from './engineConfig';
import { applyBalance } from './playback/player';
import { themes, type SavedTheme } from './themes';
import { motions, type SavedMotionEntry } from './motions';
import { tookKept } from './kept';

/** Listen for the other devices' changes (from boot, once). */
export function listenSync(): () => void {
  if (!Sync) return () => {};
  return Sync.onApplied(async ({ settings: keys, kept }) => {
    if (keys.length) {
      const st = D ? await D.settings() : settings.get();
      settings.set(st);
      if (keys.includes('lang') || keys.includes('uiFont')) {
        const lg = (LANGS.some(([k]) => k === st.lang) ? st.lang : currentLang()) as Lang;
        await applyUiFont(lg, st.uiFont || 'default', words(lg));
        setI18n(lg);
      }
      if (keys.includes('volBalance')) applyBalance();
      applyEngineConfig(st, keys);
    }
    if (Array.isArray(kept.themes)) {
      themes.set({ list: kept.themes as SavedTheme[] });
      tookKept('themes', kept.themes);
    }
    if (Array.isArray(kept.motions)) {
      motions.set({ list: kept.motions as SavedMotionEntry[] });
      tookKept('motions', kept.motions);
    }
  });
}
