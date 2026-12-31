import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderSymlink } from 'lucide-react';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import type { FolderLocation } from '../lib/canvas-files';
import { folderDepth, useFolderExpansion, useFolderRows, type TreeDepthChange } from '../lib/canvas-files-depth';
import { rowHeight, scrollToRow, useTreeViewport } from '../lib/canvas-files-viewport';
import { fileIconFor } from '../lib/content-icons';
import { folderName, parentFolder } from '../lib/folder-actions';
import { explorerItems, type ImportItem } from '../lib/explorer-import';
import { useExplorerPaste } from '../lib/use-explorer-paste';
import type { CanvasFileEntry, FolderListing, FolderRoot } from '../lib/managed-document-file';

interface Props {
  root: FolderRoot;
  location: FolderLocation;
  selection?: string;
  browse: (rootId: string, path: string) => Promise<FolderListing>;
  navigate: (location: FolderLocation) => void;
  openFile: (path: string) => void;
  importFiles: (items: ImportItem[], dir: string) => void;
  onDepth: (id: string, depth: number) => void;
  command?: TreeDepthChange;
}

// The host validates each relative path against the current grant. Limit
// concurrent reads and abandon the outstanding queue on collapse or removal.
export default function LinkedFolderTree({ root, location, selection, browse, navigate, openFile, importFiles, onDepth, command }: Props) {
  const t = useT();
  const active = location.rootId === root.id;
  const [entries, setEntries] = useState<CanvasFileEntry[]>([]);
  const [failed, setFailed] = useState(false);
  const [over, setOver] = useState<string>();
  const external = useExplorerPaste(importFiles);
  const { expanded, reveal, toggle } = useFolderExpansion(entries, command, []);
  const { viewport, onScroll, range } = useTreeViewport();
  const cache = useRef(new Map<string, CanvasFileEntry[]>());
  useLayoutEffect(() => {
    if (active) reveal(location.dir);
  }, [active, location, selection, reveal]);
  useEffect(() => {
    cache.current.clear();
    setEntries(old => old.length ? [] : old);
  }, [root.id, browse]);
  useEffect(() => {
    let live = true;
    const children = cache.current, open = new Set(expanded);
    for (const path of children.keys()) if (!open.has(path)) children.delete(path);
    const missing = expanded.filter(path => !children.has(path));
    let next = 0;
    async function worker() {
      while (live && next < missing.length) {
        const path = missing[next++];
        try {
          const list = await browse(root.id, path);
          if (live) children.set(path, list.entries.map(({ path, folder }) => ({ path, folder })));
        } catch { /* Report failed reads after the other branches have loaded. */ }
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, missing.length) }, worker)).then(() => {
      if (!live) return;
      setFailed(expanded.some(path => !children.has(path)));
      setEntries(expanded.flatMap(path => children.get(path) ?? []));
    });
    return () => { live = false; };
  }, [root.id, expanded, browse]);

  const { rows, open, depth } = useFolderRows(entries, expanded);
  useLayoutEffect(() => onDepth(root.id, depth), [root.id, depth, onDepth]);
  const selected = active ? selection ?? location.dir : undefined;
  const index = useMemo(() => selected === undefined ? -1 : rows.findIndex(row => row.path === selected), [rows, selected]);
  useLayoutEffect(() => {
    if (index >= 0 && viewport.current) scrollToRow(viewport.current, index);
  }, [index, selected, viewport]);
  const { first, end } = range(rows.length);
  return <div ref={viewport} className="canvas-linked-tree" onScroll={onScroll}>
    <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
      {rows.slice(first, end).map(({ path, folder }, offset) => {
        const destination = folder ? path : parentFolder(path);
        const isOpen = folder && open.has(path);
        const name = folderName(path || root.path) || root.path;
        const Icon = !path ? FolderSymlink : !folder ? fileIconFor(path) : isOpen ? FolderOpen : Folder;
        const Chevron = isOpen ? ChevronDown : ChevronRight;
        return <button key={path} type="button" className="canvas-file-row" data-folder-root={!path ? root.id : undefined}
          data-linked-path={path} aria-expanded={folder ? isOpen : undefined} aria-current={selected === path ? 'location' : undefined}
          data-over={over === path || undefined}
          onPaste={event => external.onPaste(event, destination)}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault(); event.stopPropagation();
            event.dataTransfer.dropEffect = 'copy'; setOver(path);
          }}
          onDragLeave={() => setOver(undefined)}
          onDrop={event => {
            event.preventDefault(); event.stopPropagation(); setOver(undefined);
            importFiles(explorerItems(event.dataTransfer), destination);
          }}
          data-tooltip={path ? name : t('folder.linked') + ' · ' + root.path} data-tooltip-overflow={!!path || undefined}
          style={{ top: (first + offset) * rowHeight, height: rowHeight, paddingInlineStart: 8 + Math.min(folderDepth(path), 12) * 13 }}
          onKeyDown={event => {
            if (isImeComposing(event)) { if (event.key === 'Enter') event.preventDefault(); return; }
            if (!folder && event.key === 'Enter') {
              event.preventDefault(); event.stopPropagation();
              if (!event.repeat) {
                navigate({ rootId: root.id, dir: parentFolder(path), file: path });
                openFile(path);
              }
            } else if (folder && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
              event.preventDefault(); event.stopPropagation(); toggle(path, event.key === 'ArrowRight');
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault(); event.stopPropagation();
              const next = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
              if (next instanceof HTMLButtonElement) next.focus();
            }
          }}
          onClick={() => {
            if (!folder) navigate({ rootId: root.id, dir: parentFolder(path), file: path });
            else if (active && location.dir === path && !selection) toggle(path);
            else navigate({ rootId: root.id, dir: path });
          }}
          onDoubleClick={() => { if (!folder) openFile(path); }}>
          {folder ? <Chevron size={12} aria-hidden /> : <span className="canvas-file-indent" />}
          <Icon size={path ? 15 : 16} strokeWidth={path ? 2 : 1.75} aria-hidden />
          <span className="canvas-file-name">{name}</span>
        </button>;
      })}
    </div>
    {failed && <p role="alert" className="text-control text-danger">{t('folder.unavailable')}</p>}
  </div>;
}
