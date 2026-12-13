import { useCallback } from 'react';
import { useProjects } from '../store/projects';
import type { AgentTurnOptions, ThoughtData } from '../types';
import { catalogModel, modelEffort, modelFast } from './model-sources';
import { nodeDraftKey } from './node-draft-key';
import { questionExecutionPatch, resolveNodeModel } from './node-execution';
import { useUiStore } from './ui-store';
import { draftExecutionModels, getCachedModels } from './use-models';

type ExecutionValues = Pick<Partial<ThoughtData>, 'model' | 'agentOptions'>;

function sameSelection(left: ExecutionValues, right: ExecutionValues) {
  return left.model === right.model && left.agentOptions?.effort === right.agentOptions?.effort
    && left.agentOptions?.fast === right.agentOptions?.fast;
}

/** Both editors stage the next run. Closing a surface cannot change the node or its native session. */
export function useQuestionExecutionDraft(nodeId: string, data: Partial<ThoughtData> | undefined, enabled: boolean) {
  const projectId = useProjects(state => enabled ? state.activeId : null);
  const key = nodeDraftKey('question-execution', projectId, nodeId);
  const retained = useUiStore(state => enabled ? state.questionExecutionDrafts[key] : undefined);
  const pending = retained && data && !sameSelection(retained, data) ? retained : undefined;
  const effective = pending && data ? { ...data,
    ...questionExecutionPatch(data, pending, useUiStore.getState().selectedModel, getCachedModels()?.models),
  } : data;

  const clear = useCallback(() => {
    if (enabled) useUiStore.getState().setQuestionExecutionDraft(key, undefined);
  }, [enabled, key]);

  function update(model: string | undefined, agentOptions: AgentTurnOptions | undefined) {
    if (!enabled || !data || data.isLoading) return;
    const ui = useUiStore.getState();
    const selection = questionExecutionPatch(data, { model, agentOptions }, ui.selectedModel, getCachedModels()?.models);
    ui.setQuestionExecutionDraft(key, sameSelection(selection, data) ? undefined
      : { model: selection.model, agentOptions: selection.agentOptions });
  }

  function pickModel(id: string | undefined) {
    if (!enabled || !data || data.isLoading) return;
    const ui = useUiStore.getState();
    const choices = draftExecutionModels(getCachedModels());
    const committedId = resolveNodeModel(data, ui.selectedModel, choices);
    // Reselecting the displayed default must preserve the original inherited or legacy identifier.
    const model = id === (catalogModel(choices, committedId)?.id ?? committedId) ? data.model : id;
    const current = ui.questionExecutionDrafts[key] ?? data;
    if (current.model === model) return;
    if (model === data.model) clear();
    else update(model, current.agentOptions);
  }

  function setAgentOptions(options: AgentTurnOptions | undefined) {
    if (!enabled || !data || data.isLoading) return;
    const ui = useUiStore.getState();
    const current = ui.questionExecutionDrafts[key] ?? data;
    if (current.model !== data.model) {
      update(current.model, options);
      return;
    }
    // A control can round-trip to an inherited value. Keep each original override independently.
    const choices = draftExecutionModels(getCachedModels());
    const model = catalogModel(choices, resolveNodeModel(data, ui.selectedModel, choices));
    const committed = data.agentOptions;
    const effort = model && modelEffort(model, options, ui.agentEffortDefaults).effort === modelEffort(model, committed, ui.agentEffortDefaults).effort
      ? committed?.effort : options?.effort;
    const fast = model && modelFast(model, options) === modelFast(model, committed) ? committed?.fast : options?.fast;
    update(current.model, { effort, fast });
  }

  return { pending, effective, clear, pickModel, setAgentOptions };
}
