import { diskStorageNamespace, supportsVaultBinaryIO } from './disk-storage';
import { t } from '../i18n';

export interface ManagedFileKey {
  canvasId: string;
  nodeId: string;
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
export interface CanvasFileSnapshot { root: string; version: string; entries: { path: string; folder: boolean }[]; bindings: FileBinding[] }
export type TreeOperation =
  | { op: 'treeList'; folders: string[]; version?: string }
  | { op: 'treeOpenRoot' }
  | { op: 'treeMove'; source: string; destination: string; expectedIdentity?: string }
  | { op: 'treeMkdir'; parent: string; name: string }
  | { op: 'treeRelink'; nodeId: string; attachmentId: string; path: string }
  | { op: 'treeBind'; nodeId: string; attachmentId: string; path: string; revision: string }
  | { op: 'treeRead'; path: string }
  | { op: 'treeUpload'; path: string; base64: string; uniqueName?: boolean }
  | { op: 'treeLayout' }
  | { op: 'treeRestore'; folders: string[]; canvasName?: string };
type TreeResponse = CanvasFileSnapshot | CanvasFileLayout | { unchanged: true } | { path: string; identity?: string }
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
  if (response && 'missing' in response && response.registered) throw new Error(t('canvasFiles.missing'));
  if (operation.op === 'read' && response && 'missing' in response) return null;
  if (response && (Array.isArray(response) || !('previewPath' in response) || typeof response.path !== 'string' || typeof response.previewPath !== 'string'
    || !/^[\da-f]{64}$/.test(response.revision))) throw new Error('Invalid managed document response');
  return response;
}

type TreeResult<O extends TreeOperation> = O['op'] extends 'treeList' ? CanvasFileSnapshot | { unchanged: true } :
  O['op'] extends 'treeLayout' ? CanvasFileLayout : O['op'] extends 'treeRead' ? { base64: string; revision: string } :
  O['op'] extends 'treeMove' ? { path: string; identity: string } : O['op'] extends 'treeMkdir' | 'treeUpload' ? { path: string } : { ok: true } & OfficeOrigin;
export async function canvasFiles<O extends TreeOperation>(canvasId: string, operation: O): Promise<TreeResult<O>> {
  const response = await callHost({ canvasId, ...operation });
  if (operation.op === 'treeOpenRoot' && !(response && 'ok' in response && response.ok === true)) {
    throw new Error(t('canvasFiles.openFailed'));
  }
  if (!response) throw new Error(t('canvasFiles.failed'));
  if ('treeError' in response) {
    const code = response.treeError;
    throw new Error(t(code === 'exists' ? 'canvasFiles.exists' : code === 'busy' ? 'canvasFiles.busy'
      : code === 'invalid' ? 'canvasFiles.invalid' : code === 'missing' || code === 'changed' ? 'canvasFiles.missing' : 'canvasFiles.failed'));
  }
  return response as TreeResult<O>;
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
