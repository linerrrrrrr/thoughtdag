import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ImgHTMLAttributes, type RefObject } from 'react';
import { Check, FileDown, ImagePlus, Plus, Sigma, Table2, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { TopicBodyTools } from './TopicBodyTools';
import { useT } from '../i18n';
import type { MindMapTopicData } from '../types';
import { useStore } from '../store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useTopicBodyEdit } from '../lib/mind-map-editing';
import { topicEditorPan } from '../lib/canvas-sidebar-camera';
import { useCanvasGeometry } from '../lib/canvas-geometry-session';
import { captureEditorResizeEscape, focusTopicEditor, leaveTopicView } from '../lib/office-embedded';
import type { TopicEditingSession } from '../lib/mind-map-body';
import { openTopicPdf, topicImageTypes, type TopicDocument } from '../lib/mind-map-document';
import { topicReadingFlow } from '../lib/mind-map-reflow';
import { loadPdfjs } from '../lib/pdf-document-cache';
import { AttachmentButton } from './AttachmentMenu';
import { ImageDialog } from './QuestionAttachmentDialog';
import { Markdown } from './Markdown';
import './TopicBody.css';

const Figures = createContext<MindMapTopicData['figures']>(undefined);

export function TopicImage({ src, alt }: ImgHTMLAttributes<HTMLImageElement>) {
  const figures = useContext(Figures);
  const [open, setOpen] = useState(false);
  const t = useT();
  const ref = src?.match(/^#tdag-figure-([1-9]\d*)$/);
  const image = ref && figures?.[Number(ref[1]) - 1];
  const name = alt || t('map.picture');
  if (!image) return <>{alt}</>;
  return <>
    <AttachmentButton type="button" className="topic-image" data-attachment-open data-cursor="zoom-in"
      aria-label={name} aria-haspopup="dialog" file={{ name, imageUrl: image.src }}
      style={{ width: image.percent + '%' }} onClick={e => { e.stopPropagation(); setOpen(true); }}>
      <img src={image.src} alt={name} width={image.width} height={image.height} draggable={false} />
    </AttachmentButton>
    {open && <ImageDialog name={name} imageUrl={image.src} onClose={() => setOpen(false)} />}
  </>;
}

export const TopicBody = memo(function TopicBody({ body, figures, bodyDocument, width, canvasHeight, onEdit }: Pick<MindMapTopicData, 'body' | 'figures' | 'bodyDocument' | 'canvasHeight'> & {
  width?: number;
  onEdit?: () => void;
}) {
  if (!body) return null;
  const reflow = bodyDocument && (!bodyDocument.width || width && Math.round(width) !== bodyDocument.width);
  return <div data-topic-body data-type-surface="canvas-object" data-cursor="text"
    className={'topic-body text-body nodrag nopan' + (bodyDocument ? '' : ' markdown-body') + (canvasHeight || !bodyDocument ? ' nowheel' : '')}
    onDoubleClick={e => {
      e.stopPropagation();
      if (!(e.target as Element).closest('a,button,input,summary')) onEdit?.();
    }}>
    {bodyDocument && reflow ? <TopicReflow file={bodyDocument} text={body} /> :
      bodyDocument ? <TopicPdf file={bodyDocument} text={body} /> :
      <Figures.Provider value={figures}><Markdown image={TopicImage}>{body}</Markdown></Figures.Provider>}
  </div>;
});

// A single layout tree responds to each drag sample. Only a new source
// document requires parsing. No document editor is opened while reading.
const TopicReflow = memo(function TopicReflow({ file, text }: { file: TopicDocument; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    let disposed = false;
    el.textContent = text;
    void topicReadingFlow(file).then(content => {
      if (!disposed) el.replaceChildren(content);
    }).catch(() => { /* Keep the plain text if an old package cannot be parsed. */ });
    return () => { disposed = true; };
  }, [file, text]);
  return <div ref={ref} data-topic-flow data-type-surface="native-document" />;
});

// Mount only visible pages, with the PDF text layer for selection.
function TopicPdf({ file, text }: { file: TopicDocument; text: string }) {
  const pages = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const root = pages.current!;
    let disposed = false;
    let close: (() => void) | undefined;
    const observe = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observe.disconnect();
      void openTopicPdf(file.pdf).then(async ({ doc, release }) => {
        if (disposed) return release();
        const pages = new IntersectionObserver(entries => {
          for (const entry of entries) {
            const el = entry.target as HTMLDivElement;
            if (!entry.isIntersecting) { el.replaceChildren(); continue; }
            const canvas = document.createElement('canvas');
            el.replaceChildren(canvas);
            const index = Number(el.dataset.topicPage);
            void doc.getPage(index).then(async page => {
              if (disposed || !canvas.isConnected) return;
              const size = page.getViewport({ scale: 1 });
              // A long note is a single PDF page. Keep its text sharp when
              // the height exceeds the old per-sheet bitmap size.
              const displayScale = el.getBoundingClientRect().width * window.devicePixelRatio / size.width;
              const scale = Math.min(Math.max(3, displayScale), 1920 / size.width, 16384 / size.height,
                Math.sqrt(8_000_000 / (size.width * size.height)));
              const viewport = page.getViewport({ scale });
              canvas.width = Math.ceil(viewport.width);
              canvas.height = Math.ceil(viewport.height);
              await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
              if (disposed || !canvas.isConnected) return;
              const pdfjs = await loadPdfjs();
              const layer = document.createElement('div');
              layer.className = 'tdag-textlayer';
              layer.dataset.typeSurface = 'native-document';
              layer.dataset.cursor = 'text';
              const factor = el.clientWidth / size.width;
              layer.style.setProperty('--scale-factor', String(factor));
              await new pdfjs.TextLayer({ container: layer, viewport: page.getViewport({ scale: factor }),
                textContentSource: await page.getTextContent() }).render();
              if (!disposed && canvas.isConnected) el.append(layer);
              page.cleanup();
            }).catch(() => { if (!disposed && canvas.isConnected) setFailed(true); });
          }
        }, { root: root.parentElement, rootMargin: '180px' });
        close = () => { pages.disconnect(); void release(); root.replaceChildren(); };
        const first = await doc.getPage(1);
        if (disposed) return;
        const size = first.getViewport({ scale: 1 });
        for (let i = 1; i <= doc.numPages; i++) {
          const sheet = document.createElement('div');
          sheet.dataset.topicPage = String(i);
          sheet.style.aspectRatio = String(size.width / size.height);
          root.append(sheet);
          pages.observe(sheet);
        }
      }).catch(() => { if (!disposed) setFailed(true); });
    });
    observe.observe(root);
    return () => { disposed = true; observe.disconnect(); close?.(); };
  }, [file]);
  return <div data-topic-pdf data-type-surface="native-document">
    <div ref={pages} className="topic-pages" hidden={failed} style={{ width: file.width, aspectRatio: '1 / ' + file.aspect }} />
    {failed && <div className="whitespace-pre-wrap">{text}</div>}
  </div>;
}

export function TopicBodyEditor({ session, resizeControls }: { session: TopicEditingSession; resizeControls: RefObject<HTMLDivElement | null> }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLElement>(null);
  const canvasRoot = useFlowStore(s => s.domNode);
  const workspace = canvasRoot?.closest<HTMLElement>('[data-canvas-workspace]');
  const scroll = useRef<HTMLDivElement>(null);
  const resize = useCanvasGeometry(s => s.session?.kind === 'resize' && s.session.members.has(session.id) ? s.session : null);
  useLayoutEffect(() => {
    if (resize) return captureEditorResizeEscape(() => resize.finish(true));
  }, [resize]);
  const outsidePress = useRef<{ target: EventTarget | null; result: Promise<boolean> } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);
  const [inserting, setInserting] = useState(false);
  const { status, service, publishing } = useTopicBodyEdit();
  const saving = status === 'saving';
  const unavailable = status === 'unavailable';
  const flow = useReactFlow();
  const cancel = () => {
    if (resize) resize.finish(true);
    else if (menu) setMenu(false);
    else if (!saving && !inserting && !publishing && !leaveTopicView(stage.current)) void session.finish(true);
  };

  useDismissableLayer({
    open: true, refs: [root, resizeControls, stage, tools], restoreFocus: false, independentOutside: true, dismissOnFocusOutside: status === 'ready',
    onDismiss: reason => {
      if (reason === 'escape') cancel();
      else void session.finish();
    },
    ignoreOutside(event) {
      // The click must not navigate, submit or delete before both files are durable.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!saving) outsidePress.current = { target: event.target, result: session.finish() };
      return true;
    },
  });
  useLayoutEffect(() => {
    root.current?.focus({ preventScroll: true });
    session.open(host.current!);
  }, [session]);
  useLayoutEffect(() => {
    if (status === 'ready' && !service) focusTopicEditor(stage.current?.querySelector('iframe'));
  }, [service, status]);
  useLayoutEffect(() => {
    const editor = root.current!;
    // Suppress the browser's follow-up click while saving. A click may
    // proceed once, on its original connected target, only on success.
    const outside = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !event.isTrusted || editor.contains(target) ||
        [resizeControls, stage, tools].some(ref => ref.current?.contains(target))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const press = outsidePress.current;
      outsidePress.current = null;
      // Escape releases resize capture before the mouse goes up. The click
      // then targets an ancestor outside the editor, without an outside press.
      if ((!press && event.detail > 0) || (saving && press?.target !== target)) return;
      const node = target.closest<HTMLElement>('.react-flow__node[data-id]');
      void (press?.result ?? session.finish()).then(ok => {
        if (!ok || !target.isConnected || useTopicBodyEdit.getState().session) return;
        if (node?.dataset.id && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          useStore.getState().setSelectedNodeId(node.dataset.id);
        } else if (target.matches('.react-flow__pane')) useStore.getState().setSelectedNodeId(null);
        if (target instanceof HTMLElement && target.matches('input,textarea,button,select')) target.focus({ preventScroll: true });
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY,
          ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, metaKey: event.metaKey, altKey: event.altKey }));
      });
    };
    window.addEventListener('click', outside, true);
    return () => window.removeEventListener('click', outside, true);
  }, [session, saving, resizeControls]);
  useLayoutEffect(() => {
    const editor = root.current!;
    const canvas = editor.closest('.react-flow');
    if (!canvas) return;
    const reveal = () => {
      if (editor.hidden || editor.dataset.publishing || useCanvasGeometry.getState().session?.kind === 'resize') return;
      const { dx, dy } = topicEditorPan(canvas);
      const { x, y, zoom } = flow.getViewport();
      if (Math.abs(dx) > .5 || Math.abs(dy) > .5) void flow.setViewport({ x: x + dx, y: y + dy, zoom });
    };
    // Let the shared sidebar camera move to the new center before testing
    // visibility. A dock resize alone must never trigger a second pan.
    let pending = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(reveal);
    });
    observer.observe(editor);
    return () => { cancelAnimationFrame(pending); observer.disconnect(); };
  }, [flow, resize, status]);

  const insert = (action: 'formula' | 'table' | 'image') => {
    setMenu(false);
    if (action === 'image') file.current?.click();
    else {
      setInserting(true);
      void session.insertBlock(action).finally(() => setInserting(false));
    }
  };
  useLayoutEffect(() => session.bindControls({
    cancel, dismissMenu: () => setMenu(false),
    pan(dx, dy) {
      const area = scroll.current;
      if (area?.clientHeight && area.scrollHeight > area.clientHeight && dy) {
        area.scrollTop += dy / flow.getZoom();
        return;
      }
      const { x, y, zoom } = flow.getViewport();
      void flow.setViewport({ x: x - dx, y: y - dy, zoom });
    },
    caret(top, left) {
      const el = root.current;
      const pane = canvasRoot?.getBoundingClientRect();
      if (!el || !pane) return;
      const { x, y, zoom } = flow.getViewport();
      const box = el.getBoundingClientRect();
      el.dataset.caretLeft = String(left);
      const narrow = box.width + 380 > pane.width && canvasRoot && status === 'ready' && !resize;
      const dx = narrow ? topicEditorPan(canvasRoot).dx : 0;
      el.style.setProperty('--topic-caret', top + 'px');
      const area = scroll.current;
      if (area?.clientHeight && area.scrollHeight > area.clientHeight) {
        const gap = Math.min(14, area.clientHeight / 2);
        if (top < area.scrollTop + gap) area.scrollTop = top - gap;
        else if (top > area.scrollTop + area.clientHeight - gap) area.scrollTop = top + gap - area.clientHeight;
        if (Math.abs(dx) > .5) void flow.setViewport({ x: x + dx, y, zoom });
        return;
      }
      const caret = box.top + (top + 10) * zoom;
      const dy = box.height <= pane.height - 180 || status !== 'ready' || resize ? 0
        : Math.max(pane.top + 112 - caret, Math.min(0, pane.bottom - 70 - caret));
      if (Math.abs(dx) > .5 || Math.abs(dy) > .5) void flow.setViewport({ x: x + dx, y: y + dy, zoom });
    },
  }));
  const controls = status === 'ready' && session.editor?.topicAction;
  const projection = <>
    {workspace && !service && createPortal(
      <div ref={stage} data-topic-office-stage data-office-host data-selection-menu data-export-omit="edit"
        data-type-surface="native-document" inert={saving || publishing || unavailable}
        style={{ opacity: publishing || unavailable || status === 'loading' ? 0 : undefined,
          pointerEvents: status === 'loading' ? 'none' : undefined }} />, workspace)}
    {canvasRoot && workspace && !service && session.editor && !unavailable &&
      <TopicBodyTools canvas={canvasRoot} workspace={workspace} id={session.id} boundary={tools}
        disabled={saving || publishing || inserting} finish={() => void session.finish()} />}
  </>;
  return <div ref={root} data-topic-body-editor data-office-ready={!!session.editor && status === 'ready'}
    data-service={service || undefined} data-publishing={publishing || undefined} data-export-omit="edit"
    data-type-surface="native-document" data-cursor="neutral" tabIndex={-1} className="topic-editor nodrag nopan nowheel"
    onMouseDown={e => { if ((e.target as Element).closest('[data-topic-insert], [data-topic-insert-menu]')) e.preventDefault(); }}
    onDoubleClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}
    onClick={e => e.stopPropagation()}>
    {projection}
    <div className="topic-editor-bar text-control">
      {status === 'loading' && <span role="status">{t('officeDocument.loading')}</span>}
      {saving && <span role="status">{t('officeDocument.saving')}</span>}
      {unavailable && <button type="button" onClick={() => void session.download()}><FileDown size={16} />{t('officeDocument.export')}</button>}
      {!publishing && !saving && (unavailable || status === 'failed') && <button type="button" aria-label={t('common.cancel')} data-topic-cancel disabled={inserting}
        onClick={() => void session.finish(true)}><X size={16} /></button>}
      {status === 'ready' && (service || !workspace) && <button type="button" data-topic-done aria-label={t('common.done')}
        data-tooltip={t('common.done') + ' · Ctrl + Enter'} disabled={inserting} onClick={() => void session.finish()}>
        <Check size={16} />{!service && t('common.done')}</button>}
    </div>
    {(unavailable || status === 'failed') && <div role="alert" className="topic-editor-notice text-control">
      <span>{t(unavailable ? 'officeDocument.unavailable' : 'map.saveFailed')}</span>
      <button type="button" onClick={() => unavailable ? session.open(host.current!) : void session.finish()}>{t('common.retry')}</button>
    </div>}
    <div className="topic-editor-page" hidden={publishing || unavailable}
      style={session.initialHeight ? { '--topic-initial-height': session.initialHeight + 'px' } as CSSProperties : undefined}>
      {controls && <>
        <button type="button" disabled={inserting} data-topic-insert aria-expanded={menu} aria-label={t('map.insert')}
          onClick={() => setMenu(!menu)}><Plus size={17} /></button>
        <input ref={file} type="file" hidden accept={topicImageTypes} onChange={e => {
          const selected = e.target.files?.[0];
          e.target.value = '';
          if (!selected) return;
          setInserting(true);
          void session.insertBlock('image', selected).finally(() => setInserting(false));
        }} />
        {menu && <div data-topic-insert-menu className="text-control">
          <button type="button" data-topic-formula onClick={() => insert('formula')}><Sigma size={16} />{t('map.addFormula')}<kbd className="text-meta">Alt + =</kbd></button>
          <button type="button" data-topic-image onClick={() => insert('image')}><ImagePlus size={16} />{t('map.addImage')}</button>
          <button type="button" data-topic-table onClick={() => insert('table')}><Table2 size={16} />{t('map.addTable')}</button>
        </div>}
      </>}
      <div ref={host} data-office-host className="topic-office-host"
        style={{ opacity: status === 'loading' ? 0 : undefined }} />
      <div ref={scroll} className="topic-scroll" aria-hidden="true"><div /></div>
    </div>
  </div>;
}
