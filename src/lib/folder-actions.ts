import { fmt, t } from '../i18n';
import { useProjects } from '../store/projects';
import { canvasFiles, type CanvasFileEntry, type CanvasFileInfo, type FileBinding, type FolderRoot } from './managed-document-file';
import { fileTreeChanged } from './canvas-files';
import type { CanvasInsertion } from './canvas-insertion';
import { spawnContentNode } from './content';
import { condenseGuard } from './condense-guard';
import { pendingOfficeSessions } from './office-document-session';
import { isPdfDocumentSaving } from './pdf-document-cache';
import { fileIdentity } from './file-identity';
import { canvasTextExtensions, viewableExtensions } from '../../runtime/local-file-types.json';
import { confirmDeletion, toast, useUiStore } from './ui-store';

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
export const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const insideFolder = (parent: string, path: string) => !parent || path === parent || path.startsWith(parent + '/');

const supported = new Set([...canvasTextExtensions, ...viewableExtensions].filter(ext => ext !== 'zip'));

export async function openFolderFile(canvasId: string, rootId: string, path: string) {
  if (!supported.has(fileIdentity(path).extension.slice(1))) throw new Error(t('folder.unsupported'));
  await canvasFiles(canvasId, { op: 'treeOpen', rootId, path, app: 'default' });
}

export function manageCanvasFolders() {
  useUiStore.getState().setApiKeyModalOpen(true, 'agents', { from: 'toolbar', lane: 'agent', canvasFolders: true });
}

export function addFolderNode(canvasId: string, root: FolderRoot, canvasPosition: CanvasInsertion) {
  const { activeId, switching } = useProjects.getState();
  if (activeId !== canvasId || switching || condenseGuard()) return;
  return spawnContentNode('folder', canvasPosition, {
    folderRootId: root.id, displayName: folderName(root.path) || t('canvasFiles.folder'),
  });
}

// Both the workspace tree and folder cards must protect unsaved document
// sessions, including those inside a directory being sent to the trash.
export async function trashFolderEntries(canvasId: string, rootId: string,
  items: { entry: CanvasFileEntry; info: CanvasFileInfo }[], bindings: FileBinding[] = []) {
  if (!items.length) return false;
  const { path, folder } = items[0].entry, name = folderName(path);
  const linked = bindings.filter(b => !b.missing && items.some(item => insideFolder(item.entry.path, b.path)));
  const count = new Set(linked.map(b => b.nodeId)).size;
  const checkEdits = () => {
    const sessions = pendingOfficeSessions();
    if (linked.some(b => isPdfDocumentSaving(canvasId, b.nodeId, b.attachmentId) || sessions.some(s =>
      s.projectId === canvasId && s.nodeId === b.nodeId && s.attachment.id === b.attachmentId))) {
      throw new Error(t('canvasFiles.unsaved'));
    }
  };
  checkEdits();
  const many = items.length > 1;
  const title = t(many ? 'folder.deleteMany' : folder ? 'canvasFiles.deleteFolder' : 'canvasFiles.deleteFile');
  const message = (many ? fmt(t('folder.trashMany'), { n: items.length }) + '\n' + items.map(i => folderName(i.entry.path)).join('\n')
    : fmt(t(folder ? 'canvasFiles.trashFolder' : 'canvasFiles.trashFile'), { name }))
    + (count ? '\n' + fmt(t('canvasFiles.keepNodes'), { n: count }) : '');
  if (!await confirmDeletion({ title, message })) return false;
  let done = 0;
  try {
    for (const { entry, info } of items) {
      const { activeId, switching } = useProjects.getState();
      if (switching || activeId !== canvasId) return false;
      checkEdits();
      await canvasFiles(canvasId, { op: 'treeDelete', rootId, path: entry.path, expectedStamp: info.stamp });
      done++;
    }
  } catch (e) {
    if (done) toast('info', fmt(t('folder.partial'), { done, total: items.length }));
    throw e;
  } finally { if (done) fileTreeChanged(); }
  toast('success', fmt(t(many ? 'folder.trashedMany' : 'canvasFiles.trashed'), { name, n: done }));
  return true;
}
