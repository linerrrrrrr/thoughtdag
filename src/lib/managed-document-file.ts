import { diskStorageNamespace, supportsVaultBinaryIO } from './disk-storage';
import { t } from '../i18n';

export class MissingManagedFileError extends Error {
  constructor() { super(t('canvasFiles.missing')); }
}

export interface ManagedFileKey {
  canvasId: string;
  nodeId: string;
  nodeNumber?: number | null;
  attachmentId: string;
  name: string;
  treePath?: string;
}

export interface ManagedDocumentPreview {
  baseRevision: string;
  before: string;
  after: string;
}

export interface ManagedFileChange {
  nodeId: string;
  attachmentId: string;
  revision: string;
  changed: boolean;
  relocated?: boolean;
  preview?: ManagedDocumentPreview;
}

interface OfficeOrigin {
  officeNodeId?: string;
  officeFileId?: string;
}

export interface ManagedFileState extends OfficeOrigin {
  path: string;
  relativePath?: string;
  previewPath: string;
  revision: string;
  base64?: string;
  conflict?: boolean;
}

export type ManagedFileOperation =
  | { op: 'clearPreview'; expectedRevision: string }
  | { op: 'ensure'; base64: string }
  | { op: 'ensureVault'; vaultKey: string; background?: boolean }
  | { op: 'read'; knownRevision?: string }
  | { op: 'write'; expectedRevision: string; base64: string };
type ProbeItem = ManagedFileKey & { knownRevision: string; knownPath?: string };
export interface FileBinding { nodeId: string; attachmentId: string; path: string; missing?: boolean }
export interface CanvasFileLayout { folders: string[]; bindings: FileBinding[] }
export interface CanvasFileEntry { path: string; folder: boolean }
export interface FolderRoot { id: string; path: string }
export interface FolderEntry extends CanvasFileEntry {
  identity: string;
  modified: number;
  size?: number;
}
export interface FolderListing { root: string; entries: FolderEntry[] }
export interface CanvasFileSnapshot {
  root: string;
  version: string;
  entries: CanvasFileEntry[];
  bindings: FileBinding[];
  canChooseApp?: boolean;
}
export interface CanvasFileInfo extends CanvasFileEntry {
  identity: string;
  stamp: string;
  size?: number;
  count?: number;
  created: number;
  modified: number;
}
type HtmlImageRequest = { op: 'treeHtmlImages'; nodeId: string; attachmentId: string; path: string; revision: string; paths: string[]; version?: string };
type HtmlImages = { version: string; images: (string | null)[] };
type FileOperation =
  | { op: 'treeInfo'; path: string; details?: boolean }
  | { op: 'treeOpen'; path: string; app: 'default' | 'choose' }
  | { op: 'treeDelete'; path: string; expectedStamp: string }
  | { op: 'treeRename'; path: string; name: string; expectedIdentity: string }
  | { op: 'treeCopy'; source: string; destination: string; expectedIdentity: string }
  | { op: 'treeMove'; source: string; destination: string; expectedIdentity?: string }
  | { op: 'treeMkdir'; parent: string; name: string }
  | { op: 'treeRead'; path: string }
  | { op: 'treeUpload'; path: string; base64: string; uniqueName?: boolean };
export type TreeOperation =
  | (FileOperation & { rootId?: string })
  | { op: 'treeRoots' }
  | { op: 'treeOutput'; rootId: 'canvas'; nodeNumber: number; type: 'deliverable' | 'draft' | 'script'; name: string; publish: boolean }
  | { op: 'treeBrowse'; rootId: string; path: string }
  | { op: 'treeList'; folders: string[]; version?: string }
  | { op: 'treeOpenRoot' }
  | { op: 'treeRelink'; nodeId: string; attachmentId: string; path: string }
  | { op: 'treeBind'; nodeId: string; attachmentId: string; path: string; revision: string }
  | HtmlImageRequest
  | { op: 'treeLayout' }
  | { op: 'treeRestore'; folders: string[]; canvasName?: string };
type TreeResponse = CanvasFileSnapshot | CanvasFileLayout | CanvasFileInfo | FolderListing | { roots: FolderRoot[] }
  | { unchanged: true } | { path: string; identity?: string }
  | HtmlImages
  | { base64: string; revision: string } | ({ ok: true } & OfficeOrigin) | { treeError: string };
type DocumentRequest = (ManagedFileKey & ManagedFileOperation) | { op: 'probe'; items: ProbeItem[] } | { op: 'deleteCanvas'; canvasId: string }
  | (TreeOperation & { canvasId: string });
export type HostDocumentRequest = DocumentRequest & { namespace: string };
export type HostDocumentResponse = ManagedFileState | ManagedFileChange[] | { removed: true } | { missing: true; registered?: boolean } | TreeResponse;

export function browserNamespace(): string {
  const key = 'thoughtdag:managed-document-namespace';
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}

async function callHost(request: DocumentRequest): Promise<HostDocumentResponse | null> {
  if (typeof window === 'undefined' || window.location.hash.startsWith('#view=')) return null;
  const namespace = diskStorageNamespace();
  if (namespace !== 'browser') {
    const response = await fetch('/__thoughtdag_storage', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-thoughtdag-storage': '1',
        ...(request.op === 'ensureVault' && request.background && supportsVaultBinaryIO()
          ? { 'x-thoughtdag-vault-ensure': '1' } : {}) },
      body: JSON.stringify({ protocol: 3, op: 'document', namespace, origin: window.location.origin, request }),
    });
    if (!response.ok) throw new Error(`Managed document is unavailable (${response.status})`);
    return response.json() as Promise<HostDocumentResponse>;
  }
  return window.desktopAgents?.managedDocument?.({ ...request, namespace: browserNamespace() }) ?? null;
}

export async function managedDocumentFile(key: ManagedFileKey, operation: ManagedFileOperation): Promise<ManagedFileState | null> {
  const response = await callHost({ ...key, ...operation });
  if (response && 'missing' in response && response.registered) throw new MissingManagedFileError();
  if (operation.op === 'read' && response && 'missing' in response) return null;
  if (response && (Array.isArray(response) || !('previewPath' in response) || typeof response.path !== 'string' || typeof response.previewPath !== 'string'
    || !/^[\da-f]{64}$/.test(response.revision))) throw new Error('Invalid managed document response');
  return response;
}

type TreeResult<O extends TreeOperation> = O['op'] extends 'treeList' ? CanvasFileSnapshot | { unchanged: true } :
  O['op'] extends 'treeRoots' ? { roots: FolderRoot[] } :
  O['op'] extends 'treeBrowse' ? FolderListing :
  O['op'] extends 'treeInfo' ? CanvasFileInfo :
  O['op'] extends 'treeHtmlImages' ? HtmlImages | { unchanged: true } :
  O['op'] extends 'treeLayout' ? CanvasFileLayout : O['op'] extends 'treeRead' ? { base64: string; revision: string } :
  O['op'] extends 'treeMove' | 'treeRename' ? { path: string; identity: string } :
  O['op'] extends 'treeCopy' | 'treeMkdir' | 'treeUpload' | 'treeOutput' ? { path: string } : { ok: true } & OfficeOrigin;
export async function canvasFiles<O extends TreeOperation>(canvasId: string, operation: O): Promise<TreeResult<O>> {
  const response = await callHost({ canvasId, ...operation });
  if (operation.op === 'treeOpenRoot' && !(response && 'ok' in response && response.ok === true)) {
    throw new Error(t('canvasFiles.openFailed'));
  }
  if (!response) throw new Error(t('canvasFiles.failed'));
  if ('treeError' in response) {
    switch (response.treeError) {
      case 'exists': throw new Error(t('canvasFiles.exists'));
      case 'busy': throw new Error(t('canvasFiles.busy'));
      case 'invalid': throw new Error(t('rootId' in operation ? 'folder.invalid' : 'canvasFiles.invalid'));
      case 'denied': throw new Error(t('folder.denied'));
      case 'extension': throw new Error(t('canvasFiles.extension'));
      case 'openFailed': throw new Error(t('canvasFiles.fileOpenFailed'));
      case 'trashFailed': throw new Error(t('canvasFiles.trashFailed'));
      case 'changed': throw new Error(t('canvasFiles.changed'));
      case 'missing': throw new Error(t('rootId' in operation ? 'folder.missing' : 'canvasFiles.missing'));
      default: throw new Error(t('canvasFiles.failed'));
    }
  }
  return response as TreeResult<O>;
}

// A canvas card and its reader often mount together. Share that request
// and retain at most the last batch. Revalidate on every later open so
// replacing an image does not require touching the HTML file.
let lastImages: { key: string; data?: HtmlImages; pending?: Promise<HtmlImages> } | undefined;
export async function readHtmlImages(canvasId: string, request: HtmlImageRequest) {
  const key = JSON.stringify([canvasId, request.nodeId, request.attachmentId, request.revision, request.path, request.paths]);
  if (lastImages?.key !== key) lastImages = { key };
  const entry = lastImages;
  entry.pending ??= canvasFiles(canvasId, { ...request, version: entry.data?.version }).then(result => {
    if ('images' in result) entry.data = result;
    if (!entry.data) throw new Error('Missing HTML images');
    return entry.data;
  }).finally(() => { entry.pending = undefined; });
  return (await entry.pending).images;
}

export async function removeCanvasDocuments(canvasId: string) {
  const result = await callHost({ op: 'deleteCanvas', canvasId });
  if (result && !('removed' in result && result.removed)) throw new Error('Could not remove managed canvas files');
}

export async function probeManagedDocuments(items: ProbeItem[]): Promise<ManagedFileChange[]> {
  const changes: ManagedFileChange[] = [];
  for (let start = 0; start < items.length; start += 256) {
    const response = await callHost({ op: 'probe', items: items.slice(start, start + 256) });
    if (!response) return changes;
    if (!Array.isArray(response)) throw new Error('Invalid managed document probe');
    changes.push(...response);
  }
  return changes;
}
