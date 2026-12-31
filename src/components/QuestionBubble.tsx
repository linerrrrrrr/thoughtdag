import type { MouseEventHandler, ReactNode, RefObject } from 'react';
import type { Highlight } from '../types';
import { Markdown } from './Markdown';

export function renderQuestionBubble({ text, draft, branch, base, highlights, penActive, canvas, diagrams, className, onDoubleClick }: {
  text: string;
  draft?: { text: string; label: string };
  branch?: { edgeId: string; content: ReactNode; onEdit?: () => void; buttonRef: RefObject<HTMLButtonElement | null> };
  base?: string;
  highlights?: Highlight[];
  penActive?: boolean;
  canvas?: boolean;
  diagrams?: 'placeholder' | 'render';
  className?: string;
  onDoubleClick?: MouseEventHandler<HTMLDivElement>;
}) {
  const content = draft?.text ?? text;
  const presentation = canvas ? 'conversation-user-message question-md markdown-body nowheel nopan'
    : 'focus-user-message question-md markdown-body text-body text-ink';
  if (branch) {
    if (!branch.onEdit) return <div className={presentation} data-highlight-branch-for={branch.edgeId}>{branch.content}</div>;
    return <button type="button" ref={branch.buttonRef} className={presentation} data-highlight-branch-for={branch.edgeId}
      onDoubleClick={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); branch.onEdit?.(); }}>{branch.content}</button>;
  }
  return <div data-conversation-user-message data-type-surface="node-prose" data-highlight-turn={draft ? undefined : 'question'}
    data-export-saved-question={draft ? text : undefined}
    data-highlighter-active={(!draft && penActive) || undefined} data-cursor="text"
    className={className ? presentation + ' ' + className : presentation} onDoubleClick={event => {
      event.stopPropagation();
      if (draft || !penActive) onDoubleClick?.(event);
    }}>
    {draft && <div className="text-meta text-ink-muted" data-question-draft-label>{draft.label}</div>}
    {content && <Markdown chat base={base} diagrams={diagrams ?? (canvas ? 'placeholder' : 'render')} preserveQuestionLayout
      highlights={draft ? undefined : highlights}>{content}</Markdown>}
  </div>;
}
