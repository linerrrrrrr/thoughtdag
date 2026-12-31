import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { BookOpen, ChevronDown, ChevronRight, ClipboardCopy, FileJson, Folder, FolderOpen, FolderPlus, FolderTree, Link2, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Plus, Settings2, Upload, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { isImeComposing } from '../utils';
import { explorerItems, importExplorerItems, type ImportItem } from '../lib/explorer-import';
import { copiedInExplorer, useExplorerPaste } from '../lib/use-explorer-paste';
import { copyText, importCanvasWorkspaceCopy, writeCanvasWorkspaceCopy } from '../lib/export';
import { fileIconFor } from '../lib/content-icons';
import { readCanvasTree, useFolderExpansion, useFolderRows, type TreeDepthChange } from '../lib/canvas-files-depth';
import { rowHeight, scrollToRow, useTreeViewport } from '../lib/canvas-files-viewport';
import { closeFilePanel, fileShortcut, fileTreeChanged, placeTreeFile, readTreeDrag, treeMime, useFilePanel, type FileClipboard, type FileCommand, type FileTarget, type FolderLocation } from '../lib/canvas-files';
import { canvasFiles, type CanvasFileEntry as Entry, type CanvasFileInfo, type CanvasFileSnapshot, type FolderListing, type FolderRoot } from '../lib/managed-document-file';
import { addFolderNode, manageCanvasFolders, openFolderFile, trashFolderEntries } from '../lib/folder-actions';
import { openNodeFile } from '../lib/node-files';
import { getNodeDisplayName } from '../lib/node-display-name';
import { toast, useUiStore } from '../lib/ui-store';
import { uiToScreen } from '../lib/ui-scale';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { CanvasFileMenu, CanvasFileProperties, type FileMenuTarget } from './CanvasFileMenu';
import CanvasFileTreeControls from './CanvasFileTreeControls';
import type { CanvasInsertion } from '../lib/canvas-insertion';
import FolderExplorer from './FolderExplorer';
import CanvasFilesResize from './CanvasFilesResize';
import LinkedFolderTree from './LinkedFolderTree';
import './CanvasFilesPanel.css';

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const leaf = (path: string) => path.split('/').pop() ?? '';
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const noEntries: Entry[] = [];
type Picker = { source: string; repair?: FileTarget };
const containsPath = (dir: string, path: string) => !dir || path === dir || path.startsWith(dir + '/');
const destinationOf = (row: Entry) => row.folder ? row.path : parent(row.path);

export default function CanvasFilesPanel({ canvasId, canvasPosition }: { canvasId: string; canvasPosition: CanvasInsertion }) {
  const t = useT();
  const canvas = useProjects(s => s.projects.find(p => p.id === canvasId));
  const canvasName = canvas?.name;
  const [linkedRoots, setLinkedRoots] = useState<FolderRoot[]>([]);
  const [rootsFailed, setRootsFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const { viewport, onScroll, range } = useTreeViewport();
  const renameInput = useRef<HTMLInputElement>(null);
  const position = useCanvasPanelPosition(true, 'left');
  const target = useFilePanel(s => s.target);
  const requested = useFilePanel(s => s.location);
  const [location, setLocation] = useState<FolderLocation>(requested ?? { rootId: 'canvas', dir: '' });
  const [maximized, setMaximized] = useState(false);
  const [treeHidden, setTreeHidden] = useState(false);
  const clipboard = useFilePanel(s => s.clipboard?.canvasId === canvasId ? s.clipboard : undefined);
  const cutPaths = useMemo(() => new Set(clipboard?.mode === 'cut' ? clipboard.items.map(item => item.path) : []), [clipboard]);
  const [menu, setMenu] = useState<FileMenuTarget>();
  const [properties, setProperties] = useState<{ info: CanvasFileInfo; linked: number }>();
  const [rename, setRename] = useState<{ path: string; identity: string; name: string }>();
  const [depthCommand, setDepthCommand] = useState<TreeDepthChange>();
  const [linkedDepths, setLinkedDepths] = useState<Record<string, number>>({});
  const reportDepth = useCallback((id: string, depth: number) => {
    setLinkedDepths(old => old[id] === depth ? old : { ...old, [id]: depth });
  }, []);
  const [snapshot, setSnapshot] = useState<CanvasFileSnapshot>();
  const { expanded, setExpanded, reveal, toggle } = useFolderExpansion(snapshot?.entries ?? noEntries, depthCommand, ['']);
  const [epoch, setEpoch] = useState(0);
  // The linked tree and list may request the same directory on one navigation.
  // Share only in-flight reads. Each refresh still goes back to the host.
  const reads = useRef(new Map<string, Promise<FolderListing>>());
  const browse = useCallback((rootId: string, path: string) => {
    const key = JSON.stringify([canvasId, rootId, path, epoch]);
    const inflight = reads.current.get(key);
    if (inflight) return inflight;
    const read = canvasFiles(canvasId, { op: 'treeBrowse', rootId, path }).finally(() => reads.current.delete(key));
    reads.current.set(key, read);
    return read;
  }, [canvasId, epoch]);
  const [selected, select] = useState('');
  const [linkedSelection, selectLinked] = useState<string>();
  // Collapsing a branch must not remove the selected file's actions.
  const selectedParent = parent(selected);
  const listingPaths = useMemo(() => selectedParent && !expanded.includes(selectedParent)
    ? [...expanded, selectedParent] : expanded, [expanded, selectedParent]);
  const selectionToReveal = useRef<string | null>(null);
  const [picker, setPicker] = useState<Picker>();
  const own = !!picker || location.rootId === 'canvas';
  const root = own ? snapshot && { id: 'canvas', path: snapshot.root } : linkedRoots.find(r => r.id === location.rootId);
  const [newFolder, setNewFolder] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const clipboardHint = useRef<string | null>(null);
  const clearClipboardHint = useCallback(() => {
    if (clipboardHint.current) useUiStore.getState().dismissToast(clipboardHint.current);
    clipboardHint.current = null;
  }, []);
  useEffect(() => clearClipboardHint, [clearClipboardHint]);
  const [folderLaunch, setFolderLaunch] = useState<'idle' | 'opening' | 'failed'>('idle');
  const [error, setError] = useState('');
  const [over, setOver] = useState<string>();
  const refresh = useCallback(() => setEpoch(i => i + 1), []);
  useEffect(() => {
    let active = true;
    if (canvas?.agentDirectories?.length) {
      void canvasFiles(canvasId, { op: 'treeRoots' }).then(({ roots }) => {
        if (!active) return;
        const linked = roots.filter(root => root.id !== 'canvas');
        setLinkedRoots(linked);
        setRootsFailed(!linked.length);
      }).catch(() => { if (active) { setLinkedRoots([]); setRootsFailed(true); } });
    } else { setLinkedRoots([]); setRootsFailed(false); }
    return () => { active = false; };
  }, [canvasId, canvasName, canvas?.agentDirectories, epoch]);
  const navigate = useCallback((next: FolderLocation) => {
    const managed = next.rootId === 'canvas';
    setLocation(next);
    setMenu(undefined); setNewFolder(undefined); setRename(undefined); setError('');
    select(managed ? next.file ?? next.dir : '');
    selectLinked(managed ? undefined : next.file);
    if (managed) {
      reveal(next.dir);
      selectionToReveal.current = next.file ?? next.dir;
    } else {
      clearClipboardHint();
      useFilePanel.setState({ clipboard: undefined });
    }
  }, [clearClipboardHint, reveal]);
  useLayoutEffect(() => {
    if (!requested) return;
    setPicker(undefined);
    navigate(requested);
  }, [requested, navigate]);
  const cancelPicker = () => { setPicker(undefined); useFilePanel.setState({ target: undefined }); };
  useDismissableLayer({ open: true, refs: [panel], dismissOnOutside: false, restoreFocus: clipboard?.mode !== 'cut', onDismiss: () => {
    if (picker) cancelPicker();
    else if (clipboard?.mode === 'cut') {
      clearClipboardHint();
      useFilePanel.setState({ clipboard: undefined });
    }
    else closeFilePanel();
  } });
  useDismissableLayer({ open: newFolder !== undefined, refs: [form], onDismiss: () => setNewFolder(undefined) });
  const renameDismiss = useInlineEditDismiss({ active: !!rename && !busy, ref: renameInput, restoreFocus: false,
    onOutside: () => finishRename(false), onCancel: () => {
      setRename(undefined); setError(''); viewport.current?.focus({ preventScroll: true });
    } });
  const renamePath = rename?.path;
  useLayoutEffect(() => {
    const input = renameInput.current;
    if (!input || !renamePath) return;
    const dot = input.value.lastIndexOf('.');
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, input.dataset.folder || dot <= 0 ? input.value.length : dot);
  }, [renamePath]);

  useEffect(() => {
    window.addEventListener('thoughtdag:canvas-files-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('thoughtdag:canvas-files-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  useEffect(() => {
    let active = true, version: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await readCanvasTree(canvasId, listingPaths, version, () => !active);
        if (active && data) {
          version = data.version;
          setSnapshot(data);
          // A file can disappear in another application while a command is open.
          setRename(edit => edit && !data.entries.some(e => e.path === edit.path) ? undefined : edit);
          setMenu(target => target?.path && !data.entries.some(e => e.path === target.path) ? undefined : target);
        }
      } catch (e) { if (active) setError(describe(e)); }
      if (active) timer = setTimeout(read, document.hidden ? 3500 : 900);
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [canvasId, listingPaths, epoch]);
  useEffect(() => {
    if (!target) return;
    let active = true;
    const { nodeId, attachmentId } = target;
    const att = useStore.getState().nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === attachmentId);
    if (!att) return;
    void openNodeFile(canvasId, nodeId, att).then(file => {
      if (!active || !file?.relativePath) return;
      setPicker({ source: file.relativePath });
      navigate({ rootId: 'canvas', dir: parent(file.relativePath) }); refresh();
    }).catch(e => { if (active) { setError(describe(e)); refresh(); } });
    return () => { active = false; };
  }, [canvasId, target, refresh, navigate]);

  const nodes = useStore(s => s.nodes);
  const { linkedNodes, missing } = useMemo(() => {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const linkedNodes = new Map<string, typeof nodes>();
    const missing: CanvasFileSnapshot['bindings'] = [];
    for (const binding of snapshot?.bindings ?? []) {
      const node = byId.get(binding.nodeId);
      if (!node?.data.attachments?.some(a => a.id === binding.attachmentId)) continue;
      if (binding.missing) { missing.push(binding); continue; }
      const list = linkedNodes.get(binding.path) ?? [];
      if (!list.includes(node)) list.push(node);
      linkedNodes.set(binding.path, list);
    }
    return { linkedNodes, missing };
  }, [nodes, snapshot]);
  const { rows, open: openFolders, depth } = useFolderRows(snapshot?.entries ?? noEntries, expanded, picker?.repair ? undefined : picker?.source);
  const visibleDepth = linkedRoots.reduce((max, item) => Math.max(max, linkedDepths[item.id] ?? 0), depth);
  const selectedIndex = rows.findIndex(row => row.path === selected);
  const current = rows[selectedIndex] ?? snapshot?.entries.find(entry => entry.path === selected);
  useLayoutEffect(() => {
    if (selectionToReveal.current === selected && selectedIndex >= 0 && viewport.current) {
      scrollToRow(viewport.current, selectedIndex);
      selectionToReveal.current = null;
    }
  }, [selected, selectedIndex, viewport]);
  function revealSelection(path: string) {
    navigate({ rootId: 'canvas', dir: parent(path), file: path });
  }
  function chooseTreeRow(row: Entry, expand: boolean) {
    if (picker) select(row.path);
    else if (row.folder) {
      setLocation({ rootId: 'canvas', dir: row.path });
      select(row.path);
      setError('');
    } else revealSelection(row.path);
    if (row.folder && expand) toggle(row.path);
  }
  const directory = current ? destinationOf(current) : '';
  const links = linkedNodes.get(selected) ?? [];
  const copyPath = (path: string) => void copyText(path).catch(() => toast('error', t('local.copyFailed')));
  function locateNode(id: string) {
    setMaximized(false);
    useUiStore.getState().setArrivalFocusNodeId(id);
  }
  async function openCanvasFolder() {
    setFolderLaunch('opening');
    try {
      await canvasFiles(canvasId, { op: 'treeOpenRoot' });
      setFolderLaunch('idle');
    } catch { setFolderLaunch('failed'); }
  }
  async function run(action: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError('');
    // Mutations emit fileTreeChanged. Read-only commands keep the versioned
    // snapshot, but a failed command may mean the file moved outside the app.
    try { await action(); } catch (e) { setError(describe(e)); refresh(); }
    finally { pending.current = false; setBusy(false); }
  }
  function relocated(source: string, path: string, revealItem = true) {
    setExpanded(dirs => dirs.map(dir => containsPath(source, dir) ? path + dir.slice(source.length) : dir));
    if (revealItem) revealSelection(path);
    else select(current => containsPath(source, current) ? path + current.slice(source.length) : current);
    const item = useFilePanel.getState().clipboard;
    if (item?.canvasId === canvasId && item.items.some(entry => containsPath(source, entry.path))) {
      clearClipboardHint();
      const items = item.items.map(entry => containsPath(source, entry.path) ? { ...entry, path: path + entry.path.slice(source.length) } : entry);
      useFilePanel.setState({ clipboard: { ...item, items } });
    }
    fileTreeChanged();
  }
  async function move(source: string, destination: string, expectedIdentity?: string) {
    if (parent(source) === destination) return;
    const result = await canvasFiles(canvasId, { op: 'treeMove', source, destination, expectedIdentity });
    cancelPicker(); relocated(source, result.path);
    toast('success', fmt(t('canvasFiles.moved'), { name: leaf(result.path), folder: destination || t('canvasFiles.root') }), 8000, {
      label: t('richDocument.undo'), run: () => {
        void canvasFiles(canvasId, { op: 'treeMove', source: result.path, destination: parent(source), expectedIdentity: result.identity })
          .then(() => {
            relocated(result.path, source);
            setExpanded(expanded);
          }).catch(e => toast('error', describe(e)));
      },
    });
  }
  function importFiles(items: ImportItem[], dir: string, rootId = 'canvas') {
    if (!items.length || picker || rename || newFolder !== undefined) return;
    void run(async () => {
      const path = await importExplorerItems(canvasId, rootId, dir, items);
      if (path && panel.current) navigate({ rootId, dir, file: path });
    });
  }
  const external = useExplorerPaste(importFiles);
  function drop(event: DragEvent, dir: string) {
    event.preventDefault(); event.stopPropagation(); setOver(undefined);
    if (busy || picker) return;
    const item = readTreeDrag(event.dataTransfer, canvasId);
    if (item) void run(() => move(item.path, dir));
    else importFiles(explorerItems(event.dataTransfer), dir);
  }
  function addFileNode(path: string) { void run(() => placeTreeFile(canvasId, path, canvasPosition)); }
  function activateFile(path: string) {
    const linked = linkedNodes.get(path)?.[0];
    if (linked) locateNode(linked.id);
    else addFileNode(path);
  }
  function finishRename(returnFocus: boolean) {
    if (!rename || pending.current) return;
    const { path, identity } = rename, name = rename.name.trim();
    const done = () => {
      setRename(undefined); setError('');
      if (returnFocus) viewport.current?.focus({ preventScroll: true });
    };
    if (!name || name === leaf(path)) { done(); return; }
    void run(async () => {
      const result = await canvasFiles(canvasId, { op: 'treeRename', path, name, expectedIdentity: identity });
      done(); relocated(path, result.path, returnFocus);
      toast('success', fmt(t('canvasFiles.renamed'), { name }), 8000, {
        label: t('richDocument.undo'), run: () => {
          void canvasFiles(canvasId, { op: 'treeRename', path: result.path, name: leaf(path), expectedIdentity: result.identity })
            .then(() => relocated(result.path, path)).catch(e => toast('error', describe(e)));
        },
      });
    });
  }
  function prepareClipboard({ path, folder }: Entry, mode: 'copy' | 'cut') {
    setError('');
    const identity: Promise<string | undefined> = canvasFiles(canvasId, { op: 'treeInfo', path }).then(info => {
      if (!info.identity || info.folder !== folder) throw new Error(t('canvasFiles.changed'));
      return info.identity;
    }).catch((e): undefined => {
      if (!useFilePanel.getState().clipboard?.items.some(entry => entry.identity === identity)) return;
      useFilePanel.setState({ clipboard: undefined });
      clearClipboardHint();
      setError(describe(e)); refresh();
    });
    shareClipboard([{ path, folder, identity }], mode);
  }
  function shareClipboard(items: FileClipboard['items'], mode: FileClipboard['mode']) {
    clearClipboardHint();
    copiedInExplorer();
    useFilePanel.setState({ clipboard: { canvasId, items, mode } });
    const label = items.length > 1 ? (mode === 'cut' ? 'folder.cutMany' : 'folder.copyMany')
      : mode === 'cut' ? 'canvasFiles.cutReady' : 'canvasFiles.copyReady';
    clipboardHint.current = toast('info', fmt(t(label), { name: leaf(items[0].path), n: items.length }), 2200);
  }
  function canPaste(row: Entry) {
    if (external.available) return true;
    const dir = destinationOf(row);
    return !!clipboard && clipboard.items.every(item => !(clipboard.mode === 'cut' && dir === parent(item.path))
      && !(item.folder && containsPath(item.path, dir)));
  }
  async function paste(row: Entry) {
    if (!clipboard || !canPaste(row)) return;
    const destination = destinationOf(row);
    const results: string[] = [];
    try {
      for (const item of clipboard.items) {
        const identity = await item.identity;
        const projects = useProjects.getState();
        if (!identity || useFilePanel.getState().clipboard !== clipboard || projects.activeId !== canvasId || projects.switching) break;
        if (clipboard.mode === 'cut' && clipboard.items.length === 1) {
          await move(item.path, destination, identity);
          useFilePanel.setState({ clipboard: undefined });
          return;
        }
        const input = { source: item.path, destination, expectedIdentity: identity };
        const { path } = clipboard.mode === 'cut' ? await canvasFiles(canvasId, { ...input, op: 'treeMove' })
          : await canvasFiles(canvasId, { ...input, op: 'treeCopy' });
        results.push(path);
      }
    } finally {
      if (results.length) {
        if (clipboard.mode === 'cut' && useFilePanel.getState().clipboard === clipboard) useFilePanel.setState({ clipboard: undefined });
        if (useProjects.getState().activeId === canvasId) revealSelection(results[0]);
        fileTreeChanged();
        if (results.length !== clipboard.items.length) {
          toast('info', fmt(t('folder.partial'), { done: results.length, total: clipboard.items.length }));
        } else if (results.length === 1) toast('success', fmt(t('canvasFiles.copied'), { name: leaf(results[0]) }));
      }
    }
  }
  async function openReader(path: string) {
    const existing = linkedNodes.get(path)?.[0];
    const node = existing ?? await placeTreeFile(canvasId, path, canvasPosition);
    if (!node || useProjects.getState().activeId !== canvasId) return;
    const attachmentId = existing ? snapshot?.bindings.find(b => b.path === path && b.nodeId === node.id && !b.missing)?.attachmentId
      : node.data.attachments?.[0]?.id;
    useUiStore.getState().setReaderNodeId(node.id, { attachmentId });
  }
  async function deleteItem(row: Entry, info: CanvasFileInfo, linked: Set<string>) {
    const { path } = row;
    if (!await trashFolderEntries(canvasId, 'canvas', [{ entry: row, info }], snapshot?.bindings.filter(b => linked.has(b.nodeId)))) return;
    if (clipboard?.items.some(item => containsPath(path, item.path))) useFilePanel.setState({ clipboard: undefined });
    setExpanded(dirs => dirs.filter(dir => !containsPath(path, dir)));
    revealSelection(parent(path));
  }
  function command(row: Entry, action: FileCommand, fromList = false) {
    setMenu(undefined);
    if (pending.current || picker || rename) return;
    clearClipboardHint();
    if (!fromList) viewport.current?.focus({ preventScroll: true });
    const { path, folder } = row;
    if (action === 'open') { if (folder) chooseTreeRow(row, true); else activateFile(path); return; }
    if (action === 'newFolder') { setNewFolder(''); return; }
    if (action === 'paste') {
      if (!external.pasteInto(viewport.current, destinationOf(row)) && canPaste(row)) void run(() => paste(row));
      return;
    }
    if (!path && action !== 'properties') return;
    if (action === 'copy' || action === 'cut') { prepareClipboard(row, action); return; }
    void run(async () => {
      if (action === 'reader') return openReader(path);
      if (action === 'default' || action === 'choose') return canvasFiles(canvasId, { op: 'treeOpen', path, app: action });
      const info = await canvasFiles(canvasId, { op: 'treeInfo', path, details: action === 'properties' });
      if (!panel.current || useProjects.getState().activeId !== canvasId) return;
      if (info.folder !== folder) throw new Error(t('canvasFiles.changed'));
      if (action === 'rename') {
        if (viewport.current && selectedIndex >= 0) scrollToRow(viewport.current, selectedIndex);
        setRename({ path, name: leaf(path), identity: info.identity });
      } else {
        const linked = new Set<string>();
        for (const [file, nodes] of linkedNodes) if (containsPath(path, file)) for (const node of nodes) linked.add(node.id);
        if (action === 'properties') setProperties({ info, linked: linked.size });
        else if (action === 'delete') await deleteItem(row, info, linked);
      }
    });
  }
  function contextMenu(event: MouseEvent, row?: Entry) {
    event.preventDefault(); event.stopPropagation();
    if (busy || picker || rename) return;
    const item = row ?? { path: '', folder: true };
    if (!own) navigate({ rootId: 'canvas', dir: destinationOf(item), file: item.folder ? undefined : item.path });
    select(item.path);
    setNewFolder(undefined); setError('');
    setMenu({ ...item, blank: !row, x: event.clientX, y: event.clientY });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event) || !rows.length || rename) return;
    const i = Math.max(0, selectedIndex), row = rows[i];
    if (!picker) {
      const action = fileShortcut(event);
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault(); event.stopPropagation();
        if (!busy) {
          scrollToRow(event.currentTarget, i);
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ ...row, x: rect.left + uiToScreen(40), y: rect.top + uiToScreen((i + 1) * rowHeight - event.currentTarget.scrollTop) });
        }
        return;
      }
      if (action) {
        if (action === 'paste' && !external.internal && !event.repeat) { event.stopPropagation(); return; }
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat && current) command(row, action);
        return;
      }
    }
    let next = i;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    else if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, i + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, i - 1);
    else if (event.key === 'ArrowLeft') {
      if (row.folder && expanded.includes(row.path)) toggle(row.path);
      else next = rows.findIndex(r => r.path === parent(row.path));
    } else if (event.key === 'ArrowRight' && row.folder) {
      if (!expanded.includes(row.path)) toggle(row.path);
      else if (rows[i + 1] && parent(rows[i + 1].path) === row.path) next++;
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (row.folder) chooseTreeRow(row, true); else if (!picker) activateFile(row.path);
    } else return;
    event.preventDefault(); event.stopPropagation();
    if (next >= 0) {
      if (next !== i || !own) chooseTreeRow(rows[next], false);
      scrollToRow(viewport.current!, next);
    }
  }
  const { first, end } = range(rows.length);
  const visible = Array.from({ length: end - first }, (_, i) => first + i);
  if (rename) {
    const editing = rows.findIndex(row => row.path === rename.path);
    if (editing >= 0 && (editing < first || editing >= end)) visible.push(editing);
  }
  const treeVisible = !!picker || !treeHidden;
  const ToggleTree = treeVisible ? PanelLeftClose : PanelLeftOpen;
  const canvasHint = snapshot && t('folder.own') + ' · ' + snapshot.root;
  const address = root && [root.path, ...(!picker && location.dir ? location.dir.split('/') : [])].join(root.path.includes('\\') ? '\\' : '/');
  const status = address && <div className="canvas-files-location canvas-files-path text-meta">
      <span className="truncate select-text" data-canvas-folder-path={own || undefined} data-tooltip={address} data-tooltip-overflow>{address}</span>
      <button type="button" data-button="quiet" data-icon-only aria-label={t('canvasFiles.copyRoot')} onClick={() => copyPath(address)}>
        <ClipboardCopy size={15} aria-hidden /></button>
      {own && <button type="button" data-button="quiet" data-icon-only aria-label={t('canvasFiles.showRoot')}
        disabled={folderLaunch === 'opening'} aria-busy={folderLaunch === 'opening'}
        onClick={() => void openCanvasFolder()}><FolderOpen size={15} aria-hidden /></button>}
    </div>;
  return <div ref={panel} id="canvas-files-panel" style={position} className="canvas-tool-panel canvas-files-panel nodrag nopan nowheel"
    role="region" aria-labelledby="canvas-files-title" aria-busy={busy} data-canvas-files-panel
    data-maximized={maximized || undefined} data-picking={!!picker || undefined}>
    <header className="canvas-files-heading">
      <div className="canvas-files-title">
        {picker ? <FolderTree size={18} aria-hidden /> : <button type="button" data-button="quiet" data-icon-only
          aria-expanded={treeVisible} aria-controls="canvas-folders" aria-label={t(treeVisible ? 'folder.hideTree' : 'folder.showTree')}
          onClick={() => setTreeHidden(treeVisible)}><ToggleTree size={17} aria-hidden /></button>}
        <h2 id="canvas-files-title" className="text-title">{t('canvasFiles.title')}</h2>
      </div>
      <div data-action-group="tool" className="canvas-files-utilities">
        {picker ? <button type="button" data-button="quiet" disabled={busy} onClick={() => setNewFolder('')}
          aria-label={t('canvasFiles.newFolder')} data-tooltip-icon-only>
          <FolderPlus size={16} aria-hidden /><span data-button-label>{t('canvasFiles.newFolder')}</span></button> : <>
          <button type="button" data-button="quiet" aria-label={t('canvasFiles.import')} data-tooltip-icon-only
            disabled={busy || !root} onClick={() => upload.current?.click()}>
            <Upload size={16} aria-hidden /><span data-button-label>{t('canvasFiles.import')}</span>
            <span data-compact-label>{t('canvasFiles.shortImport')}</span></button>
          <button type="button" data-button="quiet" data-add-folder-node disabled={busy || !root}
            aria-label={t('folder.add')} data-tooltip-icon-only
            onClick={() => { if (root && addFolderNode(canvasId, root, canvasPosition)) closeFilePanel(); }}>
            <FolderPlus size={16} aria-hidden /><span data-button-label>{t('folder.add')}</span>
            <span data-compact-label>{t('canvasFiles.shortNode')}</span></button>
          <button type="button" data-button="quiet" disabled={busy || !own} aria-label={t('canvasFiles.writeCopy')}
            data-tooltip={t('canvasFiles.writeCopy')} onClick={() => void run(async () => {
              const path = await writeCanvasWorkspaceCopy(canvasId);
              if (path) revealSelection(path);
            })}><FileJson size={16} aria-hidden /><span data-button-label>{t('canvasFiles.jsonCopy')}</span>
            <span data-compact-label>JSON</span></button>
          <button type="button" data-button="quiet" data-icon-only data-manage-folders
            aria-label={t('folder.manage')} onClick={manageCanvasFolders}><Settings2 size={16} aria-hidden /></button>
        </>}
        <button type="button" data-button="quiet" data-icon-only onClick={closeFilePanel} aria-label={t('common.close')}><X size={16} /></button>
      </div>
    </header>
    {!picker && <input ref={upload} hidden type="file" multiple onChange={e => {
      const files = Array.from(e.target.files ?? []); e.target.value = ''; importFiles(files, location.dir, location.rootId);
    }} />}
    {newFolder !== undefined && <form ref={form} className="canvas-files-actions" onSubmit={e => {
      e.preventDefault(); if (!newFolder.trim()) return;
      void run(async () => {
        const { path } = await canvasFiles(canvasId, { op: 'treeMkdir', parent: directory, name: newFolder.trim() });
        setNewFolder(undefined); revealSelection(path); fileTreeChanged();
      });
    }}>
      <input data-editor="field" className="flex-1" autoFocus aria-label={t('canvasFiles.folderName')} placeholder={t('canvasFiles.folderName')} value={newFolder}
        onKeyDown={e => { if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault(); }}
        onChange={e => setNewFolder(e.target.value)} maxLength={255} />
      <button type="submit" disabled={busy || !newFolder.trim()}>{t('canvasFiles.create')}</button>
    </form>}
    {picker && <p className="canvas-files-hint text-control">{fmt(t(picker.repair ? 'canvasFiles.chooseFile' : 'canvasFiles.chooseFolder'), { name: leaf(picker.source) })}</p>}
    <div className="canvas-files-body">
      <div id="canvas-folders" className="canvas-folders" hidden={!treeVisible}>
        <div className="canvas-folders-list">
          <div ref={viewport} className="canvas-files-tree" role="tree" data-cursor="neutral" tabIndex={0} aria-label={t('folder.own')}
            data-tooltip={own && !selected ? canvasHint : undefined}
            aria-activedescendant={selectedIndex >= first && selectedIndex < end ? 'canvas-file-row-' + selectedIndex : undefined}
            onScroll={onScroll} onKeyDown={keyboard}
            onContextMenu={e => contextMenu(e)} onCopy={e => e.stopPropagation()} onCut={e => e.stopPropagation()}
            onPaste={e => external.onPaste(e, current ? destinationOf(current) : '')}>
            <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
              {visible.map(i => {
                const row = rows[i], open = openFolders.has(row.path);
                const depth = row.path ? row.path.split('/').length : 0;
                const name = row.path ? leaf(row.path) : canvasName || t('canvasFiles.root');
                const Icon = !row.path ? PanelsTopLeft : row.folder ? open ? FolderOpen : Folder : fileIconFor(row.path);
                const linkCount = linkedNodes.get(row.path)?.length ?? 0;
                const style = { top: i * rowHeight, paddingInlineStart: 8 + Math.min(depth, 12) * 13, height: rowHeight };
                if (rename?.path === row.path) return <div key={row.path} role="treeitem" aria-selected="true" aria-level={depth + 1}
                  className="canvas-file-row" id={'canvas-file-row-' + i} data-tree-path={row.path} data-cursor="neutral" style={style}>
                  <span className="canvas-file-indent" /><Icon size={15} aria-hidden />
                  <input data-editor="field" ref={renameInput} data-folder={row.folder || undefined} maxLength={255}
                    aria-label={t('canvasFiles.rename')} value={rename.name} readOnly={busy} onBlur={renameDismiss.onBlur}
                    onChange={e => setRename({ ...rename, name: e.target.value })}
                    onContextMenu={e => e.stopPropagation()}
                    onKeyDown={e => {
                      if (e.key !== 'Enter' || isImeComposing(e)) return;
                      e.preventDefault(); e.stopPropagation(); finishRename(true);
                    }} />
                </div>;
                return <button type="button" tabIndex={-1} role="treeitem" key={row.path} id={'canvas-file-row-' + i}
                  data-tree-path={row.path} data-over={over === row.path || undefined} data-tooltip={row.path ? name : canvasHint} data-tooltip-overflow={!!row.path || undefined}
                  data-cut={cutPaths.has(row.path) || undefined} style={style}
                  data-folder-root={!row.path ? 'canvas' : undefined} aria-selected={own && selected === row.path} aria-level={depth + 1} aria-expanded={row.folder ? open : undefined}
                  onContextMenu={e => contextMenu(e, row)}
                  className="canvas-file-row" draggable={!!row.path && !picker && !busy} data-cursor={row.path && !picker && !busy ? 'draggable' : 'action'}
                  onDragStart={e => { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData(treeMime, JSON.stringify({ canvasId, ...row })); }}
                  onDragEnd={() => setOver(undefined)} onDragOver={e => {
                    if (!row.folder || picker || !(e.dataTransfer.types.includes(treeMime) || e.dataTransfer.types.includes('Files'))) return;
                    e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(treeMime) ? 'move' : 'copy'; setOver(row.path);
                  }}
                  onDragLeave={() => setOver(undefined)} onDrop={e => { if (row.folder) drop(e, row.path); }}
                  onClick={() => {
                    chooseTreeRow(row, own || !open); viewport.current?.focus({ preventScroll: true });
                  }}
                  onDoubleClick={() => { if (!row.folder && !picker) activateFile(row.path); }}>
                  {row.folder ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="canvas-file-indent" />}
                  <Icon size={row.path ? 15 : 16} strokeWidth={row.path ? 2 : 1.75} aria-hidden /><span className="canvas-file-name">{name}</span>
                  {!!linkCount && !picker && <span className="canvas-file-count text-meta" aria-label={fmt(t('canvasFiles.linkCount'), { n: linkCount })}><Link2 size={12} aria-hidden />{linkCount}</span>}
                </button>;
              })}
            </div>
          </div>
          {!picker && (linkedRoots.length > 0 || rootsFailed) &&
            <nav className="canvas-linked-folders" aria-label={t('folder.linked')}>
              {linkedRoots.map(item => <LinkedFolderTree key={item.id} root={item} command={depthCommand} onDepth={reportDepth}
                location={location} selection={linkedSelection} browse={browse} navigate={navigate}
                importFiles={(items, dir) => importFiles(items, dir, item.id)}
                openFile={path => void run(() => openFolderFile(canvasId, item.id, path))} />)}
              {rootsFailed && <p role="alert" className="text-control text-danger">{t('folder.unavailable')}
                <button type="button" data-button="quiet" onClick={refresh}>{t('common.retry')}</button></p>}
            </nav>}
        </div>
        {!picker && treeVisible && <CanvasFileTreeControls depth={visibleDepth} change={setDepthCommand} />}
      </div>
      {!picker && <div className="folder-content canvas-files-browser">
        {root ? <FolderExplorer key={root.id} canvasId={canvasId} rootId={root.id}
          panel={{ location, status, browse, onNavigate: dir => navigate({ rootId: root.id, dir }), onRefresh: refresh,
            onSelect: path => {
              if (!own) { selectLinked(path); return; }
              if (path) { reveal(location.dir); selectionToReveal.current = path; }
              select(path ?? location.dir);
            },
            managed: own ? {
              version: snapshot?.version, linked: path => linkedNodes.get(path)?.length ?? 0,
              canChooseApp: !!snapshot?.canChooseApp, command: (row, action) => command(row, action, true),
              canPaste, cutPaths, onDrop: drop,
              onClipboard: (items, mode) => shareClipboard(items.map(({ path, folder, identity }) =>
                ({ path, folder, identity: Promise.resolve(identity) })), mode),
            } : undefined,
          }} />
          : <p className="canvas-files-hint text-control">{t(own ? 'folder.loading' : 'folder.denied')}</p>}
      </div>}
    </div>
    {folderLaunch === 'failed' && <p className="canvas-files-hint text-control text-danger" role="alert">{t('canvasFiles.openFailed')}</p>}
    {!!missing.length && !picker && <div className="canvas-files-missing"><p className="text-control">{t('canvasFiles.unlocated')}</p>
      {missing.map(b => <button key={JSON.stringify([b.nodeId, b.attachmentId])} type="button" data-tooltip={b.path}
        data-tooltip-overflow={b.path === leaf(b.path) || undefined}
        onClick={() => { setPicker({ repair: b, source: b.path }); navigate({ rootId: 'canvas', dir: '' }); }}>
        {leaf(b.path)} · {t('canvasFiles.locate')}</button>)}</div>}
    {error && <p className="canvas-files-hint text-control text-danger" role="alert">{error}</p>}
    {picker ? <footer className="canvas-files-actions">
      <button type="button" onClick={cancelPicker}>{t('common.cancel')}</button>
      <button type="button" data-file-confirm disabled={busy || !current || (picker.repair ? current.folder : !current.folder || directory === parent(picker.source))}
        onClick={() => void run(async () => {
          if (picker.repair) {
            await canvasFiles(canvasId, { op: 'treeRelink', ...picker.repair, path: selected }); cancelPicker(); revealSelection(selected); fileTreeChanged();
          } else await move(picker.source, directory);
        })}>{t(picker.repair ? 'canvasFiles.relink' : 'canvasFiles.moveHere')}</button>
    </footer> : own && !!current?.path && <footer className="canvas-files-selection">
      <div className="canvas-files-path">
        <span className="text-control font-mono select-text" data-tooltip={selected} data-tooltip-overflow>{selected}</span>
        <button type="button" aria-label={t('canvasFiles.copyRelative')} onClick={() => copyPath(selected)}><ClipboardCopy size={14} aria-hidden /></button>
      </div>
      {!!links.length && <div className="canvas-files-links">
        <span className="text-control">{t('canvasFiles.locateNodes')}</span>
        {links.map(node => {
          const name = getNodeDisplayName(node.data, t('ctx.unnamedNode'));
          const code = node.data.nodeNumber ? '#' + node.data.nodeNumber : name;
          const label = fmt(t('canvasFiles.locateNode'), { name: code === name ? name : code + ' ' + name });
          return <button type="button" key={node.id} aria-label={label} data-tooltip={code === name ? undefined : label}
            onClick={() => locateNode(node.id)}>{code}</button>;
        })}
      </div>}
      <div className="canvas-files-actions">
        <button type="button" disabled={busy} onClick={() => { setPicker({ source: selected }); navigate({ rootId: 'canvas', dir: parent(selected) }); }}>{t('canvasFiles.move')}</button>
        {!current.folder && /\.thoughtdag\.json$/i.test(selected) && <button type="button" disabled={busy}
          onClick={() => void run(() => importCanvasWorkspaceCopy(canvasId, selected))}>{t('canvasFiles.importCopy')}</button>}
        {!current.folder && <button type="button" disabled={busy} onClick={() => void run(() => openReader(selected))}>
          <BookOpen size={14} aria-hidden />{t(links.length ? 'attach.openReader' : 'canvasFiles.addAndRead')}
        </button>}
        {!current.folder && <button type="button" className="canvas-files-add" disabled={busy} onClick={() => addFileNode(selected)}>
          <Plus size={14} aria-hidden />{t('canvasFiles.addNode')}
        </button>}
      </div>
    </footer>}
    {!picker && <CanvasFilesResize maximized={maximized} toggle={() => setMaximized(value => !value)} />}
    {menu && current?.path === menu.path && !picker && <CanvasFileMenu key={menu.path} target={menu}
      expanded={expanded.includes(menu.path)} linked={!!links.length} tree={viewport}
      canPaste={canPaste(menu)} canChooseApp={!!snapshot?.canChooseApp}
      onAction={action => command(menu, action)} onClose={() => setMenu(undefined)} />}
    {properties && <CanvasFileProperties {...properties} tree={viewport} onClose={() => setProperties(undefined)}
      onCopy={() => copyPath(properties.info.path)} />}
  </div>;
}
