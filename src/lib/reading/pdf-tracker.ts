import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { useProjects, beforeSwitchHooks } from '../../store/projects';
import { isViewerMode } from '../viewer-mode';
import { useDismissableLayer } from '../use-dismissable-layer';
import { readingSource } from './sources';
import { createGestureEngine, type GestureEngine, type Paper, type PdfBook } from './pdf-gestures.js';

// Only rendering preferences belong to this browser. Progress and activity
// follow the project's existing per-document reading records.
const prefix = 'thoughtdag.pdf.appearance.';
function pref<T>(key: string, fallback: T): T {
  try {
    const stored = JSON.parse(localStorage.getItem(prefix + key) ?? 'null');
    return stored != null && typeof stored === typeof fallback ? stored : fallback;
  } catch { return fallback; }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)); } catch { /* In-memory display still works. */ }
}
function canRecord(book: PdfBook) {
  const project = useProjects.getState();
  return !isViewerMode && !project.switching && book.project === project.activeId && !useStore.getState().readingRecords[book.key]?.paused;
}
let engine: GestureEngine | undefined;
let users = 0;
const pause = async () => { engine?.pauseReading(); };

export const pdfReview = {
  pref, save,
  view: (id: string, detail: boolean, file?: string) => engine?.view(id, detail, file),
  open: (v: Paper) => engine?.open(v),
  close: (v: Paper, restoreFocus = true) => engine?.close(v, restoreFocus),
  pageAt: (v: Paper, y: number) => engine?.pageAt(v, y),
  visible: (v: Paper) => engine?.visible(v),
  sync: (v: Paper) => engine?.sync(v),
  entries: (v: Paper) => engine?.entries(v) ?? Promise.resolve([]),
  indexPage: (layer: HTMLElement) => engine!.indexPage(layer),
};

export const recordPdfInk: GestureEngine['annotate'] = (el, pages, range) => engine?.annotate(el, pages, range);

// Only a mounted, local, editable PDF owns listeners. Several visible nodes
// and the detail reader share one active gesture and one keyboard scope.
export function usePdfReading(root: RefObject<HTMLDivElement | null>, nodeId: string, file: string, detail: boolean,
  enabled: boolean, text?: string, numPages?: number) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState(false);
  const language = useI18n(s => s.lang);
  const project = useProjects(s => s.activeId);
  useDismissableLayer({ open: enabled && selection, refs: [root], dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => { if (root.current) engine?.dismiss(root.current); } });
  useLayoutEffect(() => {
    const el = root.current;
    if (!enabled || !el || !toolbar.current || isViewerMode) return;
    const node = useStore.getState().nodes.find(n => n.id === nodeId);
    const attachment = node?.data.attachments?.find(a => a.id === file && a.type === 'application/pdf');
    if (!node || node.data.archived || !attachment || attachment.documentFrozen) return;
    const source = readingSource(nodeId, node.data, attachment);
    if (!engine) {
      engine = createGestureEngine({ pref, save, canRecord, language });
      beforeSwitchHooks.push(pause);
    }
    users++;
    const zoom = Number(el.querySelector<HTMLElement>('[data-pdf-zoom]')?.dataset.pdfZoom ?? 100) / 100;
    const unmount = engine.mount({el, toolbar: toolbar.current, source, project, detail, onSelection: setSelection, zoom});
    return () => {
      unmount();
      if (--users === 0) {
        engine?.dispose();
        engine = undefined;
        const idx = beforeSwitchHooks.indexOf(pause);
        if (idx >= 0) beforeSwitchHooks.splice(idx, 1);
      }
    };
  }, [root, enabled, nodeId, file, detail, language, project, text, numPages]);
  return toolbar;
}
