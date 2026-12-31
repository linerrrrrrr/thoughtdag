import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { parentFolder } from './folder-actions';
import { canvasFiles, type CanvasFileEntry, type CanvasFileSnapshot } from './managed-document-file';

export type TreeDepthChange = { expand: boolean; level: 'all' | 'step' } | { level: number };
export const folderDepth = (path: string) => path ? path.split('/').length : 0;
const names = new Intl.Collator(undefined, { numeric: true });

// Files and folders at the same depth appear together under either kind of
// root. Only the move picker restricts its results to destination folders.
export function useFolderRows(entries: CanvasFileEntry[], expanded: string[], moveSource?: string) {
  const open = useMemo(() => new Set(expanded), [expanded]);
  const groups = useMemo(() => {
    const groups = new Map<string, CanvasFileEntry[]>();
    for (const entry of entries) {
      if (moveSource !== undefined && (!entry.folder || entry.path === moveSource)) continue;
      const dir = parentFolder(entry.path);
      const siblings = groups.get(dir) ?? [];
      siblings.push(entry);
      groups.set(dir, siblings);
    }
    for (const siblings of groups.values()) {
      siblings.sort((a, b) => Number(b.folder) - Number(a.folder) || names.compare(a.path, b.path));
    }
    return groups;
  }, [entries, moveSource]);
  const visible = useMemo(() => {
    const rows: CanvasFileEntry[] = [];
    let depth = 0;
    function visit(entry: CanvasFileEntry, level: number) {
      rows.push(entry);
      depth = Math.max(depth, level);
      if (entry.folder && open.has(entry.path)) {
        for (const child of groups.get(entry.path) ?? []) visit(child, level + 1);
      }
    }
    visit({ path: '', folder: true }, 0);
    return { rows, depth };
  }, [groups, open]);
  return { ...visible, open };
}

type Expansion = { levels: number; from?: Set<string>; entries: CanvasFileEntry[] };

function withinExpansion(path: string, { levels, from }: Expansion) {
  if (!from?.size) return folderDepth(path) < levels;
  // A step starts at each visible branch, even when their depths differ.
  for (let i = 0; i < levels && path && !from.has(path); ++i) path = parentFolder(path);
  return from.has(path);
}

// The root is level zero. Each open directory exposes one more level.
// Apply a request to the branches already loaded, then follow new children
// as their parent listings arrive. A manual toggle ends the bulk operation.
export function useFolderExpansion(entries: CanvasFileEntry[], command: TreeDepthChange | undefined, initial: string[]) {
  const [paths, setPaths] = useState(initial);
  // A linked tree may mount after the user clicks while grants are loading.
  const previous = useRef<TreeDepthChange>(undefined);
  const target = useRef<Expansion>(undefined);
  const setExpanded = useCallback((change: SetStateAction<string[]>) => {
    target.current = undefined;
    setPaths(change);
  }, []);
  const reveal = useCallback((path: string) => setExpanded(dirs => {
    const next = new Set(dirs);
    for (let dir = path; ; dir = parentFolder(dir)) {
      next.add(dir);
      if (!dir) break;
    }
    return next.size === dirs.length ? dirs : [...next];
  }), [setExpanded]);
  const toggle = useCallback((path: string, open?: boolean) => setExpanded(dirs => {
    const present = dirs.includes(path);
    if (open === present) return dirs;
    return present ? dirs.filter(dir => !!path && dir !== path && !dir.startsWith(path + '/')) : [...dirs, path];
  }), [setExpanded]);
  useLayoutEffect(() => {
    if (!command) return;
    const changed = previous.current !== command;
    previous.current = command;
    if (!changed && (!target.current || target.current.entries === entries)) return;
    const open = new Set(paths);
    if (changed) {
      const { level } = command;
      if (level === 0 || ('expand' in command && !command.expand)) {
        let keep = 0;
        if (level === 'step') {
          for (const item of entries) {
            if (open.has(parentFolder(item.path))) keep = Math.max(keep, folderDepth(item.path) - 1);
          }
        }
        target.current = undefined;
        const next = paths.filter(path => folderDepth(path) < keep);
        if (next.length !== paths.length) setPaths(next);
        return;
      }
      // Consecutive step clicks may arrive before the previous read completes.
      const pending = target.current?.levels === Infinity ? undefined : target.current;
      target.current = level === 'step'
        ? { levels: (pending?.levels ?? 0) + 1, from: pending ? pending.from : open, entries }
        : { levels: level === 'all' ? Infinity : level, entries };
    }
    const plan = target.current;
    if (!plan) return;
    plan.entries = entries;
    const next = new Set(paths.filter(path => withinExpansion(path, plan)));
    next.add('');
    for (const item of entries) {
      if (item.folder && open.has(parentFolder(item.path)) && withinExpansion(item.path, plan)) next.add(item.path);
    }
    if (next.size !== open.size || paths.some(path => !next.has(path))) setPaths([...next]);
    else if (!changed) target.current = undefined;
  }, [command, entries, paths]);
  return { expanded: paths, setExpanded, reveal, toggle };
}

// The host bounds a single treeList request. Large expansions still use the
// same permission checks, and only the first chunk contributes root entries.
export async function readCanvasTree(canvasId: string, paths: string[], version: string | undefined, cancelled: () => boolean) {
  const batch = 4096;
  let result: CanvasFileSnapshot | undefined;
  for (let i = 0; i === 0 || i < paths.length; i += batch) {
    if (cancelled()) return;
    const part = await canvasFiles(canvasId, { op: 'treeList', folders: paths.slice(i, i + batch), version: i ? undefined : version });
    if ('unchanged' in part) return;
    if (!result) result = part;
    else for (const item of part.entries) if (item.path.includes('/')) result.entries.push(item);
  }
  return result;
}
