// Which hand is on the interface: the pointer or the keys (the root's data-input). Focus rings are for the keys only —
// a press focuses rows and buttons by script too (a row takes the focus without scrolling, views/Library.tsx), and the
// browser now and then took such a focus for the keyboard's and drew its ring under the pointer (4.0.0, the listener's
// report). base.css hides the rings while the pointer is in use; any key that moves or acts brings them back.
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

function typing(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}
function set(mode: 'pointer' | 'keyboard') {
  const root = document.documentElement;
  if (root.dataset.input !== mode) root.dataset.input = mode;
}

/** Follow the input in use (once, at start). Returns the cleanup. */
export function trackInputMode(): () => void {
  const onPointer = () => set('pointer');
  const onKey = (e: KeyboardEvent) => {
    // (a modifier alone, or the letters typed into a field, are not a move through the interface; Tab out of one is)
    if (MODIFIERS.has(e.key) || (typing(e.target) && e.key !== 'Tab')) return;
    set('keyboard');
  };
  set('pointer');
  addEventListener('pointerdown', onPointer, true);
  addEventListener('keydown', onKey, true);
  return () => {
    removeEventListener('pointerdown', onPointer, true);
    removeEventListener('keydown', onKey, true);
  };
}
