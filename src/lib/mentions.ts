import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { isImeComposing } from '../utils';
import { activeOptionIndex, adjacentOption } from './option-list';
import { isMindMapAnchor } from './mind-map-context';
import type { ThoughtNode } from '../types';

// A mention binds a stable node ID independently of the readable title.
const queryAtCaret = /@([^@\s「」]{0,30})$/;
const closed = { query: null, activeId: null };

export interface Mention { nodeId: string; title: string }

export function nodeMentionTitle(n: ThoughtNode): string {
  return (n.data.question.trim() || n.data.response.trim()).replace(/\s+/g, ' ').slice(0, 40) || '—';
}

/** Shared mention state for one ask box. */
export function useMentions(selfNodeId?: string) {
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [{ query, activeId }, setMenu] = useState<{ query: string | null; activeId: string | null }>(closed);
  const anchorRef = useRef<HTMLTextAreaElement | null>(null);
  const bindAnchor = useCallback((el: HTMLTextAreaElement | null) => { anchorRef.current = el; }, []);
  const nextCaret = useRef<number | null>(null);
  const listId = useId();
  const setActiveId = (id: string) => setMenu(menu => menu.activeId === id ? menu : { ...menu, activeId: id });
  const nodes = useStore(s => s.nodes);
  const edges = useStore(s => s.edges);
  const candidates = useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    return nodes.filter(n => n.id !== selfNodeId && n.data.stepKind !== 'frame'
      && (!n.data.mindMap || isMindMapAnchor(n, edges))
      && (n.data.question || n.data.response)
      && !mentions.some(x => x.nodeId === n.id)
      && (!q || n.data.question.toLowerCase().includes(q) || n.data.response.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [nodes, edges, query, selfNodeId, mentions]);

  // The highlighted option, screen reader and activation use the same item.
  const active = activeOptionIndex(candidates, activeId, node => node.id);
  const inputProps = {
    'aria-autocomplete': 'list' as const,
    onSelect(event: React.SyntheticEvent<HTMLTextAreaElement>) {
      const { value, selectionStart, selectionEnd } = event.currentTarget;
      // Selection may follow Escape or Tab in the same event. Only typing
      // can reopen the picker after it has been dismissed.
      const next = selectionStart === selectionEnd ? value.slice(0, selectionStart).match(queryAtCaret)?.[1] : null;
      setMenu(menu => menu.query === null || next === menu.query ? menu : closed);
    },
    'aria-controls': candidates.length ? listId : undefined,
    'aria-activedescendant': candidates.length ? listId + '-' + active : undefined,
  };
  useLayoutEffect(() => {
    const caret = nextCaret.current;
    nextCaret.current = null;
    const input = anchorRef.current;
    if (!input || caret === null) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(caret, caret);
  }, [mentions]);

  /** Call from onChange with the fresh text — tracks the trailing @query
      under the caret to drive the picker. */
  const track = useCallback((text: string, caret: number) => {
    const next = text.slice(0, caret).match(queryAtCaret)?.[1] ?? null;
    // Selection events can follow navigation keys without changing the query.
    setMenu(menu => next === menu.query ? menu : { query: next, activeId: null });
  }, []);

  const close = useCallback(() => setMenu(closed), []);
  const remove = useCallback((nodeId: string) => {
    setMentions((prev) => prev.filter((x) => x.nodeId !== nodeId));
  }, []);
  const clear = useCallback(() => { setMentions([]); setMenu(closed); }, []);

  /** Replace the trailing @query with the readable marker and attach the chip. */
  const pick = useCallback((node: ThoughtNode, text: string, setText: (v: string) => void) => {
    const title = nodeMentionTitle(node);
    const el = anchorRef.current;
    const caret = el ? el.selectionStart : text.length;
    const prefix = text.slice(0, caret);
    if (prefix.match(queryAtCaret)?.[1] !== query || (el && el.selectionEnd !== caret)) { setMenu(closed); return; }
    const before = prefix.slice(0, prefix.lastIndexOf('@')) + `@「${title}」`;
    nextCaret.current = before.length;
    setText(before + text.slice(caret));
    setMentions((prev) => (prev.some((x) => x.nodeId === node.id) ? prev : [...prev, { nodeId: node.id, title }]));
    setMenu(closed);
  }, [query]);

  function invokeKey(e: React.KeyboardEvent, text: string, setText: (text: string) => void) {
    if (query === null) return false;
    if (isImeComposing(e)) return true;
    if (!candidates.length || (e.key === 'Tab' && e.shiftKey)) {
      if (e.key === 'Tab' || e.key === 'Escape') close();
      return false;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return true; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveId(candidates[adjacentOption(active, candidates.length, e.key, 'wrap')].id);
      return true;
    }
    if (e.key !== 'Enter' && e.key !== 'Tab') return false;
    e.preventDefault();
    pick(candidates[active], text, setText);
    return true;
  }

  return { mentions, query, track, close, remove, clear, pick, anchorRef, bindAnchor, invokeKey,
    candidates, active, setActiveId, listId, inputProps };
}

export type MentionState = ReturnType<typeof useMentions>;
