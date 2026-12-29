import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Attachment } from '../types';
import type { MessageKey } from '../i18n';
import { decodeBytes, loadNodePdfFile, nodeFileVaultKey } from './attachment-vault';
import { vaultBinaryAddress } from './disk-storage';
import { LARGE_PDF_BYTES, queueLargePdf } from './large-pdf-jobs';
import { detachPdfInk, indexPdfHighlights, readPdfVaultBytes } from './pdf-file-background';
import { blockWindowUnload, exitReviewRequested } from './window-exit';

type Pdfjs = typeof import('pdfjs-dist');
type PdfTask = ReturnType<Pdfjs['getDocument']>;

export interface CachedPdfPage {
  width: number;
  pixelRatio: number;
  ratio: number;
  pageSize: { width: number; height: number };
  canvas: HTMLCanvasElement;
  text?: { layer: HTMLElement; hasText: boolean };
}

export interface PdfDocumentResource {
  key: string;
  document?: PDFDocumentProxy;
  imported?: Attachment['pdfAnnotations'];
  pdfjs?: Pdfjs;
  promise: Promise<{ doc: PDFDocumentProxy; pdfjs: Pdfjs }>;
  task?: PdfTask;
  source?: string;
  size: number;
  revision?: string;
  refs: number;
  disposed: boolean;
  failed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  lastUsed: number;
  pages: Map<number, CachedPdfPage>;
  frozenProject?: string;
  pageRatios: Map<number, number>;
  widths: Map<'compact' | 'reader', number>;
  canvasScroll?: { top: number; left: number };
  canvasZoom?: number;
}

const RETAIN_MS = 30_000;
const MAX_IDLE_DOCUMENTS = 4;
const MAX_PAGE_PIXELS = 4_000_000;
const resources = new Map<string, PdfDocumentResource>();
const frozenResources = new Set<PdfDocumentResource>();
const pageAccess = new WeakMap<CachedPdfPage, number>();
let accessOrder = 0;
interface PdfSaveDocument { name: string; projectId: string | null; nodeId: string; attachmentId: string }
export interface PdfSaveFailure extends PdfSaveDocument { error: MessageKey }
const saves = new Map<string, PdfSaveDocument>();
const saveListeners = new Set<() => void>();
const exitWrites = new Set<PdfSaveDocument>();
let exitFailures: readonly PdfSaveFailure[] = [];
let savingDocuments: readonly PdfSaveDocument[] = [];
let pdfjsPromise: Promise<Pdfjs> | undefined;

export function loadPdfjs(): Promise<Pdfjs> {
  return pdfjsPromise ??= Promise.all([
    import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([pdfjs, worker]) => {
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjs;
  });
}

export const pdfDocumentKey = (projectId: string | null, nodeId: string, attachmentId: string) =>
  JSON.stringify([projectId, nodeId, attachmentId]);

export const isPdfDocumentSaving = (projectId: string | null, nodeId: string, attachmentId: string) =>
  saves.has(pdfDocumentKey(projectId, nodeId, attachmentId));

export const getPendingPdfSaves = () => savingDocuments;
export const getExitPdfFailures = () => exitFailures;

export function clearExitPdfFailures() {
  exitWrites.clear();
  if (!exitFailures.length) return;
  exitFailures = [];
  if (!saves.size) window.removeEventListener('beforeunload', beforeUnload);
  publishSaves();
}

export function subscribePdfSaves(listener: () => void) {
  saveListeners.add(listener);
  return () => { saveListeners.delete(listener); };
}

function publishSaves() {
  savingDocuments = [...saves.values()];
  for (const listener of saveListeners) listener();
}

function beforeUnload(event: BeforeUnloadEvent) {
  if ((saves.size || exitFailures.length) && blockWindowUnload(event)) {
    for (const doc of saves.values()) exitWrites.add(doc);
  }
}

export function beginPdfDocumentSave(resource: PdfDocumentResource, doc: PdfSaveDocument) {
  if (saves.has(resource.key) || resource.disposed) return;
  // The write owns the document until it finishes, even after both views close.
  resource.refs++;
  saves.set(resource.key, doc);
  // Another save can start while a previous write is delaying the close.
  if (exitReviewRequested()) exitWrites.add(doc);
  exitFailures = exitFailures.filter(item => pdfDocumentKey(item.projectId, item.nodeId, item.attachmentId) !== resource.key);
  if (saves.size === 1) window.addEventListener('beforeunload', beforeUnload);
  publishSaves();
  return (error?: MessageKey) => {
    if (exitWrites.delete(doc) && error) exitFailures = [...exitFailures, { ...doc, error }];
    saves.delete(resource.key);
    if (!saves.size && !exitFailures.length) window.removeEventListener('beforeunload', beforeUnload);
    releasePdfDocument(resource);
    publishSaves();
  };
}

/** Both readers paint the current canvas marks separately from the PDF pages. */
export async function readOriginalPdfBytes(attachment: Attachment): Promise<Uint8Array> {
  const key = nodeFileVaultKey(attachment);
  const address = key && attachment.size >= LARGE_PDF_BYTES ? vaultBinaryAddress(key) : null;
  let bytes: Uint8Array;
  if (address) bytes = await readPdfVaultBytes(address);
  else {
    const content = await loadNodePdfFile(attachment);
    if (!content) throw new Error('PDF source missing');
    bytes = decodeBytes(content);
  }
  return bytes;
}

export async function readPdfPageBytes(attachment: Attachment, resource?: PdfDocumentResource): Promise<Uint8Array> {
  const bytes = await readOriginalPdfBytes(attachment);
  let saved = attachment.pdfSavedAnnotations;
  if (resource && !attachment.pdfHighlightsIndexed && !saved?.some(mark => mark.native)) {
    const marks = await indexPdfHighlights(new Blob([new Uint8Array(bytes)]), undefined, saved).catch(() => undefined);
    const native = marks?.filter(mark => mark.native);
    if (native?.length) {
      resource.imported = native;
      saved = [...native, ...(saved ?? [])];
    }
  }
  if (!saved?.length) return bytes;
  if (saved.length > 64 || bytes.length >= LARGE_PDF_BYTES) return detachPdfInk(bytes, saved);
  const { canvasPdfPages } = await import('./pdf-annotations');
  return canvasPdfPages(bytes, saved);
}

function matches(resource: PdfDocumentResource, attachment: Attachment) {
  return resource.revision === attachment.pdfFileRevision && resource.size === attachment.size
    && (!attachment.content || !resource.source || resource.source === attachment.content);
}

export function peekPdfDocument(key: string, attachment: Attachment) {
  const resource = resources.get(key);
  return resource && !resource.failed && !resource.disposed && matches(resource, attachment) ? resource : undefined;
}

function dispose(resource: PdfDocumentResource) {
  if (resource.disposed) return;
  resource.disposed = true;
  if (resource.timer) clearTimeout(resource.timer);
  if (resources.get(resource.key) === resource) resources.delete(resource.key);
  frozenResources.delete(resource);
  resource.pages.clear();
  if (resource.document) void resource.document.destroy();
  else if (resource.task) void resource.task.destroy();
}

function trimIdleDocuments() {
  const idle = [...resources.values()].filter(resource => resource.refs === 0).sort((a, b) => a.lastUsed - b.lastUsed);
  while (idle.length > MAX_IDLE_DOCUMENTS) dispose(idle.shift()!);
}

export function acquirePdfDocument(key: string, attachment: Attachment, retry = false) {
  let resource = peekPdfDocument(key, attachment);
  if (retry) resource = undefined;
  if (!resource) {
    // A still-open reader can finish using the old resource independently.
    const previous = resources.get(key);
    if (previous) {
      resources.delete(key);
      if (!previous.refs) dispose(previous);
    }
    resource = {
      key, size: attachment.size, revision: attachment.pdfFileRevision, source: attachment.content || undefined,
      refs: 0, disposed: false, failed: false, lastUsed: performance.now(),
      pages: new Map(), pageRatios: new Map(), widths: new Map(),
      promise: undefined as unknown as PdfDocumentResource['promise'],
    };
    const entry = resource;
    const load = async () => {
      if (entry.disposed) throw new Error('PDF resource released');
      const [pdfjs, bytes] = await Promise.all([loadPdfjs(), readPdfPageBytes(attachment, entry)]);
      if (entry.disposed) throw new Error('PDF resource released');
      entry.task = pdfjs.getDocument({ data: bytes });
      const doc = await entry.task.promise;
      try {
        // Size unvisited placeholders from one page without rendering it.
        const firstPage = await doc.getPage(1);
        const viewport = firstPage.getViewport({ scale: 1 });
        const ratio = viewport.height / viewport.width;
        if (Number.isFinite(ratio) && ratio > 0) entry.pageRatios.set(1, ratio);
      } catch {
        // A damaged first page can still leave later pages readable.
      }
      if (entry.disposed) { void doc.destroy(); throw new Error('PDF resource released'); }
      entry.document = doc;
      entry.pdfjs = pdfjs;
      return { doc, pdfjs };
    };
    entry.promise = (attachment.size >= LARGE_PDF_BYTES ? queueLargePdf(load) : load())
      .catch(error => { entry.failed = true; throw error; });
    resources.set(key, entry);
  }
  if (resource.timer) clearTimeout(resource.timer);
  resource.timer = undefined;
  resource.refs++;
  resource.lastUsed = performance.now();
  return resource;
}

export function releasePdfDocument(resource: PdfDocumentResource) {
  resource.refs = Math.max(0, resource.refs - 1);
  if (resource.refs) return;
  resource.lastUsed = performance.now();
  if (resources.get(resource.key) !== resource || resource.failed) { dispose(resource); return; }
  resource.timer = setTimeout(() => dispose(resource), RETAIN_MS);
  trimIdleDocuments();
}

export function getCachedPdfPage(resource: PdfDocumentResource, page: number, width: number, pixelRatio: number) {
  const cached = resource.pages.get(page);
  if (!cached || cached.width !== width || cached.pixelRatio !== pixelRatio) return undefined;
  resource.pages.delete(page);
  resource.pages.set(page, cached);
  pageAccess.set(cached, ++accessOrder);
  return cached;
}

function trimFrozenPages(project: string) {
  const entries = [...frozenResources].filter(resource => resource.frozenProject === project)
    .flatMap(resource => [...resource.pages].map(([page, snapshot]) => ({
      resource, page, order: pageAccess.get(snapshot) ?? 0, pixels: snapshot.canvas.width * snapshot.canvas.height,
    })));
  let pixels = entries.reduce((sum, entry) => sum + entry.pixels, 0);
  if (pixels <= MAX_PAGE_PIXELS) return;
  for (const entry of entries.sort((a, b) => a.order - b.order)) {
    entry.resource.pages.delete(entry.page);
    pixels -= entry.pixels;
    if (pixels <= MAX_PAGE_PIXELS) break;
  }
}

export function setPdfCacheFrozen(resource: PdfDocumentResource, projectId: string | null, frozen: boolean) {
  const project = frozen ? projectId ?? '' : undefined;
  if (resource.disposed || resource.frozenProject === project) return;
  resource.frozenProject = project;
  if (project === undefined) frozenResources.delete(resource);
  else {
    frozenResources.add(resource);
    trimFrozenPages(project);
  }
}

export function cachePdfPage(resource: PdfDocumentResource, page: number, snapshot: CachedPdfPage) {
  if (resource.disposed) return;
  resource.pages.delete(page);
  resource.pages.set(page, snapshot);
  pageAccess.set(snapshot, ++accessOrder);
  if (resource.frozenProject !== undefined) {
    trimFrozenPages(resource.frozenProject);
    return;
  }
  let pixels = [...resource.pages.values()].reduce((sum, value) => sum + value.canvas.width * value.canvas.height, 0);
  while (pixels > MAX_PAGE_PIXELS && resource.pages.size) {
    const oldest = resource.pages.keys().next().value as number;
    const removed = resource.pages.get(oldest)!;
    resource.pages.delete(oldest);
    pixels -= removed.canvas.width * removed.canvas.height;
  }
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  resources.forEach(dispose);
});
