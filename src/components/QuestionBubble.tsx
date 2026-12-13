import type { MouseEventHandler } from 'react';
import type { Highlight } from '../types';
import { Markdown } from './Markdown';

export function renderQuestionBubble({ text, draft, base, highlights, penActive, canvas, className, onDoubleClick }: {
  text: string;
  draft?: { text: string; label: string };
  base?: string;
  highlights: Highlight[];
  penActive: boolean;
  canvas?: boolean;
  className: string;
  onDoubleClick: MouseEventHandler<HTMLDivElement>;
}) {
  const content = draft?.text ?? text;
  return <div data-conversation-user-message data-highlight-turn={draft ? undefined : 'question'}
    data-export-saved-question={draft ? text : undefined}
    data-highlighter-active={(!draft && penActive) || undefined} data-cursor="text"
    className={className} onDoubleClick={event => {
      event.stopPropagation();
      if (draft || !penActive) onDoubleClick(event);
    }}>
    {draft && <div className="text-meta text-ink-muted" data-question-draft-label>{draft.label}</div>}
    {content && <Markdown base={base} diagrams={canvas ? 'placeholder' : 'render'} preserveListNumbers
      highlights={draft ? undefined : highlights}>{content}</Markdown>}
  </div>;
}
