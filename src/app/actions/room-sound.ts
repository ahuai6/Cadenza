// The space's rooms heard with the headphones off, on a phone: the song is then played in the page (playback/player.ts
// songInPage), out of the app's own player — what follows that player and not the page cannot keep with it. The desktop
// lyrics over other apps are turned off meanwhile and back on when the song goes back (headphones on, or the space
// left): they would show lines the page, held back out of sight, no longer kept up with (the listener, 2026-12-11).
import { settings } from '../state';
import { songInPageNow } from '../playback/player';
import { setSettings } from './settings';

let deskWaiting = false;
songInPageNow.subscribe(({ on }, was) => {
  if (on === was.on) return;
  if (on && settings.get().deskLyrics) {
    deskWaiting = true;
    void setSettings({ deskLyrics: false });
  } else if (!on && deskWaiting) {
    deskWaiting = false;
    void setSettings({ deskLyrics: true });
  }
});
// (turned on by the listener meanwhile: theirs from then on, nothing to give back)
settings.subscribe((s, prev) => {
  if (s.deskLyrics && !prev.deskLyrics && songInPageNow.get().on) deskWaiting = false;
});
