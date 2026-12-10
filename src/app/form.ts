// The interface's form (docs/design/phone.md): the desktop's window, or a phone held upright or on its side. The phone
// form is the classic interface laid out for a phone, not an interface of its own: the root element carries it
// (html[data-form="portrait" | "landscape"], only on a phone) for the styles, and the few parts that differ in what
// they do — the places along the foot, the effect lyrics' shape — read it here.
import { createStore } from '../core/emitter';
import { settings, useStore } from './state';

export type Form = {
  /** the app runs on a phone (the Android host) */
  phone: boolean;
  /** the screen is taller than it is wide */
  portrait: boolean;
};

const upright = typeof matchMedia === 'function' ? matchMedia('(orientation: portrait)') : null;
export const form = createStore<Form>({ phone: false, portrait: !!upright?.matches });

function read() {
  const phone = settings.get().platform === 'android',
    portrait = !!upright?.matches,
    now = form.get();
  if (now.phone === phone && now.portrait === portrait) return;
  form.set({ phone, portrait });
  const root = typeof document === 'object' ? document.documentElement : null;
  if (!root) return;
  if (phone) root.dataset.form = portrait ? 'portrait' : 'landscape';
  else delete root.dataset.form;
}
settings.subscribe(read);
upright?.addEventListener('change', read);
read();

/** The phone held upright: the places move to the foot, the player bar becomes a block above them. */
export const usePortraitPhone = () => useStore(form, (f) => f.phone && f.portrait);
export const usePhone = () => useStore(form, (f) => f.phone);

/** How a song's row is started: by one tap on a phone, by a double click elsewhere (where one click marks or chooses).
 *  A phone has no double tap at all — its second tap is only another tap — so rows there take `onClick` and never
 *  `onDoubleClick` (the listener, 2026-12-08). */
export const tapStarts = () => form.get().phone;
