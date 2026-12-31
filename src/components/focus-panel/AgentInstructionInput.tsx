import { useLayoutEffect, useRef } from 'react';
import { Send } from 'lucide-react';
import { useT } from '../../i18n';
import { focusComposerBackground } from '../../lib/editor-focus';
import { nodeDraftKey } from '../../lib/node-draft-key';
import { lockedPromptIds, selectQueueItems } from '../../lib/prompt-queue/model';
import { queuedSideTurns, sideThreads } from '../../lib/side-chat';
import { toast, useUiStore } from '../../lib/ui-store';
import { useSessionDraft } from '../../lib/use-session-draft';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { deletePrompt, enqueuePanelPrompt, queueScope, reorderPrompts, setQueueEnabled, supportsPromptQueue, updatePrompt } from '../../store/prompt-queues';
import { isImeComposing } from '../../utils';
import { SideChatInput } from '../side-chat/SideChatBody';
import { SideChatQueue } from '../side-chat/SideChatQueue';

/** A running node and its details share one queue, including its pause state.
 * A docked turn keeps the original side conversation's editor and file targets. */
export default function AgentInstructionInput({ nodeId, active = true }: { nodeId: string; active?: boolean }) {
  const t = useT();
  const project = useProjects(state => state.activeId);
  const { nodes, edges, queueEntries } = useStore();
  const node = nodes.find(item => item.id === nodeId);
  const entry = Object.values(queueEntries).find(item => item.state.document.ownerNodeId === nodeId);
  const thread = node?.hidden && node.data.sideChatMember
    ? sideThreads(nodes, edges).find(branch => branch.turns.some(turn => turn.node.id === nodeId)) : undefined;
  const nextSide = thread && queuedSideTurns(thread)[0]?.id;
  const runningSide = thread?.turns.find(turn => turn.node.data.isLoading)?.node.id;
  const key = nodeDraftKey('agent-instruction', project, nodeId);
  const [draft, edit] = useSessionDraft(key);
  const following = useRef<{ queue?: string; nextSide?: string }>({});
  useLayoutEffect(() => {
    const previous = following.current;
    following.current = active ? { queue: entry?.state.document.id, nextSide } : {};
    const owner = previous.queue ? queueEntries[previous.queue]?.state.document.ownerNodeId
      : previous.nextSide === runningSide ? runningSide : undefined;
    const ui = useUiStore.getState();
    // Follow the queue only while the same conversation page remains open.
    if (!active || !owner || owner === nodeId || ui.panelNodeId !== nodeId || !ui.panelOpen || draft) return;
    ui.setPanelOpen(true, owner);
  }, [active, entry, queueEntries, nodeId, draft, nextSide, runningSide]);
  if (!supportsPromptQueue(node) || node.data.archived) return null;
  if (node.hidden) {
    if (!thread || (!node.data.isLoading && !nextSide)) return null;
    return <div className="agent-instruction side-chat-body" data-agent-instruction data-export-omit="run">
      <SideChatInput key={thread.id} thread={thread} />
    </div>;
  }

  const items = entry ? selectQueueItems(entry.state).filter(item => item.text.trim() || item.attachments.length) : [];
  const showInput = node.data.isLoading || (!node.data.isEditing && (!!draft || !!items.length));
  if (!showInput && !items.length) return null;
  const scope = entry && queueScope(entry);
  const run = entry?.state.runtime.run;
  const send = () => {
    if (!draft.trim() || !project) return;
    if (enqueuePanelPrompt(project, nodeId, draft)) useUiStore.getState().setDraft(key, '');
    else toast('info', t('promptQueue.operationFailed'));
  };
  return <div className="agent-instruction" data-agent-instruction data-export-omit="run">
    {entry && scope && items.length > 0 && <SideChatQueue key={scope.queueId}
      paused={!entry.state.runtime.enabled} busy={!!entry.state.runtime.claim}
      checkReceipt={!entry.state.runtime.claim && lockedPromptIds(entry.state).size > 0}
      items={items.map(item => ({ ...item, unavailable: !run?.canSteer ? t('sideChat.noGuide')
        : item.attachments.length && !run.canSteerAttachments ? t('sideChat.guideTextOnly') : undefined }))}
      onEnabledChange={enabled => setQueueEnabled(scope, enabled)}
      onModeChange={(id, mode) => updatePrompt(scope, id, { mode })}
      onReorder={ids => {
        // Empty canvas editors are not messages and keep their original slots.
        const shown = new Set(ids);
        let index = 0;
        reorderPrompts(scope, entry.state.document.order.map(id => shown.has(id) ? ids[index++] : id));
      }}
      onRemove={id => deletePrompt(scope, id)} />}
    {showInput && <div className="question-composer" data-editor-frame="composer" data-cursor="text"
      onMouseDown={focusComposerBackground}>
      <textarea value={draft} rows={1} data-agent-instruction-input data-editor="embedded" className="question-composer-input nowheel"
        aria-label={t('sideChat.queueInput')} placeholder={t('sideChat.queueInput')}
        onChange={event => edit(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
          event.preventDefault();
          if (!event.repeat) send();
        }} />
      <button type="button" className="question-composer-primary" data-agent-instruction-send aria-label={t('common.send')}
        aria-keyshortcuts="Enter" data-tooltip-icon-only disabled={!draft.trim()}
        onMouseDown={event => event.preventDefault()} onClick={send}>
        <Send size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>}
  </div>;
}
