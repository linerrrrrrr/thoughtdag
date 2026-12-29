import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useCanvasToolCard } from '../lib/use-canvas-tool-card';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { Archive, Search, X } from 'lucide-react';
import { nodeKindIcons } from '../lib/content-icons';
import { useStore } from '../store';
import { useUiStore } from '../lib/ui-store';
import { searchCanvas, type SearchHit } from '../lib/canvas-search';
import { activeOptionIndex, adjacentOption, useOptionScroll } from '../lib/option-list';
import { prefersReducedMotion } from '../lib/motion';
import { getNodeNameSource } from '../lib/node-display-name';
import { isImeComposing } from '../utils';
import { useT, fmt } from '../i18n';
import './SearchBar.css';

// The canvas searchlight (Cmd+F, or the toolbar icon). Exact search over
// everything a node remembers — questions, active answers, Markdown node bodies,
// highlights, link titles, attachment names, plaque summaries — rendered as
// BOTH a result list and a canvas filter: hits stay lit, the rest dims out,
// so the search sharpens the map instead of teleporting past it. Picking a
// result locates its node. Only a matching open panel can scroll to the hit.

const SHOW_LIMIT = 50;

export default function SearchBar({
  open: requestedOpen,
  onClose,
  onLocate,
}: {
  open: boolean;
  onClose: () => void;
  onLocate: (nodeId: string) => void;
}) {
  const t = useT();
  const hintId = useId();
  const open = useCanvasToolCard('search', requestedOpen, onClose);
  const position = useCanvasPanelPosition(open, 'right');
  const nodes = useStore((s) => s.nodes);
  const setHitIds = useUiStore((s) => s.setSearchHitIds);
  const [query, setQuery] = useState('');
  const [paintQuery, setPaintQuery] = useState('');
  const listId = useId();
  const [activeId, setActiveId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [layerRef], onDismiss: onClose, dismissOnOutside: false });

  // Reset on open (render-time state sync, no effect cascade)
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) { setQuery(''); setPaintQuery(''); setActiveId(null); }
  }
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Resolve keyboard input and the displayed rows from the same query.
  // Only the expensive repaint of the whole graph waits for a typing pause.
  const matches = useMemo(() => open ? searchCanvas(nodes, query) : [], [open, nodes, query]);
  const options = matches.slice(0, SHOW_LIMIT);
  const cursor = activeOptionIndex(options, activeId, hit => hit.nodeId);
  const list = useOptionScroll<HTMLUListElement>(cursor, options[cursor]?.nodeId);
  useEffect(() => {
    // Only typing restarts the delay. Streaming and dragging can update nodes
    // every frame and must not postpone highlighting indefinitely.
    if (!open || !query.trim() || paintQuery === query) return;
    const timer = window.setTimeout(() => setPaintQuery(query), 120);
    return () => window.clearTimeout(timer);
  }, [open, query, paintQuery]);
  useEffect(() => {
    if (!open || !query.trim()) { setHitIds(null); return; }
    if (paintQuery !== query) return;
    const previous = useUiStore.getState().searchHitIds;
    if (previous?.size === matches.length && matches.every(m => previous.has(m.nodeId))) return;
    setHitIds(new Set(matches.map(m => m.nodeId)));
  }, [open, query, paintQuery, matches, setHitIds]);
  useEffect(() => () => setHitIds(null), [setHitIds]);

  if (!open) return null;

  const locate = (hit: SearchHit) => {
    onLocate(hit.nodeId);
    const panel = document.querySelector<HTMLElement>('[data-focus-panel]');
    const q = query.trim().toLowerCase();
    if (!panel || panel.dataset.focusNodeId !== hit.nodeId || !q) return;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    let text: Node | null;
    while ((text = walker.nextNode())) {
      const el = text.parentElement;
      if (!text.textContent?.toLowerCase().includes(q) || !el || el.closest('[inert], [hidden], [aria-hidden="true"]')) continue;
      const reduced = prefersReducedMotion();
      el.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
      if (!reduced) el.animate(
        [{ backgroundColor: 'color-mix(in srgb, var(--color-accent) 22%, transparent)' }, { backgroundColor: 'transparent' }],
        { duration: 1800, easing: 'ease-out' },
      );
      break;
    }
  };

  return (
    <div ref={layerRef} id="canvas-search-panel" data-editor-frame="field" className="canvas-tool-panel canvas-search-panel flex flex-col" style={position} data-canvas-search>
      <div className="min-h-0 flex flex-col">
        <div className="canvas-search-row text-control">
          <label className="canvas-search-field" data-cursor="text">
            <Search size={15} strokeWidth={1.75} className="text-ink-faint shrink-0" />
            <input data-editor="embedded"
              ref={inputRef}
              type="text"
              value={query}
              onChange={e => { setQuery(e.target.value); setActiveId(null); }}
              onKeyDown={e => {
                if (isImeComposing(e) || !options.length) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const next = adjacentOption(cursor, options.length, e.key, 'stop');
                  setActiveId(options[next].nodeId);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  locate(options[cursor]);
                }
              }}
              role="combobox" aria-autocomplete="list"
              aria-expanded={options.length > 0}
              aria-controls={options.length ? listId : undefined}
              aria-activedescendant={options.length ? listId + '-' + cursor : undefined}
              placeholder={t('search.placeholder')}
              aria-label={t('search.inputLabel')}
              aria-describedby={matches.length > 0 ? hintId : undefined}
              className="canvas-search-input"
              data-search-input
            />
            {query && (
              <span className="text-control text-ink-faint shrink-0">
                {fmt(t('search.count'), { n: matches.length })}
              </span>
            )}
          </label>
          <button type="button" onClick={onClose} aria-label={t('common.close')} data-button="quiet" data-icon-only>
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>

        {matches.length > 0 && (
          <ul ref={list} id={listId} role="listbox" aria-label={t('search.inputLabel')}
            className="relative border-t border-line/60 min-h-0 max-h-72 overflow-y-auto py-1">
            {options.map((m, i) => {
              const Icon = nodeKindIcons[m.kind];
              const node = nodes.find((n) => n.id === m.nodeId);
              const title = getNodeNameSource(node?.data ?? {}, m.snippet || t('ctx.unnamedNode'));
              return (
                <li key={m.nodeId} role="presentation" data-search-result={m.nodeId}>
                  <button type="button" id={listId + '-' + i} role="option" aria-selected={i === cursor} tabIndex={i === cursor ? 0 : -1}
                    onMouseDown={event => { if (document.activeElement === inputRef.current) event.preventDefault(); }}
                    onClick={() => { setActiveId(m.nodeId); locate(m); }}
                    onFocus={() => setActiveId(m.nodeId)}
                    onKeyDown={event => {
                      if (isImeComposing(event) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                      event.preventDefault();
                      const next = adjacentOption(i, options.length, event.key, 'stop');
                      document.getElementById(listId + '-' + next)?.focus({ preventScroll: true });
                    }}
                    onPointerMove={() => {
                      if (!list.current?.contains(document.activeElement)) setActiveId(m.nodeId);
                    }}
                    className={`w-full text-left px-4 py-2 transition-colors ${i === cursor ? 'bg-accent/8' : ''} ${m.archived ? 'opacity-55' : ''}`}
                    data-search-hit-row data-tooltip={title} data-tooltip-overflow
                  >
                    <p className={`text-control font-medium truncate flex items-center gap-1.5 ${i === cursor ? 'text-accent' : 'text-ink'}`}>
                      <Icon size={12} strokeWidth={1.75} className="text-ink-faint shrink-0" />
                      <span data-search-result-title className="truncate flex-1 min-w-0">{title}</span>
                      {m.archived && <Archive size={11} strokeWidth={1.75} className="text-ink-faint shrink-0" />}
                      {m.count > 1 && <span className="text-meta text-ink-faint font-normal shrink-0">×{m.count}</span>}
                    </p>
                    <p className="text-control text-ink-faint mt-0.5 break-all">
                      {m.snippet.slice(0, m.matchStart)}
                      <mark className="bg-accent/20 text-accent rounded-tag px-px">
                        {m.snippet.slice(m.matchStart, m.matchStart + m.matchLen)}
                      </mark>
                      {m.snippet.slice(m.matchStart + m.matchLen)}
                    </p>
                  </button>
                </li>
              );
            })}
            {matches.length > SHOW_LIMIT && (
              <li role="presentation" className="px-4 py-2 text-control text-ink-faint">{fmt(t('search.more'), { n: matches.length - SHOW_LIMIT })}</li>
            )}
          </ul>
        )}
        {matches.length > 0 && <p id={hintId} className="canvas-search-hint" data-search-keyboard-hint>{t('search.keyboardHint')}</p>}
      </div>
    </div>
  );
}
