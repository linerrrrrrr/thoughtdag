import type { Ref } from 'react';
import { Brain, Loader2 } from 'lucide-react';
import type { ThoughtData } from '../../types';
import { useT } from '../../i18n';
import { AgentTrace } from './AgentTrace';
import ToolProgressLine from './ToolProgressLine';
import { AnswerMarkdown } from '../Markdown';

/** Compact views show the tail of plain text. Keep images and HTML fully
 * reachable in the conversation scroll area before the first answer token. */
export default function AnswerProgress({ data, compact, streamRef }: {
  data: Pick<ThoughtData, 'agentTrace' | 'toolProgress' | 'reasoning' | 'liveResponseMedia'>;
  compact?: boolean;
  streamRef?: Ref<HTMLDivElement>;
}) {
  const t = useT();
  const trace = data.agentTrace?.length ? data.agentTrace : undefined;
  const limit = !compact ? 4000 : trace ? 200 : 300;
  const figures = data.liveResponseMedia?.reasoningFigures;
  const rich = figures?.length || /!\[|<img\b|data:image|(?:```|~~~)htm|<html\b/i.test(data.reasoning ?? '');
  const reasoning = trace && !compact && !rich ? undefined : data.reasoning;
  if (!trace && !data.toolProgress && !reasoning) {
    return <div className="flex items-center gap-related text-body text-ink-muted">
      <Loader2 size={14} className="animate-spin text-accent" aria-hidden /> {t('common.thinking')}
    </div>;
  }
  return <div ref={trace ? undefined : streamRef} className="conversation-progress">
    {trace ? <AgentTrace entries={trace} compact={compact} />
      : data.toolProgress && <ToolProgressLine progress={data.toolProgress} />}
    {reasoning && <div data-live-reasoning data-node-reasoning-live={(compact && !rich) || undefined} className="bg-wash/70 rounded-content">
      <div className="flex items-center gap-control-gap text-control text-ink-faint mb-control-gap">
        <Brain size={13} strokeWidth={1.75} aria-hidden />{t('node.reasoningLive')}
      </div>
      <div className={`text-body italic markdown-body break-words ${compact ? 'text-ink-muted' : 'text-ink-faint'}`}>
        <AnswerMarkdown text={!rich && reasoning.length > limit ? '…' + reasoning.slice(-limit) : reasoning}
          figures={figures} embeddedOnly streaming preserveLineBreaks />
      </div>
    </div>}
  </div>;
}
