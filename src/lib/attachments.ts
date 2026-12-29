import type { Attachment } from '../types';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { generateId } from '../utils';
import { extractPdf } from './api';
import { PDF_VISION_PAGE_THRESHOLD } from './constants';
import { decodeBytes, encodeBytes, internAttachment } from './attachment-vault';
import { hasCanvasFileHost } from './canvas-file-layout';
import { loadPdfjs } from './pdf-document-cache';
import { NOTEBOOK_EXTENSION, NOTEBOOK_FIGURE_THRESHOLD, NOTEBOOK_TYPE, isNotebook, notebookMaterial, parseNotebook } from './notebook';
import { toast } from './ui-store';
import { fmt, t } from '../i18n';
import { DOCX_MIME_TYPE } from './document-copy';
import { officeFormat, officeMime } from './office-formats';
import { storeVaultFile, supportsVaultBinaryIO } from './disk-storage';
import { LARGE_PDF_BYTES, queueLargePdf } from './large-pdf-jobs';
import { extractPdfInBackground, indexPdfHighlights } from './pdf-file-background';
import { isHtmlFile } from './html-file';
import { videoType } from './video';
export { HTML_EXTENSIONS, isHtmlFile } from './html-file';

// last-resort readable copy when the HTML extraction pipeline itself fails
function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*(\s*\n\s*)+/g, '\n\n')
    .trim();
}

export const TEXT_EXTENSIONS = /\.(md|txt|js|ts|tsx|jsx|py|json|csv|yaml|yml|toml|sh|bash|zsh|c|cpp|h|hpp|java|rs|go|rb|swift|kt|css|xml|sql|r|m|lua)$/i;

// Formats we do not parse but whose own apps export PDF in one click — met
// with guidance instead of silence (readFileToAttachment returns null)
const OFFICE_EXPORT_HINT = /\.(ppt|key|odp|doc|rtf|odt|xls|numbers|ods)$/i;

// accept attribute for <input type="file"> — keep in sync with TEXT_EXTENSIONS
export const FILE_INPUT_ACCEPT =
  'image/*,video/*,.mp4,.webm,.m4v,.mov,.ogv,.mkv,.pdf,.docx,.xlsx,.pptx,.ipynb,.txt,.md,.js,.ts,.tsx,.jsx,.py,.json,.csv,.yaml,.yml,.toml,.sh,.c,.cpp,.h,.java,.rs,.go,.rb,.swift,.css,.html,.htm,.xhtml,.xhtm,.xml,.sql';
export const attachmentFileAccept = () => hasCanvasFileHost() ? undefined : FILE_INPUT_ACCEPT;

// Identity of an attachment's content — used to dedup the same file uploaded
// to multiple nodes or reached via multiple DAG paths.
export { attachmentFingerprint } from './attachment-fingerprint';

// Read a File into an Attachment (no server round-trip). Returns null for
// unsupported types. PDF content is raw base64; extraction happens in processFile.
export function readFileToAttachment(file: File, id = generateId()): Promise<Attachment | null> {
  return new Promise((resolve, reject) => {
    const addedAt = new Date().toISOString();
    const isImage = file.type.startsWith('image/');
    const isPDF = file.type === 'application/pdf' || file.name.endsWith('.pdf');
    const isHTML = isHtmlFile(file);
    const isNotebookFile = NOTEBOOK_EXTENSION.test(file.name);
    const isText = file.type.startsWith('text/') || TEXT_EXTENSIONS.test(file.name);
    const format = officeFormat(file.name);

    if (isImage) {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(new Error('File read aborted'));
      reader.onload = () => {
        const base64 = (reader.result as string).split(',')[1];
        resolve({
          id, name: file.name, type: file.type, size: file.size, addedAt,
          content: base64, thumbnailUrl: reader.result as string,
        });
      };
      reader.readAsDataURL(file);
    } else if (videoType(file)) {
      void file.arrayBuffer().then(bytes => resolve({ id, name: file.name, type: videoType(file), size: file.size,
        addedAt, opaqueFile: true, content: encodeBytes(new Uint8Array(bytes)) })).catch(reject);
    } else if (isPDF) {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(new Error('File read aborted'));
      reader.onload = () => {
        const base64 = (reader.result as string).split(',')[1];
        resolve({ id, name: file.name, type: 'application/pdf', size: file.size, addedAt, content: base64 });
      };
      reader.readAsDataURL(file);
    } else if (format === 'xlsx' || format === 'pptx') {
      void file.arrayBuffer().then(async buf => {
        const { officeReadingMetadata } = await import('./office-index');
        const { text, ...metadata } = await officeReadingMetadata(format, buf);
        resolve({ id, officeFileId: id, name: file.name, type: officeMime(format), size: file.size, addedAt,
          content: encodeBytes(new Uint8Array(buf)), extractedText: text, ...metadata });
      }).catch(reject);
    } else if (format === 'docx') {
      // Keep source bytes separate from the readable Markdown copy. Conversion
      // is local and lazy; no upload or source-file modification is involved.
      void file.arrayBuffer().then(async (buf) => {
        try {
          const mammoth = await import('mammoth');
          const { documentHtmlToMarkdown, sanitizeDocumentHtml } = await import('./html-material');
          const { restoreDocxImageSizes } = await import('./docx-image-sizes');
          const { docxReadingMetadata } = await import('./document-highlights');
          const r = await mammoth.convertToHtml({ arrayBuffer: buf });
          const documentHtml = await sanitizeDocumentHtml(await restoreDocxImageSizes(buf, r.value));
          const extractedText = await documentHtmlToMarkdown(documentHtml);
          resolve({ id, officeFileId: id, name: file.name, type: DOCX_MIME_TYPE, size: file.size, addedAt,
            content: encodeBytes(new Uint8Array(buf)), extractedText, documentHtml, ...await docxReadingMetadata(buf) });
        } catch {
          resolve(null);
        }
      }).catch(() => resolve(null));
    } else if (isHTML) {
      // Raw source serves the node and reader previews; the readable
      // Markdown (extractedText) is produced async in processFile
      file.text().then((text) => {
        resolve({ id, name: file.name, type: 'text/html', size: file.size, addedAt, content: text });
      }).catch(reject);
    } else if (isNotebookFile) {
      // raw JSON serves the reader's original view; processFile writes the
      // model channel (extractedText) and the figures
      file.text().then((text) => {
        resolve({ id, name: file.name, type: NOTEBOOK_TYPE, size: file.size, addedAt, content: text });
      }).catch(reject);
    } else if (isText) {
      file.text().then((text) => {
        resolve({ id, name: file.name, type: file.type || 'text/plain', size: file.size, addedAt, content: text });
      }).catch(reject);
    } else {
      resolve(null);
    }
  });
}

// A file import already has bytes; saved originals come from the vault as base64.
export async function openPdf(source: string | Uint8Array): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: typeof source === 'string' ? decodeBytes(source) : source, verbosity: 0 });
  try {
    return await task.promise;
  } catch (error) {
    await task.destroy();
    throw error;
  }
}

// The vision model consumes one bounded image at a time, even for a whole book.
export async function renderPdfRecognitionPage(doc: PDFDocumentProxy, number: number): Promise<string> {
  const page = await doc.getPage(number);
  const canvas = document.createElement('canvas');
  try {
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(150 / 72, 1568 / Math.max(size.width, size.height)) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context');
    await page.render({ canvasContext: ctx, viewport, background: '#fff' }).promise;
    return canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

export interface ProcessFileCallbacks {
  /** Returning false discards a removed file before its extraction starts. */
  add: (att: Attachment) => void | false;
  /** Called after async PDF extraction with the fields to merge in. */
  update: (attachmentId: string, patch: Partial<Attachment>) => void;
  progress?: (state: PdfImportProgress) => void;
  signal?: AbortSignal;
}

export type PdfImportProgress =
  | { phase: 'queued' }
  | { phase: 'saving' }
  | { phase: 'transfer'; done: number; total: number }
  | { phase: 'extracting'; done: number; total: number };

async function processLargePdf(file: File, cb: ProcessFileCallbacks, id?: string): Promise<void> {
  if (file.size > 192 * 1024 * 1024) {
    toast('error', `${file.name}: ${t('content.pdfTooLarge')}`);
    return;
  }
  cb.progress?.({ phase: 'queued' });
  await queueLargePdf(async () => {
    if (cb.signal?.aborted) return;
    const attachmentId = id ?? generateId();
    const vaultId = crypto.randomUUID();
    const light: Attachment = { id: attachmentId, name: file.name, type: 'application/pdf', size: file.size,
      addedAt: new Date().toISOString(), content: '', contentInVault: true, contentVaultId: vaultId };
    try {
      let lastReport = 0;
      await storeVaultFile(`att-content:${vaultId}`, file, (done, total) => {
        if (done === total || performance.now() - lastReport >= 150) {
          cb.progress?.({ phase: 'transfer', done, total });
          lastReport = performance.now();
        }
      }, () => cb.progress?.({ phase: 'saving' }), cb.signal);
    } catch {
      if (!cb.signal?.aborted) toast('error', `${file.name}: ${t('attach.readFailed')}`);
      return;
    }
    let result: Awaited<ReturnType<typeof extractPdfInBackground>> | undefined;
    try {
      cb.progress?.({ phase: 'extracting', done: 0, total: 0 });
      result = await extractPdfInBackground(file, (done, total) => cb.progress?.({ phase: 'extracting', done, total }), cb.signal);
    } catch {
      if (cb.signal?.aborted) return;
      toast('info', `${file.name}: ${t('content.pdfExtractFailed')}`);
    }
    if (cb.add({ ...light, pdfAnnotations: result?.marks, pdfSavedAnnotations: result?.marks, pdfHighlightsIndexed: result?.marks && true, isExtracting: !!result }) === false) return;
    cb.update(attachmentId, result ? {
      extractedText: result.text, numPages: result.numPages,
      renderMode: result.numPages > PDF_VISION_PAGE_THRESHOLD ? 'text-only' : 'full', isExtracting: false,
    } : { isExtracting: false });
  });
}

/**
 * Full upload pipeline shared by composers and the node drop zone:
 * read the file, hand it to `add`, and for
 * PDFs run server-side extraction and deliver the result via `update`.
 */
export async function processFile(file: File, cb: ProcessFileCallbacks, id?: string): Promise<void> {
  if (videoType(file)) {
    try {
      const { storeVideo } = await import('./video-storage');
      const saved = await storeVideo(file, id ?? generateId(), cb.signal);
      if (!cb.signal?.aborted) cb.add(saved);
    } catch {
      if (!cb.signal?.aborted) toast('error', file.name + ': ' + t('attach.readFailed'));
    }
    return;
  }
  if (OFFICE_EXPORT_HINT.test(file.name) && !hasCanvasFileHost()) {
    toast('info', `${file.name}: ${t('content.officeExportHint')}`);
    return;
  }
  if ((file.type === 'application/pdf' || file.name.endsWith('.pdf')) && file.size >= LARGE_PDF_BYTES && supportsVaultBinaryIO()) {
    return processLargePdf(file, cb, id);
  }
  let att: Attachment | null;
  try {
    att = await readFileToAttachment(file, id);
    if (!att && hasCanvasFileHost()) {
      att = { id: id ?? generateId(), name: file.name, size: file.size, addedAt: new Date().toISOString(),
        type: 'application/octet-stream', opaqueFile: true, content: encodeBytes(new Uint8Array(await file.arrayBuffer())) };
    }
  } catch {
    toast('error', `${file.name}: ${t('attach.readFailed')}`);
    return;
  }
  if (!att) {
    toast('info', fmt(t('toast.unsupportedFile'), { name: file.name }));
    return;
  }

  if (isHtmlFile(att)) {
    if (cb.add({ ...att, isExtracting: true }) === false) return;
    try {
      const { extractHtmlMaterial } = await import('./html-material');
      const r = await extractHtmlMaterial(att.content);
      cb.update(att.id, { extractedText: r.markdown, numPages: r.numPages, isExtracting: false });
    } catch {
      // extraction machinery unavailable → the crude tag strip keeps the
      // material usable (same net the link snapshot route uses)
      cb.update(att.id, { extractedText: stripHtmlTags(att.content), isExtracting: false });
    }
    return;
  }

  if (isNotebook(att)) {
    let material: ReturnType<typeof notebookMaterial>;
    try {
      material = notebookMaterial(parseNotebook(att.content));
    } catch {
      toast('info', `${file.name}: ${t('content.notebookUnreadable')}`);
      return;
    }
    const light = await internAttachment(att);
    if (cb.add({ ...light, isExtracting: true }) === false) return;
    const n = material.figures.length;
    cb.update(att.id, {
      extractedText: material.text,
      figures: n ? material.figures : undefined,
      renderMode: n === 0 ? undefined : n > NOTEBOOK_FIGURE_THRESHOLD ? 'text-only' : 'full',
      isExtracting: false,
    });
    return;
  }

  if (att.type !== 'application/pdf') {
    cb.add(await internAttachment(att));
    return;
  }

  // The original PDF bytes go straight to the vault — the store only ever
  // sees the lightened attachment. Extraction below keeps using the local
  // `att.content` closure value.
  const [light, marks] = await Promise.all([
    internAttachment(att), indexPdfHighlights(file, cb.signal).catch(() => undefined),
  ]);
  if (cb.signal?.aborted || cb.add({ ...light, pdfAnnotations: marks, pdfSavedAnnotations: marks, pdfHighlightsIndexed: marks && true, isExtracting: true }) === false) return;
  try {
    const data = await extractPdf(att.content);
    // A proxy whose pdfjs is broken answers 200 with an all-empty result
    // (the desktop app did exactly this for every PDF). Treat it as the
    // failure it is so the browser fallback below takes over.
    if (!data.numPages && !data.text?.trim()) throw new Error('empty extraction result');
    const numPages = data.numPages || 0;
    cb.update(att.id, {
      extractedText: data.text,
      numPages,
      renderMode: numPages > PDF_VISION_PAGE_THRESHOLD ? 'text-only' : 'full',
      isExtracting: false,
    });
  } catch {
    // The public demo has no extraction backend. Read the same text layer
    // with the browser worker and leave scanned pages in the original.
    let doc: PDFDocumentProxy | undefined;
    try {
      doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
      const pages: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        try {
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
          page.cleanup();
        } catch { pages.push(''); }
      }
      cb.update(att.id, {
        extractedText: pages.join('\n\n').trim(),
        numPages: doc.numPages,
        renderMode: doc.numPages > PDF_VISION_PAGE_THRESHOLD ? 'text-only' : 'full',
        isExtracting: false,
      });
    } catch {
      cb.update(att.id, { isExtracting: false });
    } finally {
      await doc?.destroy();
    }
  }
}
