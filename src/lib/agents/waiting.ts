import { useStore } from '../../store';
import { useUiStore } from '../ui-store';
import { t, useI18n } from '../../i18n';
import { useAppearance } from '../appearance';
import { getApprovalDraft, setApprovalDraft, subscribeApprovalDraft, submitApproval } from './approval-response';
import type { QuestionAnswer } from '../api';
import type { ApprovalRequest } from '../../types';

function pending(nodeId: string) {
  const data = useStore.getState().nodes.find(n => n.id === nodeId)?.data;
  return data?.isLoading ? data.pendingApprovals : undefined;
}

/** Bring the node with an open question into view and open it in the panel. */
export function flyToWaiting(nodeId: string, request = pending(nodeId)?.find(p => !p.answered)): void {
  if (!request || request.answered || !pending(nodeId)?.includes(request)) return;
  useStore.getState().setSelectedNodeId(nodeId);
  useUiStore.getState().setPanelOpen(true, nodeId);
  useUiStore.setState({ arrivalFocusNodeId: nodeId, panelApprovalId: request.id });
}

/** The ids of nodes whose running turn waits on an unanswered question, in canvas order. */
export function waitingNodeIds(nodes: ReturnType<typeof useStore.getState>['nodes']): string[] {
  return nodes.filter((n) => n.data.isLoading && (n.data.pendingApprovals ?? []).some((p) => !p.answered)).map((n) => n.id);
}

// Native request ids can repeat across turns. Resolve every action against the
// exact request still held by the canvas, never a node id supplied by the popup.
type Waiting = { nodeId: string; request: ApprovalRequest; token: string };
const queue: (Waiting & { offDraft: () => void })[] = [];
let stopListening: (() => void) | undefined;

function publish() {
  const first = queue[0];
  window.desktop?.setWaiting?.(first ? {
    token: first.token, count: queue.length, request: first.request,
    draft: getApprovalDraft(first.request), lang: useI18n.getState().lang, theme: useAppearance.getState().resolved,
  } : null);
}

function refresh(dismiss?: Waiting) {
  const before = queue.length;
  for (let i = before - 1; i >= 0; i--) {
    const item = queue[i];
    if (item === dismiss || !pending(item.nodeId)?.includes(item.request)) {
      item.offDraft();
      queue.splice(i, 1);
    }
  }
  if (before !== queue.length) publish();
  if (!queue.length) {
    stopListening?.();
    stopListening = undefined;
  }
}

function answerWaiting({ request, nodeId }: Waiting, answer: QuestionAnswer, allowDir?: string) {
  const kind = request.kind ?? 'confirm';
  if (!answer || typeof answer !== 'object') return;
  if (kind === 'confirm') {
    if (!('confirmed' in answer) || typeof answer.confirmed !== 'boolean') return;
    if (answer.scope !== undefined && (answer.scope !== 'session' || !request.rule || !answer.confirmed)) return;
    const outcome = !answer.confirmed ? 'rejected' : answer.scope ? 'allowed-session' : 'allowed-once';
    void submitApproval(nodeId, request, answer, outcome, allowDir);
  } else if ('cancelled' in answer && answer.cancelled === true) {
    void submitApproval(nodeId, request, { cancelled: true }, 'cancelled');
  } else if (kind === 'form' && 'answers' in answer && Array.isArray(answer.answers)) {
    void submitApproval(nodeId, request, { answers: answer.answers }, 'answered');
  } else if (kind !== 'form' && 'value' in answer && typeof answer.value === 'string'
      && (kind !== 'select' || request.options?.includes(answer.value))) {
    void submitApproval(nodeId, request, { value: answer.value }, 'answered');
  }
}

function handleAction(action: WaitingAction) {
  const current = queue[0];
  if (!current || current.token !== action.token || !pending(current.nodeId)?.includes(current.request)) return;
  if (action.type === 'draft') setApprovalDraft(current.request, action.draft);
  else if (action.type === 'answer') answerWaiting(current, action.answer, action.allowDir);
  else {
    refresh(current);
    if (action.type === 'open') flyToWaiting(current.nodeId, current.request);
  }
}

function notifyDesktop(item: Waiting) {
  if (queue.some(entry => entry.request === item.request)) return;
  const offDraft = subscribeApprovalDraft(item.request, () => {
    if (queue[0]?.token === item.token && document.hasFocus()) publish();
  });
  queue.push({ ...item, offDraft });
  if (!stopListening) {
    const offAction = window.desktop!.onWaitingAction!(handleAction);
    const offStore = useStore.subscribe((state, previous) => {
      if (state.nodes !== previous.nodes) refresh();
    });
    const offLanguage = useI18n.subscribe(publish);
    const offTheme = useAppearance.subscribe(publish);
    stopListening = () => { offAction(); offStore(); offLanguage(); offTheme(); };
  }
  publish();
}

/** Keep OS notifications generic. Only explicit interaction reveals request details. */
function notifyBrowser({ nodeId, request, token }: Waiting) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  let notice: Notification | undefined;
  const stop = () => {
    window.removeEventListener('blur', show);
    document.removeEventListener('visibilitychange', show);
    unsubscribe();
    if (notice) {
      notice.onclose = null;
      notice.close();
    }
  };
  const unsubscribe = useStore.subscribe(() => {
    if (!pending(nodeId)?.includes(request)) stop();
  });
  function show() {
    if (notice || (!document.hidden && document.hasFocus())) return;
    const kind = request.kind ?? 'confirm';
    const body = t(kind === 'confirm' ? 'approval.noticeConfirm' : kind === 'select' ? 'approval.noticeSelect' : 'approval.noticeAsk');
    try {
      notice = new Notification('ThoughtDAG', { body, tag: token });
      notice.onclick = () => {
        if (pending(nodeId)?.includes(request)) { window.focus(); flyToWaiting(nodeId, request); }
        stop();
      };
      notice.onclose = stop;
    } catch { stop(); }
  }
  window.addEventListener('blur', show);
  document.addEventListener('visibilitychange', show);
  show();
}

/** Keep the in-app card authoritative even if the host cannot display alerts. */
export function notifyWaiting(request: ApprovalRequest, nodeId: string): void {
  if (request.answered || !pending(nodeId)?.includes(request)) return;
  const item = { nodeId, request, token: crypto.randomUUID() };
  if (window.desktop?.setWaiting && window.desktop.onWaitingAction) notifyDesktop(item);
  else notifyBrowser(item);
}
