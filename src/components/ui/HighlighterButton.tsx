import type { RefObject } from 'react';
import { Highlighter } from 'lucide-react';
import { useT } from '../../i18n';
import { focusedHtmlPage } from '../../lib/html-highlights';

export default function HighlighterButton({ active, onClick, buttonRef, className = '', disabled = false, showLabel = false }: {
  active: boolean;
  onClick: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
  disabled?: boolean;
  showLabel?: boolean;
}) {
  const t = useT();
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      data-highlighter-toggle
      aria-label={t('highlight.pen')}
      aria-description={t(active ? 'highlight.penActive' : 'highlight.penHint')}
      aria-pressed={active}
      onMouseDown={event => {
        // Keep the passage selected until click confirms the action.
        const selection = (focusedHtmlPage() ?? document).getSelection();
        if (event.button === 0 && selection?.isCollapsed === false) event.preventDefault();
      }}
      onClick={event => { event.stopPropagation(); onClick(); }}
      onDoubleClick={event => event.stopPropagation()}
      className={`highlighter-toggle nodrag nopan rounded-control flex items-center justify-center transition-colors disabled:opacity-40 ${className}`}
    >
      <Highlighter size={15} strokeWidth={1.75} />
      {showLabel && t('highlight.pen')}
    </button>
  );
}
