// The space's guide, on a phone (the listener, 2026-12-11): the first time the rooms open there, the headphones'
// button and what changes while they are off — the song is played by the app itself then, and what follows the
// system's player cannot follow it (actions/room-sound.ts) — and the way out. Skipped at any step; seen again from the
// space's Studio (its settings).
import { useEffect, useRef } from 'react';
import { tx } from '../../i18n';
import { createStore } from '../../core/emitter';
import { keep, remember, useStore } from '../state';
import { Button } from '../ui/kit';
import { GuideStep, guideStyles } from '../ui/Guide';

const SEEN = 'spaceGuide.v1';
/** how long after the rooms open the guide comes: their first frames are drawn first */
const DUE_MS = 1400;
const STEPS = [{ id: 'phones', at: '#hp' }, { id: 'limits' }, { id: 'leave', at: '#leave' }] as const;

export const spaceGuide = createStore({ step: -1 });
/** The guide from its first step (the Studio's button). */
export const startSpaceGuide = () => spaceGuide.set({ step: 0 });

/** Shown on a phone only: `phone` says whether this is one. */
export function SpaceGuide({ phone }: { phone: boolean }) {
  const { step } = useStore(spaceGuide),
    next = useRef<HTMLButtonElement>(null);
  const end = () => {
    keep(SEEN, true);
    spaceGuide.set({ step: -1 });
  };
  // (the first time the rooms open on a phone)
  useEffect(() => {
    if (!phone || remember(SEEN, false)) return;
    const t = setTimeout(() => {
      if (!remember(SEEN, false) && spaceGuide.get().step < 0) startSpaceGuide();
    }, DUE_MS);
    return () => clearTimeout(t);
  }, [phone]);
  // (the rooms left: the guide goes with them, as seen)
  useEffect(() => () => spaceGuide.set({ step: -1 }), []);
  if (step < 0 || !phone) return null;
  const st = STEPS[step],
    last = step === STEPS.length - 1;
  return (
    <GuideStep
      at={'at' in st ? st.at : undefined}
      stepKey={st.id}
      testId="space-guide"
      label={tx(`sp.guide.${st.id}.t`)}
      count={`${step + 1} / ${STEPS.length}`}
      title={tx(`sp.guide.${st.id}.t`)}
      text={tx(`sp.guide.${st.id}.d`)}
      focus={next}
    >
      {!last && (
        <Button size="sm" kind="ghost" className={guideStyles.skip} onClick={end}>
          {tx('tour.skip')}
        </Button>
      )}
      {step > 0 && (
        <Button size="sm" onClick={() => spaceGuide.set({ step: step - 1 })}>
          {tx('tour.back')}
        </Button>
      )}
      <Button
        ref={next}
        kind="primary"
        size="sm"
        data-test="space-guide-next"
        onClick={() => (last ? end() : spaceGuide.set({ step: step + 1 }))}
      >
        {tx(last ? 'tour.done' : 'tour.next')}
      </Button>
    </GuideStep>
  );
}
