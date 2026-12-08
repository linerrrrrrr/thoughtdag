import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { SuperDoc } from 'superdoc';
import type { CommandId, SelectionCapture, SelectionSlice } from 'superdoc/ui';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Columns3,
  FileDown, Eraser, ImagePlus, IndentDecrease, IndentIncrease, Italic,
  Link2, List, ListOrdered, Loader2, Merge, Minus, MoveHorizontal, Paintbrush, Pilcrow, Plus, Redo2, Rows3, Save, Split,
  Sigma, Strikethrough, Table2, Trash2, Type, Underline, Undo2, X, type LucideIcon,
} from 'lucide-react';
import { useT, type MessageKey } from '../i18n';
import { toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { attachDocxHighlighter } from '../lib/docx-highlighter';
import { flushDocxAnnotations, hasPendingDocxAnnotations } from '../lib/docx-annotation-queue';
import { hasPendingDocxEquations } from '../lib/docx-equation-operations';
import { captureDocxEquation, docxEquationAtPoint, DocxEquationError, focusDocxEquationBoundary, hasSelectedDocxEquation, isDocxEquationElement, type DocxEquationCapture } from '../lib/docx-equation-native';
import { isDocxInputTarget } from '../lib/docx-input-boundary';
import { applyParagraphOperations, readDocxParagraphs, readDocxStyleCatalog } from '../lib/docx-paragraph';
import type { createDocxViewport } from '../lib/docx-viewport';
import DocxHighlighterButton from './DocxHighlighterButton';
import DocxParagraphPanel from './DocxParagraphPanel';
import './SuperDocToolbar.css';

const DocxEquationEditor = lazy(() => import('./DocxEquationEditor'));

type Props = {
  instance: SuperDoc;
  viewport: ReturnType<typeof createDocxViewport>;
  name: string;
  dirty: boolean;
  saving: boolean;
  canSave?: boolean;
  equationDraftKey: string;
  readerStatus?: ReactNode;
  onSave: () => void;
  onExport: () => void;
  onHide: () => void;
};

const TOGGLE_COMMANDS = new Set(['bold', 'italic', 'underline', 'strikethrough', 'bullet-list', 'numbered-list']);
const tabs = ['text', 'paragraph', 'insert'] as const;
type Tab = typeof tabs[number];
const lastPainterActivation = new WeakMap<SuperDoc, number>();

function useFormatScroll(tab: Tab) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    strip.scrollLeft = 0;
    const showEdges = () => {
      strip.toggleAttribute('data-can-left', strip.scrollLeft > 1);
      strip.toggleAttribute('data-can-right', strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1);
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth : 1;
      strip.scrollLeft += event.deltaY * unit;
      event.preventDefault();
    };
    showEdges();
    const observer = new ResizeObserver(showEdges);
    observer.observe(strip);
    if (strip.firstElementChild) observer.observe(strip.firstElementChild);
    strip.addEventListener('scroll', showEdges, { passive: true });
    strip.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      strip.removeEventListener('scroll', showEdges);
      strip.removeEventListener('wheel', wheel);
    };
  }, [tab]);
  return ref;
}

function useSnapshot<T,>(handle: { observe: (listener: (value: T) => void) => () => void; getSnapshot: () => T }): T {
  return useSyncExternalStore(
    useCallback(listener => handle.observe(() => listener()), [handle]),
    useCallback(() => handle.getSnapshot(), [handle]),
  );
}

function asHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const hex = value.startsWith('#') ? value : `#${value}`;
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex : fallback;
}

function scalar(value: unknown): string {
  return typeof value === 'number' || typeof value === 'string' ? String(value) : '';
}

/** One application-owned toolbar follows the active document without recreating its editor. */
export default function SuperDocToolbar({ instance, viewport, name, dirty, saving, canSave = true, equationDraftKey, readerStatus, onSave, onExport, onHide }: Props) {
  const t = useT();
  const ui = instance.ui;
  const snapshot = useSnapshot(ui.toolbar);
  const fonts = useSnapshot(ui.fonts);
  const zoom = useSyncExternalStore(viewport.subscribe, viewport.getSnapshot);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const equationInlineRef = useRef<HTMLElement>(null);
  // The full canvas node or reader workspace and its toolbar form one boundary.
  const editorRootRef = useMemo(() => ({
    get current() {
      const element = instance.element instanceof HTMLElement ? instance.element : null;
      return element?.closest<HTMLElement>('.react-flow__node')
        ?? element?.closest<HTMLElement>('[data-superdoc-editor]') ?? element;
    },
  }), [instance]);
  const fileRef = useRef<HTMLInputElement>(null);
  const selection = useRef<{ instance: SuperDoc; capture: SelectionCapture | null; slice: SelectionSlice } | null>(null);
  const [panel, setPanel] = useState<'table' | 'link' | 'paragraph' | 'equation' | null>(null);
  const [equation, setEquation] = useState<DocxEquationCapture | null>(null);
  const [equationPoint, setEquationPoint] = useState<{ x: number; y: number }>();
  const [equationOpening, setEquationOpening] = useState(false);
  const [equationState, setEquationState] = useState({ dirty: false, applying: false });
  const equationRequest = useRef(0);
  const equationLoading = useRef(false);
  const equationAbort = useRef<AbortController | null>(null);
  const openEquationRef = useRef<(options?: Parameters<typeof captureDocxEquation>[1]) => void>(() => {});
  const [paragraphSelection, setParagraphSelection] = useState<SelectionSlice | null>(null);
  const [rows, setRows] = useState('3');
  const [columns, setColumns] = useState('3');
  const [url, setUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [penActive, setPenActive] = useState(false);
  const [penColor, setPenColor] = useState<string | null>('#ffff00');
  const painterRequest = useRef<AbortController | null>(null);
  const [tab, setTab] = useState<Tab>('text');
  const tabsId = useId();
  const formatScroll = useFormatScroll(tab);
  const stopEquationRead = useCallback(() => {
    equationRequest.current++;
    equationLoading.current = false;
    equationAbort.current?.abort();
    equationAbort.current = null;
    setEquationOpening(false);
  }, []);
  const selectTab = (next: Tab) => {
    if (equationState.applying || hasPendingDocxEquations(instance)) return;
    stopEquationRead();
    setPanel(null); setTab(next);
  };
  const nativeCommandsLocked = saving || equationState.applying;
  const penEnabled = !nativeCommandsLocked && snapshot.context !== 'viewing';
  useEffect(() => {
    if (penActive && penEnabled) return attachDocxHighlighter(instance, penColor, () => setPenActive(false));
  }, [instance, penActive, penColor, penEnabled]);
  const cancelPainter = useCallback(() => {
    painterRequest.current?.abort();
    painterRequest.current = null;
    ui.formatPainter?.cancel();
  }, [ui]);
  useEffect(() => cancelPainter, [cancelPainter]);
  useEffect(() => {
    const root = instance.element;
    if (!ui.formatPainter?.setPointerSelecting || !snapshot.copyFormatActive || !(root instanceof HTMLElement)) return;
    const painter = ui.formatPainter;
    if (!penEnabled) { painter.cancel(); return; }
    let pointer: number | undefined;
    const down = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0 && event.target instanceof Element && event.target.closest('.superdoc-page')) {
        pointer = event.pointerId;
        painter.setPointerSelecting(true);
      }
    };
    const up = (event: PointerEvent) => {
      if (pointer !== event.pointerId) return;
      pointer = undefined;
      painter.setPointerSelecting(false);
      if (event.type === 'pointerup' && root.contains(root.ownerDocument.elementFromPoint(event.clientX, event.clientY))) painter.notifyPointerUp();
    };
    const selects = (event: KeyboardEvent) => event.shiftKey && /^(Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(event.key);
    const keyDown = (event: KeyboardEvent) => { if (!event.isComposing && selects(event)) painter.setKeyboardSelecting(true); };
    const keyUp = (event: KeyboardEvent) => {
      if (!event.isComposing && (event.key === 'Shift' || selects(event))) painter.notifyKeyUp();
    };
    root.setAttribute('data-cursor', 'crosshair');
    root.addEventListener('pointerdown', down, true);
    root.ownerDocument.addEventListener('pointerup', up, true);
    root.ownerDocument.addEventListener('pointercancel', up, true);
    root.addEventListener('keydown', keyDown, true);
    root.addEventListener('keyup', keyUp, true);
    return () => {
      root.removeAttribute('data-cursor');
      root.removeEventListener('pointerdown', down, true);
      root.ownerDocument.removeEventListener('pointerup', up, true);
      root.ownerDocument.removeEventListener('pointercancel', up, true);
      root.removeEventListener('keydown', keyDown, true);
      root.removeEventListener('keyup', keyUp, true);
    };
  }, [instance, ui, penEnabled, snapshot.copyFormatActive]);
  useDismissableLayer({
    open: true, refs: [toolbarRef, editorRootRef],
    dismissOnOutside: !equationState.applying, dismissOnEscape: !equationState.applying,
    // Other non-modal canvas panels must not shield this document from outside clicks.
    independentOutside: !(instance.element instanceof HTMLElement && instance.element.closest('[aria-modal="true"]')),
    onDismiss: reason => {
      if (reason === 'escape' && (painterRequest.current || ui.toolbar.getSnapshot().copyFormatActive)) { cancelPainter(); return; }
      if (reason === 'escape' && penActive) { setPenActive(false); return; }
      stopEquationRead();
      if (reason === 'outside' && instance.element instanceof HTMLElement
        && document.activeElement instanceof HTMLElement && instance.element.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      onHide();
    },
    restoreFocus: false,
  });
  useDismissableLayer({
    open: panel !== null, refs: [panelRef, equationInlineRef],
    dismissOnOutside: !equationState.applying, dismissOnEscape: !equationState.applying,
    onDismiss: reason => {
      stopEquationRead();
      setPanel(null); if (reason === 'escape') restore();
    }, restoreFocus: false,
    ignoreOutside: event => event.target instanceof Element
      && !!event.target.closest(`[data-docx-panel-trigger="${panel}"]`),
  });

  const saveSelection = useCallback(() => {
    const slice = ui.selection.getSnapshot();
    selection.current = { instance, capture: ui.selection.capture(), slice };
  }, [instance, ui]);
  const capture = () => {
    // Subsequent clicks within the toolbar must not replace the saved document range.
    if (toolbarRef.current?.contains(document.activeElement) && selection.current?.instance === instance) return;
    saveSelection();
  };
  const restore = (target = instance, restoreCaret = true) => {
    target.focus({ preventScroll: true, restoreSelection: true });
    const saved = selection.current;
    if (saved?.instance !== target) return true;
    if (saved.capture) return target.ui.selection.restore(saved.capture).success;
    if (restoreCaret && saved.slice.empty && saved.slice.selectionTarget) return target.ui.selection.apply(saved.slice.selectionTarget).ok;
    return true;
  };
  const run = async (id: CommandId, payload?: unknown, target = instance, signal?: AbortSignal) => {
    try {
      if (nativeCommandsLocked || hasPendingDocxEquations(target) || !toolbarRef.current?.isConnected || signal?.aborted) return false;
      // A completed stroke must reach the native history before another
      // command restores its selection or changes the document.
      if (hasPendingDocxAnnotations(target)) {
        await flushDocxAnnotations(target);
        if (hasPendingDocxEquations(target) || !toolbarRef.current?.isConnected || signal?.aborted) return false;
      }
      const held = selection.current?.instance === target ? selection.current.slice : null;
      if (id === 'copy-format' && held?.selectionTarget && held.tableSelection?.selectionMode !== 'cells') {
        target.focus({ preventScroll: true, restoreSelection: true });
        const result = await target.ui.selection.applyAndWait(held.selectionTarget);
        if (!result.ok) throw new Error('Selection unavailable');
      } else if (!restore(target, false)) throw new Error('Selection unavailable');
      if (hasPendingDocxEquations(target) || !toolbarRef.current?.isConnected || signal?.aborted) return false;
      const result = await target.ui.commands.executeAsync(id, payload);
      if (result === false || (typeof result === 'object' && !result.success)) {
        toast('error', t('nativeDocument.commandFailed'));
        return false;
      }
      // An insertion panel may unmount next; keep typing in the initiating document.
      if (toolbarRef.current?.isConnected && id !== 'copy-format') target.focus({ preventScroll: true, restoreSelection: true });
      return true;
    } catch {
      toast('error', t('nativeDocument.commandFailed'));
      return false;
    }
  };
  const available = (id: CommandId) => !nativeCommandsLocked && !!snapshot.commands[id]?.enabled;
  const active = (id: CommandId) => !!snapshot.commands[id]?.active;
  const value = (id: CommandId) => snapshot.commands[id]?.value;
  const tool = (id: CommandId, label: MessageKey, Icon: LucideIcon, payload?: unknown, pressed?: boolean) =>
    <button key={`${id}:${String(payload ?? '')}`} type="button" className="native-document-tool"
      aria-label={t(label)} data-docx-command={id}
      aria-pressed={pressed ?? (TOGGLE_COMMANDS.has(id) ? active(id) : undefined)} disabled={!available(id)}
      onPointerDown={event => event.preventDefault()} onClick={() => { void run(id, payload); }}>
      <Icon size={16} strokeWidth={1.75} />
    </button>;

  const font = scalar(value('font-family'));
  const size = scalar(value('font-size')).replace(/pt$/i, '');
  const sizes = [...new Set([...fonts.sizeOptions.map(option => option.value.replace(/pt$/i, '')), ...(size ? [size] : [])])];
  const familyOptions = fonts.options.some(option => option.value === font) || !font
    ? fonts.options : [{ value: font, label: font }, ...fonts.options];
  const alignment = scalar(value('text-align'));
  const inTable = ['table-add-row-after', 'table-add-column-after', 'table-delete'].some(id => available(id));
  const validTable = /^\d+$/.test(rows) && /^\d+$/.test(columns)
    && Number(rows) > 0 && Number(rows) <= 50 && Number(columns) > 0 && Number(columns) <= 20;
  const validLink = /^(https?:\/\/|mailto:|tel:|#)/i.test(url.trim());
  const applyStyle = async (styleId: string | null) => {
    const doc = instance.activeEditor?.doc;
    if (!doc || !available('linked-style') || hasPendingDocxEquations(instance)) return;
    capture();
    try {
      if (hasPendingDocxAnnotations(instance)) {
        await flushDocxAnnotations(instance);
        if (hasPendingDocxEquations(instance) || !toolbarRef.current?.isConnected) return;
      }
      const { paragraphs } = await readDocxParagraphs(instance, selection.current?.slice ?? null);
      if (hasPendingDocxEquations(instance) || !toolbarRef.current?.isConnected) return;
      const success = await applyParagraphOperations(instance, paragraphs, [styleId === null
        ? { operationId: 'styles.paragraph.clearStyle', input: {} }
        : { operationId: 'styles.paragraph.setStyleRef', input: { styleId } }]);
      if (!success) throw new Error('Could not apply the paragraph style');
      if (toolbarRef.current?.isConnected) restore();
    } catch { toast('error', t('nativeDocument.commandFailed')); }
  };
  const togglePainter = async () => {
    if (painterRequest.current || ui.toolbar.getSnapshot().copyFormatActive) { cancelPainter(); return; }
    const request = new AbortController();
    painterRequest.current = request;
    setPenActive(false);
    try {
      // A second native activation within its double-click interval would
      // enter persistent mode, even after the previous stroke finished.
      const wait = 501 - (performance.now() - (lastPainterActivation.get(instance) ?? -Infinity));
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      if (request.signal.aborted) return;
      await run('copy-format', undefined, instance, request.signal);
      lastPainterActivation.set(instance, performance.now());
    } finally { if (painterRequest.current === request) painterRequest.current = null; }
  };

  const insertImage = async (file: File) => {
    const target = instance;
    const saved = selection.current;
    setUploading(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      // Preserve the initiating document and range while the local file picker owns focus.
      selection.current = saved;
      const ok = await run('image', { src: data, alt: file.name }, target);
      if (ok) setPanel(null);
    } catch { toast('error', t('richDocument.imageFailed')); }
    finally { setUploading(false); }
  };

  const openEquation = async (options?: Parameters<typeof captureDocxEquation>[1]) => {
    if (!penEnabled || hasPendingDocxEquations(instance)) return;
    const request = ++equationRequest.current;
    equationAbort.current?.abort();
    const controller = new AbortController();
    equationAbort.current = controller;
    equationLoading.current = true;
    setEquationOpening(true);
    cancelPainter();
    setPenActive(false);
    try {
      if (hasPendingDocxAnnotations(instance)) await flushDocxAnnotations(instance);
      if (!toolbarRef.current?.isConnected || request !== equationRequest.current) return;
      // Toolbar focus must not replace the initiating native caret or atom.
      if (!options?.element && !options?.point && !restore(instance)) throw new Error('Selection unavailable');
      const captured = await captureDocxEquation(instance, { ...options, signal: controller.signal });
      if (!captured) throw new Error('Equation unavailable');
      if (!toolbarRef.current?.isConnected || request !== equationRequest.current) return;
      // A page double-click may have activated another native story. Closing
      // its editor must return there, not to an earlier toolbar command range.
      saveSelection();
      setEquation(captured);
      setEquationPoint(options?.point);
      setEquationState({ dirty: false, applying: false });
      setTab('insert');
      setPanel('equation');
    } catch (error) {
      if (toolbarRef.current?.isConnected && request === equationRequest.current) {
        toast('error', t(error instanceof DocxEquationError && error.code === 'unsupported-story'
          ? 'docxEquation.unsupportedStory' : 'docxEquation.openFailed'));
      }
    }
    finally {
      if (toolbarRef.current?.isConnected && request === equationRequest.current) {
        equationLoading.current = false;
        equationAbort.current = null;
        setEquationOpening(false);
      }
    }
  };
  useLayoutEffect(() => { openEquationRef.current = options => { void openEquation(options); }; });
  useEffect(() => {
    const root = instance.element;
    if (!(root instanceof HTMLElement) || !penEnabled) return;
    const requests = equationRequest;
    const aborts = equationAbort;
    const owner = root.ownerDocument;
    const cancelPending = () => {
      if (!equationLoading.current) return;
      stopEquationRead();
    };
    const doubleClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !root.contains(target) || target.closest('[data-docx-equation-editor]')) return;
      const point = { x: event.clientX, y: event.clientY };
      // Some native page painters route all ink hits through their viewport.
      // Probe only the rendered page at this explicit double-click point.
      const element = isDocxEquationElement(target) ? target : docxEquationAtPoint(instance, point);
      if (!element) return;
      // The native double-click must activate a header/footer story first.
      // Capture records only the hit; the adapter waits for that exact story.
      queueMicrotask(() => {
        if (root.isConnected) openEquationRef.current({ element, point });
      });
    };
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !isDocxInputTarget(instance, event.target)
        || (event.target instanceof Element && event.target.closest('[data-docx-equation-editor]'))) return;
      cancelPending();
      const insert = event.altKey && !event.ctrlKey && !event.metaKey && event.key === '=';
      const edit = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && (event.key === 'Enter' || event.key === 'F2') && hasSelectedDocxEquation(instance);
      if (!insert && !edit) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      saveSelection();
      openEquationRef.current(insert ? { insertion: true } : undefined);
    };
    root.addEventListener('dblclick', doubleClick, true);
    owner.addEventListener('pointerdown', cancelPending, true);
    owner.addEventListener('keydown', keyDown, true);
    return () => {
      requests.current++;
      aborts.current?.abort();
      root.removeEventListener('dblclick', doubleClick, true);
      owner.removeEventListener('pointerdown', cancelPending, true);
      owner.removeEventListener('keydown', keyDown, true);
    };
  }, [instance, penEnabled, saveSelection, stopEquationRead]);
  const equationChanged = useCallback((state: { dirty: boolean; applying: boolean }) => setEquationState(state), []);
  const closeEquation = () => {
    if (equationState.applying || hasPendingDocxEquations(instance)) return;
    stopEquationRead();
    setPanel(null); setEquationState({ dirty: false, applying: false }); restore();
  };
  const equationPending = panel === 'equation';

  return <div ref={toolbarRef} className="native-document-toolbar nodrag nopan nowheel" data-docx-toolbar
    role="region" aria-label={`${t('nativeDocument.toolbar')} · ${name}`}
    onPointerDownCapture={event => { if (toolbarRef.current?.contains(event.target as Node)) capture(); }}
    onFocusCapture={event => {
      if (toolbarRef.current?.contains(event.target) && !(event.relatedTarget instanceof Element
        && (toolbarRef.current.contains(event.relatedTarget) || event.relatedTarget.closest('[data-docx-pen-palette]')))) {
        if (ui.selection.getSnapshot().selectionTarget || !selection.current) saveSelection();
      }
    }}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      // The shared layer stack owns Escape and modal Tab, including portal children.
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    }}>
    <div className="native-document-toolbar-header">
      <div className="native-document-tabs" role="tablist" aria-label={t('nativeDocument.toolbar')}>
        {tabs.map((item, index) => <button key={item} type="button" role="tab" id={`${tabsId}-${item}`}
          data-docx-tab={item} aria-controls={`${tabsId}-panel`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
          disabled={equationState.applying}
          onPointerDown={event => event.preventDefault()} onClick={() => selectTab(item)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || equationState.applying) return;
            let next: Tab;
            switch (event.key) {
              case 'ArrowRight': next = tabs[(index + 1) % tabs.length]; break;
              case 'ArrowLeft': next = tabs[(index + tabs.length - 1) % tabs.length]; break;
              case 'Home': next = tabs[0]; break;
              case 'End': next = tabs[tabs.length - 1]; break;
              default: return;
            }
            event.preventDefault();
            selectTab(next);
            document.getElementById(`${tabsId}-${next}`)?.focus();
          }}>{t(`nativeDocument.${item}Tab`)}</button>)}
      </div>
      <div className="native-document-toolbar-actions">
        {readerStatus && <span className="text-meta text-ink-muted">{readerStatus}</span>}
        <DocxHighlighterButton active={penActive} disabled={!penEnabled} color={penColor}
          onColorChange={color => {
            cancelPainter();
            setPenColor(color);
            if (color === null) setPenActive(true);
          }} onToggle={() => { cancelPainter(); setPenActive(enabled => !enabled); }} />
        <button type="button" className="native-document-tool" disabled={!dirty || !canSave || saving || uploading || equationOpening || equationPending}
          aria-label={t('document.saveNode')} data-tooltip={equationPending ? t('docxEquation.pending') : undefined} onClick={onSave} data-docx-save>
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
        </button>
        <button type="button" className="native-document-tool" disabled={saving || uploading || equationOpening || equationPending}
          aria-label={t('richDocument.exportDocx')} data-tooltip={equationPending ? t('docxEquation.pending') : undefined} onClick={onExport} data-docx-export>
          <FileDown size={16} />
        </button>
        <label className="native-document-tool native-document-fit" data-tooltip={t('nativeDocument.fitWidth')}>
          <MoveHorizontal size={16} aria-hidden="true" />
          <select className="native-document-zoom" aria-label={t('nativeDocument.fitWidth')}
            value={zoom.mode === 'fit-width' ? 'fit' : String(Math.round(zoom.value))}
            onChange={event => viewport.setZoom(event.target.value === 'fit' ? 'fit-width' : Number(event.target.value))}>
            <option value="fit">{t('nativeDocument.fitWidth')}</option>
            {[...new Set([50, 75, 100, 125, 150, 200, Math.round(zoom.value)])].filter(n => n > 0).sort((a, b) => a - b)
              .map(n => <option key={n} value={n}>{n}%</option>)}
          </select>
        </label>
        {readerStatus && <button type="button" className="native-document-tool" data-docx-hide-tools
          aria-label={t('nativeDocument.hideTools')} disabled={equationState.applying} onClick={onHide}><X size={15} /></button>}
      </div>
    </div>
    <div className="native-document-format-row" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${tab}`}>
      {tab === 'text' && <div className="native-document-fonts">
        <select className="native-document-select native-document-font" aria-label={t('richDocument.font')}
          value={font} disabled={!available('font-family')} onFocus={capture}
          onChange={event => { void run('font-family', event.target.value); }} data-docx-font>
          {!font && <option value="">{t('richDocument.font')}</option>}
          {familyOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select className="native-document-select native-document-size" aria-label={t('richDocument.fontSize')}
          value={size} disabled={!available('font-size')} onFocus={capture}
          onChange={event => { void run('font-size', Number(event.target.value)); }} data-docx-size>
          {!size && <option value="">{t('richDocument.fontSize')}</option>}
          {sizes.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </div>}
      <div ref={formatScroll} className="native-document-format-scroll">
        <div className="native-document-tool-group">
          {tab === 'text' && <>
            <button type="button" className="native-document-tool" data-docx-command="copy-format"
              aria-label={t('nativeDocument.formatPainter')} data-tooltip={t('nativeDocument.painterHint')}
              aria-pressed={snapshot.copyFormatActive} disabled={!penEnabled || !available('copy-format')}
              onPointerDown={event => event.preventDefault()} onClick={() => void togglePainter()}><Paintbrush size={16} /></button>
            {tool('bold', 'richDocument.bold', Bold)}{tool('italic', 'richDocument.italic', Italic)}
            {tool('underline', 'richDocument.underline', Underline)}{tool('strikethrough', 'richDocument.strike', Strikethrough)}
            <label className="native-document-tool native-document-color" data-tooltip={t('richDocument.color')}>
              <Type size={16} strokeWidth={1.75} />
              <span className="native-document-ink-line" style={{ backgroundColor: asHex(value('text-color'), '#202632') }} />
              <input type="color" aria-label={t('richDocument.color')} value={asHex(value('text-color'), '#202632')}
                disabled={!available('text-color')} onFocus={capture} onChange={event => { void run('text-color', event.target.value); }} />
            </label>
            {tool('clear-formatting', 'richDocument.clearFormat', Eraser)}
            <span className="native-document-divider" aria-hidden="true" />
            {tool('undo', 'richDocument.undo', Undo2)}{tool('redo', 'richDocument.redo', Redo2)}
          </>}
          {tab === 'paragraph' && <>
            <DocxStyleSelect instance={instance} disabled={!available('linked-style')} onApply={id => { void applyStyle(id); }} />
            <button type="button" className="native-document-tool" data-docx-panel-trigger="paragraph"
              aria-expanded={panel === 'paragraph'} aria-label={t('nativeDocument.paragraphSettings')} disabled={!available('text-align')}
              onPointerDown={event => event.preventDefault()} onClick={() => {
                setParagraphSelection(selection.current?.slice ?? ui.selection.getSnapshot());
                setPanel(panel === 'paragraph' ? null : 'paragraph');
              }}><Pilcrow size={16} /></button>
            <span className="native-document-divider" aria-hidden="true" />
            {tool('text-align', 'richDocument.alignLeft', AlignLeft, 'left', alignment === 'left')}
            {tool('text-align', 'richDocument.alignCenter', AlignCenter, 'center', alignment === 'center')}
            {tool('text-align', 'richDocument.alignRight', AlignRight, 'right', alignment === 'right')}
            {tool('text-align', 'richDocument.alignJustify', AlignJustify, 'justify', alignment === 'justify')}
            <span className="native-document-divider" aria-hidden="true" />
            {tool('bullet-list', 'richDocument.bulletList', List)}{tool('numbered-list', 'richDocument.numberedList', ListOrdered)}
            {tool('indent-decrease', 'richDocument.outdent', IndentDecrease)}{tool('indent-increase', 'richDocument.indent', IndentIncrease)}
          </>}
          {tab === 'insert' && <>
            <button type="button" className="native-document-tool" disabled={!penEnabled || equationOpening || equationState.applying}
              aria-label={t('docxEquation.open')} aria-expanded={panel === 'equation'} data-docx-equation data-docx-panel-trigger="equation"
              onPointerDown={event => event.preventDefault()} onClick={() => {
                if (panel === 'equation') closeEquation(); else void openEquation({ insertion: true });
              }}>{equationOpening ? <Loader2 size={16} className="animate-spin" /> : <Sigma size={16} />}</button>
            <button type="button" className="native-document-tool" disabled={!available('link')}
              aria-label={t('richDocument.link')} aria-expanded={panel === 'link'}
              data-docx-panel-trigger="link" onPointerDown={event => event.preventDefault()}
              onClick={() => setPanel(panel === 'link' ? null : 'link')}><Link2 size={16} /></button>
            <button type="button" className="native-document-tool" disabled={uploading || !available('image')}
              aria-label={t('richDocument.insertImage')} data-docx-insert-image
              onPointerDown={event => event.preventDefault()} onClick={() => fileRef.current?.click()}>
              {uploading ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}
            </button>
            <button type="button" className="native-document-tool" disabled={!available('table-insert')}
              aria-label={t('richDocument.insertTable')} data-docx-insert-table
              data-docx-panel-trigger="table" aria-expanded={panel === 'table'} onPointerDown={event => event.preventDefault()}
              onClick={() => setPanel(panel === 'table' ? null : 'table')}><Table2 size={16} /></button>
            {inTable && <>
              <span className="native-document-divider" aria-hidden="true" />
              <Rows3 size={15} aria-hidden />
              {tool('table-add-row-after', 'richDocument.addRow', Plus)}{tool('table-delete-row', 'richDocument.deleteRow', Minus)}
              <Columns3 size={15} aria-hidden />
              {tool('table-add-column-after', 'richDocument.addColumn', Plus)}{tool('table-delete-column', 'richDocument.deleteColumn', Minus)}
              {tool('table-merge-cells', 'richDocument.mergeCells', Merge)}{tool('table-split-cell', 'richDocument.splitCell', Split)}
              {tool('table-delete', 'richDocument.deleteTable', Trash2)}
            </>}
          </>}
        </div>
      </div>
    </div>
    <input type="file" ref={fileRef} className="native-document-file" accept="image/png,image/jpeg,image/gif,image/webp"
      tabIndex={-1} aria-hidden onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void insertImage(file);
      }} />
    {panel && <div ref={panelRef} className="native-document-command-panel" data-docx-command-panel={panel}>
      {panel === 'equation' && equation ? <Suspense fallback={<span role="status">{t('reader.loading')}</span>}><DocxEquationEditor key={equation.key} capture={equation} draftKey={equationDraftKey}
        inlineRef={equationInlineRef} entryPoint={equationPoint}
        disabled={saving || snapshot.context === 'viewing'} onStateChange={equationChanged} onClose={closeEquation}
        onUnavailable={() => { setPanel(null); setEquationState({ dirty: false, applying: false }); }}
        onApplied={applied => {
          setPanel(null); setEquationState({ dirty: false, applying: false });
          if (!applied || !focusDocxEquationBoundary(applied, 'after')) instance.focus({ preventScroll: true, restoreSelection: true });
        }} /></Suspense> : panel === 'paragraph' ? <DocxParagraphPanel instance={instance} selection={paragraphSelection}
        disabled={saving || snapshot.context === 'viewing'} onApplied={() => { setPanel(null); restore(); }}
        onCancel={() => { setPanel(null); restore(); }} /> : panel === 'table' ? <>
        <label>{t('nativeDocument.tableRows')}<input type="number" min={1} max={50} value={rows}
          onChange={event => setRows(event.target.value)} className="native-document-select" /></label>
        <label>{t('nativeDocument.tableColumns')}<input type="number" min={1} max={20} value={columns}
          onChange={event => setColumns(event.target.value)} className="native-document-select" /></label>
        <button type="button" className="native-document-text-action native-document-save" disabled={!validTable || saving}
          onClick={() => { void run('table-insert', { rows: Number(rows), columns: Number(columns) }).then(ok => { if (ok) setPanel(null); }); }}
          data-docx-confirm-table>{t('richDocument.insertTable')}</button>
      </> : <>
        <input type="url" data-editor="field" aria-invalid={!!url.trim() && !validLink || undefined}
          className="native-document-url" value={url} onChange={event => setUrl(event.target.value)}
          aria-label={t('richDocument.url')} placeholder="https://" />
        <button type="button" className="native-document-text-action native-document-save" disabled={!validLink || saving}
          onClick={() => { void run('link', { href: url.trim() }).then(ok => { if (ok) setPanel(null); }); }}>{t('richDocument.applyLink')}</button>
      </>}
      {panel !== 'paragraph' && panel !== 'equation' && <button type="button" className="native-document-text-action" onClick={() => setPanel(null)}>{t('common.cancel')}</button>}
    </div>}
  </div>;
}

function DocxStyleSelect({ instance, disabled, onApply }: { instance: SuperDoc; disabled: boolean; onApply: (id: string | null) => void }) {
  const t = useT();
  const styles = useSnapshot(instance.ui.styles);
  const [options, setOptions] = useState<readonly { id: string; name: string; locked: boolean; provenance: string }[]>([]);
  useEffect(() => {
    let current = true;
    void readDocxStyleCatalog(instance)
      .then(catalog => { if (current && catalog) setOptions(catalog.styles.filter(item =>
        item.provenance === 'authored' || item.id === catalog.defaults.paragraphStyleId)); })
      .catch(() => { if (current) setOptions([]); });
    return () => { current = false; };
  }, [instance]);
  const id = styles.activeParagraphStyleId ?? '';
  return <select className="native-document-select docx-style-select" data-docx-style
    aria-label={t('nativeDocument.paragraphStyle')} value={id} disabled={disabled || !options.length}
    onChange={event => {
      const option = options.find(item => item.id === event.target.value);
      if (option) onApply(option.provenance === 'authored' ? option.id : null);
    }}>
    {!options.some(item => item.id === id) && <option value={id} disabled>{styles.activeParagraphStyleName ?? (styles.mixedSelection ? t('nativeDocument.mixed') : t('nativeDocument.paragraphStyle'))}</option>}
    {options.map(item => <option key={item.id} value={item.id} disabled={item.locked}>{item.name || item.id}</option>)}
  </select>;
}
