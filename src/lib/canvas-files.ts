import { create } from 'zustand';
import { getCanvasStore, useStore } from '../store';
import type { CanvasStore } from '../store/canvas-sessions';
import { useProjects } from '../store/projects';
import type { Attachment, ThoughtNode } from '../types';
import { t } from '../i18n';
import { canvasFiles, type CanvasFileEntry, type FileBinding } from './managed-document-file';
import { decodeBytes, internAttachment } from './attachment-vault';
import { initialFileHeight } from './node-geometry';
import type { InsertionTarget } from './canvas-insertion';
import { insertionSelectionKey } from './canvas-selection';
import { officeFormat, officeMime } from './office-formats';

export type FileTarget = Pick<FileBinding, 'nodeId' | 'attachmentId'>;
export interface FileClipboard {
  canvasId: string;
  mode: 'cut' | 'copy';
  // Capture identity on copy/cut without blocking selection of the destination.
  items: (CanvasFileEntry & { identity: Promise<string | undefined> })[];
}
export type FileCommand = 'open' | 'reader' | 'default' | 'choose' | 'newFolder' | 'cut' | 'copy' | 'paste' | 'rename' | 'delete' | 'properties';
export function fileShortcut(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): FileCommand | undefined {
  if (event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    if (event.altKey) return;
    if (key === 'x') return 'cut';
    if (key === 'c') return 'copy';
    if (key === 'v') return 'paste';
    return;
  }
  if (event.altKey) return key === 'enter' ? 'properties' : undefined;
  if (key === 'f2') return 'rename';
  if (key === 'delete') return 'delete';
}
export interface FolderLocation { rootId: string; dir: string; file?: string }
export const useFilePanel = create<{ canvasId?: string; target?: FileTarget; clipboard?: FileClipboard; location?: FolderLocation }>(() => ({}));
export function showFolderInPanel(canvasId: string, rootId: string, dir = '') {
  if (useProjects.getState().activeId !== canvasId || useProjects.getState().switching) return;
  useFilePanel.setState({ canvasId, target: undefined, location: { rootId, dir } });
}
export const closeFilePanel = () => useFilePanel.setState({ canvasId: undefined, target: undefined, location: undefined });
export function showFilePanel(target?: FileTarget) {
  const canvasId = useProjects.getState().activeId;
  if (canvasId) useFilePanel.setState({ canvasId, target, location: undefined });
}
export const fileTreeChanged = () => window.dispatchEvent(new Event('thoughtdag:canvas-files-changed'));
export const treeMime = 'application/x-thoughtdag-workspace-file';
export interface TreeDrag { canvasId: string; path: string; folder: boolean }
export function readTreeDrag(transfer: DataTransfer, canvasId: string): TreeDrag | undefined {
  try {
    const item = JSON.parse(transfer.getData(treeMime));
    if (item.canvasId === canvasId && typeof item.path === 'string' && typeof item.folder === 'boolean') return item;
  } catch { /* A drag from another application has no canvas payload. */ }
}

/** Bind the existing disk entry before publishing the node so the background
 * synchronizer never materializes a second copy during import. */
export async function placeTreeFile(canvasId: string, path: string, position: InsertionTarget, options: {
  displayName?: string;
  findRoom?: boolean;
  initialSelection?: string | null;
  assertCurrent?: () => void;
  signal?: AbortSignal;
  session?: CanvasStore;
} = {}): Promise<ThoughtNode | undefined> {
  const store = options.session ?? useStore;
  const ownsCanvas = () => options.session ? getCanvasStore(canvasId) === options.session
    : !useProjects.getState().switching && useProjects.getState().activeId === canvasId;
  function assertActive() {
    options.signal?.throwIfAborted();
    options.assertCurrent?.();
    return ownsCanvas();
  }
  if (!assertActive()) return;
  const { initialSelection = insertionSelectionKey(store.getState()) } = options;
  const [{ base64, revision }, { processFile, TEXT_EXTENSIONS, HTML_EXTENSIONS }, { buildContentNode }] = await Promise.all([
    canvasFiles(canvasId, { op: 'treeRead', path }), import('./attachments'), import('./content'),
  ]);
  if (!assertActive()) return;
  const name = path.split('/').pop()!;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const formats: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
    ipynb: 'application/x-ipynb+json' };
  const office = officeFormat(name);
  const type = office ? officeMime(office) : formats[ext] ?? (HTML_EXTENSIONS.test(name) ? 'text/html' : TEXT_EXTENSIONS.test(name) ? 'text/plain' : '');
  const file = new File([decodeBytes(base64)], name, { type });
  let published: Promise<ThoughtNode | undefined> | undefined;
  let attached: ThoughtNode | undefined;
  const node = buildContentNode('file', typeof position === 'function' ? { x: 0, y: 0 } : position, { displayName: options.displayName });
  function publish(attachment: Attachment) {
    if (!assertActive()) return false;
    node.data.attachments = [{ ...attachment, treePath: path, nodeFileRevision: revision }];
    node.height = initialFileHeight(attachment, node.width);
    published = canvasFiles(canvasId, { op: 'treeBind', path, nodeId: node.id, attachmentId: attachment.id, revision }).then(binding => {
      if (!assertActive()) return;
      if (office && binding.officeFileId) {
        Object.assign(node.data.attachments[0], { officeFileId: binding.officeFileId, officeNodeId: binding.officeNodeId });
      }
      const graph = store.getState();
      graph.pushHistory();
      if (typeof position === 'function') node.position = position(node, graph.nodes);
      graph.insertNode(node, { findRoom: options.findRoom, initialSelection });
      graph.pushHistory();
      attached = store.getState().nodes.find(item => item.id === node.id);
      fileTreeChanged();
      return attached;
    });
    // Extraction can continue after the initial node is visible. Defer reporting
    // a binding error to the initiating action even if extraction is still busy.
    void published.catch(() => {});
  }
  try {
    if (type) {
      await processFile(file, { add: publish, signal: options.signal, update: (id, patch) => {
        // A cancelled turn cannot publish a new node, but extraction for an
        // already published file must still settle its visible loading state.
        if (!ownsCanvas() || (!attached && options.signal?.aborted)) return;
        if (attached) store.getState().setAttachmentData(node.id, id, patch);
        else if (node.data.attachments?.[0]) Object.assign(node.data.attachments[0], patch);
      } });
    } else {
      publish(await internAttachment({ id: crypto.randomUUID(), name, type: 'application/octet-stream',
        size: file.size, content: base64, opaqueFile: true, addedAt: new Date().toISOString() }));
    }
  } catch (error) {
    // Extraction may finish after publication. Once the node exists, retain
    // its receipt instead of inviting a second creation after a preview error.
    if (!published || !await published) throw error;
    if (ownsCanvas() && node.data.attachments?.[0]) {
      store.getState().setAttachmentData(node.id, node.data.attachments[0].id, { isExtracting: false });
    }
  }
  if (!published && assertActive()) throw new Error(t('attach.readFailed'));
  const result = await published;
  return result && (ownsCanvas() ? store.getState().nodes.find(item => item.id === result.id) ?? result : result);
}
