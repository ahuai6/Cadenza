import { useEffect, useRef, useState } from 'react';
import { Infer, Lib, type BackgroundTasks } from '../bridge';
import { tx } from '../../i18n';
import { lib, trackOf, useStore } from '../state';
import s from './BackgroundActivity.module.css';
import { Icon } from './icons';

// (what each piece of the background work is called, in the dictionary: act.* in words.ts)
const phaseLabel = (phase: string) => (phase === 'idle' ? '' : tx('act.phase.' + phase));
const stageLabel = (stage: string) => tx('act.stage.' + stage);
const PROBLEMS: Record<string, string> = {
  'analysis PCM budget': 'pcm',
  'analysis file budget': 'file',
  'analysis duration unavailable': 'duration',
  fingerprint: 'fingerprint',
  unavailable: 'unavailable',
  protected: 'protected',
  read: 'read',
};
const problemLabel = (reason: string) => (PROBLEMS[reason] ? tx('act.problem.' + PROBLEMS[reason]) : reason);
/** The rhythm's native models (electron/inferHost.cjs): shipped with the app, and where missing or broken downloaded by
 *  themselves — how far a download is, why one failed, why they could not run (4.0.0 phase 7: once the settings' to
 *  look after, now the background work's). */
interface Models {
  /** a download's share done, while one runs */
  pct: number | null;
  failed: string | null;
  broken: string | null;
}
function useModels(): Models {
  const [m, setM] = useState<Models>({ pct: null, failed: null, broken: null });
  useEffect(() => {
    if (!Infer) return;
    const I = Infer;
    let live = true;
    const read = () =>
      void I.status()
        .then(
          (st) =>
            live &&
            setM((x) => ({
              pct: st.downloading ? (x.pct ?? 0) : null,
              failed: st.runtime && !st.models ? st.failed || null : null,
              broken: st.runtime && st.models ? st.errors?.beat || st.errors?.separate || null : null,
            })),
        )
        .catch(() => {});
    read();
    const off = I.onProgress((k) => (k === null ? read() : setM({ pct: k, failed: null, broken: null })));
    // (a network that failed to run is found out at a run, not told: looked at again now and then)
    const timer = setInterval(read, 60_000);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);
  return m;
}
/** the panel's width at most, and the room it keeps from the screen's edges (px; BackgroundActivity.module.css) */
const POPUP_W = 320,
  POPUP_EDGE = 8;
export function BackgroundActivity({ className = '' }: { className?: string }) {
  const progress = useStore(lib, (value) => value.progress);
  const task = useStore(lib, (value) => value.analysisTask);
  const analyzing = useStore(lib, (value) => value.analysisFor);
  const models = useModels();
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<BackgroundTasks | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active =
    progress.phase === 'scan' ||
    !!(progress.hashing || analyzing) ||
    task.phase === 'rhythm' ||
    task.phase === 'upgrade' ||
    task.phase === 'loudness' ||
    task.phase === 'validate' ||
    models.pct !== null;
  const work = [
    progress.phase === 'scan' &&
      (progress.total ? tx('act.scan', { done: progress.done, total: progress.total }) : tx('act.finding')),
    progress.hashing > 0 && tx('act.hashing'),
    (task.phase !== 'idle' || analyzing) &&
      (task.stage ? stageLabel(task.stage) : phaseLabel(task.phase) || tx('act.phase.rhythm')),
    progress.queued > 0 && tx('act.queued', { n: progress.queued }),
    models.pct !== null && tx('act.models', { pct: Math.round(models.pct * 100) }),
  ]
    .filter(Boolean)
    .join(' · ');
  useEffect(() => {
    if (!open || !Lib) return;
    let alive = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await Lib!.taskDetails();
        if (alive) setDetails(value);
      } catch {
        if (alive) setDetails(null);
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 850);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [open]);
  if (!Lib) return null;
  const title = work || tx('act.details');
  return (
    <>
      <button
        ref={button}
        className={s.button + ' ' + className}
        type="button"
        data-test="activity"
        data-active={active}
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={(e) => {
          const panel = popover.current;
          if (!panel) return;
          const rect = e.currentTarget.getBoundingClientRect();
          // (its right edge under the button's, as far in as it must be for the whole of it to stay on the screen: on a
          // phone the button stands well in from the edge, and the panel ran off the left — 4.1.0, the listener)
          const width = Math.min(POPUP_W, innerWidth - 2 * POPUP_EDGE);
          panel.style.right =
            Math.max(POPUP_EDGE, Math.min(innerWidth - rect.right, innerWidth - POPUP_EDGE - width)) + 'px';
          panel.style.top = rect.bottom + 8 + 'px';
          panel.togglePopover();
        }}
      >
        <span aria-hidden="true" />
      </button>
      <div
        ref={popover}
        popover="auto"
        className={s.popup}
        role="dialog"
        aria-label={tx('act.title')}
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        <header>
          <b>{tx('act.title')}</b>
          <button
            type="button"
            aria-label={tx('act.close')}
            onClick={() => {
              popover.current?.hidePopover();
              button.current?.focus();
            }}
          >
            <Icon n="close" size={16} />
          </button>
        </header>
        <p role="status">{work || tx('act.none')}</p>
        {(task.id || analyzing) && <p>{trackOf(task.id || analyzing)?.title}</p>}
        {details && (
          <>
            <dl>
              <div>
                <dt>{tx('act.cached')}</dt>
                <dd>{details.cached}</dd>
              </div>
              <div>
                <dt>{tx('act.pending')}</dt>
                <dd>{details.pending}</dd>
              </div>
              <div>
                <dt>{tx('act.fpQueue')}</dt>
                <dd>{progress.queued}</dd>
              </div>
              <div>
                <dt>{tx('act.skipped')}</dt>
                <dd>{details.skipped}</dd>
              </div>
              <div>
                <dt>{tx('act.failed')}</dt>
                <dd>{details.failed}</dd>
              </div>
              <div>
                <dt>{tx('act.unreachable')}</dt>
                <dd>{progress.unavailable}</dd>
              </div>
            </dl>
            {details.recent.length > 0 && (
              <ul>
                {details.recent.map((item, i) => (
                  <li key={i}>
                    <b>{item.file}</b> <span>{problemLabel(item.reason)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {(models.failed || models.broken) && (
          <div className={s.models} data-test="activity-models">
            <p>
              {models.failed
                ? tx('act.modelsFailed', { r: models.failed })
                : tx('act.modelsBroken', { r: models.broken || '' })}
            </p>
            <button type="button" onClick={() => void Infer?.download(!models.failed)}>
              {tx('act.modelsRetry')}
            </button>
          </div>
        )}
        {/* (only the failed items are tried again: reading the folders again is the settings' Rescan) */}
        {!!details?.failed && (
          <button type="button" onClick={() => void Lib!.retryFailed()}>
            {tx('s.activity.retry')}
          </button>
        )}
      </div>
    </>
  );
}
