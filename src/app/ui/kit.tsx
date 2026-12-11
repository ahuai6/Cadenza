// The interface's building blocks: buttons, segmented controls, switches, checkboxes, sliders, dropdowns, fields,
// covers, and the floating things (context menu with its submenus, toast). Everything that opens also closes with a
// short fade (usePresence), so nothing ever vanishes in one frame.
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { coverUrl } from '../bridge';
import { tx, has } from '../../i18n';
import { ui, useStore, type MenuItem } from '../state';
import { duration } from '../motion';
import s from './kit.module.css';
import { turnsAtOnce } from '../page-turn';
export { s as kit };

/** A choice's description (docs/COPY.md 文案标准): a name is a name — what it means is said apart, under it in a
 *  list (a dropdown's note) or as its tooltip (a segmented control), from the key `<name's key>.d` where there is one. */
export const describe = (key: string, vars?: Record<string, string | number>) =>
  has(key + '.d') ? tx(key + '.d', vars) : undefined;
/** An option for a list: its value, its name and its description, from the name's key. */
// (a tuple both the dropdown and the segmented control take: nothing in the third place, the description in the fourth)
export const option = <V extends string>(
  value: V,
  key: string,
  vars?: Record<string, string | number>,
): [V, string, undefined, string | undefined] => [value, tx(key, vars), undefined, describe(key, vars)];
/** How long a thing takes to leave (--t-out): it stays mounted that long, marked closing. */
/** A label with a long note in brackets at its end ("懸停（鏡頭停在歌詞中間，帶圓舞般的弧線移動）"): the label alone,
 *  the note shown when the pointer rests on it — a settings list read as names, not as sentences. A short bracket
 *  ("下載（約 40 MB）") stays where it is. */
export function splitNote(label: string): [string, string] {
  const m = /^(.+?)\s*[（(]([^（）()]+)[）)]\s*$/.exec(label);
  // (long: seven characters or more, spaces not counted)
  return m && m[2].replace(/\s/g, '').length >= 7 ? [m[1], m[2]] : [label, ''];
}
/** Keep the visual surface mounted for its shared exit time. */
export function usePresence(open: boolean, ms?: number | '--t-med') {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setShown(true);
      return;
    }
    if (!shown) return;
    const tm = window.setTimeout(() => setShown(false), typeof ms === 'number' ? ms : duration(ms ?? '--t-out'));
    return () => clearTimeout(tm);
  }, [open, shown, ms]);
  return { shown: shown || open, closing: shown && !open };
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: React.Ref<HTMLButtonElement>;
  kind?: 'primary' | 'ghost' | 'danger' | 'quiet';
  size?: 'sm' | 'lg';
  glass?: boolean;
  icon?: string;
};
export function Button({ kind, size, glass, icon, children, className, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      data-feedback=""
      className={s.btn + (className ? ' ' + className : '')}
      data-kind={kind}
      data-size={size}
      data-glass={glass || undefined}
      {...rest}
    >
      {icon && <Icon n={icon} size={size === 'sm' ? 15 : 17} />}
      {children}
    </button>
  );
}
type IbProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  n: string;
  label: string;
  size?: 'sm' | 'lg' | 'xl';
  iconSize?: number;
  glass?: boolean;
  solid?: boolean;
  pressed?: boolean;
  on?: boolean;
  filled?: boolean;
  count?: number;
};
/** An icon button's look, for a control of its own that sits among icon buttons (EditModeButton on a player bar). */
export const iconButtonLook = s.ib;
/** A cover's frame (its corner, its hairline edge, the paper under it), for a cover drawn of several pictures. */
export const coverLook = s.cover;
/** An icon button: its label is its tooltip and its accessible name. */
export function IconButton({
  n,
  label,
  size,
  iconSize,
  glass,
  solid,
  pressed,
  on,
  filled,
  count,
  className,
  ...rest
}: IbProps) {
  const isz = iconSize ?? (size === 'xl' ? 26 : size === 'lg' ? 21 : size === 'sm' ? 16 : 18);
  return (
    <button
      type="button"
      data-feedback=""
      className={s.ib + (className ? ' ' + className : '')}
      data-size={size}
      data-glass={glass || undefined}
      data-solid={solid || undefined}
      data-on={on ? 'true' : undefined}
      aria-pressed={pressed}
      title={label}
      aria-label={label}
      {...rest}
    >
      <Icon n={n} size={isz} filled={filled} />
      {count != null && count > 1 && <i className={s.badgeN}>{count > 99 ? '99+' : count}</i>}
    </button>
  );
}

/** A segmented control. The chosen segment's mark slides to it (one element moved, never two cross-fading). */
export function Seg<T extends string | number>({
  value,
  options,
  onChange,
  size,
  fit,
  label,
  role = 'radiogroup',
  off,
}: {
  value: T;
  options: [T, string, string?, string?][];
  onChange: (v: T) => void;
  size?: 'sm';
  fit?: boolean;
  label?: string;
  role?: 'radiogroup' | 'tablist';
  /** choices shown but not to be taken here (the row says why) */
  off?: readonly T[];
}) {
  const item = role === 'tablist' ? 'tab' : 'radio',
    box = useRef<HTMLDivElement>(null),
    [mark, setMark] = useState<CSSProperties | null>(null),
    first = useRef(true);
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current?.querySelector<HTMLElement>('[aria-checked="true"],[aria-selected="true"]');
      if (!el) {
        setMark(null);
        return;
      }
      setMark({
        width: el.offsetWidth,
        height: el.offsetHeight,
        transform: `translate(${el.offsetLeft}px, ${el.offsetTop}px)`,
        transition: first.current ? 'none' : undefined,
      });
      first.current = false;
    };
    place();
    const ro = new ResizeObserver(place);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [value, options.length]);
  return (
    <div className={s.seg} ref={box} data-size={size} data-fit={fit || undefined} role={role} aria-label={label}>
      {mark && <i className={s.segMark} style={mark} aria-hidden="true" />}
      {options.map(([v, full, ic, tip0]) => {
        const [text, note] = splitNote(full),
          tip = tip0 || note;
        return (
          <button
            key={String(v)}
            type="button"
            role={item}
            aria-selected={item === 'tab' ? value === v : undefined}
            aria-checked={item === 'radio' ? value === v : undefined}
            title={tip ? (note && !tip0 ? `${text}：${note}` : tip) : text}
            aria-label={!text ? tip0 || undefined : undefined}
            disabled={off?.includes(v)}
            onClick={() => onChange(v)}
          >
            {ic && <Icon n={ic} size={size === 'sm' ? 14 : 15} />}
            {text && <span>{text}</span>}
          </button>
        );
      })}
    </div>
  );
}
export function Toggle({
  label,
  help,
  on,
  set,
}: {
  label: string;
  help?: string;
  on: boolean;
  set: (v: boolean) => void;
}) {
  return (
    <label className={s.toggle}>
      <span>
        <b title={splitNote(label)[1] || undefined}>{splitNote(label)[0]}</b>
        {help && <small>{help}</small>}
      </span>
      <input type="checkbox" role="switch" checked={!!on} onChange={(e) => set(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}
export function Check({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={s.check}>
      <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true">
        <Icon n="check" size={13} />
      </i>
      <span title={splitNote(label)[1] || undefined}>{splitNote(label)[0]}</span>
    </label>
  );
}
/** A slider. onChange: at every step while it is dragged (what can follow it live); onCommit: once it is let go (a
 *  release, a key's step) — what costs a rebuild goes there, so dragging never rebuilds at every step. While dragged it
 *  shows its own value, whatever the caller has taken of it so far. */
/** home: the value the slider means "as it comes" (a knob's 1.00×): marked on the track, and the value shown in the
 *  accent once it is moved off it. */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onCommit,
  format,
  home,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange?: (v: number) => void;
  onCommit?: (v: number) => void;
  format?: (v: number) => string;
  home?: number;
}) {
  const id = useId(),
    [draft, setDraft] = useState<number | null>(null),
    v = draft ?? value ?? min,
    p = ((v - min) / Math.max(1e-9, max - min)) * 100;
  const hp = home == null ? null : (home - min) / Math.max(1e-9, max - min),
    off = home != null && Math.abs(v - home) > step / 2;
  const el = useRef<HTMLInputElement>(null),
    commit = useRef(onCommit);
  commit.current = onCommit;
  // (the input's own 'change': fired once the thumb is let go, or a key has stepped it — never during a drag)
  useEffect(() => {
    const i = el.current;
    if (!i) return;
    const h = () => {
      commit.current?.(+i.value);
      setDraft(null);
    };
    i.addEventListener('change', h);
    return () => i.removeEventListener('change', h);
  }, []);
  return (
    <div className={s.slider} data-off={off || undefined}>
      <label htmlFor={id} title={splitNote(label)[1] || label}>
        {splitNote(label)[0]}
      </label>
      <span className={s.rw}>
        {hp != null && (
          <i className={s.home} style={{ left: `calc(7px + (100% - 14px) * ${hp.toFixed(4)})` }} aria-hidden="true" />
        )}
        <input
          id={id}
          ref={el}
          className={s.range}
          type="range"
          min={min}
          max={max}
          step={step}
          value={v}
          style={{ ['--p' as string]: `${p}%` }}
          onChange={(e) => {
            const x = +e.target.value;
            setDraft(x);
            onChange?.(x);
          }}
        />
      </span>
      <output htmlFor={id}>{format ? format(v) : (+v).toFixed(2)}</output>
    </div>
  );
}

/* ---------- the dropdown: one look for every choice from a list (the system's own list never shows) ---------- */
/** [value, label, the style its label is shown in (a font's own face), a note under it] */
export type Opt = [string, string, CSSProperties?, string?];
export function Dropdown({
  value,
  options,
  onChange,
  label,
  id,
  className,
  wide,
}: {
  value: string;
  options: Opt[];
  onChange: (v: string) => void;
  label?: string;
  id?: string;
  className?: string;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false),
    btn = useRef<HTMLButtonElement>(null),
    cur = options.find((o) => o[0] === value) || options[0];
  return (
    <>
      <button
        type="button"
        id={id}
        ref={btn}
        className={s.dd + (className ? ' ' + className : '')}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span style={cur?.[2]} title={cur ? splitNote(cur[1])[1] || undefined : undefined}>
          {cur ? splitNote(cur[1])[0] : ''}
        </span>
        <Icon n="chevronDown" size={14} />
      </button>
      <DropList
        open={open}
        anchor={btn}
        options={options}
        value={value}
        wide={wide}
        onPick={(v) => {
          setOpen(false);
          if (v !== value) onChange(v);
          btn.current?.focus();
        }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
/** the widest a list grows to fit its options (px; wider than its button only as far as they need) */
const DROP_MOST = 320;
function DropList({
  open,
  anchor,
  options,
  value,
  onPick,
  onClose,
  wide,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  options: Opt[];
  value: string;
  onPick: (v: string) => void;
  onClose: () => void;
  wide?: boolean;
}) {
  const { shown, closing } = usePresence(open),
    box = useRef<HTMLDivElement>(null),
    [pos, setPos] = useState<CSSProperties | null>(null),
    [hi, setHi] = useState(-1);
  const pict = !!anchor.current?.closest('.on-picture');
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const a = anchor.current.getBoundingClientRect(),
      // (an option's own height — the --item row, a pixel between — and the list's padding: a short list fits whole,
      // with no scroll bar beside four options)
      item = parseFloat(getComputedStyle(anchor.current).getPropertyValue('--item')) || 36,
      H = Math.min(360, options.length * (item + 1) + 12);
    const chrome = anchor.current.closest('.space-root')?.querySelector('.hud.top');
    const top = (chrome?.getBoundingClientRect().bottom || 0) + 8;
    const roomAbove = a.top - top - 6,
      roomBelow = innerHeight - a.bottom - 14,
      below = roomBelow >= H || roomBelow >= roomAbove,
      w = Math.min(innerWidth - 16, Math.max(a.width, wide ? 260 : 0)),
      // (as wide as its options need, from the button's width up to a bound: a narrow button's list cut its own
      // options short — 16:10 read "16…" under the effect lyrics' frame shape, 4.0.0 — the listener)
      most = Math.min(innerWidth - 16, Math.max(w, DROP_MOST));
    setPos({
      left: Math.max(8, Math.min(a.left, innerWidth - w - 8)),
      minWidth: w,
      width: 'max-content',
      maxWidth: most,
      ...(below
        ? { top: a.bottom + 6, transformOrigin: 'top' }
        : { bottom: innerHeight - a.top + 6, transformOrigin: 'bottom' }),
      maxHeight: Math.min(H, Math.max(0, below ? roomBelow : roomAbove)),
    });
    setHi(
      Math.max(
        0,
        options.findIndex((o) => o[0] === value),
      ),
    );
  }, [open]);
  // (wider than its button: kept inside the window)
  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el || !pos) return;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth - 8) el.style.left = Math.max(8, innerWidth - 8 - r.width) + 'px';
  }, [open, pos]);
  useEffect(() => {
    if (!open) return;
    const sel = box.current?.querySelector('[aria-selected="true"]');
    sel?.scrollIntoView({ block: 'nearest' });
  }, [open, pos]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        anchor.current?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setHi((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        setHi((i) => {
          if (options[i]) onPick(options[i][0]);
          return i;
        });
      } else if (e.key === 'Tab') onClose();
    };
    addEventListener('pointerdown', away, true);
    addEventListener('keydown', key, true);
    addEventListener('blur', onClose);
    return () => {
      removeEventListener('pointerdown', away, true);
      removeEventListener('keydown', key, true);
      removeEventListener('blur', onClose);
    };
  }, [open, options]);
  useEffect(() => {
    box.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);
  if (!shown || !pos) return null;
  return createPortal(
    <div
      ref={box}
      className={s.drop + ' glass' + (pict ? ' on-picture' : '')}
      data-mosaic=""
      data-pop=""
      role="listbox"
      data-closing={closing || undefined}
      style={pos}
    >
      {options.map(([v, l, st, note], i) => (
        <div
          key={v}
          role="option"
          data-i={i}
          aria-selected={v === value}
          data-hi={i === hi || undefined}
          onPointerEnter={() => setHi(i)}
          onClick={() => onPick(v)}
        >
          <span style={st} title={splitNote(l)[1] || undefined}>
            {splitNote(l)[0]}
          </span>
          {note && <small>{note}</small>}
          {v === value && <Icon n="check" size={14} />}
        </div>
      ))}
    </div>,
    document.body,
  );
}
/** `bare`: no label drawn above it — its section's title already says it (the menu still carries the label as its
 *  name). */
export function Select({
  label,
  value,
  options,
  onChange,
  bare,
}: {
  label: string;
  value: string;
  options: (Opt | [string, string])[];
  onChange: (v: string) => void;
  bare?: boolean;
}) {
  const id = useId();
  return (
    <div className={s.field}>
      {!bare && <label htmlFor={id}>{label}</label>}
      <Dropdown id={id} label={label} value={value} options={options as Opt[]} onChange={onChange} />
    </div>
  );
}
/** A text field that commits on blur or Enter and follows outside changes while it is not being edited. */
export function TextField({
  label,
  value,
  onCommit,
  placeholder,
  inputMode,
  onInputChange,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  inputMode?: 'decimal' | 'text';
  onInputChange?: (v: string) => void;
}) {
  const id = useId(),
    [v, setV] = useState(value ?? ''),
    editing = useRef(false),
    startingValue = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!editing.current) setV(value ?? '');
  }, [value]);
  const commit = () => {
    editing.current = false;
    if (v !== (startingValue.current ?? value ?? '')) onCommit(v);
    startingValue.current = undefined;
  };
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={v}
        placeholder={placeholder}
        inputMode={inputMode}
        onFocus={() => {
          editing.current = true;
          startingValue.current = v;
        }}
        onChange={(e) => {
          setV(e.target.value);
          onInputChange?.(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}
/** A small floating panel anchored at the control that opened it (a menu's motion; it closes on a click elsewhere or
 *  Escape). Opens below the control, or above it where there is more room there; kept inside the window. */
export function Popover({
  open,
  anchor,
  onClose,
  label,
  width = 320,
  children,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  label: string;
  width?: number;
  children: ReactNode;
}) {
  const { shown, closing } = usePresence(open),
    box = useRef<HTMLDivElement>(null),
    [pos, setPos] = useState<CSSProperties | null>(null);
  const pict = !!anchor.current?.closest('.on-picture');
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const place = () => {
      const a = anchor.current!.getBoundingClientRect(),
        w = Math.min(width, innerWidth - 16),
        below = innerHeight - a.bottom - 12,
        above = a.top - 12,
        down = below >= above;
      setPos({
        width: w,
        left: Math.max(8, Math.min(a.right - w, innerWidth - w - 8)),
        ...(down
          ? { top: a.bottom + 8, maxHeight: below - 8, transformOrigin: 'top right' }
          : { bottom: innerHeight - a.top + 8, maxHeight: above - 8, transformOrigin: 'bottom right' }),
      });
    };
    place();
    addEventListener('resize', place);
    return () => removeEventListener('resize', place);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as HTMLElement;
      // (a dropdown of its own is drawn outside it, in the page's top layer: a pick there is not a click away)
      if (box.current?.contains(t) || anchor.current?.contains(t) || t.closest?.('[role="listbox"]')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="listbox"]')) return;
      e.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    addEventListener('pointerdown', away, true);
    addEventListener('keydown', key, true);
    return () => {
      removeEventListener('pointerdown', away, true);
      removeEventListener('keydown', key, true);
    };
  }, [open]);
  if (!shown || !pos) return null;
  return createPortal(
    <div
      ref={box}
      className={s.pop + ' glass' + (pict ? ' on-picture' : '')}
      role="dialog"
      aria-label={label}
      data-pop=""
      data-closing={closing || undefined}
      inert={closing}
      style={pos}
    >
      {children}
    </div>,
    document.body,
  );
}
/** A part that opens and closes under its title (in place of the system's own disclosure triangle): the title row is a
 *  button with a chevron that turns as it opens; what is under it fades in. Uncontrolled unless `open` is given. */
export function Disclosure({
  title,
  note,
  open: given,
  defaultOpen = false,
  onToggle,
  children,
  className,
}: {
  title: ReactNode;
  note?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children?: ReactNode;
  className?: string;
}) {
  const [own, setOwn] = useState(defaultOpen),
    open = given ?? own,
    id = useId();
  return (
    <div className={s.disc + (className ? ' ' + className : '')} data-open={open}>
      <button
        type="button"
        className={s.discHead}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOwn(!open);
          onToggle?.(!open);
        }}
      >
        <Icon n="chevronRight" size={14} />
        <span>{title}</span>
        {note && <small>{note}</small>}
      </button>
      {open && (
        <div id={id} className={s.discBody}>
          {children}
        </div>
      )}
    </div>
  );
}
/** Text of several lines: a block of the element grey, the monospaced face for lyrics and their times. */
export function TextArea({
  label,
  value,
  onChange,
  rows = 8,
  mono = true,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  mono?: boolean;
  placeholder?: string;
  className?: string;
}) {
  return (
    <textarea
      className={s.ta + (className ? ' ' + className : '')}
      data-mono={mono || undefined}
      aria-label={label}
      spellCheck={false}
      rows={rows}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
/** A one-line text input on its own (no label above it: the label is read out). */
export function Input({
  label,
  value,
  onChange,
  onEnter,
  placeholder,
  className,
  width,
  inputMode,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  placeholder?: string;
  className?: string;
  width?: number | string;
  /** the keyboard a phone shows, and what the system may fill in (a number, a texted code) */
  inputMode?: 'text' | 'tel' | 'numeric';
  autoComplete?: string;
}) {
  return (
    <input
      type="text"
      className={s.input + (className ? ' ' + className : '')}
      aria-label={label}
      value={value}
      inputMode={inputMode}
      autoComplete={autoComplete}
      placeholder={placeholder ?? label}
      style={width != null ? { width } : undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onEnter) onEnter();
      }}
    />
  );
}
export const Section = ({
  title,
  note,
  children,
  action,
}: {
  title?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) => (
  <section className={s.section}>
    {title && (
      <h3>
        {title}
        {action}
      </h3>
    )}
    {children}
    {note && <p className={s.note}>{note}</p>}
  </section>
);
export const Row = ({ children }: { children: ReactNode }) => <div className={s.row}>{children}</div>;
export const Note = ({ children }: { children: ReactNode }) => <p className={s.note}>{children}</p>;
export const Badge = ({ children, k }: { children: ReactNode; k?: 'warn' | 'accent' }) => (
  <i className={s.badge} data-k={k}>
    {children}
  </i>
);

/** A change of song, as the pages show it: what was there slides out the way the queue went (on to the next: left;
 *  back: right; a jump: in place) and fades, the new one comes in from the other side. Keyed by `k`; the old content
 *  stays only for the moment it leaves. `fill`: the content fills the box (a cover). */
export function Swap({
  k,
  dir,
  fill,
  className,
  children,
}: {
  k: string;
  dir: number;
  fill?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const cur = useRef<{ k: string; n: React.ReactNode }>({ k, n: children }),
    prev = useRef<{ k: string; n: React.ReactNode } | null>(null),
    [, force] = useState(0);
  if (cur.current.k !== k) prev.current = cur.current;
  cur.current = { k, n: children };
  useEffect(() => {
    if (!prev.current) return;
    const tm = window.setTimeout(() => {
      prev.current = null;
      force((x) => x + 1);
    }, 240);
    return () => clearTimeout(tm);
  }, [k]);
  return (
    <span data-swap data-fill={fill || undefined} className={className} style={{ ['--sd' as string]: dir }}>
      {prev.current && (
        <span key={'o' + prev.current.k} data-swap-out aria-hidden="true">
          {prev.current.n}
        </span>
      )}
      <span key={'i' + k} data-swap-in={prev.current ? true : undefined}>
        {children}
      </span>
    </span>
  );
}
/** the row covers decoded last, held so a row drawn again (a list scrolled back) has its picture at once: the
 *  pictures themselves are row-sized (coverUrl 'row'), this many of them a few dozen megabytes at most */
const ROW_KEEP = 240;
const rowKept = new Map<string, HTMLImageElement>();
function keepRowPicture(img: HTMLImageElement) {
  const url = img.currentSrc || img.src;
  if (rowKept.has(url)) {
    // (used again: last to be let go)
    const held = rowKept.get(url)!;
    rowKept.delete(url);
    rowKept.set(url, held);
    return;
  }
  const held = new Image();
  held.decoding = 'async';
  held.src = url;
  rowKept.set(url, held);
  while (rowKept.size > ROW_KEEP) rowKept.delete(rowKept.keys().next().value!);
}
/** when a picture that failed to come is asked for again (ms after each failure) */
const COVER_RETRIES = [1500, 6000];
export const Cover = memo(function Cover({
  k,
  full,
  round,
  className,
  eager,
  radius,
  row,
}: {
  k: string | null | undefined;
  full?: boolean;
  /** in a list's row: the row size (see coverUrl) */
  row?: boolean;
  round?: boolean;
  className?: string;
  eager?: boolean;
  radius?: string;
}) {
  const [bad, setBad] = useState(false),
    [tries, setTries] = useState(0),
    retry = useRef(0);
  useEffect(() => {
    setBad(false);
    setTries(0);
    return () => clearTimeout(retry.current);
  }, [k]);
  // (the last picture shown, kept under a new one until the new one has come: an online song's cover turns from its
  // source's address into the kept file as it starts to play, and the same picture went blank and faded in again —
  // 4.0.0, the listener. Any other change of picture crosses the same way, never through an empty cover — the same
  // cover at another size too: the album chosen on the beat line turns to its full picture, and blinked the first
  // time, the larger one not there yet; 2026-12-11. Kept by address, not by key.)
  const url = (key: string) => coverUrl(key, row ? 'row' : full);
  const cur = k && !bad ? url(k) : null;
  const [shown, setShown] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    if (cur && img.current?.complete && img.current.naturalWidth) setShown(cur);
  }, [cur]);
  const under = cur && shown && shown !== cur ? shown : null;
  // (asked again, as a last resort, after a while: a picture that failed to come is tried COVER_RETRIES more times
  // before the stand-in stays — a song with no picture at all has no key and never gets here)
  const again = tries ? (url(k || '').includes('?') ? '&' : '?') + 'retry=' + tries : '';
  return (
    <span
      className={s.cover + (className ? ' ' + className : '')}
      data-round={round || undefined}
      style={radius ? { ['--cover-r' as string]: radius } : undefined}
    >
      {/* (keyed as it was shown: the same element stays, decoded — a new one drew nothing until it was decoded again) */}
      {under && <img key={under} data-under="" data-fade="" data-ready="" src={under} alt="" draggable={false} />}
      {k && !bad ? (
        // (a picture still on its way fades in when it comes, over no ground of its own; one already there shows at
        // once — see .cover in kit.module.css)
        <img
          key={cur + ':' + tries}
          data-fade=""
          ref={(el) => {
            img.current = el;
            if (el?.complete && el.naturalWidth) el.dataset.ready = '';
          }}
          onLoad={(e) => {
            e.currentTarget.dataset.ready = '';
            if (row) keepRowPicture(e.currentTarget);
            // (the picture under it goes once this one has faded in over it, not as it starts to)
            const done = () => setShown(cur);
            if (!under) done();
            else window.setTimeout(done, duration('--t-fast') + 48);
          }}
          src={url(k) + again}
          alt=""
          // (a list's rows are drawn only near its view, ahead of the way it scrolls — rows-window.ts: their pictures
          // are asked for as soon as they are drawn, not when they reach the view, so they are there when they do)
          loading={eager || row ? 'eager' : 'lazy'}
          decoding={eager ? 'sync' : 'async'}
          draggable={false}
          onError={() => {
            setBad(true);
            if (tries >= COVER_RETRIES.length) return;
            clearTimeout(retry.current);
            retry.current = window.setTimeout(() => {
              setTries((n) => n + 1);
              setBad(false);
            }, COVER_RETRIES[tries]);
          }}
        />
      ) : (
        <span className={s.coverPh} data-ph="" aria-hidden="true">
          <Icon n="note" size={22} />
        </span>
      )}
    </span>
  );
});
/** The key a song's picture swaps by (Swap): its cover, held while the song stays the same — an online song's cover
 *  turns from its source's address into the kept file as it starts to play, and the swap played the same picture out
 *  and in again (4.0.0). A song's own new cover then crosses inside Cover. */
export function usePictureKey(id: string | undefined, cover: string | null | undefined) {
  const last = useRef({ id, key: cover || '' });
  if (last.current.id !== id) last.current = { id, key: cover || '' };
  return last.current.key;
}
export function Mosaic({ keys, className }: { keys: (string | null)[]; className?: string }) {
  const u = [...new Set(keys.filter(Boolean))].slice(0, 4) as string[];
  if (u.length < 4) return <Cover k={u[0]} className={className} />;
  return (
    <span className={s.cover + ' ' + s.mosaic + (className ? ' ' + className : '')}>
      {u.map((k) => (
        <img key={k} src={coverUrl(k)} alt="" loading="lazy" draggable={false} />
      ))}
    </span>
  );
}
export function Empty({
  title,
  help,
  icon = 'note',
  children,
}: {
  title: string;
  help?: string;
  icon?: string;
  children?: ReactNode;
}) {
  return (
    <div className={s.empty}>
      <div className={s.emptyArt} aria-hidden="true">
        <Icon n={icon} size={26} />
      </div>
      <h2 className="display">{title}</h2>
      {help && <p>{help}</p>}
      {children}
    </div>
  );
}

/* ---------- the context menu (with submenus) and the toast ---------- */
export function ContextMenu() {
  const m = useStore(ui, (x) => x.menu),
    last = useRef(m);
  if (m) last.current = m;
  const { shown, closing } = usePresence(!!m),
    cur = m || last.current;
  if (!shown || !cur) return null;
  return <MenuList key={cur.x + ':' + cur.y} items={cur.items} at={{ x: cur.x, y: cur.y }} closing={closing} root />;
}
function MenuList({
  items,
  at,
  closing,
  root,
  side,
  onEnter,
  focusOnOpen,
}: {
  items: (MenuItem | '-')[];
  at: { x: number; y: number; w?: number };
  closing?: boolean;
  root?: boolean;
  side?: number;
  onEnter?: () => void;
  focusOnOpen?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [pos, setPos] = useState<CSSProperties | null>(null),
    [sub, setSub] = useState<{ i: number; x: number; y: number; w: number } | null>(null),
    subTm = useRef(0);
  const lastSub = useRef(sub);
  if (sub) lastSub.current = sub;
  const subPresence = usePresence(!!sub && !closing);
  const shownSub = sub || lastSub.current;
  const focusChild = useRef(false);
  const pict = ui.get().layer !== 'none';
  useLayoutEffect(() => {
    if (!ref.current) return;
    const { offsetWidth: width, offsetHeight: height } = ref.current;
    // (a submenu opens to the right of its item, or to the left where there is no room)
    let left = at.x,
      top = at.y,
      ox = 'left';
    if (side != null && left + width > innerWidth - 8) {
      left = side - width;
      ox = 'right';
    }
    left = Math.max(8, Math.min(left, innerWidth - width - 8));
    const oy = top + height > innerHeight - 8 ? 'bottom' : 'top';
    top = Math.max(8, Math.min(top, innerHeight - height - 8));
    setPos({ left, top, transformOrigin: `${ox} ${oy}` });
  }, [at.x, at.y]);
  useEffect(() => {
    if (!root || closing) return;
    const close = (e: Event) => {
      if (!(e.target as HTMLElement).closest?.('[data-menu]')) ui.set({ menu: null });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        ui.set({ menu: null });
      }
    };
    addEventListener('pointerdown', close, true);
    addEventListener('blur', close);
    addEventListener('keydown', key, true);
    return () => {
      removeEventListener('pointerdown', close, true);
      removeEventListener('blur', close);
      removeEventListener('keydown', key, true);
    };
  }, [root, closing]);
  useEffect(() => () => clearTimeout(subTm.current), []);
  useEffect(() => {
    if (pos && focusOnOpen && !closing) ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [pos, focusOnOpen, closing]);
  const openSub = (i: number, el: HTMLElement) => {
    clearTimeout(subTm.current);
    const r = el.getBoundingClientRect();
    setSub({ i, x: r.right + 2, y: r.top - 5, w: r.left - 2 });
  };
  const node = (
    <div
      className={s.menu + ' glass' + (pict ? ' on-picture' : '')}
      data-mosaic=""
      data-pop=""
      ref={ref}
      role="menu"
      data-menu
      data-closing={closing || undefined}
      inert={closing}
      style={pos || { left: at.x, top: at.y, visibility: 'hidden' }}
      onPointerEnter={onEnter}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse' || ref.current?.contains(document.activeElement)) return;
        clearTimeout(subTm.current);
        subTm.current = window.setTimeout(() => setSub(null), 260);
      }}
      onKeyDown={(e) => {
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      {items.map((it, i) =>
        it === '-' ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            type="button"
            role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.checked}
            data-danger={it.danger || undefined}
            disabled={it.disabled}
            aria-haspopup={it.sub ? 'menu' : undefined}
            aria-expanded={it.sub ? sub?.i === i : undefined}
            onPointerEnter={(e) => {
              if (e.pointerType !== 'mouse') return;
              focusChild.current = false;
              if (it.sub) openSub(i, e.currentTarget);
              else {
                clearTimeout(subTm.current);
                subTm.current = window.setTimeout(() => setSub(null), 160);
              }
            }}
            onClick={(e) => {
              if (it.sub) {
                focusChild.current = e.detail === 0;
                if (!focusChild.current && sub?.i === i && !matchMedia('(hover: hover)').matches) setSub(null);
                else openSub(i, e.currentTarget);
                return;
              }
              ui.set({ menu: null });
              it.run?.();
            }}
          >
            {it.icon ? <Icon n={it.icon} size={16} /> : <i />}
            <span>{it.label}</span>
            {it.sub && <Icon n="chevronRight" size={14} />}
            {it.checked && <Icon n="check" size={14} />}
          </button>
        ),
      )}
    </div>
  );
  // (a submenu is the menu's sibling, not its child: a fixed box inside a scaling one would scale and move with it)
  const both = (
    <>
      {node}
      {subPresence.shown && shownSub && (items[shownSub.i] as MenuItem)?.sub && (
        <MenuList
          key={shownSub.i}
          items={(items[shownSub.i] as MenuItem).sub!}
          at={{ x: shownSub.x, y: shownSub.y }}
          side={shownSub.w}
          closing={closing || subPresence.closing}
          focusOnOpen={focusChild.current}
          onEnter={() => clearTimeout(subTm.current)}
        />
      )}
    </>
  );
  return root ? createPortal(both, document.body) : both;
}
export function Toast() {
  const t = useStore(ui, (x) => x.toast),
    last = useRef(t);
  if (t) last.current = t;
  return (
    <div className={s.toast + ' glass'} role="status" data-on={!!t}>
      {(t || last.current)?.text || ''}
    </div>
  );
}
export const unknownArtist = () => tx('s.unknownArtist');

/** how long the view takes to ease up to a shorter turned page's end (ms), the box keeping the old height meanwhile */
const TURN_EASE_MS = 420;

/** Fade out the current page before replacing it. Navigation can change the pending destination during that fade.
 *  A page shorter than the one it replaces, the view scrolled further down than it reaches: the box keeps the old
 *  height for a moment and the view eases up to the new page's end — the page's own head, outside the turn (the
 *  library's shelves), jumped up with the scroll as the browser cut it to the shorter page (the listener, 2026-12-11).
 *  Where the new page is long enough, the view stays where it was: the pages share it. */
export function Turn({
  k,
  children,
  className,
  boxClassName,
}: {
  k: string;
  children: ReactNode;
  className?: string;
  boxClassName?: string;
}) {
  const [current, setCurrent] = useState({ key: k, entered: false });
  const last = useRef(children);
  const destination = useRef(k);
  const box = useRef<HTMLDivElement>(null),
    held = useRef(0);
  const leaving = k !== current.key;
  useLayoutEffect(() => {
    destination.current = k;
    if (!leaving) last.current = children;
  });
  // (the old page's height, kept under the new one until the view has eased to the new page's end)
  useLayoutEffect(() => {
    const el = box.current,
      h = held.current;
    held.current = 0;
    if (!el || !h) return;
    // (the box holds the old height from the start of the turn — read under a shorter page, the browser had already cut
    // the scroll to it —, its page at its top meanwhile, not stretched to it, so the page's own height is read)
    const page = el.firstElementChild as HTMLElement | null,
      short = h - (page?.offsetHeight ?? h),
      sc = el.closest<HTMLElement>('[data-scroll]'),
      end = sc ? sc.scrollHeight - sc.clientHeight - short : 0;
    if (short <= 1 || !sc || sc.scrollTop <= end) {
      el.style.minHeight = el.style.alignItems = '';
      return;
    }
    // (eased in frames of its own: the browser's smooth scroll ended at once on a busy page, and the height went with it)
    const from = sc.scrollTop,
      to = Math.max(0, end),
      t0 = performance.now(),
      still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const release = () => {
      cancelAnimationFrame(frame);
      el.style.minHeight = el.style.alignItems = '';
    };
    const step = (now: number) => {
      const p = still ? 1 : Math.min(1, (now - t0) / TURN_EASE_MS),
        e = 1 - (1 - p) ** 3;
      sc.scrollTop = from + (to - from) * e;
      if (p < 1) frame = requestAnimationFrame(step);
      else release();
    };
    frame = requestAnimationFrame(step);
    return release;
  }, [current.key]);
  useLayoutEffect(() => {
    if (!leaving) return;
    held.current = box.current?.offsetHeight ?? 0;
    if (box.current && held.current) {
      box.current.style.minHeight = held.current + 'px';
      box.current.style.alignItems = 'start';
    }
    // (a move made under the poster wall: page-turn.ts)
    if (turnsAtOnce()) {
      held.current = 0;
      if (box.current) box.current.style.minHeight = box.current.style.alignItems = '';
      setCurrent({ key: destination.current, entered: false });
      return;
    }
    const swap = () => setCurrent({ key: destination.current, entered: true });
    const ms = duration('--t-out');
    if (!ms) return swap();
    const timer = window.setTimeout(swap, ms + 48);
    return () => clearTimeout(timer);
  }, [leaving]);
  const cls = s.turn + (className ? ' ' + className : '');
  return (
    <div ref={box} className={s.turnBox + (boxClassName ? ' ' + boxClassName : '')}>
      <div
        key={current.key}
        className={cls}
        data-turn={leaving ? 'out' : 'in'}
        data-enter={current.entered || undefined}
        aria-hidden={leaving || undefined}
        inert={leaving}
        onTransitionEnd={(e) => {
          if (leaving && e.target === e.currentTarget && e.propertyName === 'opacity')
            setCurrent({ key: destination.current, entered: true });
        }}
      >
        {leaving ? last.current : children}
      </div>
    </div>
  );
}
