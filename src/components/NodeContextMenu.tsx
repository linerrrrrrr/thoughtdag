import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, BookOpen, ChevronDown, ChevronRight, ClipboardCopy, Copy, ExternalLink, Files, GitFork, Layers, MessageCircle, Pencil, RefreshCw, Square, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { useUiStore, toast } from '../lib/ui-store';
import { nodeKindIcons } from '../lib/content-icons';
import { createTodo } from '../lib/todo-canvas';
import { todoFile } from '../lib/todo';
import { recapToMarkdown } from '../lib/recap';
import { updateSummaries } from '../lib/ladder-reselect';
import { useT, t as ti } from '../i18n';
import { getNodeDisplayName } from '../lib/node-display-name';
import { copyText } from '../lib/export';
import { isImeComposing } from '../utils';
import { NodeDetailControls } from './CanvasDetailControl';
import NodeDetailsButton from './NodeDetailsButton';
import { StructureEntry } from './StructureEntry';
import { SideChatMenu } from './side-chat/SideChatActions';
import { isViewerMode } from '../lib/viewer-mode';
import NodeTokenUsage from './NodeTokenUsage';
import { followAnchoredMenu, useContextMenuPosition } from '../lib/anchored-menu';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { nodeHeaderFocusTarget } from '../lib/node-header-focus';
import { displayedCodexThreadId } from '../lib/codex-thread-link';
import { openOriginalCodexThread } from '../lib/source-navigation';
import { FolderInput } from 'lucide-react';
import { showFilePanel } from '../lib/canvas-files';
import { hasCanvasFileHost } from '../lib/canvas-file-layout';
import { isFileMaterial } from '../lib/node-files';
import { showQuestionBubble } from '../lib/question-presentation';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { isStructuralEdge } from '../lib/graph';
import { isRunnableKind } from '../types';

// Right-click on a node: the app's own context menu (same visual language
// as the toolbar's ⋯ menu). The browser menu stays available where it is
// genuinely useful — right-clicking selected TEXT is not intercepted
// (see the onNodeContextMenu guard in App).

interface HeaderMenu {
  trigger: RefObject<HTMLButtonElement | null>;
  card: RefObject<HTMLDivElement | null>;
  menuId: string;
  keyboard: boolean;
  collapsed?: boolean;
  toggleBody?: () => void;
  onDetails?: () => void;
}

export default function NodeContextMenu({ x, y, nodeId, onClose, header }: {
  nodeId: string; onClose: () => void;
} & ({ x: number; y: number; header?: undefined } | { x?: never; y?: never; header: HeaderMenu })) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId));
  const [fullMaterial, setFullMaterial] = useState(false);
  // The point menu lives outside React Flow. Follow the actual representation,
  // including a detail change made while this menu is open.
  useLayoutEffect(() => {
    if (header || !node?.data.stepKind || node.data.stepKind === 'frame') return;
    const host = document.querySelector(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);
    if (!host) return;
    const sync = () => setFullMaterial(!!host.querySelector('[data-node-detail-level="full"]'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(host, { childList: true, subtree: true, attributeFilter: ['data-node-detail-level'] });
    return () => observer.disconnect();
  }, [header, nodeId, node?.data.stepKind]);
  const hasBranch = useStore(s => !header && node?.data.stepKind !== 'frame'
    && s.edges.some(edge => edge.source === nodeId && isStructuralEdge(edge)));
  const [renaming, setRenaming] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [collected, setCollected] = useState(false);
  const [usageHidden, setUsageHidden] = useState(false);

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
  useDismissableLayer({ dismissOnFocusOutside: true, dismissOnRightClickOutside: !header, open: !!node, refs: header ? [ref, header.trigger] : [ref],
    restoreFocusRef: header && { get current() { return nodeHeaderFocusTarget(header.card.current); } },
    onDismiss: onClose });
  // Only an open menu observes the header. Container queries decide which
  // commands need an overflow fallback as the canvas scales or resizes.
  const trigger = header?.trigger;
  const keyboard = header?.keyboard;
  useLayoutEffect(() => {
    const anchor = trigger?.current, menu = ref.current;
    if (!anchor || !menu) return;
    const main = anchor.closest('.node-header-main');
    const sync = () => {
      const hidden = (selector: string) => {
        const control = main?.querySelector(selector);
        return !!control && !control.getClientRects().length;
      };
      setCollected(hidden('[data-node-header-delete]'));
      setUsageHidden(hidden('[data-node-token-usage]'));
    };
    sync();
    const observer = new ResizeObserver(sync);
    if (main) observer.observe(main);
    const stop = followAnchoredMenu(anchor, menu, 'end');
    return () => { observer.disconnect(); stop(); };
  }, [trigger]);
  // Own focus before deferred outside-focus checks from the canvas settle.
  useEffect(() => {
    const menu = ref.current;
    const first = keyboard && menu?.querySelector<HTMLButtonElement>('[data-node-details]');
    (first || menu)?.focus({ preventScroll: true });
  }, [nodeId, keyboard]);
  const renameDismiss = useInlineEditDismiss({ active: renaming, ref, restoreFocusRef: renameButton,
    onOutside: commitRename, onCancel: () => setRenaming(false) });

  useContextMenuPosition(ref, node && !header ? { x, y } : null);

  if (!node) return null;
  const kind = node.data.stepKind;
  const threadId = displayedCodexThreadId(node.data);
  const isContent = !!kind; // Markdown / file / link / frame
  const hasResponse = !isContent && !!node.data.response && !node.data.isLoading;
  const nodeCode = node.data.nodeNumber ? `#${node.data.nodeNumber}` : '';
  const contentToCopy = isContent
    ? (kind === 'markdown' || kind === 'link' || kind === 'todo' ? node.data.question : '')
    : node.data.response;
  const CopyContentIcon = isContent ? ClipboardCopy : Copy;

  const item = 'w-full text-left px-3 py-2 text-control text-ink hover:bg-wash transition-colors flex items-center gap-2.5';
  const icon = 'text-ink-faint shrink-0';
  const fullCard = header ? !header.collapsed : !!kind && fullMaterial;
  const sideMenu = fullCard && !isViewerMode && !node.data.archived && !node.data.mindMap && kind !== 'frame' &&
    <SideChatMenu id={nodeId} item={item} canCreate={!node.data.isLoading && (!!kind || hasResponse)} cards={node.data.sideCards?.length} onClose={onClose} />;

  const run = (fn: () => void) => () => { onClose(); fn(); };
  const files = hasCanvasFileHost() ? node.data.attachments?.filter(isFileMaterial) ?? [] : [];
  const fileActions = files.map(file => <button type="button" className={item} key={file.id} data-move-file={file.id}
    data-tooltip={files.length > 1 ? file.name : undefined} data-tooltip-overflow
    onClick={run(() => showFilePanel({ nodeId, attachmentId: file.id }))}>
    <FolderInput size={14} className={icon} /><span className="truncate">{files.length > 1 ? file.name + ' · ' : ''}{t('canvasFiles.move')}</span>
  </button>);
  const copy = (text: string) => run(() => {
    void copyText(text).catch(() => toast('error', ti('local.copyFailed')));
  });
  const deleteItem = 'w-full text-left px-3 py-2 text-control object-action-danger transition-colors flex items-center gap-2.5';
  const remove = <button type="button" className={deleteItem} data-delete-node
    onClick={run(() => { void confirmNodeDeletion({ nodeIds: [nodeId] }); })}>
    <Trash2 size={14} strokeWidth={1.75} className="shrink-0" />
    {t(kind === 'frame' ? 'frame.deleteOnlyAction' : hasBranch ? 'actions.deleteNode' : 'common.delete')}
  </button>;

  return createPortal((
    <div ref={ref} id={header?.menuId} tabIndex={-1} data-type-surface="portal" data-node-context-menu data-context-menu={header ? 'anchor' : 'point'} data-selection-menu data-node-header-overflow={header ? true : undefined}
      role="group" aria-label={t(header ? 'ctx.nodeActions' : renaming ? 'ctx.rename' : 'format.contentActions')}
      data-cursor="neutral" onBlur={renaming ? renameDismiss.onBlur : undefined}
      onPointerDown={header ? event => event.stopPropagation() : undefined}
      onMouseDown={header ? event => event.stopPropagation() : undefined}
      onFocus={header ? event => event.stopPropagation() : undefined}
      onKeyDown={event => {
        if (header && event.key === 'ArrowRight' && event.target instanceof Element && event.target.closest('[data-ruler]')) {
          event.preventDefault();
          event.target.closest('button')?.click();
        }
        if (!renaming) navigateActionMenu(event);
        if (header && event.key !== 'Escape') event.stopPropagation();
      }}
      onKeyUp={header ? event => event.stopPropagation() : undefined}
      onClick={header ? event => event.stopPropagation() : undefined}
      onDoubleClick={header ? event => event.stopPropagation() : undefined}
      className="z-[70] animate-fade-in" style={{ width: header ? collected || usageHidden || files.length ? 232 : 180 : renaming ? 260 : 272 }}>
      {header ? <>
        <NodeDetailsButton nodeId={nodeId} label className={item + ' justify-start!'}
          onToggle={() => { onClose(); header.onDetails?.(); }} />
        {!kind && <StructureEntry nodeId={nodeId} data={node.data} label className={item} onOpen={onClose} restoreFocusRef={header.trigger} />}
        {sideMenu}
        {fileActions}
        {usageHidden && <div className="px-3 py-2 border-t border-line"><NodeTokenUsage data={node.data} /></div>}
        {collected && <button type="button" className={item + ' disabled:opacity-40 when-unavailable'} disabled={!header.toggleBody}
          onClick={header.toggleBody && run(header.toggleBody)}>
          {header.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {t(kind === 'todo' ? (header.collapsed ? 'todo.expandNode' : 'todo.foldNode')
            : header.collapsed ? 'node.expandCard' : 'node.collapseCard')}
        </button>}
        {collected && node.data.isLoading && <button type="button" className={item} onClick={run(() => useStore.getState().stopGeneration(nodeId))}>
          <Square size={14} /> {t('actions.stop')}
        </button>}
        {collected && remove}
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
      {!kind && (
        <button type="button" className={item} onClick={run(() => {
          const card = document.querySelector(`.react-flow__node[data-id="${CSS.escape(nodeId)}"] [data-node-overview-surface]`);
          showQuestionBubble(nodeId, !!card);
        })}>
          <MessageCircle size={14} strokeWidth={1.75} className={icon} /> {t('question.showBubble')}
        </button>
      )}
      {sideMenu}
      {fileActions}
      {kind === 'file' && node.data.attachments.some(file => todoFile(file) && !file.isExtracting) &&
        <button type="button" data-context-todo className={item} onClick={run(() => { createTodo(undefined, [nodeId]); })}>
          <nodeKindIcons.todo size={14} className={icon} /> {t('todo.new')}
        </button>}
      {kind !== 'frame' && (
        <button className={`${item} disabled:opacity-50 when-unavailable`} disabled={node.data.isLoading}
          aria-description={node.data.isLoading ? t('ctx.renameBusy') : undefined}
          data-tooltip={node.data.isLoading ? t('ctx.renameBusy') : undefined}
          onClick={() => { setRenameDraft(node.data.displayName ?? ''); setRenaming(true); }} ref={renameButton} data-rename-node>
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
      {hasBranch && <button type="button" className={deleteItem} data-delete-branch
        onClick={run(() => { void confirmNodeDeletion({ branchRoot: nodeId }); })}>
        <Trash2 size={14} strokeWidth={1.75} className="shrink-0" /> {t('actions.deleteBranch')}
      </button>}
      </>}
    </div>
  ), document.body);
}
