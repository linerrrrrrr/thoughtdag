import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { HighlightPrompt } from '../types';
import { highlightPromptFor, readHighlightPrompt } from './highlight-prompt';
import { isHighlightPromptText, samePrompt } from './highlight-prompt-text';
import { hasHighlightInput, inputGraph } from './node-input-sources';
import { linkedHighlight } from './overview-ruler';
import { useUiStore } from './ui-store';

/** Resolve the same ordered set of branch fields for display and submission. */
export function questionBranches(graph: ReturnType<typeof inputGraph>, nodeId: string, projectId: string | null) {
  const target = graph.byId.get(nodeId)?.data;
  if (!target || target.archived) return [];
  return (graph.incoming.get(nodeId) ?? []).flatMap(edge => {
    const source = graph.byId.get(edge.source);
    const mark = source && linkedHighlight(source.data, edge);
    if (!mark || (mark.attachmentId && (edge.data?.isCrossLink || target.excludedAttachmentIds?.includes(mark.attachmentId)))) return [];
    return [{ edge, mark, target, draftKey: JSON.stringify(['branch-prompt', projectId, edge.id, mark.id]) }];
  });
}

/** Empty means explicitly follow the global prompt. Two empty sides mean only the locked word. */
export function branchDraft(value: string | undefined): HighlightPrompt | undefined {
  if (!value) return value;
  try {
    const parts: unknown = JSON.parse(value);
    if (isHighlightPromptText(parts)) return parts;
  } catch {
    // Drafts already open during an upgrade can still be plain instructions.
  }
  return value;
}

/** A question send commits all edited inputs together. A prompt-only save never sends the question. */
export function finishBranchDrafts(nodeId: string, action: 'submit' | 'save', edgeId?: string) {
  const state = useStore.getState();
  if (!hasHighlightInput(state.edges, nodeId)) return { ok: true, changed: false };
  const inputs = questionBranches(inputGraph(state), nodeId, useProjects.getState().activeId);
  const ui = useUiStore.getState();
  const prompts = new Map<string, HighlightPrompt>();
  const keys: string[] = [];
  let changed = false;
  for (const { edge, target, draftKey } of inputs) {
    if (edgeId !== undefined && edge.id !== edgeId) continue;
    const draft = branchDraft(ui.drafts[draftKey]);
    if (draft !== undefined) {
      keys.push(draftKey);
      prompts.set(edge.id, draft);
    }
    if (action === 'submit') {
      const next = (draft ?? edge.data?.highlightPrompt) || readHighlightPrompt();
      if (!samePrompt(next, highlightPromptFor(target, edge))) changed = true;
    }
  }
  if (prompts.size) {
    const result = state.updateSelectedEdges([...prompts.keys()], edge => ({ highlightPrompt: prompts.get(edge.id) }));
    if (!result.ok) return { ok: false, changed: false };
  }
  for (const key of keys) ui.setDraft(key, '');
  return { ok: true, changed };
}
