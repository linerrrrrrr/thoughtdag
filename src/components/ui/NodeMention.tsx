import { useOptionScroll } from '../../lib/option-list';
import { AtSign, X } from 'lucide-react';
import { useT } from '../../i18n';
import { nodeMentionTitle, type MentionState } from '../../lib/mentions';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
/** Options keep keyboard focus and text selection in the host field. */
export default function MentionSurface({ m, text, setText }: {
  m: MentionState; text: string; setText: (v: string) => void;
}) {
  const t = useT();
  const { active, candidates, listId } = m;
  const pickerRef = useOptionScroll<HTMLDivElement>(active, candidates[active]?.id);
  useDismissableLayer({ open: candidates.length > 0, refs: [pickerRef, m.anchorRef], onDismiss: m.close, restoreFocus: false });


  return (
    <>
      {candidates.length > 0 && (
        <div ref={pickerRef} id={listId} role="listbox" aria-label={t('mention.hint')} className="absolute bottom-full mb-1.5 left-0 right-0 z-30 bg-card border border-line rounded-overlay shadow-lg py-1 max-h-[220px] overflow-y-auto animate-fade-in nodrag nopan" data-mention-picker>
          <div aria-hidden className="px-3 py-1 text-control text-ink-faint flex items-center gap-1">
            <AtSign size={11} strokeWidth={1.75} /> {t('mention.hint')}
          </div>
          {candidates.map((n, i) => (
            <button
              key={n.id} id={listId + '-' + i} role="option" aria-selected={i === active} tabIndex={-1}
              type="button"
              data-tooltip={nodeMentionTitle(n)} data-tooltip-overflow
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => m.pick(n, text, setText)}
              onPointerMove={() => m.setActiveId(n.id)}
              className={`w-full text-left px-3 py-1.5 text-control flex items-center gap-2 transition-colors ${i === active ? 'bg-accent/10 text-accent' : 'text-ink hover:bg-wash'}`}
            >
              <span className="truncate flex-1">{nodeMentionTitle(n)}</span>
              {n.data.stepKind && <span className="text-control text-ink-faint shrink-0">{n.data.stepKind}</span>}
            </button>
          ))}
        </div>
      )}
      {m.mentions.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-1.5">
          {m.mentions.map((x) => (
            <span key={x.nodeId} className="inline-flex items-center gap-1 text-control bg-accent/10 text-accent rounded-tag pl-2 max-w-[min(220px,100%)]" data-mention-chip>
              <AtSign size={10} strokeWidth={2} className="shrink-0" />
              <span className="truncate" data-tooltip={x.title} data-tooltip-overflow>{x.title}</span>
              <button
                type="button"
                data-button="quiet" data-icon-only aria-label={t('actions.removeReference')} data-tooltip={t('actions.removeReference')} data-tooltip-icon-only
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { m.remove(x.nodeId); m.anchorRef.current?.focus({ preventScroll: true }); }}
              >
                <X aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
