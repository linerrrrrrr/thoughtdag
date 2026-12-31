import { useState, useRef, useEffect, useMemo, useId } from 'react';
import { createTodo, selectedTodoFiles, setTodoLayout } from '../lib/todo-canvas';
import { fitTopicWidth } from '../lib/mind-map';
import { nodeKindIcons } from '../lib/content-icons';
import { Archive, ClipboardList, Files, FileDown, FoldVertical, Highlighter, Layers, Minus, Plus, Proportions, Trash2, UnfoldHorizontal, UnfoldVertical } from 'lucide-react';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { currentHighlights } from '../lib/question-passages';
import { isRunnableKind, type ThoughtNode } from '../types';
import { confirmDeletion, useUiStore } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { effectiveNodeGeometry, nextRatioOrientation, nodeAspectRatios, nodeGeometryMinimum, type NodeGeometryPatch } from '../lib/node-geometry';
import { pixelDimension } from '../lib/node-content-height';
import { updateSummaries } from '../lib/ladder-reselect';
import { selectionMarkdown, downloadMarkdown } from '../lib/export';
import { isImeComposing } from '../utils';
import { useT, fmt } from '../i18n';
import SelectionArrangeMenu, { type ViewportRectGetter } from './SelectionArrangeMenu';
import FrameSettings, { FrameObjectActions, FrameSelectionActions } from './FrameSettings';
import { getNodeDisplayName, getNodeNameSource } from '../lib/node-display-name';
import { useSessionDraft } from '../lib/use-session-draft';
import { useSelectionDraftBoundary } from '../lib/selection-panel-context';
import type { CanvasSelection } from '../lib/canvas-selection';
import { runnableDeletionReady } from '../lib/runnable-deletion';
import { confirmNodeDeletion } from '../lib/node-deletion';
import MindMapProperties from './MindMapProperties';
import CanvasLayoutChoices from './CanvasLayoutChoices';

type PendingAction = 'merge' | 'mergeDelete' | 'weave' | null;
type GeometryField = 'width' | 'height' | 'x' | 'y';
type GeometryDraft = Partial<Record<GeometryField, string>>;
const fieldLabels = { width: 'format.width', height: 'format.height', x: 'format.x', y: 'format.y' } as const;
const numericText = (value: number) => String(Math.round(value * 100) / 100);
const buttonClass = 'min-h-8 px-2.5 rounded-control text-control text-ink-muted hover:bg-wash transition-colors flex items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 when-unavailable';
const sizeActionClass = 'grid place-items-center min-h-8 px-2 rounded-control border border-line text-control text-ink-muted hover:bg-wash hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';
const sizeActionLabel = 'flex items-center gap-1.5';
const presetActionClass = `${sizeActionClass} whitespace-nowrap @max-[16.5rem]:px-1 @max-[16.5rem]:[&_svg]:hidden`;

/** One reversible edit boundary: Tab moves between fields without committing. */
function GeometryEditor({ selectedNodes, allowPosition }: { selectedNodes: ThoughtNode[]; allowPosition: boolean }) {
  const t = useT();
  const project = useProjects(state => state.activeId);
  const editor = useRef<HTMLDivElement>(null);
  const lock = useRef<HTMLInputElement>(null);
  const kind = selectedNodes[0]?.data.stepKind === 'frame' ? 'frames' : 'nodes';
  const hasTopics = selectedNodes.some(node => node.data.mindMap);
  const onlyTopics = selectedNodes.every(node => node.data.mindMap);
  const canEditHeight = selectedNodes.every(({ data: { mindMap } }) => !mindMap || (mindMap.body && !mindMap.bodyFolded));
  // A hidden height draft must not change a folded title's padding.
  const draftKey = `selection-geometry:${project}:${kind}:${JSON.stringify(selectedNodes.map(node => node.id).sort())}${canEditHeight ? '' : ':width-only'}`;
  const [draftText, setDraftText] = useSessionDraft(draftKey, '{}');
  const draft = useMemo<GeometryDraft>(() => {
    try {
      const value = JSON.parse(draftText);
      if (!value || typeof value !== 'object') return {};
      return Object.fromEntries(Object.entries(value).filter(([key, text]) => key in fieldLabels && typeof text === 'string'));
    } catch { return {}; }
  }, [draftText]);
  const [editing, setEditing] = useState(false);
  const [fieldError, setError] = useState<{ field: GeometryField; message: string } | null>(null);
  const error = fieldError && draft[fieldError.field] !== undefined ? fieldError : null;
  const errorId = useId();
  const lockedCount = selectedNodes.filter(node => !node.data.mindMap && node.data.lockAspectRatio).length;
  const mixedLock = lockedCount > 0 && lockedCount < selectedNodes.length;
  const anyLocked = lockedCount > 0;
  const allLocked = lockedCount === selectedNodes.length;
  const fitCount = draft.height === undefined ? selectedNodes.filter(node => node.data.fitContentHeight).length : 0;
  const fitted = fitCount === selectedNodes.length;
  const previous = fitted && selectedNodes.length === 1 ? selectedNodes[0].data.heightBeforeFit : undefined;
  const previousHeight = previous?.height ?? pixelDimension(previous?.styleHeight);
  const conversation = selectedNodes.every(node => !node.data.stepKind);
  const FitIcon = fitted ? FoldVertical : UnfoldVertical;
  const fitHint = selectedNodes.every(node => isRunnableKind(node.data.stepKind)) ? 'format.fitCode'
    : conversation ? 'format.fitAnswerHint' : 'format.fitContent';
  const dirty = Object.keys(draft).length > 0;
  const canEditPosition = allowPosition && selectedNodes.length === 1;
  const geometries = selectedNodes.map(effectiveNodeGeometry);
  useEffect(() => { if (lock.current) lock.current.indeterminate = mixedLock; }, [mixedLock]);

  const minimum = (field: 'width' | 'height') => Math.ceil(Math.max(...selectedNodes.map((node, index) => {
    const min = nodeGeometryMinimum(node);
    const size = geometries[index];
    if (node.data.mindMap || !node.data.lockAspectRatio) return min[field];
    return field === 'width' ? Math.max(min.width, min.height * size.width / size.height) : Math.max(min.height, min.width * size.height / size.width);
  })) * 100) / 100;
  const cancel = () => { useUiStore.getState().setDraft(draftKey, ''); setEditing(false); setError(null); };
  useSelectionDraftBoundary(dirty, cancel);
  const parsedDraft = (): Partial<Record<GeometryField, number>> | null => {
    const patch: Partial<Record<GeometryField, number>> = {};
    for (const field of Object.keys(draft) as GeometryField[]) {
      const value = Number(draft[field]);
      if (!draft[field]?.trim() || !Number.isFinite(value)) {
        setError({ field, message: t('format.invalidNumber') });
        return null;
      }
      if (field === 'width' || field === 'height') {
        const min = minimum(field);
        if (value <= 0 || value < min) {
          setError({ field, message: min > 0
            ? fmt(t('format.minimum'), { field: t(fieldLabels[field]), n: min })
            : fmt(t('format.positive'), { field: t(fieldLabels[field]) }) });
          return null;
        }
      }
      patch[field] = value;
    }
    return patch;
  };
  const commit = (action?: NodeGeometryPatch | 'fitTopicWidth') => {
    const patch = parsedDraft();
    if (!patch) { setEditing(false); return; }
    const ids = selectedNodes.map(node => node.id);
    if (action === 'fitTopicWidth') fitTopicWidth(ids, dirty ? patch : undefined);
    else {
      // Apply valid fields under the previous ratio before the action, in one undo step.
      const edits: NodeGeometryPatch[] = dirty ? [patch] : [];
      if (action) edits.push(action);
      if (edits.length) useStore.getState().setSelectionGeometry(ids, edits);
    }
    cancel();
  };
  const dismiss = useInlineEditDismiss({ active: editing, ref: editor, onOutside: commit, onCancel: cancel });
  const displayFor = (field: GeometryField): { value: string; placeholder?: string } => {
    if (draft[field] !== undefined) return { value: draft[field] };
    const values = selectedNodes.map((node, index) => {
      const size = geometries[index];
      if (field === 'x' || field === 'y') return node.position[field];
      const other = field === 'width' ? 'height' : 'width';
      const otherDraft = draft[other];
      if (!node.data.mindMap && node.data.lockAspectRatio && otherDraft?.trim() && Number.isFinite(Number(otherDraft))) {
        return Number(otherDraft) * size[field] / size[other];
      }
      if (field === 'height' && node.data.mindMap?.canvasHeight != null) return node.data.mindMap.canvasHeight;
      return size[field];
    });
    if (values.every(value => Math.abs(value - values[0]) < 0.01)) return { value: numericText(values[0]) };
    // A range describes the selection; only an entered number becomes a draft.
    return { value: '', placeholder: `${numericText(Math.min(...values))}~${numericText(Math.max(...values))}` };
  };
  const changeField = (name: GeometryField, text: string) => {
    setEditing(true);
    setError(null);
    const next = { ...draft, [name]: text };
    // With a locked ratio, the most recently edited axis drives size.
    if (anyLocked && name === 'width') delete next.height;
    if (anyLocked && name === 'height') delete next.width;
    setDraftText(JSON.stringify(next));
  };
  const field = (name: GeometryField) => {
    const dimension = name === 'width' || name === 'height';
    const display = displayFor(name);
    // A natural overview measurement varies with the camera. It is not the
    // working height that this field edits. Keep the measurement for nudges.
    const automatic = name === 'height' && kind === 'nodes' && selectedNodes.length === 1
      && !anyLocked && draft.height === undefined && selectedNodes[0].height == null && selectedNodes[0].data.mindMap?.canvasHeight == null
      && pixelDimension(selectedNodes[0].style?.height) === undefined;
    const value = display.value.trim() ? Number(display.value) : NaN;
    const min = dimension ? minimum(name) : -Infinity;
    const valid = Number.isFinite(value) && value > 0 && value >= min;
    const stepMin = min || Math.min(1, value);
    const step = (delta: number) => {
      if (!valid) return;
      const next = Math.max(stepMin, value + delta);
      if (next !== value) changeField(name, numericText(next));
    };
    const id = `${errorId}-${name}`;
    return <div className={dimension
      ? 'grid min-w-0 grid-cols-[auto_minmax(0,13rem)] items-center justify-between gap-2' : 'min-w-0 space-y-1.5'}>
      <label htmlFor={id} className="block text-control text-ink-muted">
        {t(name === 'height' && conversation ? 'format.readingHeight' : fieldLabels[name])}
      </label>
      <div data-editor-frame="field" className="flex min-w-0 items-center h-9 p-0">
        <input data-editor="embedded" id={id} type="text" inputMode="decimal" data-node-format-field={name}
          {...automatic ? { value: '', placeholder: t(fitted ? 'format.fitHeight' : 'format.automaticHeight') } : display} autoComplete="off"
          aria-invalid={error?.field === name ? true : undefined}
          aria-describedby={error?.field === name ? errorId : undefined}
          aria-keyshortcuts={dimension ? 'ArrowUp ArrowDown Shift+ArrowUp Shift+ArrowDown' : undefined}
          onFocus={() => setEditing(true)}
          onChange={event => changeField(name, event.target.value)}
          onKeyDown={event => {
            if (isImeComposing(event)) return;
            if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); }
            if (dimension && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.altKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault(); event.stopPropagation();
              step((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1));
            }
          }}
          className="flex-1 h-full px-2 tabular-nums" />
        {!automatic && <label htmlFor={id} data-cursor="text" className="flex h-full items-center pr-2 text-control text-ink-faint select-none" aria-hidden="true">px</label>}
        {dimension && <div className="flex h-full shrink-0 items-center border-l border-line px-0.5">
          {([-1, 1] as const).map(delta => {
            const label = fmt(t(delta < 0 ? 'format.decrease' : 'format.increase'), { field: t(fieldLabels[name]) });
            const Icon = delta < 0 ? Minus : Plus;
            return <button key={delta} type="button" aria-label={label}
              disabled={!valid || (delta < 0 && value <= stepMin)}
              onClick={event => {
                step(delta);
                // After a pointer nudge, arrows and Enter still operate on the number.
                if (event.detail > 0) document.getElementById(id)?.focus({ preventScroll: true });
              }}
              className="grid size-8 place-items-center rounded-control text-ink-muted enabled:hover:bg-wash enabled:hover:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-40">
              <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>;
          })}
        </div>}
      </div>
    </div>;
  };

  return <div ref={editor} onBlur={dismiss.onBlur} data-node-format-geometry>
    <section className="px-4 py-3 space-y-3" aria-label={t('format.size')}>
      <h3 className="text-title font-semibold text-ink">{t('format.size')}</h3>
      <div className="grid gap-3">{field('width')}{canEditHeight && field('height')}</div>
      {error && (error.field === 'width' || error.field === 'height') &&
        <p id={errorId} className="text-control text-danger" role="alert">{error.message}</p>}
      {onlyTopics && <div className={canEditHeight ? 'grid grid-cols-2 gap-2' : 'grid'}>
        <button type="button" className={sizeActionClass} data-topic-fit onClick={() => commit('fitTopicWidth')}>
          <span className={sizeActionLabel}><UnfoldHorizontal size={14} aria-hidden="true" />{t('map.fitWidth')}</span>
        </button>
        {canEditHeight && <button type="button" className={`${sizeActionClass} disabled:opacity-40`} data-topic-auto-height
          disabled={draft.height === undefined && !selectedNodes.some(node => node.data.mindMap?.canvasHeight != null)}
          onClick={() => commit({ autoHeight: true })}>
          <span className={sizeActionLabel}><UnfoldVertical size={14} aria-hidden="true" />{t('map.autoHeight')}</span>
        </button>}
      </div>}
      {!hasTopics && <label data-cursor="action" className="flex items-center gap-2 text-control text-ink-muted w-fit min-h-6">
        <input ref={lock} type="checkbox" checked={allLocked} aria-checked={mixedLock ? 'mixed' : allLocked} data-node-format-lock
          onChange={event => commit({ lockAspectRatio: event.target.checked })}
          className="h-3.5 w-3.5 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
        {t('format.lockAspectRatio')}
      </label>}
      {kind === 'nodes' && !hasTopics && <div className="@container grid grid-cols-[5fr_5fr_4fr] gap-2">
        {(['goldenRatio', 'pairedGoldenRatio'] as const).map(heightPreset => {
          const orientation = nextRatioOrientation(selectedNodes, heightPreset);
          const portrait = orientation === 'portrait';
          const ratio = nodeAspectRatios[heightPreset];
          const label = ratio.toFixed(3);
          const hint = fmt(t(portrait ? 'format.portraitRatioHint' : 'format.landscapeRatioHint'), { short: (1 / ratio).toFixed(3) });
          return <button key={heightPreset} type="button" className={presetActionClass} data-node-format-golden-ratio={label}
            data-tooltip={hint} aria-description={hint} onClick={() => commit({ heightPreset, orientation })}>
            <span className={sizeActionLabel}>
              <Proportions size={14} strokeWidth={1.75} aria-hidden="true" className={portrait ? 'rotate-90' : undefined} />{label}
            </span>
          </button>;
        })}
        <button type="button" data-node-format-fit-content aria-pressed={fitCount && !fitted ? 'mixed' : fitted}
          className={`${presetActionClass} aria-pressed:bg-[var(--panel-selection)] aria-pressed:text-[color:var(--panel-selection-ink)]`}
          data-tooltip={fitted ? selectedNodes.length > 1 ? t('format.restoreIndividualHeights')
            : previousHeight === undefined ? t('format.restoreAutoHeight')
            : fmt(t('format.restoreFixedHeight'), { n: numericText(previousHeight) })
            : t(fitHint)}
          onClick={() => commit({ heightPreset: 'toggleFit' })}>
          <span className={sizeActionLabel}>
            <FitIcon size={14} strokeWidth={1.75} aria-hidden="true" />{t('format.fitHeight')}
          </span>
        </button>
      </div>}
    </section>
    {canEditPosition && <section className="px-4 py-3 border-t border-line space-y-3" aria-label={t('format.position')}>
      <h3 className="text-title font-semibold text-ink">{t('format.position')}</h3>
      <div className="grid grid-cols-2 gap-3">{field('x')}{field('y')}</div>
      {error && (error.field === 'x' || error.field === 'y') &&
        <p id={errorId} className="text-control text-danger" role="alert">{error.message}</p>}
    </section>}
  </div>;
}

export function TodoProperties({ nodes }: { nodes: ThoughtNode[] }) {
  const t = useT();
  const stacked = !!nodes[0].data.todo?.stacked;
  const mixed = nodes.some(node => !!node.data.todo?.stacked !== stacked);
  const tasks = nodes.flatMap(node => node.data.todo?.groups.flatMap(group => group.items) ?? []);
  return <section className="px-4 py-3 border-t border-line space-y-3" data-todo-properties aria-label={t('todo.list')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-title font-semibold text-ink">{t('todo.list')}</h3>
      <span className="text-control tabular-nums text-ink-muted">{tasks.length
        ? fmt(t('todo.completed'), { done: tasks.filter(item => item.done).length, total: tasks.length })
        : t('todo.emptyList')}</span>
    </div>
    <CanvasLayoutChoices label={mixed ? `${t('todo.layout')} · ${t('format.mixed')}` : t('todo.layout')}
      value={mixed ? '' : stacked ? 'stack' : 'split'} optionMarker="data-todo-layout"
      choices={[{ value: 'split', label: t('todo.layoutSplit') }, { value: 'stack', label: t('todo.layoutStack') }]}
      onChange={value => setTodoLayout(nodes.map(node => node.id), value === 'stack')} />
  </section>;
}

export default function SelectionToolbar({ selection, getViewportRect }: { selection: CanvasSelection; getViewportRect: ViewportRectGetter }) {
  const { batchMergeSummarize, weaveHighlights, setArchived, duplicateSelection } = useStore.getState();
  const project = useProjects(state => state.activeId);
  const t = useT();
  const [pending, setPending] = useState<PendingAction>(null);
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmingMerge = useRef(false);
  const contentEditor = useRef<HTMLDivElement>(null);
  const { nodes: contentNodes, frames } = selection;
  const contentIds = contentNodes.map(node => node.id);
  const hasReferences = contentNodes.length > 1 && selectedTodoFiles(contentNodes, contentIds).length > 0;
  const selectionKey = JSON.stringify([project, [...contentIds].sort()]);
  const frameKey = JSON.stringify([project, frames.map(frame => frame.id).sort()]);
  const draftKey = (action: Exclude<PendingAction, null>) => `selection-action:${selectionKey}:${action}`;
  const cancelInput = () => {
    if (pending) useUiStore.getState().setDraft(draftKey(pending), '');
    setPending(null); setInput('');
  };
  const dismiss = useInlineEditDismiss({ active: pending !== null, ref: contentEditor, onOutside: () => setPending(null), onCancel: cancelInput,
    ignoreFocusOutside: () => confirmingMerge.current });
  useEffect(() => { if (pending) inputRef.current?.focus(); }, [pending]);
  const [prevSelectionKey, setPrevSelectionKey] = useState(selectionKey);
  if (prevSelectionKey !== selectionKey) {
    setPrevSelectionKey(selectionKey);
    setPending(null); setInput('');
  }

  if (!contentNodes.length && !frames.length) return null;
  const sharedArrangement = contentNodes.length > 0 && frames.length > 0;
  const showScope = sharedArrangement || selection.edges.length > 0;
  const nodeScope = fmt(t('selection.nodesSelected'), { n: contentNodes.length });
  const frameScope = fmt(t('selection.framesSelected'), { n: frames.length });
  const singleNode = contentNodes.length === 1 ? contentNodes[0] : undefined;
  const hasTopics = contentNodes.some(node => node.data.mindMap);
  const hasFolders = contentNodes.some(node => node.data.stepKind === 'folder');
  const onlyTopics = hasTopics && contentNodes.every(node => node.data.mindMap);
  const onlyTodos = contentNodes.every(node => node.data.stepKind === 'todo');
  const summaryIds = contentNodes.filter(node => node.data.stepKind !== 'todo').map(node => node.id);
  const title = singleNode?.data.mindMap ? singleNode.data.question
    : singleNode?.data.stepKind === 'todo' ? singleNode.data.displayName || t('todo.untitled') : undefined;
  const name = title ?? (singleNode ? getNodeDisplayName(singleNode.data, t('ctx.unnamedNode')) : '');
  const fullName = title ?? (singleNode ? getNodeNameSource(singleNode.data, name) : '');
  const totalTokens = contentNodes.reduce((sum, node) => sum + (node.data.tokenCount || 0), 0);
  const allHighlights = contentNodes.flatMap(node => currentHighlights(node.data));
  const run = async () => {
    if (!contentIds.length || confirmingMerge.current) return;
    const text = input.trim();
    if (pending === 'mergeDelete') {
      const editor = inputRef.current;
      const current = () => editor && editor === inputRef.current && editor.value.trim() === text
        && useProjects.getState().activeId === project && !useProjects.getState().switching;
      confirmingMerge.current = true;
      try {
        const confirmed = await confirmDeletion({ title: t('toolbar.mergeDelete'),
          message: fmt(t('toolbar.mergeDeleteConfirm'), { n: contentIds.length }),
          confirmLabel: t('toolbar.mergeDelete') });
        if (!confirmed || !current() || !await runnableDeletionReady(contentIds) || !current()) return;
      } finally {
        confirmingMerge.current = false;
      }
    }
    if (pending === 'merge') batchMergeSummarize(contentIds, false, text || undefined);
    else if (pending === 'mergeDelete') batchMergeSummarize(contentIds, true, text || undefined);
    else if (pending === 'weave') void weaveHighlights(contentIds, text || undefined);
    if (pending) useUiStore.getState().setDraft(draftKey(pending), '');
    setPending(null); setInput('');
  };
  const toggle = (action: Exclude<PendingAction, null>) => {
    setPending(pending === action ? null : action);
    setInput(useUiStore.getState().drafts[draftKey(action)] ?? '');
  };
  const actionClass = (action: Exclude<PendingAction, null>) => `${buttonClass} ${pending === action ? 'bg-accent/10 text-accent' : ''}`;

  const geometry = <GeometryEditor key={selectionKey} selectedNodes={contentNodes} allowPosition={contentNodes.length === 1} />;
  const arrange = <section className={`px-4 py-3 space-y-3 border-line ${sharedArrangement ? 'border-b' : 'border-t'}`} aria-label={t('format.arrange')}>
    <h3 className="text-title font-semibold">{t('format.arrange')}</h3>
    <div className="[&>div]:w-full [&>div]:ml-0 [&>div>button]:flex-1 [&>div>button]:justify-center [&>div>button]:border [&>div>button]:border-line [&>div>button]:bg-card [&>div>button:hover]:bg-wash">
      <SelectionArrangeMenu ids={[...contentIds, ...frames.map(frame => frame.id)]} getViewportRect={getViewportRect} />
    </div>
  </section>;
  return <div data-node-format-panel data-node-format-scroll>
    {sharedArrangement && arrange}
    {frames.length > 0 && <FrameSelectionActions frames={frames} nodeIds={contentIds} />}
    {contentNodes.length > 0 && <section data-selection-section="nodes" aria-label={nodeScope}>
      {(showScope || singleNode) && <div className="px-4 pt-3 space-y-1">
        {showScope && <h3 className="text-title font-semibold text-ink">{nodeScope}</h3>}
        {singleNode && <p className="text-control text-ink-muted truncate" data-format-node-name
          data-tooltip={fullName} data-tooltip-overflow={fullName === name || undefined}>
          {name}
        </p>}
      </div>}
      {geometry}
      {!sharedArrangement && arrange}
      {onlyTopics && <MindMapProperties nodes={contentNodes} />}
      {onlyTodos && <TodoProperties nodes={contentNodes} />}
      {!hasTopics && !hasFolders && <div ref={contentEditor} onBlur={dismiss.onBlur} className="border-t border-line">
        <div className="flex items-center gap-2 px-4 py-3 text-control text-ink-muted" data-node-format-content>
          <h3 className="text-title font-semibold text-ink">{t('format.contentActions')}</h3>
          <span className="ml-auto tabular-nums">{fmt(t('toolbar.tokens'), { n: totalTokens })}</span>
        </div>
        <div className="px-2 pb-3 space-y-2">
          {hasReferences && <button type="button" className={buttonClass} data-create-todo-from-selection
            onClick={() => createTodo(undefined, contentIds)}>
            <nodeKindIcons.todo size={14} className="shrink-0" />{t('todo.fromFiles')}
          </button>}
          <div className="grid grid-cols-2 gap-1">
            <button type="button" onClick={() => toggle('merge')} disabled={contentIds.length < 2} className={actionClass('merge')} ><ClipboardList size={14} className="shrink-0" />{t('toolbar.mergeSummary')}</button>
            <button type="button" onClick={() => toggle('mergeDelete')} disabled={contentIds.length < 2} className={actionClass('mergeDelete')} ><ClipboardList size={14} className="shrink-0" />{t('toolbar.mergeDelete')}</button>
            {allHighlights.length > 0 && <button type="button" onClick={() => toggle('weave')} className={actionClass('weave')} ><Highlighter size={14} className="shrink-0" />{t('toolbar.weave')}</button>}
            <button type="button" onClick={() => setArchived(contentIds, true)} disabled={!contentIds.length} className={buttonClass} ><Archive size={14} className="shrink-0" />{t('archive.label')}</button>
            {!!summaryIds.length && <button type="button" onClick={() => { void updateSummaries(summaryIds); }} className={buttonClass} data-batch-reselect><Layers size={14} className="shrink-0" />{t('toolbar.reselectLadders')}</button>}
          </div>
          {pending && <div className="px-2 space-y-2">
            <input data-editor="field" ref={inputRef} type="text" value={input}
              onChange={event => { setInput(event.target.value); useUiStore.getState().setDraft(draftKey(pending), event.target.value, true); }}
              onKeyDown={event => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); run(); } }}
              aria-label={t('toolbar.intentPlaceholder')}
              placeholder={t('toolbar.intentPlaceholder')}
              className="w-full min-w-0" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={cancelInput} className={buttonClass}>{t('common.cancel')}</button>
              <button type="button" onClick={run} disabled={!contentIds.length}
                data-button="primary">{t('common.go')}</button>
            </div>
          </div>}
        </div>
      </div>}
      <footer className="border-t border-line px-2 py-2 flex flex-wrap gap-1 [&>button]:px-2 [&>button]:gap-1.5 [&_svg]:shrink-0">
        <button type="button" onClick={() => duplicateSelection(contentIds)} className={buttonClass} ><Files size={14} strokeWidth={1.75} />{t('common.duplicate')}</button>
        {!hasFolders && <button type="button" onClick={() => downloadMarkdown(selectionMarkdown(contentIds))} className={buttonClass} aria-label={t('toolbar.exportTitle')} data-tooltip={t('toolbar.exportTitle')}><FileDown size={14} strokeWidth={1.75} />{t('common.export')}</button>}
        <button type="button" data-selection-delete-nodes onClick={() => { void confirmNodeDeletion({ nodeIds: contentIds }); }}
          className={`${buttonClass} ml-auto object-action-danger`} aria-label={t('confirm.deleteNodesTitle')}><Trash2 size={14} strokeWidth={1.75} />{t('common.delete')}</button>
      </footer>
    </section>}
    {frames.length > 0 && <section data-selection-section="frames" className={contentNodes.length ? 'border-t border-line' : undefined}
      aria-label={frameScope}>
      {showScope && <h3 className="px-4 pt-3 text-title font-semibold text-ink">{frameScope}</h3>}
      <FrameSettings key={frameKey} frames={frames}>
        <GeometryEditor key={frameKey} selectedNodes={frames} allowPosition={frames.length === 1} />
        {!sharedArrangement && arrange}
      </FrameSettings>
      <FrameObjectActions frames={frames} />
    </section>}
  </div>;
}
