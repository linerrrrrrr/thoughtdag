import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { FileText, ListTree, LoaderCircle, Plus, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { Attachment } from '../types';
import { fmt, useT, type MessageKey } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useUiStore } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { documentChapterRanges, documentOutlineSourceKey, reconcileDocumentChapters, validateDocumentChapters,
  type DocumentChapter, type DocumentOutline, type DocumentOutlineBlock } from '../lib/document-outline';
import { extractDocumentOutline } from '../lib/document-outline-source';
import { recognizeDocumentChapters } from '../lib/document-outline-ai';
import './DocumentChapterManager.css';

interface ChapterDraft { outline: DocumentOutline | null; instructions: string; baseline: string | null }
type Progress = { stage: 'read' | 'ai'; done: number; total: number };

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

export function DocumentBlockPicker({ label, blocks, value, onChange, automatic, disabled }: {
  label: string; blocks: DocumentOutlineBlock[]; value: string;
  onChange: (value: string) => void; automatic?: boolean; disabled: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const id = useId();
  const selected = blocks.find(block => block.id === value);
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
    <select id={id} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}
      aria-describedby={selected ? `${id}-preview` : undefined} className="document-chapter-input text-control">
      {automatic && <option value="">{t('documentChapters.automaticEnd')}</option>}
      {!automatic && !selected && <option value="">{t('documentChapters.chooseBlock')}</option>}
      {candidates.items.map(({ block, index }) => <option key={block.id} value={block.id}>
        {index + 1}{block.page ? ` · ${fmt(t('documentChapters.page'), { page: block.page })}` : ''} · {block.text.replace(/\s+/g, ' ').slice(0, 100)}
      </option>)}
    </select>
    {candidates.remaining && <span className="text-meta text-ink-faint">{t('documentChapters.filterMore')}</span>}
    {selected && <p id={`${id}-preview`} className="document-chapter-block-preview text-control text-ink-muted">{selected.text}</p>}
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
  const [draft, setDraft] = useState(() => initialDraft(draftKey, attachment));
  const [selectedId, setSelectedId] = useState(() => draft.outline?.chapters[0]?.id ?? '');
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState<MessageKey>();
  const [notice, setNotice] = useState<MessageKey>();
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
    return [...outline.chapters].sort((a, b) => (indexes.get(a.startBlockId) ?? -1) - (indexes.get(b.startBlockId) ?? -1));
  }, [outline]);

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
        const starts = new Set(manual.map(chapter => chapter.startBlockId));
        next = { ...next, chapters: [...next.chapters.filter(chapter => !starts.has(chapter.startBlockId)), ...manual] };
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
    const used = new Set(outline.chapters.map(chapter => chapter.startBlockId));
    const block = outline.blocks.find(item => !used.has(item.id));
    if (!block) { setError('documentChapters.noFreeBlock'); return; }
    const chapter: DocumentChapter = { id: `manual-${crypto.randomUUID()}`, title: block.text.replace(/\s+/g, ' ').slice(0, 120),
      depth: 1, startBlockId: block.id, source: 'manual' };
    persist({ ...draft, outline: { ...outline, chapters: [...outline.chapters, chapter] } });
    setSelectedId(chapter.id);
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

  return createPortal(<div className="document-chapter-backdrop nodrag nopan nowheel" data-document-chapter-manager data-type-surface="portal" data-export-omit="edit"
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <div ref={panel} id={id} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}
      className="document-chapter-manager text-control text-ink" onClick={event => event.stopPropagation()}>
      <header className="document-chapter-header">
        <ListTree size={18} strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-heading font-semibold">{t('documentChapters.title')}</h2>
          <p className="truncate text-meta text-ink-muted" data-tooltip={attachment.name} data-tooltip-overflow>{attachment.name}</p>
        </div>
        <button type="button" onClick={close} className="document-chapter-icon" aria-label={t('documentChapters.close')}><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="document-chapter-content">
        <section className="document-chapter-display" aria-label={t('documentChapters.display')}>
          <h3 className="text-title font-semibold">{t('documentChapters.display')}</h3>
          <label className="text-control"><input type="checkbox" checked={!nodeData?.overviewRulerHidden}
            onChange={event => setDisplay('overviewRulerHidden', event.target.checked)} data-document-ruler-visible />{t('documentChapters.showRuler')}</label>
          <div className="document-chapter-display-kinds">
            <label className="text-control"><input type="checkbox" checked={!nodeData?.overviewChaptersHidden} disabled={nodeData?.overviewRulerHidden}
              onChange={event => setDisplay('overviewChaptersHidden', event.target.checked)} data-document-chapters-visible />{t('documentChapters.showChapters')}</label>
            <label className="text-control"><input type="checkbox" checked={!nodeData?.overviewHighlightsHidden} disabled={nodeData?.overviewRulerHidden}
              onChange={event => setDisplay('overviewHighlightsHidden', event.target.checked)} data-document-highlights-visible />{t('documentChapters.showHighlights')}</label>
          </div>
          <p className="text-meta text-ink-muted">{t('documentChapters.displayHint')}</p>
        </section>
        <section className="document-chapter-setup" aria-label={t('documentChapters.recognition')}>
          <p className="text-control text-ink-muted">{t('documentChapters.saveFirst')}</p>
          {stale && <p role="status" className="document-chapter-warning text-control">{t('documentChapters.sourceChanged')}</p>}
          {conflict && <p role="status" className="document-chapter-warning text-control">{t('documentChapters.outlineChanged')}</p>}
          <div className="document-chapter-actions">
            <button type="button" onClick={() => void read(false)} disabled={busy} data-document-chapter-read className="document-chapter-action">
              <FileText size={15} strokeWidth={1.75} aria-hidden="true" />{t('documentChapters.readNative')}
            </button>
            <button type="button" onClick={() => void read(true)} disabled={busy} data-document-chapter-ai className="document-chapter-action document-chapter-action-primary">
              <Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />{t('documentChapters.recognize')}
            </button>
            {busy && <button type="button" onClick={() => { request.current?.abort(); request.current = null; setProgress(undefined); setNotice('documentChapters.cancelled'); }}
              className="document-chapter-action" data-document-chapter-stop><Square size={13} aria-hidden="true" />{t('documentChapters.stop')}</button>}
          </div>
          <details className="document-chapter-instructions">
            <summary>{t('documentChapters.instructions')}</summary>
            <label htmlFor={`${id}-instructions`} className="sr-only">{t('documentChapters.instructions')}</label>
            <textarea id={`${id}-instructions`} value={draft.instructions} disabled={busy} rows={2} maxLength={4000}
              placeholder={t('documentChapters.instructionsPlaceholder')} className="document-chapter-input text-control"
              onChange={event => persist({ ...draft, instructions: event.target.value })} />
            <p className="text-meta text-ink-muted">{t('documentChapters.aiHint')}</p>
          </details>
          {progress && <p role="status" className="document-chapter-status text-control"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            {t(progress.stage === 'read' ? 'documentChapters.reading' : 'documentChapters.recognizing')}
            {progress.total > 0 && <span className="tabular-nums">{progress.done} / {progress.total}</span>}
          </p>}
          {error && <p role="alert" className="document-chapter-warning text-control">{t(error)}</p>}
          {!error && notice && <p role="status" className="text-control text-ink-muted">{t(notice)}</p>}
          {!!validation.length && <p role="alert" className="document-chapter-warning text-control">{t('documentChapters.invalidRange')}</p>}
        </section>
        <div className="document-chapter-workspace">
          <section className="document-chapter-list-pane" aria-label={t('documentChapters.list')}>
            <div className="document-chapter-list-heading">
              <h3 className="text-title font-semibold">{t('documentChapters.list')}</h3>
              <span className="text-meta text-ink-muted">{fmt(t('documentChapters.count'), { count: enabledCount })}</span>
              <button type="button" className="document-chapter-icon" onClick={addChapter} disabled={busy || !outline?.blocks.length}
                aria-label={t('documentChapters.add')} data-document-chapter-add><Plus size={16} aria-hidden="true" /></button>
            </div>
            {!sorted.length && <p className="document-chapter-empty text-control text-ink-muted">{t(outline?.blocks.length ? 'documentChapters.noHeadings' : 'documentChapters.empty')}</p>}
            <ul className="document-chapter-list">
              {sorted.map(chapter => <li key={chapter.id} data-document-chapter-row={chapter.id} data-selected={selectedId === chapter.id || undefined}>
                <input type="checkbox" checked={chapter.enabled !== false} disabled={busy}
                  aria-label={fmt(t('documentChapters.enable'), { title: chapter.title || t('documentChapters.untitled') })}
                  onChange={event => patchChapter(chapter.id, { enabled: event.target.checked })} />
                <button type="button" onClick={() => setSelectedId(chapter.id)} aria-current={selectedId === chapter.id ? 'true' : undefined}
                  style={{ paddingInlineStart: `${Math.min(5, Math.max(0, chapter.depth - 1)) * 12}px` }}>
                  <span className="document-chapter-list-title text-control">{chapter.title || t('documentChapters.untitled')}</span>
                  <span className="text-meta text-ink-muted">{fmt(t('documentChapters.level'), { level: chapter.depth })} · {t(`documentChapters.source.${chapter.source}`)}
                    {chapter.confidence !== undefined && ` · ${Math.round(chapter.confidence * 100)}%`}</span>
                  {chapter.confidence !== undefined && chapter.confidence < .8 && <span className="text-meta text-ink-muted">{t('documentChapters.needsReview')}</span>}
                </button>
              </li>)}
            </ul>
          </section>
          <section className="document-chapter-detail" aria-label={t('documentChapters.edit')}>
            {selected && outline ? <>
              <div className="document-chapter-detail-heading">
                <h3 className="text-title font-semibold">{t('documentChapters.edit')}</h3>
                <button type="button" onClick={removeChapter} disabled={busy} className="document-chapter-icon object-action-danger"
                  aria-label={fmt(t('documentChapters.remove'), { title: selected.title })} data-document-chapter-remove><Trash2 size={15} aria-hidden="true" /></button>
              </div>
              {selected.confidence !== undefined && selected.confidence < .8 && <p className="text-control text-ink-muted">{t('documentChapters.reviewRangeHint')}</p>}
              <label className="document-chapter-field text-control">{t('documentChapters.chapterTitle')}
                <input type="text" value={selected.title} disabled={busy} className="document-chapter-input text-control" data-document-chapter-title
                  onChange={event => patchChapter(selected.id, { title: event.target.value })} />
              </label>
              <label className="document-chapter-field text-control">{t('documentChapters.depth')}
                <select value={selected.depth} disabled={busy} className="document-chapter-input text-control" data-document-chapter-depth
                  onChange={event => patchChapter(selected.id, { depth: Number(event.target.value) })}>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(level => <option value={level} key={level}>{fmt(t('documentChapters.level'), { level })}</option>)}
                </select>
              </label>
              <label className="document-chapter-display-single text-control"><input type="checkbox" checked={!selected.hidden} disabled={busy}
                onChange={event => patchChapter(selected.id, { hidden: !event.target.checked }, false)} data-document-chapter-visible />{t('documentChapters.showChapter')}</label>
              <DocumentBlockPicker key={`start-${selected.id}`} label={t('documentChapters.start')} blocks={outline.blocks} value={selected.startBlockId}
                onChange={startBlockId => patchChapter(selected.id, { startBlockId })} disabled={busy} />
              <DocumentBlockPicker key={`end-${selected.id}`} label={t('documentChapters.end')} blocks={outline.blocks} value={selected.endBlockId ?? ''}
                onChange={endBlockId => patchChapter(selected.id, { endBlockId: endBlockId || undefined })} automatic disabled={busy} />
              <p className="text-meta text-ink-muted">{t('documentChapters.rangeHint')}</p>
              {currentRange && <section className="document-chapter-excerpt" aria-label={t('documentChapters.preview')}>
                <h4 className="text-control font-medium">{t(selected.enabled === false ? 'documentChapters.previewPending' : 'documentChapters.preview')}</h4>
                <p className="text-meta text-ink-muted">{fmt(t('documentChapters.rangeSummary'), { start: currentRange.startBlock + 1, end: currentRange.endBlock, count: currentRange.text.length })}</p>
                <pre className="text-body" data-document-chapter-excerpt>{currentRange.text}</pre>
              </section>}
            </> : <p className="document-chapter-empty text-control text-ink-muted">{t('documentChapters.selectHint')}</p>}
          </section>
        </div>
      </div>
      <footer className="document-chapter-footer">
        <p id={`${id}-apply-hint`} className="text-meta text-ink-muted" role={nodeData?.isLoading ? 'status' : undefined}
          data-document-chapter-apply-hint>{t(nodeData?.isLoading ? 'documentChapters.applyAfterGeneration' : 'documentChapters.draftHint')}</p>
        <div className="document-chapter-actions">
          <button type="button" onClick={discard} disabled={busy} className="document-chapter-action" data-document-chapter-discard>{t('documentChapters.discard')}</button>
          <button type="button" onClick={apply} disabled={busy || !!nodeData?.isLoading || !outline || stale || conflict || !!validation.length}
            aria-describedby={`${id}-apply-hint`}
            className="document-chapter-action document-chapter-action-primary" data-document-chapter-apply>{t('documentChapters.apply')}</button>
        </div>
      </footer>
    </div>
  </div>, document.body);
}
