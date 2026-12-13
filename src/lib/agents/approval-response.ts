import { useCallback, useSyncExternalStore } from 'react';
import type { ApprovalDraft } from '../../components/ui/ApprovalPrompt';
import { t } from '../../i18n';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { ApprovalOutcome, ApprovalRequest } from '../../types';
import { answerApproval, type QuestionAnswer } from '../api';
import { toast } from '../ui-store';
import { allowLocation } from './agent-runtime';

// Request ids may be reused by later runs. Keep drafts and subscriptions
// scoped to the live object, outside the persisted graph and undo history.
const empty: ApprovalDraft = Object.freeze({});
const drafts = new WeakMap<ApprovalRequest, ApprovalDraft>();
const subscriptions = new WeakMap<ApprovalRequest, Set<() => void>>();

export function getApprovalDraft(request: ApprovalRequest): ApprovalDraft {
  return drafts.get(request) ?? empty;
}

export function setApprovalDraft(request: ApprovalRequest, draft: ApprovalDraft): void {
  if (request.answered || draft === getApprovalDraft(request)) return;
  drafts.set(request, draft);
  subscriptions.get(request)?.forEach(listener => listener());
}

export function subscribeApprovalDraft(request: ApprovalRequest, listener: () => void): () => void {
  const listeners = subscriptions.get(request) ?? new Set<() => void>();
  listeners.add(listener);
  subscriptions.set(request, listeners);
  return () => { listeners.delete(listener); };
}

export function useApprovalDraft(request: ApprovalRequest): ApprovalDraft {
  const subscribe = useCallback((listener: () => void) => subscribeApprovalDraft(request, listener), [request]);
  const snapshot = () => getApprovalDraft(request);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Replace or remove exactly one request, including on a late transport reply. */
function replacePending(nodeId: string, current: ApprovalRequest, replacement?: ApprovalRequest): boolean {
  const { nodes } = useStore.getState();
  const node = nodes.find(n => n.id === nodeId);
  const pending = node?.data.pendingApprovals;
  if (!node?.data.isLoading || !pending?.includes(current) || useProjects.getState().switching) return false;
  const next = replacement ? pending.map(p => p === current ? replacement : p) : pending.filter(p => p !== current);
  useStore.setState({
    nodes: nodes.map(n => n === node
      ? { ...n, data: { ...n.data, pendingApprovals: next.length ? next : undefined } }
      : n),
  });
  return true;
}

export async function submitApproval(nodeId: string, request: ApprovalRequest, answer: QuestionAnswer,
  mark: ApprovalOutcome, allowDir?: string): Promise<void> {
  if (request.answered) return;
  if (allowDir !== undefined && (!allowDir || !request.channel?.runId || allowDir !== request.suggest
      || (request.kind ?? 'confirm') !== 'confirm' || mark !== 'allowed-once'
      || !('confirmed' in answer) || !answer.confirmed || answer.scope)) return;

  // Claim the request synchronously before any await. A second click in
  // another surface can no longer find the original object.
  const sending = { ...request, answered: mark };
  drafts.set(sending, getApprovalDraft(request));
  if (!replacePending(nodeId, request, sending)) return;
  if (allowDir) {
    try {
      await allowLocation(allowDir);
    } catch {
      if (replacePending(nodeId, sending, request)) toast('error', t('library.actionFailed'));
      return;
    }
    const node = useStore.getState().nodes.find(n => n.id === nodeId);
    if (!node?.data.isLoading || !node.data.pendingApprovals?.includes(sending) || useProjects.getState().switching) return;
  }
  // The runtime normally sends a decision event. A false reply means the
  // question was withdrawn before it could accept this answer.
  if (!await answerApproval(request, answer)) replacePending(nodeId, sending);
}
