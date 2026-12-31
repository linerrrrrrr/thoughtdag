import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, ClipboardPaste, Copy, FilePlus, Folder,
  FolderPlus, Info, Link2, Pencil, RefreshCw, Scissors, Search, SquareArrowOutUpRight, Trash2,
} from 'lucide-react';
import { fmt, useDateLocale, useT } from '../i18n';
import { useProjects } from '../store/projects';
import { isImeComposing } from '../utils';
import { fileShortcut, fileTreeChanged, showFolderInPanel, treeMime, type FileCommand, type FolderLocation } from '../lib/canvas-files';
import { handleCanvasPanelKeyDown } from '../lib/canvas-shortcuts';
import { explorerItems, importExplorerItems, type ImportItem } from '../lib/explorer-import';
import { copiedInExplorer, useExplorerPaste } from '../lib/use-explorer-paste';
import { fileIconFor } from '../lib/content-icons';
import { copyText } from '../lib/export';
import { fileIdentity, fileSizeLabel } from '../lib/file-identity';
import { folderName, insideFolder, openFolderFile, parentFolder, trashFolderEntries } from '../lib/folder-actions';
import { canvasFiles, type CanvasFileEntry, type CanvasFileInfo, type FolderEntry, type FolderListing } from '../lib/managed-document-file';
import { toast } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { CanvasFileMenu, CanvasFileProperties, type FileMenuTarget } from './CanvasFileMenu';

interface Panel {
  location: FolderLocation;
  status: ReactNode;
  browse: (rootId: string, path: string) => Promise<FolderListing>;
  onNavigate: (dir: string) => void;
  onSelect: (path?: string) => void;
  onRefresh: () => void;
  managed?: {
    version?: string;
    linked: (path: string) => number;
    canChooseApp: boolean;
    command: (entry: CanvasFileEntry, action: FileCommand) => void;
    canPaste: (entry: CanvasFileEntry) => boolean;
    cutPaths: Set<string>;
    onClipboard: (items: FolderEntry[], mode: Clip['mode']) => void;
    onDrop: (event: DragEvent, dir: string) => void;
  };
}
type Props = { canvasId: string; rootId: string; panel?: Panel; onWorking?: (active: boolean) => void };
type Edit = { name: string; kind: 'newFile' | 'newFolder' } | { name: string; kind: 'rename'; row: FolderEntry };
type Sort = 'name' | 'modified' | 'type' | 'size';
type Clip = { mode: 'cut' | 'copy'; items: FolderEntry[] };
const rowHeight = 34;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function FolderExplorer({ canvasId, rootId, onWorking, panel }: Props) {
  const t = useT(), locale = useDateLocale(), rowId = useId();
  const viewport = useRef<HTMLDivElement>(null), crumbs = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null), editor = useRef<HTMLInputElement>(null), search = useRef<HTMLInputElement>(null);
  const location = panel?.location, managed = panel?.managed, browse = panel?.browse;
  const [history, setHistory] = useState({ paths: [location?.dir ?? ''], index: 0 });
  const dir = location?.dir ?? history.paths[history.index];
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: Sort; desc: boolean }>({ key: 'name', desc: false });
  const [selection, updateSelection] = useState<string[]>([]);
  function setSelection(paths: string[]) {
    updateSelection(paths);
    panel?.onSelect(paths.length === 1 ? paths[0] : undefined);
  }
  const selected = selection.at(-1);
  const anchor = useRef('');
  const dragged = useRef<FolderEntry[]>([]);
  const [over, setOver] = useState<string>();
  function select(path: string) {
    anchor.current = path;
    setSelection(path ? [path] : []);
  }
  const [clip, setClip] = useState<Clip>();
  const [edit, setEdit] = useState<Edit>();
  const [menu, setMenu] = useState<FileMenuTarget>();
  const [properties, setProperties] = useState<{ info: CanvasFileInfo; linked: number }>();
  const [listing, setListing] = useState<FolderListing>();
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [scroll, setScroll] = useState(0), [height, setHeight] = useState(480);
  const [epoch, setEpoch] = useState(0);
  const refresh = useCallback(() => setEpoch(i => i + 1), []);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const editing = edit?.kind;
  const grants = useProjects(s => s.projects.find(p => p.id === canvasId)?.agentDirectories);
  const canvasName = useProjects(s => s.projects.find(p => p.id === canvasId)?.name);
  const dismiss = useInlineEditDismiss({ active: !!edit && !busy, ref: form, restoreFocusRef: viewport,
    onOutside: () => setEdit(undefined), onCancel: () => { setEdit(undefined); setError(''); } });
  useLayoutEffect(() => {
    const input = editor.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 && !input.dataset.folder ? dot : input.value.length);
  }, [editing]);
  useEffect(() => { onWorking?.(!!editing || busy || !!menu || !!properties); }, [editing, busy, menu, properties, onWorking]);

  // The tree and card can request a location without remounting this root or
  // resetting its navigation history. Never fetch the rest of the subtree.
  useLayoutEffect(() => {
    if (!location) return;
    setHistory(previous => previous.paths[previous.index] === location.dir ? previous
      : { paths: [...previous.paths.slice(0, previous.index + 1), location.dir], index: previous.index + 1 });
    anchor.current = location.file ?? '';
    updateSelection(location.file ? [location.file] : []);
    setQuery(''); setError(''); setEdit(undefined); setMenu(undefined);
  }, [location]);
  useLayoutEffect(() => { setListing(undefined); setReadError(''); }, [dir]);
  const refreshBoth = () => { setError(''); refresh(); panel?.onRefresh(); };
  const clearSelection = useEffectEvent(() => select(''));
  useEffect(() => {
    window.addEventListener('thoughtdag:canvas-files-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('thoughtdag:canvas-files-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  useEffect(() => {
    let active = true;
    const read = browse ? browse(rootId, dir) : canvasFiles(canvasId, { op: 'treeBrowse', rootId, path: dir });
    void read.then(result => {
      if (!active) return;
      setReadError('');
      setListing(result);
      setMenu(undefined);
    }).catch(reason => {
      if (!active) return;
      setListing(undefined); clearSelection(); setQuery(''); setError('');
      setMenu(undefined); setEdit(undefined); setProperties(undefined); setClip(undefined);
      setReadError(describe(reason));
    });
    return () => { active = false; };
  }, [canvasId, rootId, dir, grants, canvasName, epoch, managed?.version, browse]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => setHeight(el.clientHeight);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const root = listing?.root;
  useLayoutEffect(() => {
    const el = crumbs.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [dir, root]);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [locale]);
  const rows = useMemo(() => {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    const text = query.toLocaleLowerCase(locale).trim();
    const items = (listing?.entries ?? []).filter(row => !text || folderName(row.path).toLocaleLowerCase(locale).includes(text));
    return items.sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      const diff = sort.key === 'modified' ? a.modified - b.modified : sort.key === 'size' ? (a.size ?? 0) - (b.size ?? 0)
        : sort.key === 'type' ? collator.compare(fileIdentity(a.path).extension, fileIdentity(b.path).extension) : 0;
      return (diff || collator.compare(a.path, b.path)) * (sort.desc ? -1 : 1);
    });
  }, [listing, query, locale, sort]);
  const index = rows.findIndex(row => row.path === selected);
  const byPath = useMemo(() => new Map(rows.map(row => [row.path, row])), [rows]);
  const picked = useMemo(() => selection.flatMap(path => byPath.get(path) ?? []), [selection, byPath]);
  const current = picked.at(-1);
  const multiple = picked.length > 1;
  function pick(row: FolderEntry, event: KeyboardEvent | MouseEvent) {
    const from = rows.findIndex(item => item.path === anchor.current);
    if (event.shiftKey && from >= 0) {
      const to = rows.indexOf(row);
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(item => item.path);
      setSelection(from > to ? range.reverse() : range);
    } else if (event.ctrlKey || event.metaKey) {
      anchor.current = row.path;
      setSelection(selection.includes(row.path) ? selection.filter(p => p !== row.path) : [...selection, row.path]);
    } else select(row.path);
  }
  useLayoutEffect(() => {
    const el = viewport.current!;
    if (index < 0) { el.scrollTop = 0; return; }
    const top = index * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
  }, [index, dir, query]);

  const focusList = () => viewport.current?.focus({ preventScroll: true });
  function navigate(path: string, at?: number) {
    if (pending.current || (path === dir && at === undefined)) return;
    if (at !== undefined) setHistory({ paths: history.paths, index: at });
    else if (!panel) setHistory({ paths: [...history.paths.slice(0, history.index + 1), path], index: history.index + 1 });
    if (panel) panel.onNavigate(path);
    else { setError(''); setQuery(''); select(''); }
    setEdit(undefined); setMenu(undefined); focusList();
  }
  function travel(step: number) {
    const at = history.index + step;
    if (at >= 0 && at < history.paths.length) navigate(history.paths[at], at);
  }
  function active() {
    const state = useProjects.getState();
    return !!viewport.current && state.activeId === canvasId && !state.switching;
  }
  async function run(task: () => Promise<unknown>) {
    if (pending.current || !active()) return;
    pending.current = true;
    setBusy(true); setError('');
    try { await task(); }
    catch (e) { if (active()) { setError(describe(e)); refresh(); } }
    finally { pending.current = false; setBusy(false); }
  }
  function changed(path: string) {
    setQuery(''); select(path); fileTreeChanged(); focusList();
  }
  function importFiles(items: ImportItem[], destination: string) {
    if (!items.length || !listing || edit || menu || properties) return;
    void run(async () => {
      const path = await importExplorerItems(canvasId, rootId, destination, items);
      if (!path || !active()) return;
      setQuery('');
      select(destination === dir ? path : destination);
      focusList();
    });
  }
  const external = useExplorerPaste(importFiles);
  function submit() {
    if (!edit || !listing) return;
    const name = edit.name.trim();
    if (!name || /[\\/]/.test(name)) { setError(t('folder.invalid')); return; }
    void run(async () => {
      const result = edit.kind === 'rename'
        ? await canvasFiles(canvasId, { op: 'treeRename', rootId, path: edit.row.path, expectedIdentity: edit.row.identity, name })
        : edit.kind === 'newFile'
          ? await canvasFiles(canvasId, { op: 'treeUpload', rootId, path: dir ? dir + '/' + name : name, base64: '' })
          : await canvasFiles(canvasId, { op: 'treeMkdir', rootId, parent: dir, name });
      if (edit.kind === 'rename' && clip?.items.some(item => insideFolder(edit.row.path, item.path))) setClip(undefined);
      setEdit(undefined); changed(result.path);
    });
  }
  function canPaste(destination: string, source = clip) {
    if (source === clip && external.available) return true;
    if (managed && !source) return managed.canPaste({ path: destination, folder: true });
    return !!source?.items.length && source.items.every(row => !(source.mode === 'cut' && parentFolder(row.path) === destination)
      && !(row.folder && insideFolder(row.path, destination)));
  }
  function transfer(source: Clip, destination: string) {
    if (!canPaste(destination, source)) return;
    void run(async () => {
      const results: string[] = [];
      try {
        for (const item of source.items) {
          if (!active()) return;
          const inputs = { rootId, source: item.path, destination, expectedIdentity: item.identity };
          const result = source.mode === 'cut' ? await canvasFiles(canvasId, { ...inputs, op: 'treeMove' })
            : await canvasFiles(canvasId, { ...inputs, op: 'treeCopy' });
          results.push(result.path);
        }
      } catch (e) {
        if (results.length) toast('info', fmt(t('folder.partial'), { done: results.length, total: source.items.length }));
        throw e;
      } finally {
        if (results.length) {
          if (source === clip && source.mode === 'cut') setClip(undefined);
          changed(destination === dir ? results[0] : destination);
        }
      }
    });
  }
  function dropTarget(destination: string) {
    const payload = (e: DragEvent): Clip => ({ mode: e.ctrlKey || e.metaKey ? 'copy' : 'cut', items: dragged.current });
    return {
      onDragOver(e: DragEvent) {
        if (!dragged.current.length && !busy && listing && !edit &&
          ((managed && e.dataTransfer.types.includes(treeMime)) || e.dataTransfer.types.includes('Files'))) {
          e.preventDefault(); e.stopPropagation(); setOver(destination);
          e.dataTransfer.dropEffect = e.dataTransfer.types.includes(treeMime) ? 'move' : 'copy';
          return;
        }
        const source = payload(e);
        if (!canPaste(destination, source)) return;
        e.preventDefault(); e.stopPropagation();
        e.dataTransfer.dropEffect = source.mode === 'copy' ? 'copy' : 'move';
        setOver(destination);
      },
      onDragLeave() { setOver(undefined); },
      onDrop(e: DragEvent) {
        e.preventDefault(); e.stopPropagation(); setOver(undefined);
        if (!busy && listing) {
          if (dragged.current.length) transfer(payload(e), destination);
          else if (e.dataTransfer.types.includes('Files')) importFiles(explorerItems(e.dataTransfer), destination);
          else managed?.onDrop(e, destination);
        }
        dragged.current = [];
      },
      'data-folder-over': over === destination || undefined,
    };
  }
  function command(action: FileCommand | 'newFile', row = current, destination = dir) {
    setMenu(undefined);
    if (pending.current || !listing || !active()) return;
    setError(''); focusList();
    if (action === 'newFolder' || action === 'newFile') {
      setEdit({ kind: action, name: action === 'newFile' ? t('folder.newFile') + '.txt' : '' });
      return;
    }
    if (action === 'paste') {
      if (external.pasteInto(viewport.current, destination)) return;
      if (clip) transfer(clip, destination);
      else managed?.command({ path: destination, folder: true }, 'paste');
      return;
    }
    if (action === 'properties' || action === 'delete') {
      if ((!row && action === 'delete') || (multiple && action === 'properties')) return;
      void run(async () => {
        const items: Parameters<typeof trashFolderEntries>[2] = [];
        for (const entry of picked.length ? picked : [{ path: dir, folder: true, identity: '' }]) {
          const info = await canvasFiles(canvasId, { op: 'treeInfo', rootId, path: entry.path, details: action === 'properties' });
          if (entry.identity && entry.identity !== info.identity) throw new Error(t('canvasFiles.changed'));
          items.push({ entry, info });
        }
        const snapshot = rootId === 'canvas' ? await canvasFiles(canvasId, { op: 'treeList', folders: [] }) : undefined;
        const bindings = snapshot && 'bindings' in snapshot
          ? snapshot.bindings.filter(b => !b.missing && items.some(i => insideFolder(i.entry.path, b.path))) : [];
        if (!active()) return;
        if (action === 'properties') setProperties({ info: items[0].info, linked: new Set(bindings.map(b => b.nodeId)).size });
        else if (row && await trashFolderEntries(canvasId, rootId, items, bindings)) {
          if (clip?.items.some(item => picked.some(p => insideFolder(p.path, item.path)))) setClip(undefined);
          select('');
        }
      });
      return;
    }
    if (!row) return;
    if (managed && (action === 'copy' || action === 'cut')) {
      managed.onClipboard(picked, action);
      return;
    }
    if (managed && !multiple && !row.folder &&
      (action === 'reader' || action === 'open' || action === 'choose' || action === 'default')) {
      managed.command(row, action);
      return;
    }
    if (action === 'open') {
      if (row.folder) return navigate(row.path);
      void run(() => openFolderFile(canvasId, rootId, row.path));
    } else if (action === 'rename' && !multiple) setEdit({ kind: 'rename', name: folderName(row.path), row });
    else if (action === 'cut' || action === 'copy') {
      copiedInExplorer();
      setClip({ mode: action, items: picked });
      const label = multiple ? (action === 'cut' ? 'folder.cutMany' : 'folder.copyMany')
        : (action === 'cut' ? 'canvasFiles.cutReady' : 'folder.copyReady');
      toast('info', fmt(t(label), { name: folderName(row.path), n: picked.length }), 2000);
    }
  }
  function showMenu(event: MouseEvent, row?: FolderEntry) {
    event.preventDefault(); event.stopPropagation();
    if (busy || !listing) return;
    if (row && selection.includes(row.path)) setSelection([...selection.filter(p => p !== row.path), row.path]);
    else select(row?.path ?? '');
    setMenu({ path: row?.path ?? dir, folder: row?.folder ?? true, blank: !row, x: event.clientX, y: event.clientY });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event) || edit) return;
    const action = fileShortcut(event);
    if (action === 'paste' && !external.internal && !event.repeat) { event.stopPropagation(); return; }
    if (action) { if (!event.repeat) command(action); }
    else if (event.key === 'Enter') { if (!event.repeat && current && !multiple) command('open'); }
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      anchor.current = rows[0]?.path ?? '';
      setSelection(rows.map(row => row.path));
    }
    else if (event.key === 'F5') refreshBoth();
    else if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) navigate(parentFolder(dir));
    else if (event.altKey && event.key === 'ArrowLeft') travel(-1);
    else if (event.altKey && event.key === 'ArrowRight') travel(1);
    else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'n') command('newFolder');
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const rect = (event.currentTarget.querySelector('[aria-selected=true]') ?? event.currentTarget).getBoundingClientRect();
      if (listing && !busy) setMenu({ path: current?.path ?? dir, folder: current?.folder ?? true, blank: !current, x: rect.left + 20, y: rect.top + 15 });
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
      const nextRow = rows[Math.min(rows.length - 1, Math.max(0, next))];
      if (nextRow) pick(nextRow, event);
    } else return;
    event.preventDefault(); event.stopPropagation();
  }

  const parts = dir && !readError ? dir.split('/') : [];
  const address = root ? [root, ...parts].join(root.includes('\\') ? '\\' : '/') : '';
  const first = Math.max(0, Math.min(rows.length - 1, Math.floor(scroll / rowHeight) - 4));
  const actions = [
    ['newFolder', FolderPlus, 'canvasFiles.newFolder'], ['newFile', FilePlus, 'folder.newFile'],
    ['cut', Scissors, 'canvasFiles.cut'], ['copy', Copy, 'actions.copy'], ['paste', ClipboardPaste, 'canvasFiles.paste'],
    ['rename', Pencil, 'canvasFiles.rename'], ['delete', Trash2, 'common.delete'], ['properties', Info, 'canvasFiles.properties'],
  ] as const;
  const columns = [['name', 'folder.name'], ['modified', 'folder.modified'], ['type', 'canvasFiles.type'], ['size', 'canvasFiles.size']] as const;
  return <div data-folder-explorer data-export-omit="folder" className="folder-explorer text-control" aria-busy={busy}
    onKeyDown={event => {
      if (!isImeComposing(event) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); search.current?.focus(); search.current?.select();
      }
      handleCanvasPanelKeyDown(event);
    }}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}
    onCopy={event => event.stopPropagation()} onCut={event => event.stopPropagation()}
    onPaste={event => external.onPaste(event, dir)}
    onDragOver={event => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'none'; }}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div className="folder-nav">
      <button type="button" data-button="quiet" data-icon-only aria-label={t('folder.back')} disabled={busy || !history.index}
        onClick={() => travel(-1)}><ArrowLeft aria-hidden /></button>
      <button type="button" data-button="quiet" data-icon-only aria-label={t('folder.forward')} disabled={busy || history.index + 1 >= history.paths.length}
        onClick={() => travel(1)}><ArrowRight aria-hidden /></button>
      <button type="button" data-button="quiet" data-icon-only data-folder-up aria-label={t('folder.up')} disabled={busy || !dir}
        onClick={() => navigate(parentFolder(dir))}><ArrowUp aria-hidden /></button>
      <button type="button" data-button="quiet" data-icon-only aria-label={t('folder.refresh')} disabled={busy}
        onClick={refreshBoth}><RefreshCw aria-hidden /></button>
      <div ref={crumbs} className="folder-address" role="group" aria-label={t('folder.location')}>
        <button type="button" data-button="quiet" data-tooltip={address || undefined} disabled={busy} {...dropTarget('')} onClick={() => navigate('')}>
          <Folder size={16} aria-hidden />{root ? folderName(root) || root : t('canvasFiles.folder')}
        </button>
        {parts.map((part, i) => <button key={i} type="button" data-button="quiet" disabled={busy} {...dropTarget(parts.slice(0, i + 1).join('/'))}
          onClick={() => navigate(parts.slice(0, i + 1).join('/'))}><ChevronRight size={14} aria-hidden />{part}</button>)}
      </div>
      <label className="folder-search" data-editor-frame="field">
        <Search size={15} aria-hidden />
        <input ref={search} type="search" data-editor="embedded" placeholder={t('folder.search')} aria-label={t('folder.search')}
          value={query} onChange={event => { setQuery(event.target.value); select(''); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && rows.length && !isImeComposing(event)) {
              event.preventDefault(); select(rows[0].path); focusList();
            }
          }} />
      </label>
    </div>
    <div className="folder-commands">
      {actions.map(([action, Icon, label]) => <button key={action} type="button" data-folder-command={action}
        data-button="quiet" data-icon-only={action !== 'newFolder' || undefined} aria-label={t(label)}
        data-tooltip-icon-only={action === 'newFolder' || undefined}
        disabled={!listing || busy || (multiple && ['rename', 'properties'].includes(action)) || (action === 'paste' ? !canPaste(dir)
          : !['newFolder', 'newFile', 'properties'].includes(action) && !current)}
        onClick={() => command(action)}><Icon size={16} aria-hidden />{action === 'newFolder' && <span>{t(label)}</span>}</button>)}
      {!panel && <button type="button" data-button="quiet" data-icon-only data-open-files-panel
        aria-label={t('folder.browse')} disabled={busy || !listing}
        onClick={() => showFolderInPanel(canvasId, rootId, dir)}><SquareArrowOutUpRight aria-hidden /></button>}
    </div>
    {edit && <form ref={form} data-folder-edit className="folder-edit" onBlur={dismiss.onBlur}
      onSubmit={event => { event.preventDefault(); submit(); }}>
      <input ref={editor} data-editor="field" maxLength={255} readOnly={busy} value={edit.name}
        data-folder={edit.kind === 'newFolder' || edit.kind === 'rename' && edit.row.folder || undefined}
        aria-label={t(edit.kind === 'rename' ? 'canvasFiles.rename' : edit.kind === 'newFile' ? 'folder.fileName' : 'canvasFiles.folderName')}
        placeholder={t(edit.kind === 'newFolder' ? 'canvasFiles.folderName' : 'folder.fileName')}
        onChange={event => setEdit({ ...edit, name: event.target.value })}
        onKeyDown={event => { if (event.key === 'Enter' && isImeComposing(event)) event.preventDefault(); }} />
      <div className="editor-actions">
        <button type="button" data-editor-action="cancel" disabled={busy}
          onClick={() => { setEdit(undefined); setError(''); focusList(); }}>{t('common.cancel')}</button>
        <button type="submit" data-editor-action="save" disabled={busy || !edit.name.trim()}>
          {t(edit.kind === 'rename' ? 'common.save' : 'canvasFiles.create')}</button>
      </div>
    </form>}
    <div className="folder-columns">
      {columns.map(([key, label]) => <button type="button" key={key} data-column={key}
        aria-label={t(label)} aria-pressed={key === sort.key} onClick={() => setSort({ key, desc: key === sort.key && !sort.desc })}>
        {t(label)}{sort.key === key && (sort.desc ? <ArrowDown size={13} aria-label={t('folder.sortDesc')} />
          : <ArrowUp size={13} aria-label={t('folder.sortAsc')} />)}
      </button>)}
    </div>
    <div ref={viewport} className="folder-list" role="listbox" aria-multiselectable tabIndex={0} aria-label={t('canvasFiles.title')} data-cursor="neutral"
      aria-activedescendant={index < 0 ? undefined : rowId + index} onScroll={event => setScroll(event.currentTarget.scrollTop)}
      {...dropTarget(dir)} onKeyDown={keyboard} onContextMenu={event => showMenu(event)} onClick={() => { select(''); focusList(); }}>
      {rows.length > 0 ? <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(first, first + Math.ceil(height / rowHeight) + 9).map((row, offset) => {
          const name = folderName(row.path), ext = fileIdentity(row.path).extension.slice(1).toUpperCase();
          const Icon = row.folder ? Folder : fileIconFor(row.path);
          const links = managed?.linked(row.path);
          return <button type="button" key={row.path} id={rowId + (first + offset)} tabIndex={-1} role="option" className="folder-entry"
            data-folder-path={row.path} data-cut={managed?.cutPaths.has(row.path) || clip?.mode === 'cut' && clip.items.some(item => item.path === row.path) || undefined}
            aria-selected={selection.includes(row.path)} aria-posinset={first + offset + 1} aria-setsize={rows.length}
            data-tooltip={name} data-tooltip-overflow style={{ top: (first + offset) * rowHeight, height: rowHeight }}
            draggable={!busy && !edit} data-cursor={busy || edit ? 'neutral' : 'draggable'}
            onDragStart={event => {
              dragged.current = picked.includes(row) ? picked : [row];
              if (managed && dragged.current.length === 1) {
                event.dataTransfer.setData(treeMime, JSON.stringify({ canvasId, path: row.path, folder: row.folder }));
              }
              event.dataTransfer.effectAllowed = 'copyMove';
              event.dataTransfer.setData('application/x-thoughtdag-folder-selection', 'internal');
              event.stopPropagation();
            }} onDragEnd={() => { dragged.current = []; setOver(undefined); }} {...(row.folder && dropTarget(row.path))}
            onClick={event => { event.stopPropagation(); pick(row, event); focusList(); }}
            onDoubleClick={() => command('open', row)} onContextMenu={event => showMenu(event, row)}>
            <span data-column="name"><Icon size={17} data-is-folder={row.folder || undefined} aria-hidden /><span className="truncate">{name}</span>
              {!!links && <span className="canvas-file-count text-meta" aria-label={fmt(t('canvasFiles.linkCount'), { n: links })}>
                <Link2 size={12} aria-hidden />{links}</span>}
            </span>
            <span data-column="modified" className="text-meta">{date.format(row.modified)}</span>
            <span data-column="type">{row.folder ? t('canvasFiles.folder') : ext ? fmt(t('canvasFiles.fileType'), { ext }) : t('canvasFiles.file')}</span>
            <span data-column="size" className="text-meta">{row.size !== undefined && fileSizeLabel(row.size)}</span>
          </button>;
        })}
      </div> : !readError && <p className="folder-empty">{t(!listing ? 'folder.loading' : query ? 'folder.noMatch' : 'folder.empty')}</p>}
    </div>
    {(readError || error) && <p className="folder-alert text-danger" role="alert">{readError || error}</p>}
    <div className="folder-status text-meta text-ink-muted" role="status">
      {listing && <span>{fmt(t('canvasFiles.items'), { n: rows.length })}</span>}
      {current && <span>{fmt(t('folder.selected'), { n: picked.length })}{!multiple && current.size !== undefined && ' · ' + fileSizeLabel(current.size)}</span>}
      {panel?.status}
    </div>
    {menu && (menu.blank || current?.path === menu.path) && <CanvasFileMenu explorer={!managed || menu.folder} multiple={multiple} target={menu}
      expanded={false} linked={!!managed?.linked(menu.path)} tree={viewport} canPaste={canPaste(menu.folder ? menu.path : dir)} canChooseApp={!!managed?.canChooseApp}
      onAction={action => command(action, current, menu.folder ? menu.path : dir)} onClose={() => setMenu(undefined)} />}
    {properties && <CanvasFileProperties {...properties} tree={viewport} onClose={() => setProperties(undefined)}
      onCopy={() => void copyText(properties.info.path).catch(() => toast('error', t('local.copyFailed')))} />}
  </div>;
}
