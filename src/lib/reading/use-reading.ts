import { useEffect, useState, type RefObject } from 'react';
import { create } from 'zustand';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { useDismissableLayer } from '../use-dismissable-layer';
import { isViewerMode } from '../viewer-mode';
import { readPdfTextSelection } from '../pdf-text-selection';
import { findPassage, sourceRef, recordKey, type Quote, type ReadKind, type ReadingSource } from './model';
import { rangeQuote, readQuotes } from './records';
import { t } from '../../i18n';
import { toast, useUiStore } from '../ui-store';
import { findSource, readingSource } from './sources';
import { pointRange } from './range';
import { observeNativeSelection } from './native-selection';
import type { DraftReads } from './edited-text';

/** This is a temporary reading tool. Only one material owns the cursor. */
export const useReadingMode = create<{ key: string | null }>(() => ({ key: null }));
export function readingKey(nodeId: string, fileId?: string) {
  return JSON.stringify([useProjects.getState().activeId, nodeId, fileId]);
}

export function openQuote(quote: Quote) {
  const state = useStore.getState();
  if (!findSource(state.nodes, quote)) return toast('info', t('reading.changed'));
  if (!state.readingRecords[recordKey(quote)]?.paused) {
    useReadingMode.setState({ key: readingKey(quote.nodeId, quote.fileId) });
  }
  useUiStore.getState().setReaderNodeId(quote.nodeId, {
    attachmentId: quote.fileId, page: quote.page, videoTime: quote.time, passageText: quote.text, passageStart: quote.start,
  });
}

/** A canvas transform enlarges the bitmap without changing its CSS width.
 * Sample once after the shared zoom settles. No subscriptions for idle nodes,
 * frozen files or reader panels, and no work per pan or wheel event. */
export function useReadingPageScale(viewport: RefObject<HTMLElement | null>, active: boolean) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const view = viewport.current;
    const canvas = active && view?.closest('.react-flow');
    if (!canvas || !view) return;
    const sample = () => {
      if (canvas.hasAttribute('data-reading-zoom-pending') || !view.offsetWidth) return;
      const ratio = view.getBoundingClientRect().width / view.offsetWidth * (window.devicePixelRatio || 1);
      setScale(Math.min(3.5, Math.max(1, Math.ceil((ratio - .01) * 4) / 4)));
    };
    const observer = new MutationObserver(sample);
    observer.observe(canvas, { attributes: true, attributeFilter: ['data-reading-zoom-pending'] });
    window.addEventListener('resize', sample);
    sample();
    return () => { observer.disconnect(); window.removeEventListener('resize', sample); };
  }, [viewport, active]);
  return active ? scale : 1;
}

export function pdfQuotes(source: ReadingSource, pages: { page: number; text?: string }[], range?: Range) {
  return pages.flatMap<Quote>(({ page, text }) => !text?.trim() ? [] : [
    range && pages.length === 1 ? rangeQuote(source, range, text, page)
      : { ...sourceRef(source), text, page, start: findPassage(source, text, page) },
  ]);
}

export function useNativeReading(root: RefObject<HTMLElement | null>, nodeId: string, fileId: string | undefined,
  selector: string, enabled: boolean, draft?: () => DraftReads) {
  const project = useProjects.getState().activeId;
  useEffect(() => {
    if (!enabled || !root.current || isViewerMode) return;
    return observeNativeSelection(root.current, nodeId, fileId, selector, draft?.());
  }, [root, nodeId, fileId, selector, enabled, draft, project]);
}

/** Confine observation to the mounted reading surface. No document-wide mouse
 * listener, coordinates, raw key stream or passive page views are persisted. */
export function useReadingGestures(root: RefObject<HTMLElement | null>, nodeId: string, fileId: string | undefined,
  selector: string, enabled: boolean, pen = false) {
  const key = readingKey(nodeId, fileId);
  const selected = useReadingMode(s => s.key === key);
  const active = enabled && (selected || pen) && !isViewerMode;
  useNativeReading(root, nodeId, fileId, selector, enabled && !active);
  useDismissableLayer({ open: active && selected && !pen, refs: [root], dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => useReadingMode.setState({ key: null }) });
  useEffect(() => {
    const el = root.current;
    if (!el || !active) return;
    const surface = el.closest('.react-flow__node') ? 'node' : 'detail';
    const owner = useProjects.getState().activeId;
    const source = () => {
      const node = useStore.getState().nodes.find(n => n.id === nodeId);
      const file = node?.data.attachments?.find(f => f.id === fileId);
      if (!node || (fileId && !file) || owner !== useProjects.getState().activeId) return;
      const index = readingSource(nodeId, node.data, file);
      return useStore.getState().readingRecords[recordKey(index)]?.paused ? undefined : index;
    };
    const scope = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('button,textarea,input,select,a,video')) return;
      const body = event.target.closest<HTMLElement>(selector);
      if (body && el.contains(body)) return body;
    };
    let press: { time: number; x: number; y: number; body: HTMLElement } | undefined;
    let hover: { at: number; x: number; y: number; quote?: Quote } | undefined;
    let timer = 0;
    const endHover = () => {
      clearTimeout(timer);
      if (hover?.quote && owner === useProjects.getState().activeId) {
        readQuotes([hover.quote], 'dwell', Math.min(30000, performance.now() - hover.at));
      }
      hover = undefined;
    };
    const move = (event: PointerEvent) => {
      if (press || event.buttons || document.hidden || event.pointerType === 'touch') return;
      if (hover && Math.hypot(hover.x - event.clientX, hover.y - event.clientY) < 6) return;
      endHover();
      const body = scope(event);
      if (!body) return;
      hover = { at: performance.now(), x: event.clientX, y: event.clientY };
      timer = window.setTimeout(() => {
        const range = pointRange(event, body, true);
        const index = range && source();
        if (!range || !index || !hover || document.hidden) return;
        const page = Number(body.closest<HTMLElement>('[data-page]')?.dataset.page) || undefined;
        hover.quote = rangeQuote(index, range, range.toString().trim(), page);
      }, 1200);
    };
    const down = (event: PointerEvent) => {
      endHover();
      const body = scope(event);
      press = body && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey
        ? { time: performance.now(), x: event.clientX, y: event.clientY, body } : undefined;
      // A second sweep over the same passage starts a fresh selection, even
      // when the initial glyph is still inside the previous selection.
      const selection = window.getSelection();
      if (press && selection?.rangeCount && !selection.isCollapsed && el.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        selection.removeAllRanges();
      }
    };
    const up = (event: MouseEvent) => {
      const start = press;
      press = undefined;
      if (!start || event.button !== 0 || !scope(event) || document.hidden) return;
      const selection = window.getSelection();
      if (!selection) return;
      const ms = Math.min(30000, performance.now() - start.time);
      let kind: ReadKind = 'drag';
      let range = !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : undefined;
      if (!range && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) {
        kind = ms >= 450 ? 'hold' : 'click';
        range = pointRange(event, start.body, kind === 'hold');
        if (!range) return;
        selection.removeAllRanges();
        selection.addRange(range);
      }
      // The original highlighter commits and records its own range exactly once.
      if (pen || !range || !el.contains(range.commonAncestorContainer)) return;
      const index = source();
      if (!index) return;
      if (start.body.matches('.tdag-textlayer')) {
        readQuotes(pdfQuotes(index, readPdfTextSelection(el, range), range), kind, ms, surface);
      } else if (start.body.contains(range.commonAncestorContainer) && range.toString().trim()) {
        readQuotes([rangeQuote(index, range, range.toString().trim())], kind, ms, surface);
      }
    };
    const cancel = () => { press = undefined; endHover(); };
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointercancel', cancel);
    if (!pen) el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', endHover);
    el.addEventListener('scroll', endHover, true);
    el.addEventListener('mouseup', up, true);
    document.addEventListener('visibilitychange', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      cancel();
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', endHover);
      el.removeEventListener('scroll', endHover, true);
      el.removeEventListener('mouseup', up, true);
      document.removeEventListener('visibilitychange', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, [root, active, nodeId, fileId, selector, pen]);
  return selected && enabled;
}
