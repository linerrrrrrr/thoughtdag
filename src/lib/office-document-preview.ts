import type { Attachment } from '../types';
import { API_BASE } from './constants';
import { encodeBytes } from './attachment-vault';
import { OfficeDocumentError, type OfficeSessionAccess } from './office-document-client';

export interface OfficePreviewSource {
  access: OfficeSessionAccess;
  revision: string;
}

interface CachedPreview { promise: Promise<Uint8Array<ArrayBuffer>>; bytes: number }
const previews = new Map<string, CachedPreview>();
const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;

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
  const key = JSON.stringify([source.access.id, source.access.clientToken, source.revision]);
  let entry = previews.get(key);
  if (!entry) {
    const cached: CachedPreview = { bytes: 0, promise: undefined! };
    cached.promise = (async () => {
      const response = await fetch(`${API_BASE}/api/office/sessions/${encodeURIComponent(source.access.id)}/preview?revision=${source.revision}`, {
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
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_PREVIEW_BYTES || bytes.length < 5
        || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new OfficeDocumentError(502, 'invalid-preview');
      cached.bytes = bytes.byteLength;
      trimPreviews();
      return bytes;
    })().catch(error => { if (previews.get(key) === cached) previews.delete(key); throw error; });
    entry = cached;
    previews.set(key, cached);
  } else {
    previews.delete(key);
    previews.set(key, entry);
  }
  // Several canvas/reader hosts can share a conversion. Cancelling one host
  // only releases its wait; it must not abort another host's reading copy.
  if (!signal) return (await entry.promise).slice();
  return new Promise((resolve, reject) => {
    const abort = () => { reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    void entry!.promise.then(bytes => {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) resolve(bytes.slice());
    }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** A transient read-only PDF uses a separate cache identity and never enters
 * the canvas store, attachment vault, working file, or DOCX save pipeline. */
export function officePreviewAttachment(attachment: Attachment, revision: string, bytes: Uint8Array): Attachment {
  const content = encodeBytes(bytes);
  return { id: `office-preview:${attachment.id}`, name: attachment.name, type: 'application/pdf',
    size: bytes.byteLength, content, pdfFileContent: content, pdfFileRevision: revision, documentFrozen: true };
}
