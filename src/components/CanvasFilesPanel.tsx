import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, ClipboardCopy, FileJson, Folder, FolderOpen, FolderPlus, FolderTree, Link2, Plus, Upload, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { isImeComposing } from '../utils';
import { encodeBytes } from '../lib/attachment-vault';
import { copyText, importCanvasWorkspaceCopy, writeCanvasWorkspaceCopy } from '../lib/export';
import { fileIconFor } from '../lib/content-icons';
import { closeFilePanel, fileTreeChanged, placeTreeFile, readTreeDrag, treeMime, useFilePanel, type FileTarget } from '../lib/canvas-files';
import { canvasFiles, type CanvasFileSnapshot } from '../lib/managed-document-file';
import { openNodeFile } from '../lib/node-files';
import { getNodeDisplayName } from '../lib/node-display-name';
import { toast, useUiStore } from '../lib/ui-store';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './CanvasFilesPanel.css';

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const leaf = (path: string) => path.split('/').pop() ?? '';
const join = (dir: string, name: string) => dir ? dir + '/' + name : name;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const rowHeight = 32;
const names = new Intl.Collator(undefined, { numeric: true });
type Entry = CanvasFileSnapshot['entries'][number];
type Picker = { source: string; repair?: FileTarget };

function scrollToRow(tree: HTMLDivElement, index: number) {
  const top = index * rowHeight;
  if (top < tree.scrollTop) tree.scrollTop = top;
  else if (top + rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = top + rowHeight - tree.clientHeight;
}

export default function CanvasFilesPanel({ canvasId, canvasPosition }: { canvasId: string; canvasPosition: () => { x: number; y: number } }) {
  const t = useT();
  const canvasName = useProjects(s => s.projects.find(p => p.id === canvasId)?.name);
  const panel = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement>(null);
  const upload = useRef<HTMLInputElement>(null), viewport = useRef<HTMLDivElement>(null);
  const position = useCanvasPanelPosition(true, 'left');
  const target = useFilePanel(s => s.target);
  const [expanded, setExpanded] = useState<string[]>(['']);
  const [snapshot, setSnapshot] = useState<CanvasFileSnapshot>();
  const [epoch, setEpoch] = useState(0);
  const [selected, select] = useState('');
  const selectionToReveal = useRef<string | null>(null);
  const [picker, setPicker] = useState<Picker>();
  const [newFolder, setNewFolder] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [folderLaunch, setFolderLaunch] = useState<'idle' | 'opening' | 'failed'>('idle');
  const [error, setError] = useState('');
  const [over, setOver] = useState<string>();
  const [scroll, setScroll] = useState(0), [height, setHeight] = useState(320);
  const refresh = useCallback(() => setEpoch(i => i + 1), []);
  const reveal = useCallback((path: string) => setExpanded(dirs => [...new Set([...dirs, '',
    ...path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))])]), []);
  const toggle = (path: string) => setExpanded(dirs => dirs.includes(path)
    ? dirs.filter(d => !!path && d !== path && !d.startsWith(path + '/')) : [...dirs, path]);
  const cancelPicker = () => { setPicker(undefined); useFilePanel.setState({ target: undefined }); };
  useDismissableLayer({ open: true, refs: [panel], dismissOnOutside: false, onDismiss: () => picker ? cancelPicker() : closeFilePanel() });
  useDismissableLayer({ open: newFolder !== undefined, refs: [form], onDismiss: () => setNewFolder(undefined) });

  useEffect(() => {
    window.addEventListener('thoughtdag:canvas-files-changed', refresh);
    return () => window.removeEventListener('thoughtdag:canvas-files-changed', refresh);
  }, [refresh]);
  useEffect(() => {
    let active = true, version: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await canvasFiles(canvasId, { op: 'treeList', folders: expanded, version });
        if (active && 'entries' in data) { version = data.version; setSnapshot(data); }
      } catch (e) { if (active) setError(describe(e)); }
      if (active) timer = setTimeout(read, document.hidden ? 3500 : 900);
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [canvasId, expanded, epoch]);
  useEffect(() => {
    const el = viewport.current!;
    const measure = () => setHeight(el.clientHeight);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!target) return;
    let active = true;
    const { nodeId, attachmentId } = target;
    const att = useStore.getState().nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === attachmentId);
    if (!att) return;
    void openNodeFile(canvasId, nodeId, att).then(file => {
      if (!active || !file?.relativePath) return;
      setPicker({ source: file.relativePath }); select(parent(file.relativePath));
      reveal(parent(file.relativePath)); setError(''); refresh();
    }).catch(e => { if (active) { setError(describe(e)); refresh(); } });
    return () => { active = false; };
  }, [canvasId, target, refresh, reveal]);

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
  const rows = useMemo(() => {
    const dirs = new Map<string, Entry[]>();
    for (const entry of snapshot?.entries ?? []) {
      const key = parent(entry.path), siblings = dirs.get(key) ?? [];
      siblings.push(entry); dirs.set(key, siblings);
    }
    const open = new Set(expanded), out: Entry[] = [];
    function visit(entry: Entry) {
      if (picker && !picker.repair && (!entry.folder || entry.path === picker.source || entry.path.startsWith(picker.source + '/'))) return;
      out.push(entry);
      if (entry.folder && open.has(entry.path)) (dirs.get(entry.path) ?? []).sort((a, b) =>
        Number(b.folder) - Number(a.folder) || names.compare(leaf(a.path), leaf(b.path))).forEach(visit);
    }
    visit({ folder: true, path: '' });
    return out;
  }, [snapshot, expanded, picker]);
  const selectedIndex = rows.findIndex(row => row.path === selected);
  const current = rows[selectedIndex];
  useLayoutEffect(() => {
    if (selectionToReveal.current === selected && selectedIndex >= 0 && viewport.current) {
      scrollToRow(viewport.current, selectedIndex);
      selectionToReveal.current = null;
    }
  }, [selected, selectedIndex]);
  function revealSelection(path: string) {
    reveal(parent(path));
    selectionToReveal.current = path;
    select(path);
  }
  const directory = current?.folder ? selected : current ? parent(selected) : '';
  const links = linkedNodes.get(selected) ?? [];
  const copyPath = (path: string) => void copyText(path).catch(() => toast('error', t('local.copyFailed')));
  const locateNode = (id: string) => useUiStore.getState().setArrivalFocusNodeId(id);
  async function openCanvasFolder() {
    setFolderLaunch('opening');
    try {
      await canvasFiles(canvasId, { op: 'treeOpenRoot' });
      setFolderLaunch('idle');
    } catch { setFolderLaunch('failed'); }
  }
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(describe(e)); }
    finally { setBusy(false); refresh(); }
  }
  async function move(source: string, destination: string) {
    if (parent(source) === destination) return;
    const result = await canvasFiles(canvasId, { op: 'treeMove', source, destination });
    cancelPicker(); revealSelection(result.path); fileTreeChanged();
    toast('success', fmt(t('canvasFiles.moved'), { name: leaf(result.path), folder: destination || t('canvasFiles.root') }), 8000, {
      label: t('richDocument.undo'), run: () => {
        void canvasFiles(canvasId, { op: 'treeMove', source: result.path, destination: parent(source), expectedIdentity: result.identity })
          .then(() => { setExpanded(expanded); select(source); fileTreeChanged(); }).catch(e => toast('error', describe(e)));
      },
    });
  }
  async function importFiles(files: globalThis.File[], dir: string) {
    for (const file of files) {
      const { path } = await canvasFiles(canvasId, { op: 'treeUpload', path: join(dir, file.name), base64: encodeBytes(new Uint8Array(await file.arrayBuffer())) });
      if (file === files[0]) revealSelection(path);
      fileTreeChanged();
    }
  }
  function drop(event: DragEvent, dir: string) {
    event.preventDefault(); event.stopPropagation(); setOver(undefined);
    if (busy || picker) return;
    const item = readTreeDrag(event.dataTransfer, canvasId);
    if (item) void run(() => move(item.path, dir));
    else if (event.dataTransfer.files.length) { const files = Array.from(event.dataTransfer.files); void run(() => importFiles(files, dir)); }
  }
  function addFileNode(path: string) { void run(() => placeTreeFile(canvasId, path, canvasPosition())); }
  function activateFile(path: string) {
    const linked = linkedNodes.get(path)?.[0];
    if (linked) locateNode(linked.id);
    else addFileNode(path);
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event) || !rows.length) return;
    const i = Math.max(0, selectedIndex), row = rows[i];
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
      if (row.folder) toggle(row.path); else if (!picker) activateFile(row.path);
    } else return;
    event.preventDefault(); event.stopPropagation();
    if (next >= 0) {
      select(rows[next].path);
      scrollToRow(viewport.current!, next);
    }
  }
  const first = Math.max(0, Math.min(rows.length - 1, Math.floor(scroll / rowHeight) - 4));
  const end = first + Math.ceil(height / rowHeight) + 9;
  return <div ref={panel} id="canvas-files-panel" style={position} className="canvas-tool-panel canvas-files-panel nodrag nopan nowheel"
    role="region" aria-labelledby="canvas-files-title" data-canvas-files-panel>
    <header className="canvas-files-heading">
      <FolderTree size={18} aria-hidden /><h2 id="canvas-files-title" className="text-title">{t('canvasFiles.title')}</h2>
      <button type="button" disabled={folderLaunch === 'opening'} aria-busy={folderLaunch === 'opening'}
        onClick={() => void openCanvasFolder()}><FolderOpen size={15} aria-hidden />{t('canvasFiles.showRoot')}</button>
      <button type="button" onClick={closeFilePanel} aria-label={t('common.close')}><X size={16} /></button>
    </header>
    <div className="canvas-files-location" role={folderLaunch === 'failed' ? 'alert' : undefined}>
      {folderLaunch === 'failed' && <p className="text-control text-danger">{t('canvasFiles.openFailed')}</p>}
      {snapshot && <div className="canvas-files-path">
        <span data-canvas-folder-path className="text-control font-mono select-text" data-tooltip={snapshot.root} data-tooltip-overflow>{snapshot.root}</span>
        <button type="button" aria-label={t('canvasFiles.copyRoot')} onClick={() => copyPath(snapshot.root)}><ClipboardCopy size={15} aria-hidden /></button>
      </div>}
    </div>
    <div className="canvas-files-actions">
      <button type="button" disabled={busy} onClick={() => setNewFolder('')}><FolderPlus size={14} />{t('canvasFiles.newFolder')}</button>
      {!picker && <button type="button" disabled={busy} onClick={() => upload.current?.click()}><Upload size={14} />{t('canvasFiles.import')}</button>}
      {!picker && <button type="button" disabled={busy} onClick={() => void run(async () => {
        const path = await writeCanvasWorkspaceCopy(canvasId);
        if (path) revealSelection(path);
      })}><FileJson size={14} aria-hidden />{t('canvasFiles.writeCopy')}</button>}
      <input ref={upload} hidden type="file" multiple onChange={e => {
        const files = Array.from(e.target.files ?? []); e.target.value = ''; void run(() => importFiles(files, directory));
      }} />
    </div>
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
    <div ref={viewport} className="canvas-files-tree" role="tree" data-cursor="neutral" tabIndex={0} aria-label={t('canvasFiles.title')}
      aria-activedescendant={selectedIndex >= first && selectedIndex < end ? 'canvas-file-row-' + selectedIndex : undefined}
      onScroll={e => setScroll(e.currentTarget.scrollTop)} onKeyDown={keyboard}>
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(first, end).map((row, offset) => {
          const i = first + offset, open = expanded.includes(row.path);
          const depth = row.path ? row.path.split('/').length : 0;
          const name = row.path ? leaf(row.path) : canvasName || t('canvasFiles.root');
          const Icon = row.folder ? open ? FolderOpen : Folder : fileIconFor(row.path);
          const linkCount = linkedNodes.get(row.path)?.length ?? 0;
          return <button type="button" tabIndex={-1} role="treeitem" key={row.path} id={'canvas-file-row-' + i}
            data-tree-path={row.path} data-over={over === row.path || undefined} data-tooltip={name} data-tooltip-overflow
            style={{ top: i * rowHeight, paddingInlineStart: 8 + Math.min(depth, 12) * 13, height: rowHeight }}
            aria-selected={selected === row.path} aria-level={depth + 1} aria-expanded={row.folder ? open : undefined}
            className="canvas-file-row" draggable={!!row.path && !picker && !busy} data-cursor={row.path && !picker && !busy ? 'draggable' : 'action'}
            onDragStart={e => { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData(treeMime, JSON.stringify({ canvasId, ...row })); }}
            onDragEnd={() => setOver(undefined)} onDragOver={e => {
              if (!row.folder || picker || !(e.dataTransfer.types.includes(treeMime) || e.dataTransfer.types.includes('Files'))) return;
              e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(treeMime) ? 'move' : 'copy'; setOver(row.path);
            }}
            onDragLeave={() => setOver(undefined)} onDrop={e => { if (row.folder) drop(e, row.path); }}
            onClick={() => { select(row.path); viewport.current?.focus({ preventScroll: true }); if (row.folder) toggle(row.path); }}
            onDoubleClick={() => { if (!row.folder && !picker) activateFile(row.path); }}>
            {row.folder ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="canvas-file-indent" />}
            <Icon size={15} aria-hidden /><span className="canvas-file-name">{name}</span>
            {!!linkCount && !picker && <span className="canvas-file-count text-meta" aria-label={fmt(t('canvasFiles.linkCount'), { n: linkCount })}><Link2 size={12} aria-hidden />{linkCount}</span>}
          </button>;
        })}
      </div>
      {snapshot && expanded.includes('') && !picker && rows.length === 1 && <p className="canvas-files-empty text-control">{t('canvasFiles.empty')}</p>}
    </div>
    {!!missing.length && !picker && <div className="canvas-files-missing"><p className="text-control">{t('canvasFiles.unlocated')}</p>
      {missing.map(b => <button key={JSON.stringify([b.nodeId, b.attachmentId])} type="button" data-tooltip={b.path}
        data-tooltip-overflow={b.path === leaf(b.path) || undefined}
        onClick={() => { setPicker({ repair: b, source: b.path }); select(''); setError(''); }}>
        {leaf(b.path)} · {t('canvasFiles.locate')}</button>)}</div>}
    {error && <p className="canvas-files-hint text-control text-danger" role="alert">{error}</p>}
    {picker ? <footer className="canvas-files-actions">
      <button type="button" onClick={cancelPicker}>{t('common.cancel')}</button>
      <button type="button" data-file-confirm disabled={busy || !current || (picker.repair ? current.folder : !current.folder || directory === parent(picker.source))}
        onClick={() => void run(async () => {
          if (picker.repair) {
            await canvasFiles(canvasId, { op: 'treeRelink', ...picker.repair, path: selected }); cancelPicker(); fileTreeChanged();
          } else await move(picker.source, directory);
        })}>{t(picker.repair ? 'canvasFiles.relink' : 'canvasFiles.moveHere')}</button>
    </footer> : !!current?.path && <footer className="canvas-files-selection">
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
        <button type="button" disabled={busy} onClick={() => { setPicker({ source: selected }); select(parent(selected)); }}>{t('canvasFiles.move')}</button>
        {!current.folder && /\.(?:thoughtdag|paradigm)\.json$/i.test(selected) && <button type="button" disabled={busy}
          onClick={() => void run(() => importCanvasWorkspaceCopy(canvasId, selected))}>{t('canvasFiles.importCopy')}</button>}
        {!current.folder && <button type="button" className="canvas-files-add" disabled={busy} onClick={() => addFileNode(selected)}>
          <Plus size={14} aria-hidden />{t('canvasFiles.addNode')}
        </button>}
      </div>
    </footer>}
  </div>;
}
