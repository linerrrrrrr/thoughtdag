import { useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { useT } from '../../i18n';

// The thinking behind an answer, folded by default: the card's face is the
// answer, reasoning is backstage. Rendered only when the model emitted it
// (data-driven adaptation, no capability registry) and NEVER sent anywhere:
// not into context, fingerprints, summaries or exports beyond raw JSON.
export default function ReasoningDisclosure({ text, durationLabel, disclosure }: {
  text: string; durationLabel?: string; disclosure?: { open: boolean; toggle: () => void };
}) {
  const t = useT();
  const [localOpen, setOpen] = useState(false);
  const open = disclosure?.open ?? localOpen;
  return (
    <div className={durationLabel && !open ? 'nopan' : 'mb-related nopan'}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); if (disclosure) disclosure.toggle(); else setOpen(v => !v); }}
        className={durationLabel ? 'answer-duration' : 'flex items-center gap-1 text-control text-ink-faint hover:text-ink-muted transition-colors'}
        data-reasoning-toggle aria-expanded={open}
      >
        {durationLabel && <span data-answer-duration>{durationLabel}</span>}
        <ChevronRight data-disclosure-indicator size={12} strokeWidth={1.75} aria-hidden />
        {!durationLabel && <><Brain size={13} strokeWidth={1.75} aria-hidden /><span>{t('node.reasoning')}</span></>}
      </button>
      {open && (
        <div data-cursor="text" className="mt-related px-section-gap py-related bg-wash/70 rounded-content text-body text-ink-faint italic whitespace-pre-wrap break-words max-h-[240px] overflow-y-auto nowheel nodrag" data-reasoning-body>
          {text}
        </div>
      )}
    </div>
  );
}
