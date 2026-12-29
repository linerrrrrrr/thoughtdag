import { Brain, Wrench } from 'lucide-react';
import { useStore } from '../../store';
import { useT, fmt } from '../../i18n';
import { useUiStore } from '../../lib/ui-store';
import { isViewerMode } from '../../lib/viewer';
import { savedThinking, thinkingTokens, turnComposition } from '../../lib/turn-insight';
import { countTokens } from '../../utils';
import type { ThoughtData } from '../../types';

// Tool steps belong to the node. Thinking belongs to the displayed answer.
export default function HandoffLine({ nodeId, data }: { nodeId: string; data: ThoughtData }) {
  const t = useT();
  const setToolRecordForwarded = useStore((s) => s.setToolRecordForwarded);
  const setReasoningForwarded = useStore(s => s.setReasoningForwarded);
  const explicitOnly = useUiStore(s => s.explicitContextOnly);
  const c = turnComposition(data);
  const thinking = data.isLoading || !data.response ? '' : savedThinking(data);
  const summary = !!thinking && !data.reasonings?.[data.responseIndex]?.trim();
  const tokens = data.isLoading ? 0 : summary ? countTokens(thinking) : c?.think ?? thinkingTokens(data);
  if (!c && !tokens) return null;
  const tools = explicitOnly ? 'none' : c?.toolForwarded;
  const thinkOn = !explicitOnly && !!thinking && data.reasoningForwarded?.[data.responseIndex] === true;
  const toolHint = explicitOnly ? t('handoff.explicitOnly')
    : t(tools === 'some' ? 'handoff.someHint' : tools === 'all' ? 'handoff.onHint' : 'handoff.offHint');
  const thinkHint = explicitOnly ? t('handoff.explicitOnly') : !thinking ? t('handoff.countOnly')
    : t(thinkOn ? 'handoff.thinkOnHint' : 'handoff.thinkOffHint');

  return (
    <div className="rounded-content border border-line bg-card px-3 py-2 text-control" data-handoff-line>
      {c && (
        <div className="handoff-row">
          <Wrench size={16} strokeWidth={1.75} className="text-ink-muted" aria-hidden />
          <div className="handoff-label">
            <span>{t('insight.usageTools')}</span>
            <span className="text-metadata-value text-ink-muted tabular-nums">
              {fmt(t('handoff.tools'), { n: c.toolSteps, tok: c.tool.toLocaleString() })}
            </span>
          </div>
          <button type="button" className="handoff-toggle" data-handoff-toggle={tools}
            aria-label={t('handoff.passTools')} aria-pressed={tools === 'some' ? 'mixed' : tools === 'all'}
            data-tooltip={toolHint} data-tooltip-above={tokens > 0 || undefined} disabled={isViewerMode || explicitOnly}
            onClick={() => setToolRecordForwarded(nodeId, tools !== 'all')}>
            {tools === 'some' ? fmt(t('handoff.some'), { k: c.toolStepsForwarded, n: c.toolSteps })
              : t(tools === 'all' ? 'handoff.on' : 'handoff.off')}
          </button>
        </div>
      )}
      {tokens > 0 && (
        <div className="handoff-row" data-handoff-think>
          <Brain size={16} strokeWidth={1.75} className="text-ink-muted" aria-hidden />
          <div className="handoff-label">
            <span>{t(summary ? 'handoff.summary' : 'handoff.think')}</span>
            <span className="text-metadata-value text-ink-muted tabular-nums">
              {fmt(t('handoff.estimate'), { tok: tokens.toLocaleString() })}
            </span>
          </div>
          <button type="button" className="handoff-toggle" data-handoff-think-toggle={thinkOn ? 'all' : 'none'}
            aria-label={t('handoff.passThinking')} aria-pressed={thinkOn} data-tooltip={thinkHint}
            disabled={isViewerMode || explicitOnly} aria-disabled={!thinking || undefined}
            onClick={() => thinking && setReasoningForwarded(nodeId, !thinkOn)}>
            {t(thinkOn ? 'handoff.on' : 'handoff.off')}
          </button>
        </div>
      )}
    </div>
  );
}
