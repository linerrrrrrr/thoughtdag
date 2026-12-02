import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, File, Folder, FolderOpen, FolderPlus, FolderTree, Upload, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { useStore } from '../store';
import { isImeComposing } from '../utils';
import { encodeBytes } from '../lib/attachment-vault';
import { copyText } from '../lib/export';
import { closeFilePanel, fileTreeChanged, placeTreeFile, readTreeDrag, treeMime, useFilePanel, type FileTarget } from '../lib/canvas-files';
import { canvasFiles, type CanvasFileSnapshot } from '../lib/managed-document-file';
import { openNodeFile } from '../lib/node-files';
import { toast } from '../lib/ui-store';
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

export default function CanvasFilesPanel({ canvasId, canvasPosition }: { canvasId: string; canvasPosition: () => { x: number; y: number } }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement>(null);
  const upload = useRef<HTMLInputElement>(null), viewport = useRef<HTMLDivElement>(null);
  const position = useCanvasPanelPosition(true, 'left');
  const target = useFilePanel(s => s.target);
  const [expanded, setExpanded] = useState<string[]>(['']);
  const [snapshot, setSnapshot] = useState<CanvasFileSnapshot>();
  const [epoch, setEpoch] = useState(0);
  const [selected, select] = useState('');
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
  const missing = useMemo(() => snapshot?.bindings.filter(b => b.missing && nodes.some(n => n.id === b.nodeId &&
    n.data.attachments?.some(a => a.id === b.attachmentId))) ?? [], [snapshot, nodes]);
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
  const current = rows.find(row => row.path === selected);
  const directory = current?.folder ? selected : current ? parent(selected) : '';
  async function openCanvasFolder() {
    setFolderLaunch('opening');
    try {
      await canvasFiles(canvasId, { op: 'treeOpenRoot' });
      setFolderLaunch('idle');
    } catch { setFolderLaunch('failed'); }
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(describe(e)); }
    finally { setBusy(false); refresh(); }
  }
  async function move(source: string, destination: string) {
    if (parent(source) === destination) return;
    const result = await canvasFiles(canvasId, { op: 'treeMove', source, destination });
    cancelPicker(); reveal(destination); select(result.path); fileTreeChanged();
    toast('success', fmt(t('canvasFiles.moved'), { name: leaf(result.path), folder: destination || t('canvasFiles.root') }), 8000, {
      label: t('richDocument.undo'), run: () => {
        void canvasFiles(canvasId, { op: 'treeMove', source: result.path, destination: parent(source), expectedIdentity: result.identity })
          .then(() => { setExpanded(expanded); select(source); fileTreeChanged(); }).catch(e => toast('error', describe(e)));
      },
    });
  }
  async function importFiles(files: globalThis.File[], dir: string) {
    for (const file of files) {
      await canvasFiles(canvasId, { op: 'treeUpload', path: join(dir, file.name), base64: encodeBytes(new Uint8Array(await file.arrayBuffer())) });
      fileTreeChanged();
    }
    reveal(dir);
  }
  function drop(event: DragEvent, dir: string) {
    event.preventDefault(); event.stopPropagation(); setOver(undefined);
    if (busy || picker) return;
    const item = readTreeDrag(event.dataTransfer, canvasId);
    if (item) void run(() => move(item.path, dir));
    else if (event.dataTransfer.files.length) { const files = Array.from(event.dataTransfer.files); void run(() => importFiles(files, dir)); }
  }
  function openFile(path: string) { void run(() => placeTreeFile(canvasId, path, canvasPosition())); }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event)) return;
    const i = rows.findIndex(row => row.path === selected), row = rows[i];
    if (!row) return;
    let next = i;
    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, i + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, i - 1);
    else if (event.key === 'ArrowLeft') {
      if (row.folder && expanded.includes(selected)) toggle(selected);
      else next = rows.findIndex(r => r.path === parent(selected));
    } else if (event.key === 'ArrowRight' && row.folder) {
      if (!expanded.includes(selected)) toggle(selected);
      else if (rows[i + 1] && parent(rows[i + 1].path) === selected) next++;
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (row.folder) toggle(selected); else if (!picker) openFile(selected);
    } else return;
    event.preventDefault(); event.stopPropagation();
    if (next !== i && next >= 0) {
      select(rows[next].path);
      const el = viewport.current!;
      if (next * rowHeight < el.scrollTop) el.scrollTop = next * rowHeight;
      else if ((next + 1) * rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = (next + 1) * rowHeight - el.clientHeight;
    }
  }
  const first = Math.max(0, Math.min(rows.length - 1, Math.floor(scroll / rowHeight) - 4));
  return <div ref={panel} id="canvas-files-panel" style={position} className="canvas-tool-panel canvas-files-panel nodrag nopan nowheel"
    role="region" aria-labelledby="canvas-files-title" data-canvas-files-panel>
    <header className="canvas-files-heading">
      <FolderTree size={16} /><h2 id="canvas-files-title" className="text-title">{t('canvasFiles.title')}</h2>
      <button type="button" disabled={folderLaunch === 'opening'} aria-busy={folderLaunch === 'opening'} data-tooltip={t('canvasFiles.showRoot')}
        aria-label={t('canvasFiles.showRoot')} onClick={() => void openCanvasFolder()}><FolderOpen size={15} /></button>
      <button type="button" onClick={closeFilePanel} aria-label={t('common.close')} data-tooltip={t('common.close')}><X size={16} /></button>
    </header>
    {folderLaunch === 'failed' && <div role="alert">
      <div className="canvas-files-actions">
        <span className="text-control">{t('canvasFiles.openFailed')}</span>
        {snapshot && <button type="button" onClick={() => void copyText(snapshot.root).catch(() => toast('error', t('local.copyFailed')))}>
          {t('canvasFiles.copyRoot')}
        </button>}
      </div>
      {snapshot && <p className="canvas-files-hint text-control select-text">{snapshot.root}</p>}
    </div>}
    <div className="canvas-files-actions">
      <button type="button" disabled={busy} onClick={() => setNewFolder('')}><FolderPlus size={14} />{t('canvasFiles.newFolder')}</button>
      {!picker && <button type="button" disabled={busy} onClick={() => upload.current?.click()}><Upload size={14} />{t('canvasFiles.import')}</button>}
      <input ref={upload} hidden type="file" multiple onChange={e => {
        const files = Array.from(e.target.files ?? []); e.target.value = ''; void run(() => importFiles(files, directory));
      }} />
    </div>
    {newFolder !== undefined && <form ref={form} className="canvas-files-actions" onSubmit={e => {
      e.preventDefault(); if (!newFolder.trim()) return;
      void run(async () => {
        const { path } = await canvasFiles(canvasId, { op: 'treeMkdir', parent: directory, name: newFolder.trim() });
        setNewFolder(undefined); reveal(directory); select(path); fileTreeChanged();
      });
    }}>
      <input autoFocus aria-label={t('canvasFiles.folderName')} placeholder={t('canvasFiles.folderName')} value={newFolder}
        onKeyDown={e => { if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault(); }}
        onChange={e => setNewFolder(e.target.value)} maxLength={255} />
      <button type="submit" disabled={busy || !newFolder.trim()}>{t('canvasFiles.create')}</button>
    </form>}
    {picker && <p className="canvas-files-hint text-control">{fmt(t(picker.repair ? 'canvasFiles.chooseFile' : 'canvasFiles.chooseFolder'), { name: leaf(picker.source) })}</p>}
    <div ref={viewport} className="canvas-files-tree" role="tree" data-cursor="neutral" tabIndex={0} aria-label={t('canvasFiles.title')}
      aria-activedescendant={'canvas-file-row-' + rows.findIndex(r => r.path === selected)}
      onScroll={e => setScroll(e.currentTarget.scrollTop)} onKeyDown={keyboard}>
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(first, first + Math.ceil(height / rowHeight) + 9).map((row, offset) => {
          const i = first + offset, open = expanded.includes(row.path);
          const depth = row.path ? row.path.split('/').length : 0;
          return <button type="button" tabIndex={-1} role="treeitem" key={row.path} id={'canvas-file-row-' + i}
            data-tree-path={row.path} data-over={over === row.path || undefined} data-tooltip={row.path || snapshot?.root}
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
            onDoubleClick={() => { if (!row.folder && !picker) openFile(row.path); }}>
            {row.folder ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="canvas-file-indent" />}
            {row.folder ? <Folder size={15} /> : <File size={15} />}<span>{row.path ? leaf(row.path) : t('canvasFiles.root')}</span>
          </button>;
        })}
      </div>
    </div>
    {!!missing.length && !picker && <div className="canvas-files-missing"><p className="text-control">{t('canvasFiles.unlocated')}</p>
      {missing.map(b => <button key={JSON.stringify([b.nodeId, b.attachmentId])} type="button" data-tooltip={b.path}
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
    </footer> : !!current?.path && <footer className="canvas-files-actions">
      <button type="button" disabled={busy} onClick={() => { setPicker({ source: selected }); select(parent(selected)); }}>{t('canvasFiles.move')}</button>
      {!current.folder && <button type="button" disabled={busy} onClick={() => openFile(selected)}>{t('canvasFiles.onCanvas')}</button>}
    </footer>}
  </div>;
}
