import { create } from 'zustand';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { Attachment } from '../types';
import { t } from '../i18n';
import { canvasFiles, type FileBinding } from './managed-document-file';
import { decodeBytes, internAttachment } from './attachment-vault';
import { useUiStore } from './ui-store';
import { newNodeWidth } from './node-geometry';

export type FileTarget = Pick<FileBinding, 'nodeId' | 'attachmentId'>;
export const useFilePanel = create<{ canvasId?: string; target?: FileTarget }>(() => ({}));
export const closeFilePanel = () => useFilePanel.setState({ canvasId: undefined, target: undefined });
export function showFilePanel(target?: FileTarget) {
  const canvasId = useProjects.getState().activeId;
  if (canvasId) useFilePanel.setState({ canvasId, target });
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
export async function placeTreeFile(canvasId: string, path: string, position: { x: number; y: number }) {
  const active = () => !useProjects.getState().switching && useProjects.getState().activeId === canvasId;
  if (!active()) return;
  const listing = await canvasFiles(canvasId, { op: 'treeList', folders: [] });
  if (!('bindings' in listing) || !active()) return;
  const linked = listing.bindings.find(b => b.path === path && !b.missing && useStore.getState().nodes.some(n =>
    n.id === b.nodeId && n.data.attachments?.some(a => a.id === b.attachmentId)));
  if (linked) { useUiStore.getState().setArrivalFocusNodeId(linked.nodeId); return; }
  const [{ base64, revision }, { processFile, TEXT_EXTENSIONS, HTML_EXTENSIONS }, { buildContentNode }] = await Promise.all([
    canvasFiles(canvasId, { op: 'treeRead', path }), import('./attachments'), import('./content'),
  ]);
  const name = path.split('/').pop()!;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const formats: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ipynb: 'application/x-ipynb+json' };
  const type = formats[ext] ?? (HTML_EXTENSIONS.test(name) ? 'text/html' : TEXT_EXTENSIONS.test(name) ? 'text/plain' : '');
  const file = new File([decodeBytes(base64)], name, { type });
  let published: Promise<void> | undefined;
  let attached = false;
  const node = buildContentNode('file', position);
  function publish(attachment: Attachment) {
    if (!active()) return false;
    node.data.attachments = [{ ...attachment, treePath: path, nodeFileRevision: revision }];
    published = canvasFiles(canvasId, { op: 'treeBind', path, nodeId: node.id, attachmentId: attachment.id, revision }).then(() => {
      if (!active()) return;
      const graph = useStore.getState();
      graph.pushHistory();
      graph.setNodes([...graph.nodes, { ...node, width: newNodeWidth(graph.nodes, 'file') }]);
      graph.pushHistory();
      attached = true;
      fileTreeChanged();
    });
    // Extraction can continue after the initial node is visible. Defer reporting
    // a binding error to the initiating action even if extraction is still busy.
    void published.catch(() => {});
  }
  if (type) {
    await processFile(file, { add: publish, update: (id, patch) => {
      if (!active()) return;
      if (attached) useStore.getState().setAttachmentData(node.id, id, patch);
      else if (node.data.attachments?.[0]) Object.assign(node.data.attachments[0], patch);
    } });
    if (!published && active()) throw new Error(t('attach.readFailed'));
  } else {
    publish(await internAttachment({ id: crypto.randomUUID(), name, type: 'application/octet-stream',
      size: file.size, content: base64, opaqueFile: true, addedAt: new Date().toISOString() }));
  }
  await published;
}
