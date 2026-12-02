import type { ThoughtNode } from '../types';
import { canvasFiles } from './managed-document-file';
import { diskStorageNamespace } from './disk-storage';

export const hasCanvasFileHost = () => typeof window !== 'undefined' &&
  (diskStorageNamespace() !== 'browser' || !!window.desktopAgents?.managedDocument);

export async function portableCanvasFiles(canvasId: string | null, nodes: ThoughtNode[], storedFolders?: string[]) {
  if (!canvasId || !hasCanvasFileHost()) return { nodes, fileFolders: storedFolders };
  const { bindings, folders } = await canvasFiles(canvasId, { op: 'treeLayout' });
  const paths = new Map(bindings.map(b => [JSON.stringify([b.nodeId, b.attachmentId]), b.path]));
  const placed = nodes.map(n => !n.data.attachments?.length ? n : { ...n, data: { ...n.data,
    attachments: n.data.attachments.map(a => {
      const treePath = paths.get(JSON.stringify([n.id, a.id]));
      return treePath ? { ...a, treePath } : a;
    }),
  } });
  return { nodes: placed, fileFolders: folders.length ? folders : undefined };
}

export function validCanvasPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 4096 && path.split('/').every(part =>
    part.length > 0 && part.length <= 255 && !/[. ]$/.test(part) && !/[\\<>:"|?*]/.test(part) && ![...part].some(char => char.charCodeAt(0) < 32) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
    part !== '.thoughtdag' && !part.startsWith('.write-') && !part.startsWith('~$'));
}
