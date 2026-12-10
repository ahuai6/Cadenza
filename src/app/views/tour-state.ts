// The interface's tour's state, apart from its drawing (Tour.tsx): the settings start it, and the tour opens the
// settings — the two would import each other.
import { createStore } from '../../core/emitter';
import { ui } from '../state';
import { go } from '../actions/boot';

/** The tour while it is up (its step), and the online button shown for its last step (Shell.tsx usePlaces). */
export const tour = createStore({ step: -1, showOnline: false });
/** Starts the tour (the settings' button, or the first start). */
export function startTour() {
  const u = ui.get();
  if (u.page !== 'library') go('library');
  if (u.layer !== 'none' || u.queue) ui.set({ layer: 'none', queue: false });
  tour.set({ step: 0, showOnline: false });
}
