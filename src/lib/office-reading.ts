import type { Attachment } from '../types';
import { inlineOfficeSource, loadDocumentContent, nodeFileVaultKey } from './attachment-vault';
import { diskStorageNamespace } from './disk-storage';
import { openOfficeDocument } from './office-document-client';
import type { WorkbookSheet } from './office-workbook';
import { loadOfficePreview, officePreviewAttachment, releaseOfficePreview, type OfficePreviewSource } from './office-document-preview';

interface ReadingRequest {
  projectId: string; nodeId: string; attachment: Attachment;
  source?: OfficePreviewSource & { content?: string };
  /** Omitted for the workbook's original active sheet. */
  sheet?: WorkbookSheet;
}

interface Reading {
  vault?: string;
  inline?: string;
  revision?: string;
  controller: AbortController;
  consumers: number;
  promise: Promise<Attachment>;
  paper?: Attachment;
}

// Cache each read-only conversion, including the session POST. The unmodified
// draft already has its own immutable preview in loadOfficePreview.
const readings = new Map<string, Reading>();
const MAX_ENCODED_BYTES = 64 * 1024 * 1024;

function scope({ projectId, nodeId, attachment: file, sheet, source }: ReadingRequest) {
  const edited = !!file.editedDocxRevision || file.editedDocxContent !== undefined;
  return JSON.stringify([diskStorageNamespace(), projectId, nodeId, file.id, file.name, edited,
    sheet?.id, source?.access.id, source?.revision]);
}

function matches(entry: Reading, file: Attachment) {
  if (entry.controller.signal.aborted) return false;
  const vault = nodeFileVaultKey(file);
  if (!vault) return !entry.vault && entry.inline === (file.editedDocxContent ?? file.content);
  if (entry.inline !== undefined) {
    const source = inlineOfficeSource(file);
    return !!source && entry.inline === (source.editedDocxContent ?? source.content);
  }
  // A restored original can have the same attachment ID but a new working
  // file digest. An explicitly saved package has its own immutable revision.
  return entry.vault === vault && entry.revision === (file.editedDocxRevision ?? file.nodeFileRevision);
}

export function peekOfficeReading(request: ReadingRequest): Attachment | undefined {
  if (request.source && !request.sheet) return;
  const entry = readings.get(scope(request));
  return entry?.paper && matches(entry, request.attachment) ? entry.paper : undefined;
}

function trim() {
  let remaining = MAX_ENCODED_BYTES, slots = 8;
  for (const [key, entry] of [...readings].reverse()) {
    if (!entry.paper) continue;
    const size = entry.paper.content.length + (entry.inline?.length ?? 0);
    if (!slots || size > remaining) readings.delete(key);
    else { remaining -= size; slots--; }
  }
}

function release(entry: Reading) {
  // A vault handoff detaches both views before their effects (including
  // dynamic imports) can resubscribe. Allow that turn to finish first.
  if (--entry.consumers === 0 && !entry.paper) setTimeout(() => {
    if (!entry.consumers && !entry.paper) entry.controller.abort();
  }, 0);
}

function subscribe(entry: Reading, signal: AbortSignal) {
  entry.consumers++;
  return new Promise<Attachment>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  }).finally(() => release(entry));
}

async function readPackage({ projectId, nodeId, attachment, source, sheet }: ReadingRequest, signal: AbortSignal, previous?: Reading) {
  // internAttachment moves inline packages to immutable vault keys. Keep the
  // in-flight conversion alive while checking the newly stored bytes once.
  if (previous) previous.consumers++;
  let content: string;
  try {
    content = source ? source.content ?? '' : await loadDocumentContent(attachment);
    signal.throwIfAborted();
    if (!content) throw new Error('Document bytes are unavailable');
    if (previous?.inline === content) return subscribe(previous, signal);
  } finally {
    if (previous) release(previous);
  }
  if (sheet) {
    const { workbookSheetContent } = await import('./office-workbook');
    signal.throwIfAborted();
    content = await workbookSheetContent(content, sheet);
  }
  const [{ useI18n }, { browserNamespace }] = await Promise.all([import('../i18n'), import('./managed-document-file')]);
  signal.throwIfAborted();
  const namespace = diskStorageNamespace();
  const session = await openOfficeDocument({
    scope: { projectId, nodeId, attachmentId: attachment.id, namespace: namespace === 'browser' ? browserNamespace() : namespace },
    name: attachment.name, content, mode: 'view', previewOnly: true, lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en',
  }, signal);
  const bytes = await loadOfficePreview({ access: session, revision: session.baseRevision }, signal);
  // The encoded attachment is shared with PDF.js. Do not retain another copy
  // of these bytes in the lower-level draft/session cache.
  releaseOfficePreview(session);
  signal.throwIfAborted();
  if (!sheet) return officePreviewAttachment(attachment, session.baseRevision, bytes);
  // Server revisions always refer to real package bytes. Keep local reading
  // coordinates scoped to the original revision and stable worksheet ID.
  const revision = source?.revision ?? attachment.editedDocxRevision ?? attachment.nodeFileRevision ?? session.baseRevision;
  const paper = officePreviewAttachment(attachment, `${revision}:sheet:${sheet.id}`, bytes);
  paper.id += `:sheet:${sheet.id}`;
  return paper;
}

export async function loadOfficeReading(request: ReadingRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const { attachment, source } = request;
  if (source && !request.sheet) {
    const bytes = await loadOfficePreview(source, signal);
    signal.throwIfAborted();
    return officePreviewAttachment(attachment, source.revision, bytes);
  }
  const key = scope(request), existing = readings.get(key);
  const vault = nodeFileVaultKey(attachment);
  if (existing && matches(existing, attachment)) {
    if (vault && !existing.vault) {
      existing.vault = vault;
      existing.revision = attachment.editedDocxRevision ?? attachment.nodeFileRevision;
      existing.inline = undefined;
    }
    readings.delete(key);
    readings.set(key, existing);
    return subscribe(existing, signal);
  }
  const previous = vault && existing?.inline && !existing.controller.signal.aborted ? existing : undefined;
  const controller = new AbortController();
  const entry: Reading = {
    vault, inline: vault ? undefined : attachment.editedDocxContent ?? attachment.content,
    revision: attachment.editedDocxRevision ?? attachment.nodeFileRevision,
    controller, consumers: 0,
    promise: readPackage(request, controller.signal, previous).then(paper => {
      entry.paper = paper;
      trim();
      return paper;
    }).catch(error => {
      if (readings.get(key) === entry) readings.delete(key);
      throw error;
    }),
  };
  readings.delete(key);
  readings.set(key, entry);
  return subscribe(entry, signal);
}
