import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Copy, Frame, RefreshCw, Scan, Spline, Square, Trash2, Undo2, Upload, UploadCloud } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { placementIndex, type MagneticPlacement } from '../../lib/magnetic-sort/geometry';
import { useMagneticSort } from '../../lib/magnetic-sort/use-magnetic-sort';
import {
  appendOverviewCopies, loadOverviewItems, OverviewConflictError, OverviewSourceError,
  readOverviewFile, readOverviewProject, readOverviewScene, saveOverviewOrder,
  type OverviewItem, type OverviewSource,
} from '../../lib/overview-canvases';
import { confirmDeletion } from '../../lib/ui-store';
import { useLibraryPreview, useLibraryPreviewVisible } from '../../lib/use-library-preview';
import { orderLibraryProjects, refreshProjectIndex, useProjects, type ProjectMeta } from '../../store/projects';
import CanvasLibraryPreview from '../CanvasLibraryPreview';
import OverviewCanvasViewer from './OverviewCanvasViewer';
import '../CanvasLibrary.css';
import './OverviewCanvasSettings.css';

type Entry = { id: string; name: string } & (
  { project: ProjectMeta; item?: never } | { item: OverviewItem; project?: never }
);
type Sort = ReturnType<typeof useMagneticSort>;
type CardProps = {
  entry: Entry; sort: Sort; busy: boolean;
  open: (opener: HTMLElement) => void; action: () => void; move: (delta: number) => void;
};

function ProjectThumbnail(props: CardProps & { project: ProjectMeta }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useLibraryPreviewVisible(ref);
  const active = useProjects(state => state.activeId === props.project.id);
  const preview = useLibraryPreview(props.project, active, visible);
  return <div ref={ref} className="overview-thumbnail-host"><OverviewCard {...props} preview={preview} /></div>;
}

function OverviewCard({ entry, sort, busy, open, action, move, preview }: CardProps & {
  preview: ReturnType<typeof useLibraryPreview>;
}) {
  const t = useT();
  const info = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const { name, id, project } = entry;
  const dragging = sort.hiddenId === id;
  const facts = preview && [fmt(t('library.nodeCount'), { n: preview.count }), fmt(t('overview.edgeCount'), { n: preview.edgeCount }),
    ...(preview.frameCount ? [fmt(t('overview.frameCount'), { n: preview.frameCount })] : [])].join(' · ');
  const suffix = !project && name.match(/(?:（副本）| \(Copy\))(?: \(\d+\))?$/)?.[0];
  return <article ref={el => sort.registerCard(id, el)} className="overview-card" data-overview-card={id}
    {...sort.handleProps(id)} data-cursor={busy ? 'neutral' : dragging ? 'dragging' : 'draggable'} draggable={false} onClick={event => {
      if (!busy && !sort.active && !(event.target as Element).closest('button') && opener.current) open(opener.current);
    }}>
    <div className="overview-image">
      <button ref={opener} type="button" className="overview-open" disabled={busy}
        data-cursor={busy ? 'neutral' : dragging ? 'dragging' : 'draggable'} data-tooltip=""
        aria-label={fmt(t('overview.previewName'), { name })} aria-describedby={info} onClick={e => open(e.currentTarget)}
        onKeyDown={event => {
          if (project || !event.altKey || event.nativeEvent.isComposing || sort.active) return;
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          move(event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1);
        }}>
        <span aria-hidden="true"><CanvasLibraryPreview preview={preview} /></span>
      </button>
      <button type="button" className="overview-icon overview-scan" disabled={busy}
        aria-label={fmt(t('overview.inspectName'), { name })} data-tooltip={t('overview.inspect')} data-tooltip-icon-only
        onClick={e => open(e.currentTarget)}><Scan size={16} aria-hidden /></button>
    </div>
    <div className="overview-info" data-collection-part="item-copy">
      <div className="overview-name" data-collection-part="item-title">
        <span data-tooltip={name} data-tooltip-overflow>{suffix ? name.slice(0, -suffix.length) : name}</span>
        {suffix && <span>{suffix}</span>}
      </div>
      <div id={info} className="overview-facts" data-collection-part="metadata" data-tooltip={facts || undefined} data-tooltip-overflow>
        {preview && <>
          <span className="overview-numbers">{facts}</span>
          <span className="overview-symbols" aria-hidden="true">
            <span><Square size={12} />{preview.count}</span><span><Spline size={13} />{preview.edgeCount}</span>
            {!!preview.frameCount && <span><Frame size={12} />{preview.frameCount}</span>}
          </span>
        </>}
      </div>
      <button type="button" className={'overview-icon ' + (project ? 'overview-copy' : 'object-action-danger')}
        disabled={busy} data-overview-action={project ? 'copy' : 'remove'}
        aria-label={fmt(t(project ? 'overview.copyName' : 'overview.removeName'), { name })}
        data-tooltip={t(project ? 'overview.copyEnd' : 'overview.remove')} data-tooltip-icon-only onClick={action}>
        {project ? <Copy size={17} aria-hidden /> : <Trash2 size={16} aria-hidden />}
      </button>
    </div>
  </article>;
}

export default function OverviewCanvasSettings() {
  const t = useT();
  const projects = useProjects(state => state.projects);
  const order = useProjects(state => state.projectOrder);
  const library = useMemo(() => orderLibraryProjects(projects.filter(p => !p.archived), order), [projects, order]);
  const [items, setItems] = useState<OverviewItem[]>([]);
  const [undo, setUndo] = useState<OverviewItem[]>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [opened, setOpened] = useState<{ source: OverviewSource; fromLibrary: boolean }>();
  const [dropping, setDropping] = useState(false);
  const [columns, setColumns] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const landing = useRef<HTMLSpanElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const restore = useRef<HTMLElement | null>(null);
  const depth = useRef(0);
  const dragCount = useRef(0);
  const isCopy = useRef(false);
  const legacyName = t('overview.legacy');
  const loadError = t('overview.loadFailed');
  const entries = new Map<string, Entry>();
  for (const item of items) entries.set(item.id, { id: item.id, name: item.name, item });
  const projectIds = library.map(project => {
    const id = 'project:' + project.id;
    entries.set(id, { id, name: project.name, project });
    return id;
  });
  const groups = [{ id: 'overview', ids: items.map(item => item.id) }, { id: 'library', ids: projectIds }];

  useEffect(() => {
    let current = true;
    void loadOverviewItems(legacyName).then(next => {
      if (current) setItems(next);
    }, () => { if (current) setError(loadError); }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [legacyName, loadError]);
  useLayoutEffect(() => {
    const el = section.current;
    if (!el) return;
    const measure = () => setColumns(getComputedStyle(el).gridTemplateColumns.split(/\s+/).length);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (cause) {
      if (cause instanceof OverviewConflictError) {
        setUndo(undefined);
        try { setItems(await loadOverviewItems(legacyName)); setError(t('overview.conflict')); }
        catch { setError(t('overview.loadFailed')); }
      } else if (cause instanceof OverviewSourceError) setError(t(`overview.${cause.code}`));
      else setError(t('library.actionFailed'));
    } finally { setBusy(false); }
  }
  const refresh = () => run(async () => {
    const [next] = await Promise.all([loadOverviewItems(legacyName), refreshProjectIndex()]);
    setItems(next);
    setUndo(undefined);
  });
  async function append(sources: OverviewSource[]) {
    const next = await appendOverviewCopies(items, sources, t('overview.copyLabel'));
    setItems(next);
    setUndo(items);
    setNotice(sources.length === 1 ? fmt(t('overview.copied'), { name: next[next.length - 1].name })
      : fmt(t('overview.copiedMany'), { n: sources.length }));
    setOpened(undefined);
  }
  function upload(files: File[]) {
    if (!files.length) return;
    void run(async () => {
      const sources: OverviewSource[] = [], rejected: string[] = [];
      for (const file of files) {
        try { sources.push(await readOverviewFile(file)); }
        catch (e) {
          if (files.length === 1 && e instanceof OverviewSourceError) throw e;
          rejected.push(file.name);
        }
      }
      if (sources.length) await append(sources);
      if (rejected.length) setError(fmt(t('overview.skipped'), { names: rejected.join(', ') }));
    });
  }
  const copy = (project: ProjectMeta) => run(async () => append([{ name: project.name, scene: await readOverviewProject(project) }]));
  async function save(next: OverviewItem[], message: string, allowUndo = false) {
    await saveOverviewOrder(items, next);
    setItems(next);
    setUndo(allowUndo ? items : undefined);
    setNotice(message);
  }
  async function remove(item: OverviewItem) {
    if (!await confirmDeletion({ title: t('overview.remove'), message: fmt(t('overview.confirmRemove'), { name: item.name }),
      confirmLabel: t('overview.remove') })) return;
    await run(() => save(items.filter(it => it.id !== item.id), t('overview.removed')));
  }
  async function place(move: MagneticPlacement) {
    if (move.groupId !== 'overview') return;
    const entry = entries.get(move.itemId);
    if (!entry) return;
    if (entry.project) return copy(entry.project);
    const at = placementIndex(groups[0].ids, move);
    if (at < 0 || at === items.indexOf(entry.item)) return;
    const next = items.filter(it => it !== entry.item);
    next.splice(at, 0, entry.item);
    await run(() => save(next, t('overview.sorted'), true));
  }
  const sort = useMagneticSort({
    layout: 'grid', scopeKey: 'overview', groups, rootRef: root, disabled: busy || !!opened, onPlace: place,
    canStart: hit => !hit.closest('button,a') || !!hit.closest('.overview-open'),
    receiverAt: hit => {
      if (!hit.closest('[data-group="overview"]')) return { element: origin.current!, id: 'cancel' };
      return isCopy.current ? { element: landing.current!, id: 'overview' } : null;
    },
    preparePreview: (avatar, _clone, source) => {
      origin.current = source;
      isCopy.current = source.closest('[data-group]')?.getAttribute('data-group') === 'library';
      dragCount.current = items.length;
      avatar.classList.add('overview-drag');
      if (isCopy.current) avatar.dataset.copyLabel = t('overview.copy');
    },
  });
  const copying = !!sort.hiddenId && !!entries.get(sort.hiddenId)?.project;
  const receiving = dropping || (copying && sort.hoverGroupId === 'overview');
  // Library copies always land at the end. Only a reorder uses the sorter’s moving slots.
  const shown = copying ? groups : sort.previewGroups ?? groups;
  const count = copying ? dragCount.current : items.length;
  const column = columns ? count % columns + 1 : 1;
  const full = count > 0 && column === 1;
  const showUpload = !sort.hiddenId && !dropping && !!columns && !full;
  const isFile = (e: DragEvent) => e.dataTransfer.types.includes('Files');

  return <>
    <main data-page-profile="collection" className="settings-page overview-settings" data-demo-canvas-preferences
      inert={!!opened} aria-label={t('settings.demoCanvas')}
      onDragEnter={e => { if (isFile(e)) { depth.current++; setDropping(true); } }}
      onDragLeave={e => { if (isFile(e) && --depth.current <= 0) { depth.current = 0; setDropping(false); } }}
      onDragOver={e => { if (isFile(e)) { e.preventDefault(); e.dataTransfer.dropEffect = busy ? 'none' : 'copy'; } }}
      onDrop={e => { if (isFile(e)) { e.preventDefault(); e.stopPropagation(); depth.current = 0; setDropping(false); upload([...e.dataTransfer.files]); } }}>
      <div data-collection-part="groups" className="overview-groups">
        <header className="settings-page-heading overview-heading">
          <h1 data-collection-part="title">{t('settings.demoCanvas')}</h1>
          <button type="button" data-collection-part="primary-action" data-overview-upload disabled={busy}
            onClick={() => input.current?.click()}><Upload size={16} aria-hidden />{t('overview.upload')}</button>
          <input type="file" ref={input} hidden multiple accept=".json,application/json" onChange={e => {
            const files = Array.from(e.target.files ?? []); e.target.value = ''; upload(files);
          }} />
        </header>
        <div ref={root} className="settings-page-scroll overview-scroll" data-cursor={sort.active ? 'dragging' : 'neutral'} {...sort.pointerHandlers}>
          {shown.map((group, index) => {
            const sample = group.id === 'overview';
            return <section key={group.id} ref={sample ? section : undefined} className="overview-group"
              data-group={group.id} data-collection-part="section" data-receiving={sample && receiving && count === items.length || undefined}>
              <div className="overview-group-head">
                <h2 data-collection-part="section-title">{t(sample ? 'overview.list' : 'overview.library')}</h2>
                <span data-collection-part="metadata">{groups[index].ids.length}</span>
                <span data-collection-part="metadata" className="overview-help">
                  {sample ? t(receiving ? 'overview.release' : copying ? 'overview.drop' : 'overview.sort') : t('overview.dragHelp')}
                </span>
                {!sample && <button type="button" className="overview-icon" disabled={busy} aria-label={t('overview.refresh')}
                  data-tooltip={t('overview.refresh')} data-tooltip-icon-only onClick={refresh}><RefreshCw size={15} aria-hidden /></button>}
              </div>
              <div data-collection-part="items" data-grid="" className="overview-grid" ref={el => sort.registerList(group.id, el)}>
                {group.ids.map(id => {
                  const entry = entries.get(id)!;
                  const props: CardProps = {
                    entry, sort, busy,
                    open: opener => {
                      restore.current = opener;
                      void run(async () => {
                        const scene = entry.project ? await readOverviewProject(entry.project) : await readOverviewScene(entry.item);
                        setOpened({ source: { name: entry.name, scene }, fromLibrary: !!entry.project });
                      });
                    },
                    action: () => void (entry.project ? copy(entry.project) : remove(entry.item)),
                    move: delta => {
                      const target = group.ids[group.ids.indexOf(id) + delta];
                      if (target) void place({ itemId: id, groupId: group.id, targetId: target, placement: delta < 0 ? 'before' : 'after' });
                    },
                  };
                  return <div key={id} className="overview-slot" ref={el => sort.registerSlot(id, el)}
                    data-magnetic-placeholder={sample && sort.hiddenId === id || undefined}>
                    {entry.project ? <ProjectThumbnail {...props} project={entry.project} /> : <OverviewCard {...props} preview={entry.item.preview} />}
                  </div>;
                })}
                {!sample && !group.ids.length && <span data-collection-part="metadata">{t('overview.noProjects')}</span>}
              </div>
              {sample && <div className="overview-landing" aria-hidden="true" data-wrap={full && count === items.length}
                style={{ gridColumnStart: column }}><span ref={landing} /></div>}
              {sample && showUpload && <button type="button" className="overview-upload" style={{ gridColumnStart: column }}
                disabled={busy} onClick={() => input.current?.click()}>
                <UploadCloud size={24} strokeWidth={1.6} aria-hidden />
                <span className="text-control">{t('overview.uploadHint')}</span><span className="text-meta">.thoughtdag.json</span>
              </button>}
            </section>;
          })}
        </div>
        <footer className="overview-status text-control" aria-live="polite">
          <span className={error ? 'text-danger' : notice ? 'text-accent' : undefined}>
            {sort.active ? t(copying ? 'overview.copying' : 'overview.sorting')
              : [notice, error].filter(Boolean).join(' ') || t(busy ? 'overview.loading' : 'overview.hint')}
          </span>
          {undo && <button type="button" data-button="quiet" disabled={busy} data-overview-undo
            onClick={() => void run(() => save(undo, t('overview.undone')))}><Undo2 size={15} aria-hidden />{t('canvas.undo')}</button>}
        </footer>
      </div>
    </main>
    {opened && <OverviewCanvasViewer {...opened} restore={restore} onClose={() => setOpened(undefined)}
      onCopy={async () => run(() => append([opened.source]))} busy={busy} error={error} />}
  </>;
}
