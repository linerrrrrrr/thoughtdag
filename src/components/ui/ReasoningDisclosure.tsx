import { useState } from 'react';
import { Brain, ChevronDown, ChevronRight } from 'lucide-react';
import { useT } from '../../i18n';

// The thinking behind an answer, folded by default: the card's face is the
// answer, reasoning is backstage. Rendered only when the model emitted it
// (data-driven adaptation, no capability registry) and NEVER sent anywhere:
// not into context, fingerprints, summaries or exports beyond raw JSON.
export default function ReasoningDisclosure({ text, durationLabel }: { text: string; durationLabel?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-2 nopan">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className={durationLabel ? 'answer-duration' : 'flex items-center gap-1 text-control text-ink-faint hover:text-ink-muted transition-colors'}
        data-reasoning-toggle aria-expanded={open}
      >
        {durationLabel && <span data-answer-duration>{durationLabel}</span>}
        {open ? <ChevronDown size={12} strokeWidth={1.75} aria-hidden /> : <ChevronRight size={12} strokeWidth={1.75} aria-hidden />}
        {!durationLabel && <><Brain size={13} strokeWidth={1.75} aria-hidden /><span>{t('node.reasoning')}</span></>}
      </button>
      {open && (
        <div data-cursor="text" className="mt-1.5 px-3 py-2 bg-wash/70 rounded-content text-body text-ink-faint italic whitespace-pre-wrap break-words max-h-[240px] overflow-y-auto nowheel nodrag" data-reasoning-body>
          {text}
        </div>
      )}
    </div>
  );
}
