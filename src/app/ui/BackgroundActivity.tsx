import { useEffect, useRef, useState } from 'react';
import { Lib, type BackgroundTasks } from '../bridge';
import { tx } from '../../i18n';
import { lib, trackOf, useStore } from '../state';
import s from './BackgroundActivity.module.css';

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
export function BackgroundActivity({ className = '' }: { className?: string }) {
  const progress = useStore(lib, (value) => value.progress);
  const task = useStore(lib, (value) => value.analysisTask);
  const analyzing = useStore(lib, (value) => value.analysisFor);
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
    task.phase === 'validate';
  const work = [
    progress.phase === 'scan' &&
      (progress.total ? tx('act.scan', { done: progress.done, total: progress.total }) : tx('act.finding')),
    progress.hashing > 0 && tx('act.hashing'),
    (task.phase !== 'idle' || analyzing) &&
      (task.stage ? stageLabel(task.stage) : phaseLabel(task.phase) || tx('act.phase.rhythm')),
    progress.queued > 0 && tx('act.queued', { n: progress.queued }),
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
          panel.style.right = Math.max(8, innerWidth - rect.right) + 'px';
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
            ×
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
