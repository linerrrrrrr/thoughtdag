import { useEffect } from 'react';
import { useStore } from '../../store';
import { useUiStore } from '../../lib/ui-store';
import { draftExecutionModels, ensureAgentsFresh, useModels } from '../../lib/use-models';
import { catalogModel } from '../../lib/model-sources';
import { AGENT_RUNTIMES, runtimeOf } from '../../lib/agents/agent-runtime';
import { isInterruptedResponse, modelExecutionKind, nodeExecutionKind, resolveNodeModel } from '../../lib/node-execution';
import { useQuestionExecutionDraft } from '../../lib/use-question-execution-draft';
import { useT } from '../../i18n';
import type { ThoughtData } from '../../types';
import { DraftExecutionPicker } from './ModelPicker';
import { isLocalChat } from '../../../runtime/api-model-sources.mjs';

/** Selection is explicit and local; dismissing the model menu never sends the draft. */
export default function NodeExecutionPicker({ nodeId, revision = false, onOpenChange }: {
  nodeId: string; revision?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const data = useStore(state => state.nodes.find(node => node.id === nodeId)?.data);
  const setModel = useStore(state => state.setNodeModel);
  const setAgentOptions = useStore(state => state.setNodeAgentOptions);
  const globalModel = useUiStore(state => state.selectedModel);
  const editable = !!data && !data.isLoading && data.stepKind !== 'human'
    && (revision || (!data.response && !data.responses.length) || isInterruptedResponse(data));
  const { effective, pickModel, setAgentOptions: stageAgentOptions } = useQuestionExecutionDraft(nodeId, data, revision && editable);
  const models = useModels(editable);
  const kind = nodeExecutionKind(effective);
  const local = isLocalChat(effective?.model ?? globalModel);
  useEffect(() => {
    if (editable && (kind !== 'api' || local)) void ensureAgentsFresh();
  }, [editable, kind, local]);
  if (!editable || !effective) return null;
  const choices = draftExecutionModels(models);
  const inherited = resolveNodeModel(effective, globalModel, choices);
  return (
    <div className="flex flex-wrap items-center gap-2 nodrag nopan" data-node-execution-picker={nodeId}
      onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
      <DraftExecutionPicker variant={revision ? 'revision' : 'node'} kind={kind} models={choices} onOpenChange={onOpenChange} value={catalogModel(choices, effective.model)?.id ?? effective.model}
        inheritedModel={catalogModel(choices, inherited)?.id ?? inherited} agentOptions={effective.agentOptions}
        onPick={revision ? pickModel : model => setModel(nodeId, model)}
        onAgentOptionsChange={revision ? stageAgentOptions : options => setAgentOptions(nodeId, options)} />
    </div>
  );
}

/** Only version-aligned evidence describes a saved answer, even on older imports. */
function answerExecution(data: Partial<ThoughtData>) {
  const index = data.responseIndex ?? 0;
  const origin = data.insertedAnswers?.[index]?.origin;
  if (origin === 'material' || origin === 'assistant') return { kind: origin };
  const author = data.generatedBy?.[index];
  if (author) return { kind: modelExecutionKind(author), runtime: runtimeOf(author) };
  const question = data.questions?.[index] ?? data.question;
  const response = data.responses?.[index] ?? data.response;
  const native = data.agentSession?.nativeHistory;
  if (data.codexThreadIds?.[index] || data.codexHistories?.[index]
    || (native && native.question === question && native.response === response)) return { kind: 'codex' };
  if (data.source && data.source.question === question && data.source.response === response) {
    const runner = data.importSource?.runner;
    if (runner === 'codex') return { kind: 'codex' };
    if (runner === 'pi' || runner === 'claude-code') return { kind: 'legacy-agent', runtime: runner } as const;
    if (runner === 'dsh') return { kind: 'legacy-agent' };
  }
  return { kind: 'unknown' };
}

export function NodeExecutionBadge({ data }: { data: Partial<ThoughtData> }) {
  const t = useT();
  const { kind, runtime } = !data.isLoading && (data.response || data.responses?.length)
    ? answerExecution(data) : { kind: nodeExecutionKind(data), runtime: runtimeOf(data.model) ?? data.agentSession?.runtime };
  return <span className="text-meta text-ink-muted shrink-0" data-node-execution-kind={kind}>
    {kind === 'legacy-agent' && runtime ? AGENT_RUNTIMES[runtime].label : t(kind === 'unknown' ? 'insight.usageUnrecorded'
      : kind === 'material' ? 'nodeExecution.fromMaterial' : kind === 'assistant' ? 'nodeExecution.assembled'
      : kind === 'api' ? isLocalChat(data.generatedBy?.[data.responseIndex ?? 0] ?? data.model) ? 'nodeExecution.chat' : 'nodeExecution.api'
      : kind === 'codex' ? 'nodeExecution.codex' : 'nodeExecution.legacy')}
  </span>;
}
