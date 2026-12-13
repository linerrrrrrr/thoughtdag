import { useLayoutEffect, useRef } from 'react';
import type { PromptGuidance } from '../../lib/prompt-queue/canvas-data';
import type { Highlight } from '../../types';
import { conversationHighlights } from '../../lib/highlight-match';
import { animateGuideBubble } from '../../lib/prompt-queue/motion';
import { renderQuestionBubble } from '../QuestionBubble';
import { SentQuestionAttachments } from '../QuestionAttachments';
import './PromptQueue.css';

export type GuidanceBubbleRecord = PromptGuidance;
const noEdit = () => undefined;

/** Receive only accepted records already scoped to this node, run and version.
 * Reuses the ordinary user-message renderer; no transport labels or API calls. */
export function GuidanceBubbles({ nodeId, records, base, canvas = true, highlights, penActive = false }: {
  nodeId: string;
  records: readonly GuidanceBubbleRecord[];
  base?: string;
  canvas?: boolean;
  highlights?: Highlight[];
  penActive?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const animations = records.flatMap(record => {
      if (Date.now() - Date.parse(record.receivedAt) > 1_000) return [];
      const bubble = container.current?.querySelector<HTMLElement>(`[data-prompt-guidance-turn="${CSS.escape(record.id)}"]`);
      if (!bubble) return [];
      return [animateGuideBubble(bubble, bubble.offsetWidth ? bubble.getBoundingClientRect().width / bubble.offsetWidth : 1)];
    });
    return () => animations.forEach(cancel => cancel());
  }, [records]);
  if (!records.length) return null;
  return <div ref={container} className="flex flex-col gap-related pt-related">{records.map(record => <div key={record.id} className="conversation-question prompt-queue-guidance-turn"
    data-prompt-guidance-turn={record.id} data-type-surface="conversation">
    {!!record.attachments.length && <SentQuestionAttachments nodeId={nodeId} files={record.attachments} snapshotKey={'guide:' + record.id} />}
    {record.text && renderQuestionBubble({ text: record.text, base, canvas, highlights: conversationHighlights(highlights, 'question', record.id), penActive,
      className: `${canvas ? 'conversation-user-message' : 'focus-user-message'} question-md markdown-body nowheel nopan`, onDoubleClick: noEdit })}
  </div>)}</div>;
}
