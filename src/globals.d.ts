// Globals the page reads or sets beside the DOM's own.
export {};

declare global {
  interface Window {
    /** test and diagnosis hooks (playback/stage.ts, actions/boot.ts): the desktop tests drive the page through them */
    __cadenza?: Record<string, unknown>;
    /** where the bundled typefaces are served from, when not beside the page (the desktop build sets it) */
    CADENZA_FONTS?: string;
    /** the system's back on a phone, asked by the Android app (actions/boot.ts systemBack): false to leave the app */
    cadenzaBack?: () => boolean;
    cadenzaShown?: () => void;
  }
  /** Chromium's task scheduler; `yield()` gives the frame back between pieces of long work (engine/export.ts) */
  var scheduler: { yield?(): Promise<void> } | undefined;
}
