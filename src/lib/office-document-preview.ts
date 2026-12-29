import type { Attachment } from '../types';
import { encodeBytes } from './attachment-vault';
import { officeApiBase, OfficeDocumentError, type OfficeSessionAccess } from './office-document-client';
import { embeddedOfficePreview } from './office-embedded';

export interface OfficePreviewSource {
  access: OfficeSessionAccess;
  revision: string;
}

interface CachedPreview {
  sessionId: string;
  promise: Promise<Uint8Array<ArrayBuffer>>;
  bytes: number;
  consumers: number;
  controller: AbortController;
}
const previews = new Map<string, CachedPreview>();
const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;

export function releaseOfficePreview(access: OfficeSessionAccess) {
  for (const [key, entry] of previews) {
    if (!entry.consumers && entry.sessionId === access.id) {
      previews.delete(key);
      entry.controller.abort();
    }
  }
}

function trimPreviews() {
  let bytes = [...previews.values()].reduce((total, entry) => total + entry.bytes, 0);
  for (const [key, entry] of previews) {
    if (previews.size <= 8 && bytes <= MAX_PREVIEW_BYTES) break;
    if (!entry.bytes) continue;
    previews.delete(key);
    bytes -= entry.bytes;
  }
}

/** A reading projection has no save authority. Its identity is an immutable
 * DOCX revision, and neither opening nor cancelling it assembles a draft. */
export async function loadOfficePreview(source: OfficePreviewSource, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!/^[a-f\d]{64}$/.test(source.revision)) throw new OfficeDocumentError(400, 'invalid-revision');
  signal?.throwIfAborted();
  const key = JSON.stringify([source.access.id, source.access.clientToken, source.access.embeddedOrigin, source.revision]);
  let entry = previews.get(key);
  if (!entry) {
    const cached: CachedPreview = { sessionId: source.access.id, bytes: 0, promise: undefined!, consumers: 0, controller: new AbortController() };
    cached.promise = (async () => {
      if (source.access.embeddedOrigin) return embeddedOfficePreview(source.access, source.revision, cached.controller.signal);
      const response = await fetch(`${officeApiBase}/sessions/${encodeURIComponent(source.access.id)}/preview?revision=${source.revision}`, {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(120_000),
        headers: { 'x-thoughtdag-office': '1', authorization: `Bearer ${source.access.clientToken}` },
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new OfficeDocumentError(response.status, typeof error?.error === 'string' ? error.error : 'preview-unavailable');
      }
      if (response.headers.get('x-document-revision') !== source.revision) throw new OfficeDocumentError(502, 'invalid-preview-revision');
      if (response.headers.get('content-type')?.split(';')[0].trim() !== 'application/pdf'
        || Number(response.headers.get('content-length')) > MAX_PREVIEW_BYTES) throw new OfficeDocumentError(502, 'invalid-preview');
      return new Uint8Array(await response.arrayBuffer());
    })().then(bytes => {
      if (bytes.byteLength > MAX_PREVIEW_BYTES || bytes.length < 5
        || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new OfficeDocumentError(502, 'invalid-preview');
      cached.bytes = bytes.byteLength;
      trimPreviews();
      return bytes;
    }).catch(error => { if (previews.get(key) === cached) previews.delete(key); throw error; });
    entry = cached;
    previews.set(key, cached);
  } else {
    previews.delete(key);
    previews.set(key, entry);
  }
  // Several canvas/reader hosts can share a conversion. Cancelling one host
  // only releases its wait; it must not abort another host's reading copy.
  entry.consumers++;
  try {
    if (!signal) return (await entry.promise).slice();
    const shared = entry.promise;
    return await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const abort = () => { reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      void shared.then(bytes => {
        signal.removeEventListener('abort', abort);
        if (!signal.aborted) resolve(bytes.slice());
      }, error => { signal.removeEventListener('abort', abort); reject(error); });
    });
  } finally {
    entry.consumers--;
    if (source.access.embeddedOrigin && !entry.consumers && !entry.bytes && previews.get(key) === entry) {
      previews.delete(key);
      entry.controller.abort();
    }
  }
}

/** A transient read-only PDF uses a separate cache identity and never enters
 * the canvas store, attachment vault, working file, or DOCX save pipeline. */
export function officePreviewAttachment(attachment: Attachment, revision: string, bytes: Uint8Array): Attachment {
  const content = encodeBytes(bytes);
  // This generated PDF is never an editable PDF import. Render its original
  // highlights with the page, without extracting and detaching annotations.
  return { id: `office-preview:${attachment.id}`, name: attachment.name, type: 'application/pdf',
    size: bytes.byteLength, content, pdfFileContent: content, pdfFileRevision: revision, documentFrozen: true, pdfHighlightsIndexed: true };
}
