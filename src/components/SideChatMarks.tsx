import { useLayoutEffect, useRef, useState } from 'react';
import { fmt, useT } from '../i18n';
import { chatReadingRoot, observeChatMarks, type PassageMark } from '../lib/side-chat-marks';
import { showThread, useChatRequest } from '../lib/side-chat-request';
import { isViewerMode } from '../lib/viewer';
import type { SideChatThread } from '../types';

export default function SideChatMarks({ nodeId, chats, reader = false }: {
  nodeId: string; chats: SideChatThread[]; reader?: boolean;
}) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const observer = useRef<ReturnType<typeof observeChatMarks> | null>(null);
  const [marks, setMarks] = useState<PassageMark[]>([]);
  const [preview, setPreview] = useState<string>();
  const active = useChatRequest(s => s.target?.nodeId === nodeId && !!s.target.reader === reader ? s.target.id : undefined);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    const view = observeChatMarks(el, chatReadingRoot(el), chats, setMarks);
    observer.current = view;
    return () => { view.dispose(); observer.current = null; };
  }, [chats]);
  useLayoutEffect(() => {
    observer.current?.paint(marks.some(mark => mark.chat.id === preview) ? preview : active);
  }, [chats, active, preview, marks]);

  if (isViewerMode) return null;
  return <div ref={layer} data-chat-marks={nodeId} data-chat-reader={reader || undefined}
    data-export-omit="run" data-type-surface={reader ? 'reading' : 'side-chat-reading'}
    className="absolute inset-0 pointer-events-none overflow-clip">
    {marks.map(({ chat, lines, key, page, bounds, drawing }) => {
      const first = lines[0];
      const text = (chat.turns[0]?.question || chat.passage).replace(/\s+/g, ' ');
      const title = fmt(t('sideChat.passage'), { text: text.length > 40 ? text.slice(0, 40) + '…' : text });
      return <button key={key} type="button" disabled={drawing} data-chat-mark={chat.id} data-chat-page={page || undefined}
        className="nodrag nopan absolute text-accent focus-visible:outline-2 focus-visible:outline-accent"
        style={{ left: first.left, top: first.y, width: first.width }} aria-label={title} data-tooltip={title} data-tooltip-trigger-only
        aria-expanded={active === chat.id} aria-controls={active === chat.id ? 'side-chat' : undefined}
        onMouseEnter={() => setPreview(chat.id)} onMouseLeave={() => setPreview(undefined)}
        onFocus={event => { event.stopPropagation(); if (event.currentTarget.matches(':focus-visible')) setPreview(chat.id); }}
        onBlur={() => setPreview(undefined)}
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          setPreview(undefined);
          if (active === chat.id) {
            document.querySelector<HTMLElement>('[data-side-chat-input]')?.focus({ preventScroll: true });
            return;
          }
          const column = layer.current?.parentElement?.getBoundingClientRect();
          showThread({ nodeId, id: chat.id, reader: reader ? { nodeId, text: chat.passage, bounds, column } : undefined }, event.currentTarget);
        }}>
        {lines.map(({ left, y, width }, index) =>
          <span key={index} aria-hidden data-chat-line style={{ left: left - first.left, top: y - first.y, width }}>
            {!index && <span className="side-chat-dots" />}
          </span>)}
      </button>;
    })}
  </div>;
}
