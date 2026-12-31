import { useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { useT } from '../../i18n';
import { AnswerMarkdown } from '../Markdown';
import type { AnswerAssets } from '../../types';

// Show only the public notes attached to this reply. Opening a disclosure
// does not change the version's separate context-forwarding preference.
export default function ReasoningDisclosure({ text, figures, durationLabel, disclosure }: {
  text: string; figures?: AnswerAssets['figures']; durationLabel?: string; disclosure?: { open: boolean; toggle: () => void };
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
        <div data-cursor="text" className="mt-related px-section-gap py-related bg-wash/70 rounded-content text-body text-ink-faint italic markdown-body break-words max-h-[240px] overflow-y-auto nowheel nodrag" data-reasoning-body>
          <AnswerMarkdown text={text} figures={figures} embeddedOnly preserveLineBreaks />
        </div>
      )}
    </div>
  );
}
