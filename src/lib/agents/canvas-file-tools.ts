import type { ThoughtNode } from '../../types';
import { canvasFiles, managedDocumentFile } from '../managed-document-file';
import { hasNativeOfficeSource } from '../office-formats';
import { normalizedHostPath, sameHostPath } from './cwd-path';
import type { AgentFileContext } from './node-file-context';

export interface TurnFiles {
  files: AgentFileContext;
  nodeNumber: number;
  directories: readonly string[];
}

const fields = new Map([
  ['roots', ['offset']], ['list', ['root', 'path', 'offset']], ['resolve', ['nodeNumber', 'index']],
  ['prepare', ['type', 'name']], ['publish', ['name']],
]);
function denied(): never { throw new Error('File unavailable for this turn.'); }

// Bound the model response independently of the number of files on disk.
function page<T>(items: T[], offset: unknown = 0) {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) denied();
  const entries: T[] = [];
  let size = 0;
  for (let i = offset; i < items.length && entries.length < 24; i++) {
    size += JSON.stringify(items[i]).length + 1;
    if (entries.length && size > 1400) break;
    entries.push(items[i]);
  }
  const next = offset + entries.length;
  return { entries, ...(next < items.length && { next }) };
}

export function canvasFileTools(canvasId: string, scope: TurnFiles) {
  const { nodeNumber, files } = scope;
  const grants = new Set(scope.directories.map(normalizedHostPath));
  const handles = new Map([['canvas', 'canvas']]);
  const publishing = new Map<string, Promise<{ nodeNumber: number | undefined }>>();

  return async (args: Record<string, unknown>, current: () => ThoughtNode[], publish: (path: string) => Promise<ThoughtNode>) => {
    const { action, name, index } = args;
    const keys = typeof action === 'string' && fields.get(action);
    if (!keys || Object.keys(args).some(key => key !== 'action' && !keys.includes(key))) denied();
    if (action === 'resolve') {
      if (!Number.isSafeInteger(args.nodeNumber) || (index !== undefined &&
        (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1))) denied();
      const label = '#' + args.nodeNumber;
      const input = files.targets.find(t => t.canvasId === canvasId &&
        ((t.label === label && (index === undefined || index === 1)) || (index !== undefined && t.label === label + '/' + index)));
      if (!input) denied();
      const { nodeId, attachmentId } = input;
      const attachment = () => current().find(n => n.id === nodeId && n.data.nodeNumber === args.nodeNumber)
        ?.data.attachments?.find(a => a.id === attachmentId);
      const att = attachment();
      if (!att || hasNativeOfficeSource(att)) denied();
      const file = await managedDocumentFile({ canvasId, nodeId, attachmentId, name: att.name },
        { op: 'read', knownRevision: input.revision });
      const live = attachment();
      if (!file?.relativePath || !sameHostPath(file.path, input.path) || file.revision !== input.revision ||
        !live || hasNativeOfficeSource(live) || live.nodeFileRevision !== file.revision) denied();
      return { path: input.pathFromCwd ?? file.path };
    }
    if (files.office) denied();
    if (action === 'roots') {
      const { roots } = await canvasFiles(canvasId, { op: 'treeRoots' });
      current();
      // Never reassign a handle to a new grant, even if another folder was
      // removed. The host checks the saved catalog again on each list call.
      const entries = roots.flatMap(({ id, path }) => {
        if (id !== 'canvas' && !grants.has(normalizedHostPath(path))) return [];
        if (!handles.has(id)) handles.set(id, 'r' + handles.size);
        return [{ root: handles.get(id), path }];
      });
      return page(entries, args.offset);
    }
    if (action === 'list') {
      const { root = 'canvas', path = '' } = args;
      const rootId = [...handles].find(([, handle]) => handle === root)?.[0];
      if (!rootId || typeof path !== 'string') denied();
      const { entries } = await canvasFiles(canvasId, { op: 'treeBrowse', rootId, path });
      current();
      return page(entries.map(e => e.path.slice(path ? path.length + 1 : 0) + (e.folder ? '/' : '')).sort(), args.offset);
    }
    const bind = action === 'publish';
    const type = bind ? 'deliverable' : args.type;
    if (typeof name !== 'string' || (type !== 'deliverable' && type !== 'draft' && type !== 'script')) denied();
    const { path } = await canvasFiles(canvasId, { op: 'treeOutput', rootId: 'canvas', nodeNumber, name, type, publish: bind });
    const nodes = current();
    if (!bind) return { path: '../../' + path };
    const existing = nodes.find(n => n.data.stepKind === 'file' && n.data.attachments?.some(a => a.treePath === path));
    if (existing) return { nodeNumber: existing.data.nodeNumber };
    const pending = publishing.get(path);
    if (pending) return pending;
    const result = publish(path).then(node => ({ nodeNumber: node.data.nodeNumber })).finally(() => publishing.delete(path));
    publishing.set(path, result);
    return result;
  };
}
