import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, FileText, Plus, Sparkles, X } from 'lucide-react';
import type { Attachment } from '../types';
import { generateId } from '../utils';
import { toast, type StructureTarget } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useT } from '../i18n';
import { useStructure, type StructureSession } from '../lib/structure/use-structure';
import { chapterTree, cutParents, makeCut, ownerAt, suggestedParent, type ChapterCut } from '../lib/structure/allocation';
import { structureProblem, type Passage, type Structure } from '../lib/structure/model';
import { boundary, clamp, lineNear, searchStructure } from '../lib/structure/surface';
import { railWidth, visibleOwner } from '../lib/structure/tree-layout';
import ChapterHeader, { type Frame } from './structure/ChapterHeader';
import ChapterChat from './structure/ChapterChat';
import ChapterTree from './structure/ChapterTree';
import ChapterFooter from './structure/ChapterFooter';
import ReadingPane from './structure/ReadingPane';
import { useReading, type Reading } from './structure/use-reading';
import { previewCut } from '../lib/structure/preview';
import { expandPath, initialBranches, sceneFor } from './structure/scene';
import { ChapterEditor, GapEditor, RecognitionPanel, ProposalPanel } from './StructurePanels';
import './StructureManager.css';

interface ManagerProps { target: StructureTarget; file: Attachment }
interface SurfaceProps extends ManagerProps { session: StructureSession; frame: Frame }
type Panel = { kind: 'ai'; preset?: { instructions: string; chapter: boolean } } | { kind: 'edit'; id: string } | { kind: 'gap'; range: Passage };

function Status({ session: s, file, preview }: Pick<SurfaceProps, 'session' | 'file'> & { preview?: Reading['preview'] }) {
  const t = useT(), { message, pending } = s;
  const [dismissed, dismiss] = useState(false);
  if (!message && !pending && s.index) {
    if (!preview?.status || dismissed) return null;
    return <div className="st-status" role="status" data-structure-preview={preview.status}>
      {preview.status === 'loading' ? t('officeDocument.previewLoading') :
        preview.status === 'mapping' ? t('structure.locating') : <>
        <span>{t(preview.status === 'unmapped' ? 'structure.locationFailed' : 'officeDocument.previewText')}</span>
        <button type="button" className="st-btn" data-structure-retry-preview onClick={preview.retry}>{t('common.retry')}</button>
        <button type="button" className="st-icon" aria-label={t('common.close')} onClick={() => dismiss(true)}><X size={16} /></button>
      </>}
    </div>;
  }
  const text = pending ? t(pending.job === 'ai' ? 'structure.recognizing' : 'structure.reading')
    : message ? t(message) : t('structure.reading');
  return <div className="st-status" role="status">
    <span>{text}</span>
    {pending ? <>
      {!!pending.total && <><progress max={pending.total} value={pending.done} /><output>{pending.done} / {pending.total}</output></>}
      <button type="button" className="st-btn" data-structure-stop onClick={s.stop}>{t('structure.stop')}</button>
    </> : s.conflict ? <button type="button" className="st-btn" onClick={s.discard}>{t('structure.discard')}</button>
      : message === 'structure.unresolved' ? <button type="button" className="st-btn" data-structure-refresh
        onClick={() => void s.load('read', true)}>{t('structure.refresh')}</button> :
        !s.index && !file.isExtracting ? <button type="button" className="st-btn" data-structure-read
          onClick={() => void s.load('read')}>{t('structure.retry')}</button> :
          !s.stale && !file.isExtracting && message !== 'structure.streaming' &&
            <button type="button" className="st-icon" aria-label={t('common.close')} onClick={() => s.update({})}><X size={16} /></button>}
  </div>;
}

function Divider({ width, at, set }: { width: number; at: number; set: (n: number) => void }) {
  const t = useT(), el = useRef<HTMLDivElement>(null);
  const [drag, resize] = useState<{ at: number; start: number; pixels: number }>();
  const low = Math.min(.44, Math.max(.25, 278 / width)), high = Math.max(.52, Math.min(.74, 1 - 335 / width));
  const move = (n: number) => set(clamp(n, low, high));
  useDismissableLayer({ open: !!drag, refs: [el], restoreFocus: false, priority: 6, dismissOnOutside: false,
    onDismiss: () => { if (drag) set(drag.at); resize(undefined); } });
  return <div className="st-divider-hit" role="separator" ref={el} data-cursor="resize-column" tabIndex={0}
    aria-orientation="vertical" aria-label={t('structure.resize')} aria-valuenow={Math.round(at * 100)}
    aria-valuemin={Math.round(low * 100)} aria-valuemax={Math.round(high * 100)}
    onDoubleClick={() => set(.515)} onPointerDown={e => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      resize({ start: e.clientX, at, pixels: e.currentTarget.parentElement!.getBoundingClientRect().width });
    }} onPointerMove={e => { if (drag) move(drag.at + (e.clientX - drag.start) / drag.pixels); }}
    onLostPointerCapture={() => resize(undefined)}
    onKeyDown={e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); move(at + (e.key === 'ArrowLeft' ? -.025 : .025)); }
      if (e.key === 'Home') move(low);
      if (e.key === 'End') move(high);
    }} />;
}

function Workspace({ file, target, session: s, frame, index, chat, openChat }: SurfaceProps & {
  index: Structure; chat: boolean; openChat: (open: boolean) => void;
}) {
  const t = useT(), area = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ width: 1100, height: 650 }), [split, resize] = useState(.515);
  const [showPaper, show] = useState(!!s.draft.cut);
  const [panel, display] = useState<Panel>();
  const [picking, arm] = useState(false);
  const [search, find] = useState({ query: '', slot: 0 });
  const [hot, highlight] = useState<string>();
  const [reveal, focus] = useState<{ id: string; follow?: boolean }>();
  const lastReadingOwner = useRef<string>('');
  const { width, height } = size;
  const small = width < 710;
  const left = small ? width : Math.round(width * clamp(split, Math.min(.44, 276 / width), Math.max(.52, 1 - 335 / width)));
  const right = small ? width : width - left - railWidth;
  const mapWidth = Math.round(clamp(right * .107, Math.min(right * .14, 48), 86));
  const tree = useMemo(() => chapterTree(index), [index]);
  const { cut, selection } = s.draft;
  const [open, expand] = useState(() => initialBranches(tree, selection));
  const armed = picking || !!cut;
  const selected = selection ? tree.nodes.get(selection) : undefined;
  const busy = !!s.pending || s.conflict || !!file.isExtracting;
  const preview = useMemo(() => previewCut(tree, cut), [tree, cut]);
  const scene = useMemo(() => sceneFor(preview, open, cut), [preview, open, cut]);
  const reading = useReading(target, file, index, Math.max(1, right - mapWidth), height, cut?.start ?? selected?.start);
  const { view, seek, seekText, scroll } = reading;
  const dockZoom = width >= 920 && !armed && !chat && !reading.paper;
  const locked = busy || s.stale || !view.lines.length;
  const results = useMemo(() => searchStructure(index, search.query), [index, search.query]);
  const editor = panel?.kind === 'edit' && tree.nodes.get(panel.id);

  useLayoutEffect(() => {
    const deck = area.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) measure({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(deck);
    return () => observer.disconnect();
  }, []);

  function cancel() { arm(false); show(false); s.update({ cut: undefined }); }
  function clear() { if (!armed && selection) s.update({ selection: undefined }); }
  useDismissableLayer({ open: armed || !!selected, refs: [area], priority: 1,
    restoreFocus: false, onDismiss: reason => { if (reason === 'escape') { if (armed) cancel(); else clear(); } } });

  function select(id: string, scrollTo = true) {
    const row = tree.nodes.get(id);
    if (!row) { clear(); if (scrollTo) seek(0); return; }
    if (scrollTo) {
      const nearest = row.ranges.find(part => boundary(view, part.end).y > scroll && boundary(view, part.start).y < scroll + height);
      seekText(nearest?.start ?? row.start, Math.min(height * .24, 140));
    }
    if (!armed) s.update({ selection: id });
    expand(current => expandPath(tree, current, id));
    focus({ id });
    if (small && scrollTo) show(true);
  }
  function toggle(id: string) {
    expand(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function locate(needle: string, n: number) {
    const list = needle === search.query ? results : searchStructure(index, needle);
    const slot = list.length ? (n + list.length) % list.length : 0;
    find({ query: needle, slot });
    const hit = list[slot];
    if (!hit) return;
    const id = ownerAt(tree, hit.start);
    if (id) select(id, false);
    seekText(hit.start, height * .36);
    show(true);
  }
  function setCut(id: string, range: Passage) {
    if (locked || !index.body.slice(range.start, range.end).trim()) return;
    if (cut?.inside) range = { start: Math.min(range.start, cut.inside.start), end: Math.max(range.end, cut.inside.end) };
    const options = cutParents(tree, range, id);
    const keep = cut?.chosenParent && (!cut.parentId || options.includes(cut.parentId));
    const source = tree.nodes.get(options[0]);
    const sibling = source?.parentId && !source.children.length;
    const parentId = cut && (keep || cut.replace) ? cut.parentId : sibling ? source.parentId : suggestedParent(tree, range);
    const sample = index.body.slice(range.start, Math.min(range.end, range.start + 120)).trim().split(/[\r\n。！？]/u)[0]
      .replace(/^#{1,6}\s*/, '').trim();
    const title = cut?.typed || cut?.replace ? cut.title : [...sample].slice(0, 24).join('');
    const next: ChapterCut = { ...cut, ...range, id, parentId, title, chosenParent: !!keep };
    if (parentId) expand(current => expandPath(tree, current, parentId, true));
    s.update({ cut: next });
    show(true);
  }
  function adjust(id: string) {
    const row = tree.nodes.get(id)!;
    const range = row.ranges.find(r => boundary(view, r.end).y > scroll && boundary(view, r.start).y < scroll + height) ?? row.ranges[0];
    const children = row.children.flatMap(child => tree.nodes.get(child)!.ranges)
      .filter(part => part.start >= range.start && part.end <= range.end);
    const inside = children.length ? { start: Math.min(...children.map(p => p.start)), end: Math.max(...children.map(p => p.end)) } : undefined;
    s.update({ cut: { id, title: row.title, parentId: row.parentId, ...range, replace: range, inside } });
    if (boundary(view, range.start).y < scroll || boundary(view, range.start).y > scroll + height) {
      seekText(range.start, height * .22);
    }
    show(true);
  }
  function accept(next: Structure, id: string) {
    const issue = structureProblem(next);
    if (issue) { toast('error', t(issue)); return; }
    const updated = chapterTree(next);
    if (!updated.nodes.has(id)) { toast('error', t('structure.invalidRange')); return; }
    expand(current => expandPath(updated, current, id));
    s.commit(next, id);
    arm(false);
    focus({ id });
    show(false);
  }
  function review(id: string) {
    const row = tree.nodes.get(id)!;
    const title = s.draft.editing?.id === id ? s.draft.editing.title.trim() : row.title;
    accept(makeCut(tree, { id, title, start: row.start, end: row.end, parentId: row.parentId }), id);
  }
  function openGap(range: Passage) {
    seekText(range.start, height * .2);
    show(true);
    display({ kind: 'gap', range });
  }
  function pick(at: number) {
    const id = ownerAt(tree, at);
    // A collapsed branch paints its own color over all its descendants.
    if (id) { select(visibleOwner(tree, open, id), false); return; }
    const gap = tree.gaps.find(r => r.start <= at && r.end > at);
    if (gap && !locked) openGap(gap);
  }

  // Follow the reading position when a new chapter comes into view. Never collapse prior branches.
  const activeLine = lineNear(view, scroll + height * .46);
  const owner = activeLine && ownerAt(tree, activeLine.start);
  useEffect(() => {
    if (!owner || armed || owner === lastReadingOwner.current || (scroll < 1 && !lastReadingOwner.current)) return;
    const timer = setTimeout(() => {
      lastReadingOwner.current = owner;
      expand(current => expandPath(tree, current, owner));
      focus({ id: owner, follow: true });
    }, 105);
    return () => clearTimeout(timer);
  }, [tree, owner, armed, scroll]);

  return <>
    {chat && <ChapterChat {...{ target, tree, selected }} session={s} disabled={locked || armed} close={() => openChat(false)}
      recognize={(instructions, scope) => {
        if (scope) select(scope.id, false);
        display({ kind: 'ai', preset: { instructions, chapter: !!scope } });
      }} />}
    <section className={chat ? 'st-chapter-card card-sheet' : 'st-chapter-card'} aria-labelledby={target.id + '-title'}>
      <ChapterHeader {...{ target, file, session: s, frame, showPaper }} switchView={small ? () => show(!showPaper) : undefined}
        chat={{ open: chat, toggle: () => openChat(!chat) }}
        search={{ ...search, count: results.length, onQuery: term => locate(term, 0), step: n => locate(search.query, search.slot + n) }} />
      <div className="st-deck" ref={area} data-display={small ? showPaper ? 'source' : 'tree' : 'both'}>
        <ChapterTree tree={tree} scene={scene} view={view} width={left} height={height} scroll={scroll}
          name={file.id ? file.name.replace(/\.[^.]+$/, '') : file.name}
          hot={hot ? visibleOwner(tree, open, hot) : undefined} selected={selected?.id} active={!armed} busy={locked} reveal={reveal}
          onSelect={select} onToggle={toggle} onHighlight={highlight} onRange={adjust} onAccept={review}
          onClear={clear} onEdit={id => display({ kind: 'edit', id })} />
        {!small && <Divider width={width} at={split} set={resize} />}
        <ReadingPane {...{ reading, mapWidth, scene, hot, armed, dockZoom }} match={results[search.slot]} busy={locked} onPick={pick}
          onRange={setCut} onRestore={prev => s.update({ cut: prev })} onHighlight={highlight} />
        <div className="st-main-tools" data-armed={armed}>
          <button type="button" data-structure-add className="st-tool st-add" aria-pressed={armed}
            aria-label={t('structure.add')} data-tooltip={t('structure.add')} disabled={locked}
            onClick={() => { if (armed) cancel(); else { arm(true); show(true); } }}><Plus size={20} /></button>
          {armed ? <div className="st-tool st-hint">{t(cut ? 'structure.instructionsAdjust' : 'structure.instructionsSelect')}<ArrowRight size={15} /></div> : <>
            <button type="button" className="st-tool" data-structure-read disabled={busy} data-tooltip={t('structure.readHint')}
              onClick={() => void s.load('read')}><FileText size={16} />{t('structure.read')}</button>
            <button type="button" className="st-tool st-ai" data-structure-ai disabled={locked}
              onClick={() => display({ kind: 'ai' })}><Sparkles size={16} />{t('structure.ai')}</button>
          </>}
        </div>
        <Status file={file} session={s} preview={reading.preview} />
      </div>
      <ChapterFooter {...{ tree, session: s, reading, armed, preview, cancel, dockZoom }} busy={locked}
        onReview={() => { const row = index.sections.find(n => n.disabled); if (row) select(row.id); }}
        onGap={() => openGap(tree.gaps[0])} accept={() => { if (cut && preview !== tree) accept(preview.index, cut.id); }}
        apply={() => { if (s.apply()) { toast('success', t('structure.applied')); s.close(); } }} />
    </section>
    {panel?.kind === 'ai' && <RecognitionPanel session={s} scope={selected} preset={panel.preset} close={() => display(undefined)} />}
    {s.offer && <ProposalPanel session={s} view={view} accept={() => {
      const initial = s.offer!.changes[0];
      expand(current => expandPath(chapterTree(s.offer!.source), current, initial.id, true));
      focus({ id: initial.id });
      seekText(initial.start, height * .25);
      s.settle(true);
    }} />}
    {editor && <ChapterEditor view={view} tree={tree} row={editor} session={s} accept={review} close={() => display(undefined)} />}
    {panel?.kind === 'gap' && <GapEditor tree={tree} gap={panel.range} session={s} close={() => display(undefined)}
      create={() => setCut(generateId(), panel.range)} />}
  </>;
}

export default function StructureManager({ target, file }: ManagerProps) {
  const session = useStructure(target, file);
  const dialog = useRef<HTMLDivElement>(null);
  const [full, enlarge] = useState(false), [position, setPosition] = useState({ x: 0, y: 0 });
  const [chat, setChat] = useState(false);
  const studio = !!session.index && chat;
  function openChat(open: boolean) {
    setPosition({ x: 0, y: 0 });
    setChat(open);
  }
  useDismissableLayer({ open: true, modal: true, refs: [dialog], restoreFocusRef: target.trigger, onDismiss: session.close });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      setPosition(pos => pos.x || pos.y ? { x: 0, y: 0 } : pos);
    });
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, []);
  const frame: Frame = { ...position, full, toggle: () => enlarge(!full), move: (x, y) => {
    const element = dialog.current!, screen = element.parentElement!;
    const dx = (screen.clientWidth - element.offsetWidth) / 2, dy = (screen.clientHeight - element.offsetHeight) / 2;
    setPosition({ x: clamp(x, -dx, dx), y: clamp(y, -dy, dy) });
  } };
  function keys(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing || e.keyCode === 229 || !session.index) return;
    const el = e.target as HTMLElement;
    if (el.closest('.st-shield,.st-quote')) return;
    const key = e.key.toLowerCase();
    if (key === 'f') {
      e.preventDefault();
      const field = dialog.current?.querySelector<HTMLInputElement>('.st-finder input');
      if (field) { field.focus(); field.select(); }
      else dialog.current?.querySelector<HTMLButtonElement>('[data-structure-search]')?.click();
    }
    if (!el.closest('input,textarea,select') && (key === 'z' || key === 'y')) {
      e.preventDefault();
      session.travel(key === 'z' && !e.shiftKey);
    }
  }
  return createPortal(<div data-scrim="viewport" data-scrim-light="muted" className={studio ? 'st-layer card-layer' : 'st-layer'}
    data-structure-manager data-type-surface="portal" data-full={full}>
    <div role="dialog" className={'st-dialog text-control text-ink' + (studio ? ' card-studio' : '')} id={target.id} ref={dialog}
      aria-modal="true" aria-labelledby={target.id + '-title'} tabIndex={-1} onKeyDown={keys}
      style={{ transform: full ? undefined : 'translate(' + position.x + 'px,' + position.y + 'px)' }}>
      {session.index ? <Workspace {...{ file, target, session, frame, index: session.index, chat, openChat }} /> : <>
        <ChapterHeader {...{ file, target, frame, session }} />
        <div className="st-loading"><Status session={session} file={file} /></div>
      </>}
    </div>
  </div>, document.body);
}
