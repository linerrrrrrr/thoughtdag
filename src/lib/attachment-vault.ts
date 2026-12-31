import { get as idbGet, set as idbSet, del as idbDel, keys as idbKeys, diskStorageNamespace } from './disk-storage';
import type { Attachment, ThoughtNode } from '../types';
import { isNotebook } from './notebook';
import { hasNativeOfficeSource, isOfficeDocument, officeFormat, officeMime } from './office-formats';

// The attachment vault: bulky base64 payloads live in their own storage
// keys instead of inside node.data. PDF and Office originals live here — they
// never enter model context (only extractedText/editedText does). Keeping them
// out of the store shrinks the in-memory graph, every undo snapshot, and
// every persistence clone by the full weight of the PDFs.
//
// Images stay inline: their bytes ride the synchronous context-build path
// into vision requests, and they are typically an order of magnitude
// smaller than documents.
//
// Deleting a node does NOT delete its vault entries (undo must be able to
// resurrect them); orphans are swept by gcVault() at boot instead.

const KEY_PREFIX = 'att-content:';
const VIDEO_PENDING = 'att-pending-video:';
const PDF_PENDING = 'att-pending-pdf:';
type PendingUpload = { ids: string[]; expires: number };

/** A browser's boot sweep can run before a file is linked to the graph.
 * Reserve addresses before writing bytes. A crash before graph commit
 * leaves a bounded grace period, then the next sweep reclaims the orphan. */
async function reserveUpload(prefix: string, ids: string[]) {
  if (ids.length && diskStorageNamespace() === 'browser') {
    const upload: PendingUpload = { ids, expires: Date.now() + 24 * 60 * 60 * 1000 };
    await idbSet(prefix + ids[0], upload);
  }
}

export async function allocateVideoIds(count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  await reserveUpload(VIDEO_PENDING, ids);
  return ids;
}

export async function abandonVideoUpload(ids: string[]) {
  await Promise.allSettled(ids.map(id => idbDel(vaultKey(id))));
  if (ids.length && diskStorageNamespace() === 'browser') await idbDel(VIDEO_PENDING + ids[0]).catch(() => {});
}
const vaultKey = (attId: string) => `${KEY_PREFIX}${attId}`;
const REVISION_PREFIX = 'att-docx-revision:';
const revisionKey = (revision: string) => `${REVISION_PREFIX}${revision}`;
const pdfRevisionKey = (revision: string) => `att-pdf-revision:${revision}`;

/** The local host can materialize a stored document without sending its
 * potentially large base64 payload through the renderer. */
export function nodeFileVaultKey(att: Attachment): string | undefined {
  if (att.type.startsWith('video/') && !att.videoChunks) return att.contentInVault ? vaultKey(att.contentVaultId ?? att.id) : undefined;
  if (att.type === 'application/pdf') {
    if (att.pdfFileContent !== undefined) return undefined;
    if (att.pdfFileRevision) return pdfRevisionKey(att.pdfFileRevision);
  } else if (hasNativeOfficeSource(att)) {
    if (att.editedDocxContent !== undefined) return undefined;
    if (att.editedDocxRevision) return revisionKey(att.editedDocxRevision);
  } else return undefined;
  return att.contentInVault ? vaultKey(att.contentVaultId ?? att.id) : undefined;
}

// The reader and managed-file sync can request the same immutable document
// together. Share the download and decoding only while the read is in flight.
const pendingReads = new Map<string, Promise<string>>();
function readVaultContent(key: string): Promise<string> {
  let read = pendingReads.get(key);
  if (!read) {
    read = idbGet<string>(key).then(content => content ?? '').finally(() => pendingReads.delete(key));
    pendingReads.set(key, read);
  }
  return read;
}

export type DocumentRevisionPatch = Pick<Attachment,
  'editedDocxRevision' | 'editedDocxContent' | 'editedDocxSavedAt'>;

export function encodeBytes(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (native) return native.call(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function decodeBytes(base64: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as Uint8ArrayConstructor & {
    fromBase64?: (source: string) => Uint8Array<ArrayBuffer>;
  }).fromBase64;
  if (native) return native(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function savePdfFileRevision(content: string): Promise<string> {
  const id = crypto.randomUUID();
  await idbSet(pdfRevisionKey(id), content);
  return id;
}

export async function loadNodePdfFile(att: Attachment): Promise<string> {
  if (att.pdfFileContent !== undefined) return att.pdfFileContent;
  if (att.pdfFileRevision) return readVaultContent(pdfRevisionKey(att.pdfFileRevision));
  return loadAttachmentContent(att);
}

/** A saved Office package is an immutable blob. History and duplicated attachments may
 * keep referring to an older revision, independently of their attachment ID. */
export async function saveDocumentRevision(att: Attachment, blob: Blob): Promise<DocumentRevisionPatch> {
  if (!isOfficeDocument(att)) throw new Error('Native document revisions require an Office attachment.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('The editor did not return an Office archive.');
  }
  const editedDocxRevision = crypto.randomUUID();
  await idbSet(revisionKey(editedDocxRevision), encodeBytes(bytes));
  return { editedDocxRevision, editedDocxContent: undefined, editedDocxSavedAt: new Date().toISOString() };
}

// A notebook's raw JSON joins them: its base64 figures make it heavy, and
// only the reader's original view reads it (the model reads extractedText,
// the figures ride their own field).
const shouldVault = (att: Attachment): boolean =>
  (att.opaqueFile || att.type === 'application/pdf' || hasNativeOfficeSource(att) || isNotebook(att)) && !!att.content && !att.contentInVault;
const shouldVaultRevision = (att: Attachment): boolean => isOfficeDocument(att) && att.editedDocxContent !== undefined;

const unsupported = new WeakSet<Attachment>();
export function needsOfficeMigration(att: Attachment) {
  if (!att.opaqueFile || unsupported.has(att)) return false;
  const format = officeFormat(att.name);
  return format === 'xlsx' || format === 'pptx';
}

/** Earlier builds kept workbooks and presentations as opaque attachments.
 * Validate their bytes before enabling editing, preserving every file binding. */
async function migrateOfficeAttachment(att: Attachment): Promise<Attachment> {
  const format = officeFormat(att.name);
  if (format !== 'xlsx' && format !== 'pptx') return att;
  try {
    const { officeReadingMetadata } = await import('./office-index');
    const { text, ...metadata } = await officeReadingMetadata(format, await loadDocumentContent(att));
    return { ...att, ...metadata, opaqueFile: undefined, type: officeMime(format),
      officeFileId: att.officeFileId ?? att.id, extractedText: att.extractedText ?? text };
  } catch {
    // Corrupt, encrypted or nonstandard files remain downloadable as before.
    unsupported.add(att);
    return att;
  }
}

// Only the object produced by this exact write can vouch for its inline
// predecessor. Restored attachments and copies must verify the stored bytes.
const officeTransfers = new WeakMap<Attachment, WeakRef<Attachment>>();
export function inlineOfficeSource(file: Attachment) {
  return officeTransfers.get(file)?.deref();
}

/** Move a bulky payload into the vault; returns the lightened attachment.
    Other (and already-vaulted) attachments pass through unchanged. */
export async function internAttachment(att: Attachment): Promise<Attachment> {
  let next = att;
  if (att.videoParts?.length && att.type.startsWith('video/')) {
    const videoChunks = await allocateVideoIds(att.videoParts.length);
    try {
      for (const [index, part] of att.videoParts.entries()) {
        if (!part || typeof part !== 'string') throw new Error('Invalid media chunk');
        await idbSet(vaultKey(videoChunks[index]), part);
      }
    } catch (error) {
      await abandonVideoUpload(videoChunks);
      throw error;
    }
    return { ...att, content: '', contentInVault: true, contentVaultId: undefined, videoChunks, videoParts: undefined };
  }
  if (shouldVault(att)) {
    let id = att.contentVaultId ?? att.id;
    const existing = await idbGet<string>(vaultKey(id));
    if (existing !== undefined && existing !== att.content) id = crypto.randomUUID();
    if (existing !== att.content) {
      if (att.type === 'application/pdf') await reserveUpload(PDF_PENDING, [id]);
      await idbSet(vaultKey(id), att.content);
    }
    next = { ...next, content: '', contentInVault: true, ...(id !== att.id && { contentVaultId: id }) };
  }
  if (shouldVaultRevision(att)) {
    // An imported canvas must not rewrite a different revision already used
    // by another canvas or its undo history, even if its IDs collide.
    let revision = att.editedDocxRevision || crypto.randomUUID();
    const existing = await idbGet<string>(revisionKey(revision));
    if (existing !== undefined && existing !== att.editedDocxContent) revision = crypto.randomUUID();
    await idbSet(revisionKey(revision), att.editedDocxContent);
    next = { ...next, editedDocxRevision: revision };
    delete next.editedDocxContent;
  }
  if (att.pdfFileContent !== undefined) {
    next = { ...next, pdfFileRevision: await savePdfFileRevision(att.pdfFileContent) };
    delete next.pdfFileContent;
  }
  if (next !== att && hasNativeOfficeSource(att) && !nodeFileVaultKey(att) && nodeFileVaultKey(next)) {
    officeTransfers.set(next, new WeakRef(att));
  }
  return needsOfficeMigration(next) ? migrateOfficeAttachment(next) : next;
}

/** The attachment's payload, wherever it lives. '' when the vault entry is
    missing (cleared storage) — callers surface their own error state. */
export async function loadAttachmentContent(att: Attachment): Promise<string> {
  if (!att.contentInVault) return att.content;
  return readVaultContent(vaultKey(att.contentVaultId ?? att.id));
}

/** Read the latest explicitly saved Office package. A missing revision must surface as
 * missing, never silently reopen the original and hide the user's edits.
 * Legacy HTML copies deliberately do not overwrite the native source. */
export async function loadDocumentContent(att: Attachment): Promise<string> {
  if (att.editedDocxContent !== undefined) return att.editedDocxContent;
  if (att.editedDocxRevision) return readVaultContent(revisionKey(att.editedDocxRevision));
  return loadAttachmentContent(att);
}

export async function inlineVaultedAttachment(file: Attachment): Promise<Attachment> {
  if (!file.contentInVault && !file.editedDocxRevision && !file.pdfFileRevision) return file;
  const snapshot = { ...file };
  if (file.videoChunks?.length) {
    snapshot.videoParts = [];
    for (const id of file.videoChunks) {
      const part = await readVaultContent(vaultKey(id));
      if (!part) throw new Error('Missing video chunk');
      snapshot.videoParts.push(part);
    }
    delete snapshot.videoChunks;
    delete snapshot.contentInVault;
  } else if (file.contentInVault) {
    snapshot.content = await loadAttachmentContent(file);
    if (!snapshot.content) throw new Error(`Original attachment is missing: ${file.name}`);
    delete snapshot.contentInVault;
    delete snapshot.contentVaultId;
  }
  if (file.editedDocxRevision && file.editedDocxContent === undefined) {
    snapshot.editedDocxContent = await loadDocumentContent(file);
    if (!snapshot.editedDocxContent) throw new Error(`Saved Office revision is missing: ${file.name}`);
  }
  if (file.pdfFileRevision && file.pdfFileContent === undefined) {
    snapshot.pdfFileContent = await loadNodePdfFile(file);
    if (!snapshot.pdfFileContent) throw new Error(`Saved PDF revision is missing: ${file.name}`);
  }
  return snapshot;
}

async function mapNodeAttachments(nodes: ThoughtNode[], map: (file: Attachment) => Promise<Attachment>) {
  const out: ThoughtNode[] = [];
  const mapFiles = async (files: Attachment[]) => {
    const result: Attachment[] = [];
    for (const file of files) result.push(await map(file));
    return result;
  };
  for (const node of nodes) {
    const attachments = node.data.attachments;
    const cards = node.data.sideCards;
    const guidance = node.data.promptGuidance;
    if (!attachments?.length && !cards?.length && !guidance?.some(record => record.attachments.length)) {
      out.push(node);
      continue;
    }
    const next = attachments && await mapFiles(attachments);
    const sideCards = cards && await mapFiles(cards);
    const promptGuidance = [];
    for (const record of guidance ?? []) {
      const files = await mapFiles(record.attachments);
      promptGuidance.push(files.every((file, index) => file === record.attachments[index]) ? record : { ...record, attachments: files });
    }
    out.push(next?.some((file, index) => file !== attachments?.[index]) || sideCards?.some((file, index) => file !== cards?.[index])
      || promptGuidance?.some((record, index) => record !== guidance?.[index])
      ? { ...node, data: { ...node.data, attachments: next, ...(sideCards && { sideCards }), promptGuidance } } : node);
  }
  return out;
}

/** Complete, portable payloads for native exports and backups. */
export const inlineVaultedContent = (nodes: ThoughtNode[]) => mapNodeAttachments(nodes, inlineVaultedAttachment);
export const internNodes = (nodes: ThoughtNode[]) => mapNodeAttachments(nodes, internAttachment);

/** Sweep vault entries no canvas references anymore. `referencedIds` must
 * cover EVERY project's attachments. Native revisions are retained unless the
 * caller supplies a complete revision set, including retained undo snapshots;
 * a copied attachment can reference a revision owned by a different ID. */
export async function gcVault(referencedIds: Set<string>, referencedDocxRevisions?: ReadonlySet<string>): Promise<number> {
  const all = (await idbKeys()) as string[];
  const pending = new Set<string>();
  for (const k of all) {
    if (typeof k !== 'string' || !(k.startsWith(VIDEO_PENDING) || k.startsWith(PDF_PENDING))) continue;
    const upload = await idbGet<PendingUpload>(k);
    if (!upload || !Array.isArray(upload.ids)) continue;
    if (upload.expires > Date.now()) upload.ids.forEach(id => pending.add(id));
    else await idbDel(k);
  }
  let swept = 0;
  for (const k of all) {
    if (typeof k !== 'string') continue;
    if (k.startsWith(REVISION_PREFIX)) {
      if (!referencedDocxRevisions || referencedDocxRevisions.has(k.slice(REVISION_PREFIX.length))) continue;
    } else if (k.startsWith(KEY_PREFIX)) {
      if (referencedIds.has(k.slice(KEY_PREFIX.length)) || pending.has(k.slice(KEY_PREFIX.length))) continue;
    } else continue;
    await idbDel(k);
    swept++;
  }
  return swept;
}
