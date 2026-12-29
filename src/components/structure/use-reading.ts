import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Attachment } from '../../types';
import type { StructureTarget } from '../../lib/ui-store';
import { hasNativeDocxSource } from '../../lib/document-copy';
import { inlineOfficeSource } from '../../lib/attachment-vault';
import { acquirePdfDocument, pdfDocumentKey, releasePdfDocument, type PdfDocumentResource } from '../../lib/pdf-document-cache';
import { boundary, clamp, paperSurface, rowAt, textLayout, textSurface, ReadingSurface } from '../../lib/structure/surface';
import { structureRevision, type Structure } from '../../lib/structure/model';
import type { DocxLayout } from '../../lib/structure/docx-layout';
import { conversationOffsets } from '../../lib/structure/conversation';
import type { Measurement } from './MarkdownSource';
import type { PdfSource } from './SourceContent';

function useOriginal({ project, nodeId }: StructureTarget, file: Attachment, index: Structure) {
  const [attempt, retry] = useState(0);
  const word = hasNativeDocxSource(file) && index.revision === structureRevision(file);
  const original = file.type === 'application/pdf' && !!(index.pageRatios?.length && index.lines?.length);
  const { body } = index;
  const request = useMemo(() => {
    if (word || original) return { project, nodeId, file, word, body, attempt };
    // The chapter tree, highlights and visibility can change without replacing the document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, nodeId, word, original, body, attempt, file.id, file.name, file.size, file.content, file.contentInVault,
    file.contentVaultId, file.editedDocxContent, file.editedDocxRevision, file.pdfFileRevision, file.pdfFileContent, file.nodeFileRevision]);
  type Request = NonNullable<typeof request>;
  const [loaded, setLoaded] = useState<{ request: Request; pdf: PdfSource; layout?: DocxLayout;
    sizes?: number[]; unmapped?: boolean }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController(), { signal } = controller;
    let resource: PdfDocumentResource | undefined;
    let locating = false;
    async function load(current: Request) {
      const { project, nodeId, file, word, body } = current;
      let paper = file;
      if (word) {
        if (!project) throw new Error('Missing document project');
        const { loadOfficeReading, peekOfficeReading } = await import('../../lib/office-reading');
        signal.throwIfAborted();
        const source = { projectId: project, nodeId, attachment: file };
        paper = peekOfficeReading(source) ?? await loadOfficeReading(source, signal);
      }
      signal.throwIfAborted();
      resource = acquirePdfDocument(pdfDocumentKey(project, nodeId, paper.id), paper);
      const { doc } = await resource.promise;
      signal.throwIfAborted();
      let layout: DocxLayout | undefined;
      if (word) {
        const { peekDocxLayout, docxLayout } = await import('../../lib/structure/docx-layout');
        signal.throwIfAborted();
        layout = peekDocxLayout(doc, body);
        if (!layout) {
          // PDF loading measures page 1. Show real pages immediately, without invented text coordinates.
          const ratios = resource.pageRatios;
          const sizes = Array.from({ length: doc.numPages }, (_, i) => ratios.get(i + 1) ?? ratios.get(1) ?? Math.SQRT2);
          setLoaded({ request: current, pdf: doc, sizes });
          locating = true;
          layout = await docxLayout(doc, body, signal);
        }
      }
      if (!signal.aborted) setLoaded({ request: current, pdf: doc, layout });
    }
    void load(request).catch(() => {
      if (!signal.aborted) setLoaded({ request, pdf: null, unmapped: locating });
    });
    return () => { controller.abort(); if (resource) releasePdfDocument(resource); };
  }, [request]);
  // An in-place vault transfer can finish after a short document is already
  // visible. Keep those canvases mounted only for the verified same package.
  const before = loaded?.request;
  const transfer = request?.word && before?.word && loaded?.pdf && before.project === request.project &&
    before.nodeId === request.nodeId && before.body === request.body && before.attempt === request.attempt &&
    before.file === inlineOfficeSource(request.file);
  const current = before === request || transfer ? loaded : undefined;
  const status = !word || current?.layout ? undefined : !current ? 'loading' :
    current.sizes ? 'mapping' : current.unmapped ? 'unmapped' : 'failed';
  return { pdf: current?.pdf, layout: current?.layout, sizes: current?.sizes, paper: original || !!current?.pdf,
    preview: { status, retry: () => retry(n => n + 1), thumbnails: word && !!current?.pdf } };
}

// Wait for the measured pane and give the shared preview cache a chance to resolve first.
// On a slow conversion keep reading available, yielding between short batches of text rows.
function useWaitingText(body: string | undefined, room: number, scale: number) {
  const input = useMemo(() => body ? { body, room, scale } : undefined, [body, room, scale]);
  const [result, finish] = useState<{ input: NonNullable<typeof input>; view: ReadingSurface }>();
  useEffect(() => {
    if (!input) return;
    const { body, room, scale } = input;
    const size = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const layout = textLayout(body, room, size * scale, getComputedStyle(document.body).fontFamily, scale);
    let timer = window.setTimeout(advance, 120);
    function advance() {
      const end = performance.now() + 5;
      do {
        const part = layout.next();
        if (part.done) { finish({ input: input!, view: part.value }); return; }
      } while (performance.now() < end);
      timer = window.setTimeout(advance, 0);
    }
    return () => window.clearTimeout(timer);
  }, [input]);
  if (result && result.input !== input) finish(undefined);
  return result?.input === input ? result?.view : undefined;
}

function resizedTop(previous: ReadingSurface, view: ReadingSurface, oldTop: number, height: number, at?: number) {
  // A short text copy can fit entirely in the pane while its selected heading is on a later page.
  if (at !== undefined && !previous.pages.length && view.pages.length) {
    const y = boundary(previous, at).y;
    if (y >= oldTop && y <= oldTop + height) return boundary(view, at).y - Math.min(height * .24, 140);
  }
  if (oldTop < 1) return 0;
  const y = oldTop + height * .45;
  if (previous.pages.length && view.pages.length) {
    const i = rowAt(previous.pages, y), page = previous.pages[i], next = view.pages[i];
    if (next) return next.top + (y - page.top) * view.width / previous.width - height * .45;
  }
  const row = previous.lines[rowAt(previous.lines, y)];
  return row ? boundary(view, row.start).y - height * .45 : 0;
}

export function useReading(target: StructureTarget, file: Attachment, index: Structure, room: number, height: number, at?: number) {
  const { pdf, paper, layout, sizes, preview } = useOriginal(target, file, index);
  const lines = layout?.lines ?? index.lines, pageRatios = layout?.pageRatios ?? sizes ?? index.pageRatios;
  const scroller = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [measured, measure] = useState<Measurement>();
  const { questionEnd, answerStart } = file.id ? { questionEnd: 0, answerStart: 0 } : conversationOffsets(file);
  const markdown = useMemo(() => file.id ? undefined : {
    nodeId: target.nodeId, body: index.body, questionEnd, answerStart, width: room, scale,
  }, [file.id, target.nodeId, index.body, questionEnd, answerStart, room, scale]);
  const waiting = preview.status === 'loading';
  const temporary = useWaitingText(waiting ? index.body : undefined, room, scale);
  const view = useMemo(() => {
    if (waiting) return temporary ?? new ReadingSurface([], [], room, 1, '');
    if (markdown && measured?.source === markdown) return measured.view;
    const size = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const family = getComputedStyle(document.body).fontFamily;
    if (paper) return paperSurface({ body: index.body, lines, pageRatios }, Math.max(1, Math.round(room * scale)),
      size + 'px ' + family, { preserveGaps: !!layout });
    return textSurface(index.body, room, size * scale, family, scale);
    // Only the original text or its physical measurements can reflow a document.
  }, [index.body, lines, pageRatios, room, scale, paper, layout, markdown, measured, temporary, waiting]);
  // Reproject the visible fragment and the tree against the new paper geometry in the
  // same render. Waiting for a later scroll event can leave a blank band on long PDFs.
  type Anchor = { offset: number; margin: number };
  const pending = waiting || !!sizes;
  const [position, setPosition] = useState<{ view: ReadingSurface; top: number; anchor?: Anchor }>(() => ({
    view, anchor: pending && at !== undefined ? { offset: at, margin: height * .28 } : undefined,
    top: at === undefined ? 0 : clamp(boundary(view, at).y - height * .28, 0, Math.max(0, view.height - height)) }));
  const { anchor } = position;
  const scroll = position.view === view ? position.top :
    clamp(anchor && view.lines.length ? boundary(view, anchor.offset).y - anchor.margin :
      resizedTop(position.view, view, position.top, height, at), 0, Math.max(0, view.height - height));
  if (position.view !== view) {
    // Keep a search or click made while matching. A manual scroll drops the queued destination.
    const row = position.top > 0 && position.view.lines[rowAt(position.view.lines, position.top + height * .45)];
    const carry = row && !view.lines.length ? { offset: row.start, margin: row.top - position.top } : undefined;
    setPosition({ view, top: scroll, anchor: pending ? anchor ?? carry : undefined });
  }
  const previous = useRef<ReadingSurface | null>(null);
  function onScroll() {
    const el = scroller.current;
    if (el && scroll !== el.scrollTop) setPosition({ view, top: el.scrollTop });
  }
  function seek(top: number) {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = clamp(top, 0, Math.max(0, view.height - height));
    onScroll();
  }
  function seekText(offset: number, margin: number) {
    if (!pending) { seek(boundary(view, offset).y - margin); return; }
    const el = scroller.current;
    if (!el) return;
    if (view.lines.length) el.scrollTop = Math.max(0, boundary(view, offset).y - margin);
    setPosition({ view, top: el.scrollTop, anchor: { offset, margin } });
  }
  useLayoutEffect(() => {
    const el = scroller.current, before = previous.current;
    if (!el) return;
    if (before !== view) {
      el.scrollTop = scroll;
      el.scrollLeft = Math.max(0, (view.width - room) / 2);
      previous.current = view;
    }
  }, [view, scroll, room]);
  const page = rowAt(view.pages, scroll + Math.min(height * .44, room * .55)) + 1;
  function jump(number: number) {
    const next = view.pages[clamp(Math.round(number), 1, view.pages.length) - 1];
    if (next) seek(next.top);
  }
  const fit = view.pages.length ? clamp(height / room / (pageRatios?.[page - 1] ?? Math.SQRT2), .25, 1) : 1;
  function zoom(n: number) { setScale(clamp(n, paper ? .25 : .7, paper ? 3 : 2)); }
  return { preview, paper, markdown, measure, scroller, pdf, view, page, scroll, room, height, scale, fit, zoom, seek, seekText, jump, onScroll };
}

export type Reading = ReturnType<typeof useReading>;
