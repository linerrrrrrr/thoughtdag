import { useEffect, useRef, useState, type RefObject } from 'react';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, BookOpen, ChevronDown, ChevronRight, ClipboardCopy, Copy, ExternalLink, Files, GitFork, Layers, MessageCircle, Pencil, RefreshCw, Square, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { useUiStore, toast } from '../lib/ui-store';
import { nodeKindIcons } from '../lib/content-icons';
import { recapToMarkdown } from '../lib/recap';
import { updateSummaries } from '../lib/ladder-reselect';
import { useT, t as ti } from '../i18n';
import { getNodeDisplayName } from '../lib/node-display-name';
import { copyText } from '../lib/export';
import { isImeComposing } from '../utils';
import { NodeDetailControls } from './CanvasDetailControl';
import NodeDetailsButton from './NodeDetailsButton';
import NodeTokenUsage from './NodeTokenUsage';
import { screenToUi, uiViewport } from '../lib/ui-scale';
import { nodeHeaderFocusTarget } from '../lib/node-header-focus';
import { displayedCodexThreadId } from '../lib/codex-thread-link';
import { openOriginalCodexThread } from '../lib/source-navigation';
import { FolderInput } from 'lucide-react';
import { showFilePanel } from '../lib/canvas-files';
import { hasCanvasFileHost } from '../lib/canvas-file-layout';
import { isFileMaterial } from '../lib/node-files';
import { showQuestionBubble } from '../lib/question-presentation';
import { confirmRunnableNodeDeletion } from '../lib/runnable-deletion';
import { isRunnableKind } from '../types';
import { overviewRulerMarks } from '../lib/overview-ruler';
import { liveDocxRulerData } from '../lib/docx-ruler-data';

// Right-click on a node: the app's own context menu (same visual language
// as the toolbar's ⋯ menu). The browser menu stays available where it is
// genuinely useful — right-clicking selected TEXT is not intercepted
// (see the onNodeContextMenu guard in App).

export default function NodeContextMenu({ x, y, nodeId, onClose, header, conversationCanvas = true }: {
  x: number; y: number; nodeId: string; onClose: () => void;
  conversationCanvas?: boolean;
  header?: { trigger: RefObject<HTMLButtonElement | null>; card: RefObject<HTMLDivElement | null>; collapsed: boolean; toggleBody: () => void; canDelete: boolean };
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId));
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const commitRename = () => {
    const current = useStore.getState().nodes.find((n) => n.id === nodeId);
    if (!current || current.data.isLoading) return;
    const displayName = renameDraft.replace(/\s+/g, ' ').trim() || undefined;
    if (displayName !== current.data.displayName) {
      useStore.getState().pushHistory();
      useStore.setState((s) => ({ nodes: s.nodes.map((n) => n.id === nodeId ? { ...n, data: { ...n.data, displayName } } : n) }));
      useStore.getState().pushHistory();
    }
    onClose();
  };
  useDismissableLayer({ dismissOnFocusOutside: true, open: !!node, refs: header ? [ref, header.trigger] : [ref],
    restoreFocusRef: header && { get current() { return nodeHeaderFocusTarget(header.card.current); } },
    onDismiss: onClose });
  // Own focus before deferred outside-focus checks from the canvas settle.
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, [nodeId]);
  const renameDismiss = useInlineEditDismiss({ active: renaming, ref, onOutside: commitRename, onCancel: () => setRenaming(false) });

  if (!node) return null;
  const kind = node.data.stepKind;
  const threadId = displayedCodexThreadId(node.data);
  const isContent = !!kind; // Markdown / file / link / frame
  const hasResponse = !isContent && !!node.data.response && !node.data.isLoading;
  const nodeCode = node.data.nodeNumber ? `#${node.data.nodeNumber}` : '';
  const contentToCopy = isContent
    ? (kind === 'markdown' || kind === 'link' ? node.data.question : '')
    : node.data.response;
  const CopyContentIcon = isContent ? ClipboardCopy : Copy;
  const hasRulerControls = !!(node.data.overviewRulerHidden || node.data.overviewChaptersHidden
    || node.data.overviewHighlightsHidden || overviewRulerMarks(liveDocxRulerData(node.data)).length);

  const item = 'w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5';
  const icon = 'text-ink-faint shrink-0';
  const rulerCheckbox = 'shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  // Keep the menu inside the viewport (it renders at the pointer)
  const MENU_W = renaming ? 260 : 272;
  const MENU_H = (header ? 228 : renaming ? 190 : 640) + (hasRulerControls && !renaming ? 170 : 0);
  const viewport = uiViewport();
  const left = Math.max(8, Math.min(screenToUi(x), viewport.width - MENU_W - 8));
  const top = Math.max(8, Math.min(screenToUi(y), viewport.height - MENU_H - 8));

  const run = (fn: () => void) => () => { onClose(); fn(); };
  const files = hasCanvasFileHost() ? node.data.attachments?.filter(isFileMaterial) ?? [] : [];
  const fileActions = files.map(file => <button type="button" className={item} key={file.id} data-move-file={file.id}
    onClick={run(() => showFilePanel({ nodeId, attachmentId: file.id }))}>
    <FolderInput size={14} className={icon} /><span className="truncate">{files.length > 1 ? file.name + ' · ' : ''}{t('canvasFiles.move')}</span>
  </button>);
  const copy = (text: string) => run(() => {
    void copyText(text).catch(() => toast('error', ti('local.copyFailed')));
  });
  const remove = <button type="button"
    className="w-full text-left px-3 py-2 text-control object-action-danger transition-colors flex items-center gap-2.5"
    onClick={run(() => { void confirmRunnableNodeDeletion(nodeId); })}>
    <Trash2 size={14} strokeWidth={1.75} className="shrink-0" /> {t('common.delete')}
  </button>;
  const setRulerDisplay = (field: 'overviewRulerHidden' | 'overviewChaptersHidden' | 'overviewHighlightsHidden', visible: boolean) => {
    const store = useStore.getState();
    const current = store.nodes.find(item => item.id === nodeId);
    if (!current || !!current.data[field] === !visible) return;
    store.pushHistory();
    useStore.setState(state => ({ nodes: state.nodes.map(item => item.id === nodeId
      ? { ...item, data: { ...item.data, [field]: !visible } } : item) }));
    useStore.getState().pushHistory();
  };
  const rulerControls = hasRulerControls && <fieldset className="border-y border-line py-2 my-1">
    <legend className="px-3 text-meta text-ink-muted">{t('documentChapters.display')}</legend>
    <label className={item}>
      <input type="checkbox" className={rulerCheckbox} data-node-ruler-visible checked={!node.data.overviewRulerHidden}
        onChange={event => setRulerDisplay('overviewRulerHidden', event.target.checked)} />
      <span>{t('documentChapters.showRuler')}</span>
    </label>
    <label className={item + (node.data.overviewRulerHidden ? ' opacity-50' : '')}>
      <input type="checkbox" className={rulerCheckbox} data-node-chapters-visible checked={!node.data.overviewChaptersHidden}
        disabled={node.data.overviewRulerHidden}
        onChange={event => setRulerDisplay('overviewChaptersHidden', event.target.checked)} />
      <span>{t('documentChapters.showChapters')}</span>
    </label>
    <label className={item + (node.data.overviewRulerHidden ? ' opacity-50' : '')}>
      <input type="checkbox" className={rulerCheckbox} data-node-highlights-visible checked={!node.data.overviewHighlightsHidden}
        disabled={node.data.overviewRulerHidden}
        onChange={event => setRulerDisplay('overviewHighlightsHidden', event.target.checked)} />
      <span>{t('documentChapters.showHighlights')}</span>
    </label>
    <p className="px-3 pt-1 text-meta text-ink-faint">{t('documentChapters.displayHint')}</p>
  </fieldset>;

  return createPortal((
    <div ref={ref} tabIndex={-1} data-type-surface="portal" data-node-context-menu data-selection-menu data-node-header-overflow={header ? true : undefined}
      data-cursor="neutral" onBlur={renaming ? renameDismiss.onBlur : undefined}
      onPointerDown={header ? event => event.stopPropagation() : undefined}
      onMouseDown={header ? event => event.stopPropagation() : undefined}
      onFocus={header ? event => event.stopPropagation() : undefined}
      onKeyDown={header ? event => { if (event.key !== 'Escape') event.stopPropagation(); } : undefined}
      onKeyUp={header ? event => event.stopPropagation() : undefined}
      onClick={header ? event => event.stopPropagation() : undefined}
      className="fixed z-[70] bg-card border border-line rounded-overlay shadow-lg py-1 overflow-y-auto animate-fade-in" style={{ left, top, width: MENU_W, maxHeight: Math.max(0, viewport.height - top - 8) }}>
      {header ? <>
        <div className="px-3 py-2 border-b border-line"><NodeTokenUsage data={node.data} /></div>
        <button type="button" className={item} onClick={run(header.toggleBody)}>
          {header.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {t(header.collapsed ? 'node.expandCard' : 'node.collapseCard')}
        </button>
        <NodeDetailsButton nodeId={nodeId} label className={item + ' justify-start!'} onToggle={onClose} />
        {fileActions}
        {rulerControls}
        {node.data.isLoading && <button type="button" className={item} onClick={run(() => useStore.getState().stopGeneration(nodeId))}>
          <Square size={14} /> {t('actions.stop')}
        </button>}
        {header.canDelete && remove}
      </> : renaming ? (
        <form className="p-3 space-y-2.5" onSubmit={(e) => {
          e.preventDefault();
          commitRename();
        }}>
          <label htmlFor="node-display-name" className="block text-control font-medium text-ink">{t('ctx.rename')}</label>
          <input data-editor="field" id="node-display-name" data-node-rename value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault(); }}
            placeholder={getNodeDisplayName({ ...node.data, displayName: undefined }, t('ctx.unnamedNode'))}
            autoFocus maxLength={80} className="w-full" />
          <p className="editor-hint">{t('ctx.renameHint')}</p>
          <div className="editor-actions justify-end">
            <button type="button" data-editor-action="cancel" onClick={onClose}>{t('common.cancel')}</button>
            <button type="submit" data-editor-action="save" disabled={node.data.isLoading}>{t('common.save')}</button>
          </div>
        </form>
      ) : <>
      {kind !== 'frame' && <div className="px-3 py-2 border-b border-line mb-1"><NodeDetailControls nodeId={nodeId} /></div>}
      {rulerControls}
      {conversationCanvas && (!kind || kind === 'human' || kind === 'prompt') && (
        <button type="button" className={item} onClick={run(() => {
          const card = document.querySelector(`.react-flow__node[data-id="${CSS.escape(nodeId)}"] [data-node-overview-surface]`);
          showQuestionBubble(nodeId, !!card);
        })}>
          <MessageCircle size={14} strokeWidth={1.75} className={icon} /> {t('question.showBubble')}
        </button>
      )}
      {fileActions}
      {kind !== 'frame' && (
        <button className={`${item} disabled:opacity-50 when-unavailable`} disabled={node.data.isLoading}
          aria-description={node.data.isLoading ? t('ctx.renameBusy') : undefined}
          data-tooltip={node.data.isLoading ? t('ctx.renameBusy') : undefined}
          onClick={() => { setRenameDraft(node.data.displayName ?? ''); setRenaming(true); }} data-rename-node>
          <Pencil size={14} strokeWidth={1.75} className={icon} /> {t('ctx.rename')}
        </button>
      )}
      {(!isContent || isRunnableKind(kind)) && (
        <button className={item} onClick={run(() => {
          useUiStore.getState().setPanelOpen(true, nodeId);
        })}>
          <BookOpen size={14} strokeWidth={1.75} className={icon} /> {t('ctx.openPanel')}
        </button>
      )}
      {threadId && <button type="button" className={item} onClick={run(() => void openOriginalCodexThread(threadId))}>
        <ExternalLink size={14} strokeWidth={1.75} className={icon} /> {t('ctx.openCodexThread')}
      </button>}
      {hasResponse && (
        <button className={item} onClick={run(() => { void useStore.getState().rerunNode(nodeId); })}>
          <RefreshCw size={14} strokeWidth={1.75} className={icon} /> {t('ctx.rerun')}
        </button>
      )}
      {hasResponse && (
        <button className={item}  onClick={run(() => { void useStore.getState().regenerate(nodeId); })}>
          <GitFork size={14} strokeWidth={1.75} className={icon} /> {t('ctx.regenBranch')}
        </button>
      )}
      {hasResponse && (node.data.response?.length ?? 0) >= 400 && (
        <button className={item} onClick={run(() => { void updateSummaries([nodeId]); })} data-reselect-ladder>
          <Layers size={14} strokeWidth={1.75} className={icon} /> {t('ctx.reselectLadder')}
        </button>
      )}
      {hasResponse && (
        <button className={item} onClick={run(() => { void recapToMarkdown(nodeId); })}>
          <nodeKindIcons.markdown size={14} strokeWidth={1.75} className={icon} /> {t('continue.summarize')}
        </button>
      )}
      {nodeCode && (
        <button type="button" className={item} data-copy-node-number onClick={copy(nodeCode)}>
          <ClipboardCopy size={14} strokeWidth={1.75} className={icon} /> {t('ctx.copyNodeNumber')}
          <span className="ml-auto font-mono text-ink-muted">{nodeCode}</span>
        </button>
      )}
      {contentToCopy && (
        <button className={item} onClick={copy(contentToCopy)}>
          <CopyContentIcon size={14} strokeWidth={1.75} className={icon} /> {t(isContent ? 'ctx.copyContent' : 'actions.copyResponse')}
        </button>
      )}
      <button className={item} onClick={run(() => useStore.getState().duplicateNode(nodeId))}>
        <Files size={14} strokeWidth={1.75} className={icon} /> {t('common.duplicate')}
      </button>
      <button className={item} onClick={run(() => useStore.getState().setArchived([nodeId], !node.data.archived))}>
        {node.data.archived
          ? <ArchiveRestore size={14} strokeWidth={1.75} className={icon} />
          : <Archive size={14} strokeWidth={1.75} className={icon} />}
        {node.data.archived ? t('ctx.unarchive') : t('archive.label')}
      </button>
      <div className="h-px bg-line my-1" />
      {remove}
      </>}
    </div>
  ), document.body);
}
