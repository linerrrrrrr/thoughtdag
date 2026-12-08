import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Eye, EyeOff, FileText, ListTree, LoaderCircle, Plus, Search, Settings2, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { Attachment } from '../types';
import { fmt, useT, type MessageKey } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useUiStore } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { documentChapterAnchorKey, documentChapterRanges, documentOutlineSourceKey, reconcileDocumentChapters, validateDocumentChapters,
  type DocumentChapter, type DocumentOutline, type DocumentOutlineBlock } from '../lib/document-outline';
import { extractDocumentOutline } from '../lib/document-outline-source';
import { recognizeDocumentChapters } from '../lib/document-outline-ai';
import { documentOutlineBoundaries } from '../lib/document-outline-boundaries';
import { documentStructurePreview } from '../lib/document-structure-preview';
import { overviewChapterLevelFilter, overviewRulerMarks } from '../lib/overview-ruler';
import CanvasSettingSwitch from './CanvasSettingSwitch';
import './DocumentChapterManager.css';

interface ChapterDraft { outline: DocumentOutline | null; instructions: string; baseline: string | null }
type Progress = { stage: 'read' | 'ai'; done: number; total: number };
type WorkView = 'list' | 'preview' | 'properties';
type Layout = 'wide' | 'medium' | 'narrow';
const needsReview = (chapter: DocumentChapter) => chapter.confidence !== undefined && chapter.confidence < .8;

function managedSignature(outline?: DocumentOutline): string | null {
  return outline?.managed ? JSON.stringify([outline.sourceKey, outline.updatedAt, outline.chapters]) : null;
}

function initialDraft(key: string, attachment: Attachment): ChapterDraft {
  const saved = useUiStore.getState().drafts[key];
  if (saved !== undefined) {
    try {
      const value = JSON.parse(saved) as ChapterDraft;
      if (typeof value.instructions === 'string' && (value.outline === null
        || (value.outline?.version === 1 && Array.isArray(value.outline.blocks) && Array.isArray(value.outline.chapters)))) {
        return { ...value, baseline: value.baseline === undefined ? managedSignature(attachment.documentOutline) : value.baseline };
      }
    } catch { /* An old session draft can be replaced from the saved document. */ }
  }
  return { outline: attachment.documentOutline ?? null, instructions: '', baseline: managedSignature(attachment.documentOutline) };
}

function chapterError(error: unknown): MessageKey {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'empty-document') return 'documentChapters.noText';
  if (code === 'document-too-large' || code === 'block-too-large') return 'documentChapters.tooLarge';
  if (code === 'invalid-response') return 'documentChapters.invalidResponse';
  if (code === 'invalid-outline') return 'documentChapters.invalidRange';
  return 'documentChapters.failed';
}

function boundaryContext(text: string, offset: number, length: number) {
  // Keep each option bounded even for a very long single-paragraph source.
  const before = Array.from(text.slice(Math.max(0, offset - length * 2), offset)).slice(-length).join('');
  const after = Array.from(text.slice(offset, offset + length * 2)).slice(0, length).join('');
  return { before: `${offset > before.length ? '…' : ''}${before}`,
    after: `${after}${offset + after.length < text.length ? '…' : ''}` };
}

export function DocumentBlockPicker({ label, blocks, value, onChange, offset = 0, onOffsetChange, automatic, disabled }: {
  label: string; blocks: DocumentOutlineBlock[]; value: string;
  onChange: (value: string) => void; offset?: number; onOffsetChange: (offset: number) => void;
  automatic?: boolean; disabled: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [positionQuery, setPositionQuery] = useState('');
  const id = useId();
  const selected = blocks.find(block => block.id === value);
  const positions = useMemo(() => {
    if (!selected) return [];
    const offsets = new Set(documentOutlineBoundaries([selected]).map(boundary => boundary.offset));
    offsets.add(0);
    // Saved positions remain editable even when they are not a suggested sentence boundary.
    if (Number.isInteger(offset) && offset >= 0 && offset <= selected.text.length) offsets.add(offset);
    if (automatic) offsets.add(selected.text.length);
    return [...offsets].filter(position => automatic || position < selected.text.length).sort((a, b) => a - b);
  }, [selected, offset, automatic]);
  const context = selected && boundaryContext(selected.text, offset, 40);
  const positionOptions = useMemo(() => {
    const needle = positionQuery.trim().toLocaleLowerCase();
    const matching = selected && needle ? positions.filter(position => {
      const snippet = boundaryContext(selected.text, position, 80);
      return `${snippet.before}${snippet.after}`.toLocaleLowerCase().includes(needle);
    }) : positions;
    const items = matching.slice(0, 100);
    if (!items.includes(offset) && positions.includes(offset)) items.unshift(offset);
    return { items, remaining: matching.length > 100 };
  }, [selected, positions, positionQuery, offset]);
  const candidates = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matching = blocks.flatMap((block, index) => !needle || String(index + 1) === needle
      || block.text.toLocaleLowerCase().includes(needle) ? [{ block, index }] : []);
    const first = matching.slice(0, 100);
    const selectedIndex = blocks.findIndex(block => block.id === value);
    if (selectedIndex >= 0 && !first.some(item => item.block.id === value)) first.unshift({ block: blocks[selectedIndex], index: selectedIndex });
    return { items: first, remaining: matching.length > 100 };
  }, [blocks, query, value]);
  return <div className="document-chapter-field">
    <label htmlFor={id} className="text-control font-medium">{label}</label>
    <input type="search" value={query} onChange={event => setQuery(event.target.value)} disabled={disabled}
      aria-label={fmt(t('documentChapters.filterBlocks'), { field: label })}
      placeholder={t('documentChapters.filterPlaceholder')} className="document-chapter-input text-control" />
    <select id={id} value={value} onChange={event => { setPositionQuery(''); onChange(event.target.value); }} disabled={disabled}
      aria-describedby={selected ? `${id}-preview` : undefined} className="document-chapter-input text-control">
      {automatic && <option value="">{t('documentChapters.automaticEnd')}</option>}
      {!automatic && !selected && <option value="">{t('documentChapters.chooseBlock')}</option>}
      {candidates.items.map(({ block, index }) => <option key={block.id} value={block.id}>
        {index + 1}{block.page ? ` · ${fmt(t('documentChapters.page'), { page: block.page })}` : ''} · {block.text.replace(/\s+/g, ' ').slice(0, 100)}
      </option>)}
    </select>
    {candidates.remaining && <span className="text-meta text-ink-faint">{t('documentChapters.filterMore')}</span>}
    {selected && <>
      <label htmlFor={`${id}-offset`} className="text-control">{t('documentChapters.withinParagraph')}</label>
      {positions.length > 100 && <input type="search" value={positionQuery} disabled={disabled}
        onChange={event => setPositionQuery(event.target.value)} aria-label={fmt(t('documentChapters.filterPositions'), { field: label })}
        placeholder={t('documentChapters.positionPlaceholder')} className="document-chapter-input text-control" />}
      <select id={`${id}-offset`} value={offset} disabled={disabled} onChange={event => onOffsetChange(Number(event.target.value))}
        aria-label={fmt(t('documentChapters.positionWithin'), { field: label })} aria-describedby={`${id}-preview`}
        className="document-chapter-input text-control" data-document-chapter-offset={automatic ? 'end' : 'start'}>
        {positionOptions.items.map(position => {
          const snippet = boundaryContext(selected.text, position, 24);
          return <option key={position} value={position}>{position === 0 ? t('documentChapters.paragraphStart')
            : position === selected.text.length ? t('documentChapters.paragraphEnd') : `${snippet.before} │ ${snippet.after}`}</option>;
        })}
      </select>
      {positionOptions.remaining && <span className="text-meta text-ink-faint">{t('documentChapters.filterPositionsMore')}</span>}
      <p id={`${id}-preview`} className="document-chapter-block-preview text-control text-ink-muted">
        {context?.before}<span className="document-chapter-boundary-pin font-semibold" aria-hidden="true">│</span>{context?.after}
      </p>
    </>}
  </div>;
}

export default function DocumentChapterManager({ id, nodeId, attachment, triggerRef, onClose }: {
  id: string; nodeId: string; attachment: Attachment;
  triggerRef: RefObject<HTMLButtonElement | null>; onClose: () => void;
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const nodeData = useStore(state => state.nodes.find(node => node.id === nodeId)?.data);
  const draftKey = nodeDraftKey('document-chapters', projectId, nodeId, attachment.id);
  const previewKey = nodeDraftKey('document-structure-preview', projectId, nodeId, attachment.id);
  const [draft, setDraft] = useState(() => initialDraft(draftKey, attachment));
  const [contextChars, setContextChars] = useState(() => {
    const value = useUiStore.getState().drafts[previewKey];
    const number = value === undefined || value === '' ? 40 : Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(600, Math.round(number / 20) * 20)) : 40;
  });
  const [selectedId, setSelectedId] = useState(() => draft.outline?.chapters[0]?.id ?? '');
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState<MessageKey>();
  const [notice, setNotice] = useState<MessageKey>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'review'>('all');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [workView, setWorkView] = useState<WorkView>('list');
  const [layout, setLayout] = useState<Layout>('wide');
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [utility, setUtility] = useState<'recognition' | 'display' | null>(null);
  const [revealRevision, setRevealRevision] = useState(0);
  const tools = useRef<HTMLDivElement>(null);
  const guidanceTrigger = useRef<HTMLButtonElement>(null);
  const displayTrigger = useRef<HTMLButtonElement>(null);
  const utilityTrigger = useRef<HTMLButtonElement>(null);
  const directoryTrigger = useRef<HTMLButtonElement>(null);
  const directoryRestoreFocus = useRef(true);
  const directory = useRef<HTMLElement>(null);
  const previewScroll = useRef<HTMLDivElement>(null);
  const selectedPreview = useRef<HTMLButtonElement>(null);
  const selectedRow = useRef<HTMLLIElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const focusNewTitle = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const requestSource = useRef<string | undefined>(undefined);
  const alive = useRef(true);
  const outline = draft.outline;
  const selected = outline?.chapters.find(chapter => chapter.id === selectedId);
  const ranges = useMemo(() => {
    if (!outline) return [];
    // Preview the exact active scope; a disabled candidate is enabled only
    // for its own preview, leaving every other unconfirmed boundary out.
    const preview = selected?.enabled === false ? { ...outline, chapters: outline.chapters.map(chapter =>
      chapter.id === selected.id ? { ...chapter, enabled: true } : chapter) } : outline;
    return documentChapterRanges(preview);
  }, [outline, selected]);
  const currentRange = ranges.find(range => range.chapter.id === selectedId);
  const validation = useMemo(() => outline ? validateDocumentChapters(outline.blocks, outline.chapters) : [], [outline]);
  const sourceKey = documentOutlineSourceKey(attachment);
  const stale = !!outline && outline.sourceKey !== sourceKey;
  const conflict = managedSignature(attachment.documentOutline) !== draft.baseline;
  const busy = !!progress;
  const enabledCount = outline?.chapters.filter(chapter => chapter.enabled !== false).length ?? 0;
  const sorted = useMemo(() => {
    if (!outline) return [];
    const indexes = new Map(outline.blocks.map((block, index) => [block.id, index]));
    return [...outline.chapters].sort((a, b) => (indexes.get(a.startBlockId) ?? -1) - (indexes.get(b.startBlockId) ?? -1)
      || (a.startOffset ?? 0) - (b.startOffset ?? 0) || a.depth - b.depth);
  }, [outline]);
  const blockIndexes = useMemo(() => new Map(outline?.blocks.map((block, index) => [block.id, index]) ?? []), [outline]);
  const reviewCount = sorted.filter(needsReview).length;
  const selectionIndex = sorted.findIndex(chapter => chapter.id === selectedId);
  const levelFilter = useMemo(() => overviewChapterLevelFilter({ overviewChapterLevels: nodeData?.overviewChapterLevels }), [nodeData?.overviewChapterLevels]);
  const levels = useMemo(() => [...new Set([
    ...sorted.map(chapter => chapter.depth),
    ...(nodeData ? overviewRulerMarks(nodeData).flatMap(mark => mark.chapter ? [mark.chapter.depth] : []) : []),
  ])].filter(level => level >= 1 && level <= 9).sort((a, b) => a - b), [sorted, nodeData]);
  const preview = useMemo(() => outline ? documentStructurePreview(outline, {
    contextChars, depths: levelFilter ? [...levelFilter] : undefined,
  }) : null, [outline, contextChars, levelFilter]);
  const previewCount = preview?.items.filter(item => item.kind === 'structure').length ?? 0;
  const selectionLevelHidden = !!selected && !!levelFilter && !levelFilter.has(selected.depth);
  const filtered = !!query.trim() || filter !== 'all';
  const directoryEntries = useMemo(() => {
    const stack: DocumentChapter[] = [];
    const entries = sorted.map((chapter, index) => {
      while (stack.length && stack.at(-1)!.depth >= chapter.depth) stack.pop();
      const ancestors = stack.map(parent => parent.id);
      stack.push(chapter);
      return { chapter, ancestors, children: (sorted[index + 1]?.depth ?? 0) > chapter.depth };
    });
    const needle = query.trim().toLocaleLowerCase();
    const matches = new Set(entries.filter(({ chapter }) => (!needle || chapter.title.toLocaleLowerCase().includes(needle))
      && (filter === 'all' || needsReview(chapter))).map(({ chapter }) => chapter.id));
    const context = new Set(entries.filter(({ chapter }) => matches.has(chapter.id)).flatMap(entry => entry.ancestors));
    return entries.filter(entry => filtered ? matches.has(entry.chapter.id) || context.has(entry.chapter.id)
      : !entry.ancestors.some(parent => collapsed.has(parent))).map(entry => ({ ...entry, match: matches.has(entry.chapter.id) }));
  }, [sorted, query, filter, filtered, collapsed]);
  const selectionHidden = !!selected && !directoryEntries.some(entry => entry.chapter.id === selected.id);
  const hasChanges = useMemo(() => outline?.sourceKey !== attachment.documentOutline?.sourceKey
    || JSON.stringify(outline?.chapters ?? []) !== JSON.stringify(attachment.documentOutline?.chapters ?? []), [outline, attachment.documentOutline]);

  const persist = (value: ChapterDraft) => {
    setDraft(value);
    useUiStore.getState().setDraft(draftKey, JSON.stringify(value), true);
    setError(undefined);
    setNotice(undefined);
  };
  const close = () => {
    request.current?.abort();
    request.current = null;
    onClose();
  };
  useDismissableLayer({ open: true, refs: [panel], modal: true, restoreFocusRef: triggerRef,
    onDismiss: close });
  useDismissableLayer({ open: !!utility, refs: [tools],
    restoreFocusRef: utilityTrigger, onDismiss: () => setUtility(null) });
  useDismissableLayer({ open: directoryOpen && layout === 'medium', refs: [directory, directoryTrigger],
    restoreFocusRef: directoryTrigger, restoreFocus: directoryRestoreFocus.current,
    onDismiss: () => setDirectoryOpen(false) });
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const measure = () => setLayout(element.clientWidth < 800 ? 'narrow' : element.clientWidth < 1200 ? 'medium' : 'wide');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (layout !== 'medium') setDirectoryOpen(false); }, [layout]);
  useEffect(() => {
    if (revealRevision || directoryOpen) selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [revealRevision, directoryOpen]);
  useEffect(() => {
    selectedPreview.current?.scrollIntoView({ block: 'nearest' });
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
    if (focusNewTitle.current) {
      titleInput.current?.focus({ preventScroll: true });
      focusNewTitle.current = false;
    }
  }, [selectedId]);
  useEffect(() => {
    alive.current = true;
    panel.current?.focus({ preventScroll: true });
    return () => { alive.current = false; request.current?.abort(); };
  }, []);
  useEffect(() => {
    if (request.current && requestSource.current !== sourceKey) {
      request.current.abort();
      request.current = null;
      setProgress(undefined);
      setError('documentChapters.sourceChanged');
    }
  }, [sourceKey]);

  const currentAttachment = () => {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== projectId) return;
    return useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments.find(item => item.id === attachment.id);
  };
  const patchChapter = (chapterId: string, patch: Partial<DocumentChapter>, manual = true) => {
    if (!outline || busy) return;
    persist({ ...draft, outline: { ...outline, chapters: outline.chapters.map(chapter => chapter.id === chapterId
      ? { ...chapter, ...patch, ...(manual ? { source: 'manual' as const, confidence: undefined } : {}) } : chapter) } });
  };
  const setDisplay = (field: 'overviewRulerHidden' | 'overviewChaptersHidden' | 'overviewHighlightsHidden', visible: boolean) => {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== projectId) return;
    const store = useStore.getState();
    const node = store.nodes.find(item => item.id === nodeId);
    if (!node || !!node.data[field] === !visible) return;
    store.pushHistory();
    useStore.setState(state => ({ nodes: state.nodes.map(item => item.id === nodeId
      ? { ...item, data: { ...item.data, [field]: !visible } } : item) }));
    useStore.getState().pushHistory();
  };
  const setLevelVisible = (level: number, visible: boolean) => {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== projectId) return;
    const store = useStore.getState();
    const node = store.nodes.find(item => item.id === nodeId);
    if (!node) return;
    const current = overviewChapterLevelFilter(node.data) ?? new Set(levels);
    if (current.has(level) === visible) return;
    const next = new Set(current);
    if (visible) next.add(level); else next.delete(level);
    const overviewChapterLevels = next.size === 9 ? undefined : [...next].sort((a, b) => a - b);
    store.pushHistory();
    useStore.setState(state => ({ nodes: state.nodes.map(item => item.id === nodeId
      ? { ...item, data: { ...item.data, overviewChapterLevels } } : item) }));
    useStore.getState().pushHistory();
  };
  const setPreviewContext = (value: number) => {
    const next = Math.max(0, Math.min(600, Math.round(value / 20) * 20));
    setContextChars(next);
    useUiStore.getState().setDraft(previewKey, String(next), true);
  };

  const read = async (withAi: boolean) => {
    if (request.current) return;
    const source = currentAttachment();
    if (!source) { setError('documentChapters.sourceChanged'); return; }
    const expectedSource = documentOutlineSourceKey(source);
    const controller = new AbortController();
    request.current = controller;
    requestSource.current = expectedSource;
    const { signal } = controller;
    const stillCurrent = () => {
      const current = currentAttachment();
      return alive.current && request.current === controller && !signal.aborted && !!current
        && documentOutlineSourceKey(current) === expectedSource;
    };
    setError(undefined);
    setNotice(undefined);
    setUtility(null);
    setProgress({ stage: 'read', done: 0, total: 0 });
    try {
      let next = withAi && outline?.sourceKey === expectedSource && outline.blocks.length
        ? outline : await extractDocumentOutline(source, { signal, onProgress: (done, total) => {
          if (stillCurrent()) setProgress({ stage: 'read', done, total });
        } });
      if (!stillCurrent()) {
        if (!signal.aborted && alive.current) setError('documentChapters.sourceChanged');
        return;
      }
      if (!next.blocks.some(block => block.text.trim())) {
        persist({ ...draft, outline: next });
        setSelectedId('');
        setNotice('documentChapters.noText');
        return;
      }
      if (!withAi && outline?.sourceKey === expectedSource) {
        const manual = outline.chapters.filter(chapter => chapter.source === 'manual');
        const starts = new Set(manual.map(documentChapterAnchorKey));
        const ids = new Set(manual.map(chapter => chapter.id));
        next = { ...next, chapters: [...next.chapters.filter(chapter => !ids.has(chapter.id)
          && !starts.has(documentChapterAnchorKey(chapter))), ...manual] };
      }
      if (withAi) {
        setProgress({ stage: 'ai', done: 0, total: 0 });
        const result = await recognizeDocumentChapters(next, { signal, instructions: draft.instructions,
          onProgress: (done, total) => { if (stillCurrent()) setProgress({ stage: 'ai', done, total }); } });
        next = { ...next, chapters: result.chapters, model: result.model, updatedAt: new Date().toISOString() };
      }
      if (!stillCurrent()) {
        if (!signal.aborted && alive.current) setError('documentChapters.sourceChanged');
        return;
      }
      const previous = outline ?? source.documentOutline;
      next = { ...next, chapters: reconcileDocumentChapters(previous?.chapters ?? [], next.chapters, next.blocks, previous?.blocks) };
      persist({ ...draft, outline: next });
      setSelectedId(next.chapters.some(chapter => chapter.id === selectedId) ? selectedId : next.chapters[0]?.id ?? '');
      setWorkView('preview');
      setNotice(next.chapters.length ? 'documentChapters.reviewBeforeApply' : 'documentChapters.noHeadings');
    } catch (caught) {
      if (stillCurrent()) setError(chapterError(caught));
    } finally {
      if (alive.current && request.current === controller) {
        request.current = null;
        setProgress(undefined);
      }
    }
  };

  const addChapter = () => {
    if (!outline || busy) return;
    const used = new Set(outline.chapters.map(documentChapterAnchorKey));
    let position: { block: DocumentOutlineBlock; offset: number } | undefined;
    for (const block of outline.blocks) {
      const boundary = documentOutlineBoundaries([block]).find(item => item.offset < block.text.length
        && !used.has(documentChapterAnchorKey({ startBlockId: block.id, startOffset: item.offset, depth: 1 })));
      if (boundary) { position = { block, offset: boundary.offset }; break; }
    }
    if (!position) { setError('documentChapters.noFreeBlock'); return; }
    const { block, offset } = position;
    const chapter: DocumentChapter = { id: `manual-${crypto.randomUUID()}`, title: Array.from(block.text.slice(offset).replace(/\s+/g, ' ')).slice(0, 120).join(''),
      depth: 1, startBlockId: block.id, startOffset: offset, kind: 'logical', source: 'manual' };
    persist({ ...draft, outline: { ...outline, chapters: [...outline.chapters, chapter] } });
    focusNewTitle.current = true;
    setSelectedId(chapter.id);
    setQuery('');
    setFilter('all');
    setWorkView('properties');
    directoryRestoreFocus.current = false;
    setDirectoryOpen(false);
  };
  const removeChapter = () => {
    if (!outline || !selected || busy) return;
    const chapters = outline.chapters.filter(chapter => chapter.id !== selected.id);
    persist({ ...draft, outline: { ...outline, chapters } });
    setSelectedId(chapters[0]?.id ?? '');
  };
  const discard = () => {
    if (busy) return;
    useUiStore.getState().setDraft(draftKey, '');
    close();
  };
  const apply = () => {
    if (!outline || busy || validation.length || stale) return;
    const current = currentAttachment();
    if (!current || documentOutlineSourceKey(current) !== outline.sourceKey) {
      setError('documentChapters.sourceChanged'); return;
    }
    if (managedSignature(current.documentOutline) !== draft.baseline) {
      setError('documentChapters.outlineChanged'); return;
    }
    const store = useStore.getState();
    if (store.nodes.find(node => node.id === nodeId)?.data.isLoading) return;
    store.pushHistory();
    store.setAttachmentData(nodeId, attachment.id, { documentOutline: { ...outline, managed: true, managementRevision: crypto.randomUUID(),
      chapters: outline.chapters.map(chapter => ({ ...chapter, title: chapter.title.trim() })), updatedAt: new Date().toISOString() } });
    store.pushHistory();
    useUiStore.getState().setDraft(draftKey, '');
    close();
  };

  const selectChapter = (chapterId: string) => {
    setSelectedId(chapterId);
    setWorkView('preview');
    directoryRestoreFocus.current = false;
    setDirectoryOpen(false);
  };
  const clearFilter = () => { setQuery(''); setFilter('all'); };
  const revealSelection = () => { clearFilter(); setCollapsed(new Set()); setRevealRevision(value => value + 1); };
  const stop = () => {
    request.current?.abort(); request.current = null; setProgress(undefined); setNotice('documentChapters.cancelled');
  };
  const warning = stale ? 'documentChapters.sourceChanged' : conflict ? 'documentChapters.outlineChanged'
    : error ?? (validation.length ? 'documentChapters.invalidRange' : undefined);
  const firstBlock = currentRange && outline?.blocks[currentRange.startBlock];

  return createPortal(<div className="document-chapter-backdrop nodrag nopan nowheel" data-document-chapter-manager data-type-surface="portal" data-export-omit="edit"
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <div ref={panel} id={id} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-busy={busy} tabIndex={-1}
      className="document-chapter-manager text-control text-ink" data-layout={layout} onClick={event => event.stopPropagation()}>
      <header className="document-chapter-header">
        <div className="document-chapter-identity">
          <ListTree size={18} strokeWidth={1.75} aria-hidden="true" />
          <h2 id={`${id}-title`} className="text-section font-semibold">{t('documentChapters.title')}</h2>
          <span className="document-chapter-file text-control text-ink-muted" data-tooltip={attachment.name} data-tooltip-overflow>{attachment.name}</span>
        </div>
        <button type="button" onClick={close} className="document-chapter-icon" aria-label={t('documentChapters.close')}><X size={16} aria-hidden="true" /></button>
      </header>

      <div ref={tools} className="document-chapter-tools">
        <div className="document-chapter-tool-group">
          <button type="button" onClick={() => void read(false)} disabled={busy} data-document-chapter-read className="document-chapter-action"
            aria-label={t('documentChapters.readNative')} data-tooltip-icon-only>
            <FileText size={16} strokeWidth={1.75} aria-hidden="true" /><span className="document-chapter-tool-label">{t('documentChapters.readNative')}</span>
          </button>
          <button type="button" onClick={() => void read(true)} disabled={busy} data-document-chapter-ai className="document-chapter-action">
            <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />{t('documentChapters.recognize')}
          </button>
          <button ref={guidanceTrigger} type="button" onClick={event => {
            utilityTrigger.current = event.currentTarget; setDirectoryOpen(false);
            setUtility(value => value === 'recognition' ? null : 'recognition');
          }}
            aria-expanded={utility === 'recognition'} aria-controls={utility === 'recognition' ? `${id}-utility` : undefined}
            aria-label={t('documentChapters.guidance')} data-tooltip-icon-only data-document-chapter-tools="recognition"
            className="document-chapter-action document-chapter-action-plain">
            <Settings2 size={16} strokeWidth={1.75} aria-hidden="true" /><span className="document-chapter-tool-label">{t('documentChapters.guidance')}</span>
          </button>
        </div>
        <button ref={displayTrigger} type="button" onClick={event => {
          utilityTrigger.current = event.currentTarget; setDirectoryOpen(false);
          setUtility(value => value === 'display' ? null : 'display');
        }}
          aria-expanded={utility === 'display'} aria-controls={utility === 'display' ? `${id}-utility` : undefined}
          aria-label={t('documentChapters.display')} data-tooltip-icon-only data-document-chapter-tools="display"
          className="document-chapter-action document-chapter-action-plain">
          {nodeData?.overviewRulerHidden ? <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.75} aria-hidden="true" />}
          <span className="document-chapter-tool-label">{t('documentChapters.display')}</span><ChevronDown size={14} aria-hidden="true" />
        </button>
        {utility && <section id={`${id}-utility`} className="document-chapter-popover" data-panel={utility} data-document-chapter-popover
          aria-label={t(utility === 'display' ? 'documentChapters.display' : 'documentChapters.guidance')}>
          <div className="document-chapter-popover-heading">
            <h3 className="text-title font-semibold">{t(utility === 'display' ? 'documentChapters.display' : 'documentChapters.guidance')}</h3>
            {utility === 'display' && <span className="text-meta text-ink-muted">{t('documentChapters.immediate')}</span>}
          </div>
          {utility === 'display' ? <>
            <CanvasSettingSwitch label={t('documentChapters.displayRuler')} checked={!nodeData?.overviewRulerHidden}
              onChange={() => setDisplay('overviewRulerHidden', !!nodeData?.overviewRulerHidden)} data-document-ruler-visible />
            <div className="document-chapter-display-kinds">
              <CanvasSettingSwitch label={t('documentChapters.displayChapters')} checked={!nodeData?.overviewChaptersHidden} disabled={nodeData?.overviewRulerHidden}
                onChange={() => setDisplay('overviewChaptersHidden', !!nodeData?.overviewChaptersHidden)} data-document-chapters-visible />
              <CanvasSettingSwitch label={t('documentChapters.displayHighlights')} checked={!nodeData?.overviewHighlightsHidden} disabled={nodeData?.overviewRulerHidden}
                onChange={() => setDisplay('overviewHighlightsHidden', !!nodeData?.overviewHighlightsHidden)} data-document-highlights-visible />
            </div>
            <p className="text-control text-ink-muted">{t('documentChapters.displayHint')}</p>
          </> : <>
            <p className="text-control text-ink-muted">{t('documentChapters.saveFirst')}</p>
            <label htmlFor={`${id}-instructions`} className="text-control font-medium">{t('documentChapters.instructions')}</label>
            <textarea id={`${id}-instructions`} value={draft.instructions} disabled={busy} rows={4} maxLength={4000}
              placeholder={t('documentChapters.instructionsPlaceholder')} className="document-chapter-input text-body"
              onChange={event => persist({ ...draft, instructions: event.target.value })} />
            <p className="text-control text-ink-muted">{t('documentChapters.aiHint')}</p>
          </>}
        </section>}
      </div>

      {(progress || warning || notice) && <div className="document-chapter-feedback" data-warning={!!warning || undefined}>
        {progress ? <>
          <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
          <p role="status" data-document-chapter-progress className="text-control">
            {t(progress.stage === 'read' ? 'documentChapters.reading' : 'documentChapters.recognizing')}
            {progress.total > 0 && <span className="tabular-nums"> {progress.done} / {progress.total}</span>}
          </p>
          <progress max={progress.total || 1} value={progress.total ? progress.done : undefined} aria-label={t('documentChapters.recognition')} />
          <button type="button" onClick={stop} className="document-chapter-action document-chapter-action-plain" data-document-chapter-stop>
            <Square size={13} aria-hidden="true" />{t('documentChapters.stop')}
          </button>
        </> : <p role={warning ? 'alert' : 'status'} className="text-control">{t(warning ?? notice!)}</p>}
        {warning && filtered && <button type="button" onClick={revealSelection} className="document-chapter-action document-chapter-action-plain">{t('documentChapters.clearFilter')}</button>}
      </div>}

      <nav className="document-chapter-view-nav" aria-label={t('documentChapters.title')}>
        <button ref={directoryTrigger} type="button" className="document-chapter-action document-chapter-directory-trigger"
          aria-expanded={directoryOpen} aria-controls={`${id}-directory`} onClick={() => {
            setUtility(null); directoryRestoreFocus.current = true; setDirectoryOpen(value => !value);
          }} data-document-chapter-directory>
          <ListTree size={16} strokeWidth={1.75} aria-hidden="true" />{t('documentChapters.outline')}
          <span className="text-meta text-ink-muted tabular-nums">{sorted.length}</span>
        </button>
        <div className="document-chapter-view-tabs">
          {(['list', 'preview', 'properties'] as const).map(view => <button key={view} type="button" aria-pressed={workView === view}
            onClick={() => setWorkView(view)} data-document-chapter-view={view}>
            {t(view === 'list' ? 'documentChapters.outline' : view === 'preview' ? 'documentChapters.content' : 'documentChapters.properties')}
          </button>)}
        </div>
        <span className="document-chapter-view-selection text-control text-ink-muted">{selected?.title || t('documentChapters.selectHint')}</span>
      </nav>

      <div className="document-chapter-workspace" data-view={workView} data-directory-open={directoryOpen || undefined}>
        <section ref={directory} id={`${id}-directory`} className="document-chapter-list-pane" aria-label={t('documentChapters.outline')}>
          <div className="document-chapter-pane-heading">
            <h3 className="text-title font-semibold">{t('documentChapters.outline')}</h3>
            <span className="text-meta text-ink-muted tabular-nums">{sorted.length}</span>
            <button type="button" className="document-chapter-icon" onClick={addChapter} disabled={busy || !outline?.blocks.length}
              aria-label={t('documentChapters.add')} data-document-chapter-add><Plus size={16} aria-hidden="true" /></button>
            <button type="button" className="document-chapter-icon document-chapter-directory-close" onClick={() => setDirectoryOpen(false)}
              aria-label={t('documentChapters.closeOutline')}><X size={16} aria-hidden="true" /></button>
          </div>
          <div className="document-chapter-directory-controls">
            <div className="document-chapter-search">
              <Search size={16} strokeWidth={1.75} aria-hidden="true" />
              <input type="search" value={query} onChange={event => setQuery(event.target.value)} data-document-chapter-search
                aria-label={t('documentChapters.search')} placeholder={t('documentChapters.search')} className="text-control" />
            </div>
            <div className="document-chapter-filters" role="group" aria-label={t('documentChapters.list')}>
              {(['all', 'review'] as const).map(value => <button type="button" key={value} aria-pressed={filter === value}
                data-document-chapter-filter={value} onClick={() => setFilter(value)}>
                {t(value === 'all' ? 'documentChapters.all' : 'documentChapters.review')}
                <span className="text-meta tabular-nums">{value === 'all' ? sorted.length : reviewCount}</span>
              </button>)}
            </div>
          </div>
          <ul className="document-chapter-list">
            {directoryEntries.map(({ chapter, ancestors, children, match }) => {
              const blockIndex = blockIndexes.get(chapter.startBlockId);
              const page = blockIndex === undefined ? undefined : outline?.blocks[blockIndex]?.page;
              return <li key={chapter.id} ref={selectedId === chapter.id ? selectedRow : undefined} data-document-chapter-row={chapter.id}
                data-selected={selectedId === chapter.id || undefined} data-context={filtered && !match || undefined}>
                <div className="document-chapter-row-content" style={{ paddingInlineStart: `${Math.min(4, ancestors.length) * 12}px` }}>
                  {children ? <button type="button" className="document-chapter-fold" data-document-chapter-fold={chapter.id}
                    aria-expanded={filtered || !collapsed.has(chapter.id)} aria-label={fmt(t(collapsed.has(chapter.id) && !filtered ? 'documentChapters.expand' : 'documentChapters.collapse'), { title: chapter.title })}
                    disabled={filtered} onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(chapter.id)) next.delete(chapter.id); else next.add(chapter.id); return next; })}>
                    {collapsed.has(chapter.id) && !filtered ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                  </button> : <span className="document-chapter-fold-space" aria-hidden="true" />}
                  <button type="button" className="document-chapter-select" onClick={() => selectChapter(chapter.id)}
                    aria-current={selectedId === chapter.id ? 'true' : undefined}>
                    <span className="document-chapter-list-title text-control" data-tooltip={chapter.title} data-tooltip-overflow>{chapter.title || t('documentChapters.untitled')}</span>
                    <span className="document-chapter-row-meta text-meta text-ink-muted">
                      <span>{fmt(t('documentChapters.level'), { level: chapter.depth })}</span>
                      {page ? <span>{fmt(t('documentChapters.page'), { page })}</span> : blockIndex !== undefined && <span>{fmt(t('documentChapters.paragraph'), { index: blockIndex + 1 })}</span>}
                      {needsReview(chapter) ? <span className="document-chapter-review-mark">{t('documentChapters.pendingReview')}</span>
                        : chapter.enabled === false && <span>{t('documentChapters.disabledChapter')}</span>}
                    </span>
                  </button>
                  {(chapter.hidden || levelFilter && !levelFilter.has(chapter.depth)) && <EyeOff className="document-chapter-hidden-mark" size={14} aria-label={t('documentChapters.hiddenChapter')} />}
                </div>
              </li>;
            })}
            {!directoryEntries.length && <li className="document-chapter-directory-empty">
              <p className="text-control text-ink-muted">{t(sorted.length ? 'documentChapters.noMatches' : outline?.blocks.length ? 'documentChapters.noHeadings' : 'documentChapters.empty')}</p>
              {filtered && <button type="button" onClick={clearFilter} className="document-chapter-action document-chapter-action-plain">{t('documentChapters.clearFilter')}</button>}
            </li>}
          </ul>
          <div className="document-chapter-directory-foot">
            {selectionHidden ? <><p className="text-meta text-ink-muted">{t('documentChapters.selectionFiltered')}</p>
              <button type="button" onClick={revealSelection} className="document-chapter-action document-chapter-action-plain">{t('documentChapters.revealSelected')}</button></>
              : <span className="text-meta text-ink-muted">{fmt(t('documentChapters.count'), { count: enabledCount })}</span>}
          </div>
        </section>

        <section className="document-chapter-preview-pane" aria-label={t('documentChapters.content')}>
          <div className="document-chapter-preview-heading">
            <div className="min-w-0">
              <h3 className="text-title font-semibold">{t('documentChapters.content')}</h3>
              <p className="text-meta text-ink-muted">{fmt(t('documentChapters.structureCount'), { count: previewCount })}</p>
            </div>
            <div className="document-chapter-preview-navigation">
              <button type="button" className="document-chapter-icon" aria-label={t('documentChapters.previous')} disabled={selectionIndex <= 0}
                onClick={() => selectChapter(sorted[selectionIndex - 1].id)}><ArrowUp size={16} aria-hidden="true" /></button>
              <button type="button" className="document-chapter-icon" aria-label={t('documentChapters.next')} disabled={selectionIndex < 0 || selectionIndex >= sorted.length - 1}
                onClick={() => selectChapter(sorted[selectionIndex + 1].id)}><ArrowDown size={16} aria-hidden="true" /></button>
            </div>
          </div>
          {!!sorted.length && <div className="document-structure-controls">
            <div className="document-structure-context-label">
              <label htmlFor={`${id}-context`} className="text-control font-medium">{t('documentChapters.contextAmount')}</label>
              <output htmlFor={`${id}-context`} className="text-control tabular-nums" data-document-structure-context-value>
                {contextChars ? fmt(t('documentChapters.contextCharacters'), { count: contextChars }) : t('documentChapters.structureOnly')}
              </output>
            </div>
            <input id={`${id}-context`} type="range" min={0} max={600} step={20} value={contextChars}
              onChange={event => setPreviewContext(Number(event.target.value))} data-document-structure-context
              aria-valuetext={contextChars ? fmt(t('documentChapters.contextCharacters'), { count: contextChars }) : t('documentChapters.structureOnly')}
              aria-describedby={`${id}-context-hint`} className="document-structure-context-slider" />
            <div className="document-structure-scale" role="group" aria-label={t('documentChapters.contextPresets')}>
              {[0, 40, 300, 600].map(value => <button key={value} type="button" aria-pressed={contextChars === value}
                aria-label={value ? fmt(t('documentChapters.contextCharacters'), { count: value }) : t('documentChapters.structureOnly')}
                className="text-meta tabular-nums" onClick={() => setPreviewContext(value)} style={{ insetInlineStart: `${value / 6}%` }}>
                {value}
              </button>)}
            </div>
            <p id={`${id}-context-hint`} className="text-meta text-ink-muted">{t('documentChapters.contextHint')}</p>
            <fieldset className="document-structure-levels">
              <legend className="text-control font-medium">{t('documentChapters.rulerLevels')}</legend>
              <div className="document-structure-level-options">
                {levels.map(level => <label key={level} className="document-structure-level-option text-control">
                  <input type="checkbox" checked={!levelFilter || levelFilter.has(level)} onChange={event => setLevelVisible(level, event.target.checked)}
                    data-document-structure-level={level} aria-label={fmt(t('documentChapters.showLevel'), { level })} />
                  <span>{fmt(t('documentChapters.level'), { level })}</span>
                </label>)}
              </div>
            </fieldset>
          </div>}
          <div ref={previewScroll} className="document-chapter-preview-scroll" data-document-structure-preview>
            {selectionLevelHidden && <p className="document-structure-selection-note text-control text-ink-muted" role="status">{t('documentChapters.selectedLevelHidden')}</p>}
            {(nodeData?.overviewRulerHidden || nodeData?.overviewChaptersHidden) && <p className="document-structure-selection-note text-control text-ink-muted">
              {t(nodeData.overviewRulerHidden ? 'documentChapters.rulerCurrentlyHidden' : 'documentChapters.structureCurrentlyHidden')}
            </p>}
            {preview && preview.items.length ? <div className="document-structure-flow">
              {preview.items.map((item, index) => item.kind === 'structure' ? <button key={`structure-${item.chapterId}`} type="button"
                ref={item.chapterId === selectedId ? selectedPreview : undefined} data-document-structure-item={item.chapterId}
                data-depth={item.depth} data-selected={item.chapterId === selectedId || undefined} aria-pressed={item.chapterId === selectedId}
                className="document-structure-heading" onClick={() => selectChapter(item.chapterId)}
                style={{ paddingInlineStart: `${12 + Math.min(4, item.depth - 1) * 12}px` }}>
                <span className={item.depth === 1 ? 'text-title font-semibold' : 'text-control font-medium'}>{item.title || t('documentChapters.untitled')}</span>
                <span className="document-structure-heading-meta text-meta text-ink-muted">
                  <span>{fmt(t('documentChapters.level'), { level: item.depth })}</span>
                  {item.page && <span>{fmt(t('documentChapters.page'), { page: item.page })}</span>}
                  {needsReview(item.chapter) && <span>{t('documentChapters.pendingReview')}</span>}
                  {item.hidden && <EyeOff size={12} aria-label={t('documentChapters.hiddenChapter')} />}
                </span>
              </button> : item.kind === 'text' ? <p key={`text-${index}`} className="document-structure-text text-body" data-document-structure-text>
                {preview.items[index - 1]?.kind === 'gap' ? '…' : ''}{item.text.replace(/\s+/gu, ' ').trim()}{preview.items[index + 1]?.kind === 'gap' ? '…' : ''}
              </p>
                : <div key={`gap-${index}`} className="document-structure-gap text-meta text-ink-faint" data-document-structure-gap>
                  <span aria-hidden="true">···</span><span>{fmt(t('documentChapters.omittedCharacters'), { count: item.characters })}</span>
                </div>)}
            </div> : <div className="document-chapter-empty">
              <ListTree size={32} strokeWidth={1.25} aria-hidden="true" />
              <h3 className="text-section font-semibold">{t(sorted.length ? 'documentChapters.noVisibleLevels' : 'documentChapters.emptyTitle')}</h3>
              <p className="text-control text-ink-muted">{t(sorted.length ? 'documentChapters.noVisibleLevelsHint' : 'documentChapters.emptyBody')}</p>
            </div>}
          </div>
        </section>

        <section className="document-chapter-detail" aria-label={t('documentChapters.properties')}>
          <div className="document-chapter-pane-heading"><h3 className="text-title font-semibold">{t('documentChapters.properties')}</h3></div>
          <div className="document-chapter-detail-scroll">
            {selected && outline ? <>
              <section className="document-chapter-property-group">
                <div className="document-chapter-provenance text-meta text-ink-muted">
                  <span>{t(`documentChapters.source.${selected.source}`)}</span>
                  <span>{t(selected.kind === 'logical' ? 'documentChapters.kind.logical' : 'documentChapters.kind.heading')}</span>
                  {selected.confidence !== undefined && <span className="tabular-nums">{Math.round(selected.confidence * 100)}%</span>}
                </div>
                <label className="document-chapter-field text-control">{t('documentChapters.chapterTitle')}
                  <input ref={titleInput} type="text" value={selected.title} disabled={busy} className="document-chapter-input text-control" data-document-chapter-title
                    onChange={event => patchChapter(selected.id, { title: event.target.value })} />
                </label>
                <label className="document-chapter-field document-chapter-level text-control">{t('documentChapters.depth')}
                  <select value={selected.depth} disabled={busy} className="document-chapter-input text-control" data-document-chapter-depth
                    onChange={event => patchChapter(selected.id, { depth: Number(event.target.value) })}>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(level => <option value={level} key={level}>{fmt(t('documentChapters.level'), { level })}</option>)}
                  </select>
                </label>
              </section>
              <section className="document-chapter-property-group">
                <CanvasSettingSwitch label={t('documentChapters.include')} description={t('documentChapters.includeHint')} checked={selected.enabled !== false} disabled={busy}
                  aria-label={fmt(t('documentChapters.enable'), { title: selected.title || t('documentChapters.untitled') })}
                  onChange={() => patchChapter(selected.id, { enabled: selected.enabled === false })} data-document-chapter-enabled />
                <CanvasSettingSwitch label={t('documentChapters.showChapter')} description={t('documentChapters.visibleHint')} checked={!selected.hidden} disabled={busy}
                  onChange={() => patchChapter(selected.id, { hidden: !selected.hidden }, false)} data-document-chapter-visible />
                {needsReview(selected) && <p className="document-chapter-review-note text-control">{t('documentChapters.reviewRangeHint')}</p>}
              </section>
              <section className="document-chapter-property-group">
                <h4 className="text-control font-medium">{t('documentChapters.range')}</h4>
                {currentRange && <p className="text-meta text-ink-muted" data-document-structure-reference-range>
                  {fmt(t('documentChapters.rangeSummary'), { start: currentRange.startBlock + 1,
                    end: currentRange.endBlock + (currentRange.endOffset > 0 ? 1 : 0), count: currentRange.text.length })}
                  {firstBlock?.page ? ` · ${fmt(t('documentChapters.page'), { page: firstBlock.page })}` : ''}
                </p>}
                <p className="text-meta text-ink-muted">{t(selected.endBlockId ? 'documentChapters.rangeManual' : 'documentChapters.rangeAutomatic')}</p>
                <p className="text-control text-ink-muted">{t('documentChapters.referenceUnchanged')}</p>
                <details className="document-chapter-range-editor">
                  <summary className="text-control" data-document-chapter-adjust-range>{t('documentChapters.adjustRange')}</summary>
                  <DocumentBlockPicker key={`start-${selected.id}`} label={t('documentChapters.start')} blocks={outline.blocks} value={selected.startBlockId}
                    offset={selected.startOffset} onOffsetChange={startOffset => patchChapter(selected.id, { startOffset })}
                    onChange={startBlockId => patchChapter(selected.id, { startBlockId, startOffset: undefined })} disabled={busy} />
                  <DocumentBlockPicker key={`end-${selected.id}`} label={t('documentChapters.end')} blocks={outline.blocks} value={selected.endBlockId ?? ''}
                    offset={selected.endOffset} onOffsetChange={endOffset => patchChapter(selected.id, { endOffset })}
                    onChange={endBlockId => patchChapter(selected.id, { endBlockId: endBlockId || undefined, endOffset: undefined })} automatic disabled={busy} />
                  <p className="text-control text-ink-muted">{t('documentChapters.rangeHint')}</p>
                </details>
              </section>
              <button type="button" onClick={removeChapter} disabled={busy} className="document-chapter-action document-chapter-remove object-action-danger"
                aria-label={fmt(t('documentChapters.remove'), { title: selected.title })} data-document-chapter-remove>
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />{t('documentChapters.removeShort')}
              </button>
            </> : <p className="document-chapter-empty-hint text-control text-ink-muted">{t('documentChapters.selectHint')}</p>}
          </div>
        </section>
      </div>

      <footer className="document-chapter-footer">
        <div className="document-chapter-save-state">
          <span className="document-chapter-draft-status text-control" data-pending={hasChanges || undefined}>
            {hasChanges ? <span className="document-chapter-draft-dot" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            {t(hasChanges ? 'documentChapters.draftPending' : 'documentChapters.draftCurrent')}
          </span>
          <p id={`${id}-apply-hint`} className="text-meta text-ink-muted" role={nodeData?.isLoading ? 'status' : undefined}
            data-document-chapter-apply-hint>{t(nodeData?.isLoading ? 'documentChapters.applyAfterGeneration' : 'documentChapters.draftHint')}</p>
        </div>
        <div className="document-chapter-actions">
          <button type="button" onClick={discard} disabled={busy} className="document-chapter-action document-chapter-action-plain" data-document-chapter-discard>{t('documentChapters.discard')}</button>
          <button type="button" onClick={apply} disabled={busy || !!nodeData?.isLoading || !outline || stale || conflict || !!validation.length}
            aria-describedby={`${id}-apply-hint`} className="document-chapter-action document-chapter-action-primary" data-document-chapter-apply>{t('documentChapters.apply')}</button>
        </div>
      </footer>
    </div>
  </div>, document.body);
}
