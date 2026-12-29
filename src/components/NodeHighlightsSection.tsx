import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Scissors, Tag, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { fmt, useT } from '../i18n';
import { isViewerMode } from '../lib/viewer';
import { inVisualFrame } from '../lib/visual-frame';
import { useUiStore } from '../lib/ui-store';
import { useHighlightBranches, usePassageLayout } from '../lib/use-highlight-list';
import { SettingsIcon } from '../lib/ui-icons';
import type { useTextHighlighter } from '../lib/use-text-highlighter';
import type { Highlight } from '../types';
import { isImeComposing } from '../utils';
import { HighlightBranchLink } from './HighlightBranchLink';
import HighlighterButton from './ui/HighlighterButton';
import './NodeHighlightsSection.css';

// A single selection can span several Markdown nodes. Follow the saved IDs
// across this card and its reading panel, including when the list is folded.
function useHighlightPairing(nodeId: string, highlights: Highlight[]) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const surface = section.current?.closest('.conversation-node-content, .focus-panel-content');
    if (!surface || !highlights.length) return;
    const owner = '[data-highlight-owner="' + CSS.escape(nodeId) + '"]';
    let paired: Element[] = [];
    const clear = () => {
      for (const el of paired) el.removeAttribute('data-highlight-paired');
      paired = [];
    };
    const update = (event: Event) => {
      const target = event.target instanceof Element && event.target.closest<HTMLElement>('[data-highlight-ids]');
      if (!target || (event instanceof PointerEvent && event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return;
      clear();
      if (event.type === 'pointerout' || event.type === 'focusout') return;
      const ids = target.dataset.highlightIds?.split(' ');
      if (!ids) return;
      const selector = ids.map(id => '[data-highlight-ids~="' + CSS.escape(id) + '"]').join(',');
      for (const header of surface.ownerDocument.querySelectorAll(owner)) {
        const view = header.closest('.conversation-node-content, .focus-panel-content');
        if (view) paired.push(...view.querySelectorAll(selector));
      }
      for (const el of paired) el.setAttribute('data-highlight-paired', '');
    };
    const events = ['pointerover', 'pointerout', 'focusin', 'focusout'];
    for (const name of events) surface.addEventListener(name, update);
    return () => {
      for (const name of events) surface.removeEventListener(name, update);
      clear();
    };
  }, [nodeId, highlights]);
  return section;
}

export function HighlightExcerpt({ text, number, onLocate, locateLabel }: {
  text: string; number: number; onLocate?: () => void; locateLabel?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const pendingToggle = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const t = useT();
  useLayoutEffect(() => {
    // Scroll only the list. Keep the start of a very long passage in view
    // when it grows, and return to the same row when it folds.
    const row = pendingToggle.current?.closest('li');
    pendingToggle.current = null;
    const list = row?.parentElement;
    if (!row || !list) return;
    const bottom = row.offsetTop + row.offsetHeight;
    list.scrollTop = Math.min(row.offsetTop, Math.max(list.scrollTop, bottom - list.clientHeight));
  }, [expanded]);
  const toggle = <span key="toggle" className="node-highlight-toggle">
    <button type="button" aria-expanded={expanded} aria-controls={id}
      aria-label={fmt(t(expanded ? 'highlight.collapsePassage' : 'highlight.expandPassage'), { n: number })}
      onClick={event => {
        event.stopPropagation();
        pendingToggle.current = event.currentTarget;
        setExpanded(value => !value);
      }}>
      {t(expanded ? 'highlight.collapse' : 'highlight.expand')}<ChevronDown size={12} aria-hidden />
    </button>
  </span>;
  // Keep the excerpt inline so it wraps around the last-line disclosure.
  const passage = onLocate ? <span key="text" id={id} role="button" tabIndex={0}
    aria-label={locateLabel && locateLabel + ' · ' + text} data-tooltip={locateLabel}
    onClick={event => { event.stopPropagation(); onLocate(); }}
    onKeyDown={event => {
      if (isImeComposing(event) || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onLocate();
    }}>{text}</span> : <span key="text" id={id}>{text}</span>;
  return <div className="node-highlight-text">
    <div className="node-highlight-passage" data-expanded={expanded || undefined}>
      {expanded ? [passage, toggle] : [toggle, passage]}
    </div>
  </div>;
}

export default function NodeHighlightsSection({ nodeId, highlights, highlightMode, highlighter, canHighlight, disclosure }: {
  disclosure?: { open: boolean; toggle: () => void };
  nodeId: string;
  highlights: Highlight[];
  highlightMode: 'off' | 'tag' | 'filter';
  highlighter: ReturnType<typeof useTextHighlighter>;
  canHighlight: boolean;
}) {
  const [localOpen, setOpen] = useState(false);
  const open = disclosure?.open ?? localOpen;
  const section = useHighlightPairing(nodeId, highlights);
  const branches = useHighlightBranches(nodeId, open && highlights.length > 0);
  const list = usePassageLayout(open, highlights, branches);
  const contentId = useId();
  const removeHighlight = useStore(s => s.removeHighlight);
  const setHighlightMode = useStore(s => s.setHighlightMode);
  const t = useT();

  return <section ref={section} className="node-highlights nodrag nopan" aria-label={t('highlight.title')}
    data-node-highlights data-highlight-owner={nodeId}>
    <div data-disclosure-row className="node-highlights-header">
      <button type="button" className="node-metadata-toggle" data-disclosure="section"
        data-tooltip={t('highlight.title')} data-tooltip-overflow onClick={disclosure?.toggle ?? (() => setOpen(value => !value))}
        aria-expanded={open} aria-controls={contentId} data-highlight-disclosure>
        <ChevronRight data-disclosure-indicator size={12} aria-hidden />
        <span data-disclosure-label>{t('highlight.title')}</span>
        {highlights.length > 0 && <span data-disclosure-meta className="tabular-nums">({highlights.length})</span>}
      </button>
      {open && !isViewerMode && !inVisualFrame() && <button type="button" data-button="quiet" data-highlight-prompt-settings
        aria-label={t('highlight.branchPrompt')} data-tooltip={t('highlight.branchPrompt')} data-tooltip-icon-only
        aria-haspopup="dialog" onClick={() => useUiStore.getState().setApiKeyModalOpen(true, 'highlights')}>
        <SettingsIcon size={14} strokeWidth={1.75} aria-hidden /><span data-button-label>{t('highlight.branchPrompt')}</span>
      </button>}
      {!isViewerMode && <HighlighterButton active={highlighter.active} onClick={highlighter.toggle}
        buttonRef={highlighter.buttonRef} disabled={!canHighlight} className="w-8 h-8 shrink-0" />}
    </div>
    <div id={contentId} className="node-highlights-content nowheel" hidden={!open} data-highlight-list>
      {open && highlights.length > 0 && <ul ref={list} className="node-highlight-list">
        {highlights.map((highlight, index) => <li key={highlight.id} className="node-highlight-item"
          data-highlight-ids={encodeURIComponent(highlight.id)}>
          <span className="node-highlight-number" aria-hidden>{String(index + 1).padStart(2, '0')}</span>
          <HighlightExcerpt text={highlight.text} number={index + 1} />
          {branches.has(highlight.id) && <HighlightBranchLink targets={branches.get(highlight.id)} number={index + 1} />}
          {!isViewerMode && <button type="button" onClick={() => removeHighlight(nodeId, highlight.id)}
            className="object-action-danger rounded-control w-7 h-7 shrink-0 flex items-center justify-center"
            aria-label={t('actions.deleteHighlight')}>
            <Trash2 size={14} strokeWidth={1.75} />
          </button>}
        </li>)}
      </ul>}
      <div className="node-highlight-modes" data-action-group="tool">
        {([
          { mode: 'off', Icon: BookOpen, label: t('highlight.modeRead') },
          { mode: 'tag', Icon: Tag, label: t('highlight.modeTag') },
          { mode: 'filter', Icon: Scissors, label: t('highlight.modeFilter') },
        ] as const).map(({ mode, Icon, label }) => <button key={mode} type="button"
          onClick={() => setHighlightMode(nodeId, mode)} disabled={isViewerMode}
          aria-pressed={highlightMode === mode} data-button="quiet">
          <Icon size={14} strokeWidth={1.75} />{label}
        </button>)}
      </div>
    </div>
  </section>;
}
