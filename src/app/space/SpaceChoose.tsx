// Choosing several songs of a list in the space (selection.ts, as the classic lists choose): the bar over the list —
// how many, all, the others (inverted), taking them out where the list can, the rest in its ⋯ menu (the registry's,
// target 'tracks'), done — and the tick a row shows while its list chooses.
import { tx } from '../../i18n';
import { openMenu } from '../state';
import { Icon } from '../ui/icons';
import { chooseAll, endSelect, invertChosen } from '../selection';
import { menuFor, type Target } from '../commands';
import s from './SpacePanels.module.css';

export function ChooseBar({
  chosen,
  all,
  remove,
  target,
  omit = [],
}: {
  /** the keys chosen, and every key of the list, in its order */
  chosen: string[];
  all: string[];
  /** taking the chosen out, where the list can: its name and what it does */
  remove?: { label: string; run(): void; can: boolean };
  /** the chosen songs as the commands take them (their ⋯ menu) */
  target: Target;
  /** commands left out of the menu (shown as buttons, or of no use here) */
  omit?: readonly string[];
}) {
  return (
    <div className={s.actions + ' ' + s.chooseBar} role="toolbar" aria-label={tx('s.select')} data-test="space-choose">
      <span className={s.chosenN} aria-live="polite">
        {tx('s.selectedN', { n: chosen.length })}
      </span>
      <button type="button" className={s.ghost} disabled={chosen.length === all.length} onClick={() => chooseAll(all)}>
        {tx('s.selectAll')}
      </button>
      <button type="button" className={s.ghost} onClick={() => invertChosen(all)}>
        {tx('s.invert')}
      </button>
      {remove && (
        <button
          type="button"
          className={s.ghost + ' ' + s.danger}
          disabled={!chosen.length || !remove.can}
          onClick={remove.run}
        >
          <Icon n="trash" size={15} />
          {remove.label}
        </button>
      )}
      <button
        type="button"
        className={s.ghost + ' ' + s.chooseMore}
        disabled={!chosen.length}
        aria-label={tx('s.more')}
        title={tx('s.more')}
        onClick={(e) => openMenu(e, menuFor(target, omit))}
      >
        <Icon n="more" size={16} />
      </button>
      <button type="button" className={s.solid + ' ' + s.chooseEnd} onClick={endSelect}>
        {tx('s.done')}
      </button>
    </div>
  );
}

/** A row's mark while its list chooses: empty, or ticked. */
export function Tick({ on }: { on: boolean }) {
  return (
    <span className={s.tick} data-on={on || undefined} aria-hidden="true">
      {on && <Icon n="check" size={12} />}
    </span>
  );
}
