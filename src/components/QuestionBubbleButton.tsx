import type { RefObject } from 'react';
import { MessageCircle } from 'lucide-react';
import { showQuestionBubble } from '../lib/question-presentation';

export function QuestionBubbleButton({ nodeId, editButton, revealFullCard, label }: {
  nodeId: string;
  editButton: RefObject<HTMLButtonElement | null>;
  revealFullCard?: boolean;
  label: string;
}) {
  return <button type="button" className="question-presentation-action nodrag nopan" aria-label={label}
    data-show-question-bubble data-export-omit="edit" onMouseDown={event => event.preventDefault()}
    onClick={event => {
      event.stopPropagation();
      showQuestionBubble(nodeId, revealFullCard);
      requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
    }}>
    <MessageCircle size={16} strokeWidth={1.75} aria-hidden />
  </button>;
}
