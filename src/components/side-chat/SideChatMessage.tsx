import type { ComponentProps, ReactNode } from 'react';
import type { Highlight } from '../../types';
import { AnswerMarkdown } from '../Markdown';
import { renderQuestionBubble } from '../QuestionBubble';

export function SideChatQuestion({ text, base, highlights, children }: {
  text: string; base?: string; highlights?: Highlight[]; children?: ReactNode;
}) {
  return <div className="conversation-question">
    {children}
    {text && renderQuestionBubble({ text, base, highlights, canvas: true, diagrams: 'render' })}
  </div>;
}

// Only the host knows the turn ID. Side panels can display diagrams in place.
export function SideChatAnswer({ source, ...attributes }: { source: ComponentProps<typeof AnswerMarkdown> }) {
  return <div {...attributes} data-cursor="text" aria-busy={source.data?.isLoading || source.streaming || undefined}
    className="conversation-answer markdown-body text-body text-ink nopan nodrag">
    <AnswerMarkdown {...source} />
  </div>;
}
