import { useEffect } from 'react';
import { useStore } from '../../store';
import { useUiStore } from '../../lib/ui-store';
import { draftExecutionModels, ensureAgentsFresh, useModels } from '../../lib/use-models';
import { catalogModel, headerModelParts } from '../../lib/model-sources';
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
  const editable = !!data && !data.isLoading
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

export function NodeExecutionBadge({ data, parts }: { data: Partial<ThoughtData>; parts?: ReturnType<typeof headerModelParts> }) {
  const t = useT();
  const saved = !data.isLoading && !!(data.response || data.responses?.length);
  const liveModel = data.isLoading ? data.liveGeneration?.model : undefined;
  const model = saved ? data.generatedBy?.[data.responseIndex ?? 0] : liveModel ?? data.model;
  const { kind, runtime } = saved ? answerExecution(data)
    : liveModel ? { kind: modelExecutionKind(liveModel), runtime: runtimeOf(liveModel) }
    : { kind: nodeExecutionKind(data), runtime: runtimeOf(data.model) ?? data.agentSession?.runtime };
  if (kind === 'unknown') return null;
  const mode = kind === 'api' ? 'Chat' : kind === 'codex' || (kind === 'legacy-agent' && runtime) ? 'Agent' : undefined;
  const info = parts ?? (mode && model ? headerModelParts(model) : undefined);
  const source = info?.mode === mode ? info?.source : kind === 'codex' ? AGENT_RUNTIMES.codex.label
    : kind === 'legacy-agent' && runtime ? AGENT_RUNTIMES[runtime].label : undefined;
  return <span className="text-meta shrink-0 font-semibold text-ink"
    data-node-execution-kind={kind} data-execution-mode={mode}>
    {mode ? <>{source && <span className="node-execution-source">{source} </span>}{mode}</>
      : t(kind === 'material' ? 'nodeExecution.fromMaterial'
        : kind === 'assistant' ? 'nodeExecution.assembled' : 'nodeExecution.legacy')}
  </span>;
}
