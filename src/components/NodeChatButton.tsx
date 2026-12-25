import { MessageCircleMore } from 'lucide-react';
import { showThread, useChatRequest } from '../lib/side-chat-request';
import { fmt, useT } from '../i18n';
import type { SideChatThread } from '../types';
import { useCanvasToolCards } from '../lib/use-canvas-tool-card';
import { isViewerMode } from '../lib/viewer';

/** Keep the entry in the same action group as the node reader. */
export default function NodeChatButton({ nodeId, chats }: { nodeId: string; chats: SideChatThread[] }) {
  const t = useT();
  const active = useChatRequest(s => s.target?.nodeId === nodeId);
  if (isViewerMode || !chats.length) return null;
  const title = fmt(t('sideChat.open'), { n: chats.length });
  return <button type="button" data-node-chats={nodeId} data-export-omit="run"
    aria-expanded={active} aria-label={title} data-tooltip={title} aria-controls={active ? 'side-chat' : undefined}
    className={`nodrag nopan inline-flex shrink-0 items-center justify-center w-7 h-7 rounded-control transition-colors focus-visible:outline-2 focus-visible:outline-accent ${active ? 'text-accent bg-accent/10' : 'text-ink-muted hover:text-accent hover:bg-wash'}`}
    onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()} onFocus={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation();
      if (active) { useCanvasToolCards.getState().active?.suspend(); return; }
      const { recent } = useChatRequest.getState();
      const last = (recent?.nodeId === nodeId && chats.find(c => c.id === recent.id)) || chats[chats.length - 1];
      showThread({ nodeId, id: last.id }, event.currentTarget);
    }}>
    <MessageCircleMore size={16} strokeWidth={1.75} aria-hidden />
  </button>;
}
