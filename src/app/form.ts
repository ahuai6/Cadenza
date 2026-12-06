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
