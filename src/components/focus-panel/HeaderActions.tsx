import { useRef, useState } from 'react';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { Archive, ArchiveRestore, ClipboardCopy, ExternalLink, Files, Ellipsis, FileDown, GitFork, MessageSquarePlus, RefreshCw, Square, Trash2, Undo2 } from 'lucide-react';
import { useStore } from '../../store';
import { contextChainMarkdown, downloadMarkdown, copyText } from '../../lib/export';
import { NodeExecutionBadge } from '../ui/NodeExecutionPicker';
import { toast } from '../../lib/ui-store';
import { useT } from '../../i18n';
import { canSteerAgentNode } from '../../lib/agents/agent-runtime';
import AgentInstructionInput from './AgentInstructionInput';
import { uiRect, uiViewport } from '../../lib/ui-scale';
import { displayedCodexThreadId } from '../../lib/codex-thread-link';
import { openOriginalCodexThread } from '../../lib/source-navigation';
import { confirmNodeDeletion } from '../../lib/node-deletion';
import { StructureEntry } from '../StructureEntry';

// The reading header keeps the model and menu; answer actions live below the prose.

export default function HeaderActions({ nodeId, isLoading }: { nodeId: string; isLoading: boolean }) {
  const regenerate = useStore((s) => s.regenerate);
  const rerunNode = useStore((s) => s.rerunNode);
  const stopGeneration = useStore((s) => s.stopGeneration);
  const duplicateNode = useStore((s) => s.duplicateNode);
  const nodeData = useStore(s => s.nodes.find(n => n.id === nodeId)?.data);
  const setArchived = useStore((s) => s.setArchived);
  const isArchived = useStore((s) => !!s.nodes.find((n) => n.id === nodeId)?.data.archived);
  // fine tier of recoverability: a mirror node that drifted from its
  // frozen source snapshot can be put back — text only, never structure
  const diverged = useStore((s) => {
    const n = s.nodes.find((x) => x.id === nodeId);
    return !!n?.data.source && (n.data.question !== n.data.source.question || n.data.response !== n.data.source.response);
  });
  const t = useT();

  const revertToSource = () => {
    const s = useStore.getState();
    const node = s.nodes.find((x) => x.id === nodeId);
    if (!node?.data.source) return;
    s.pushHistory();
    useStore.setState((st) => ({
      nodes: st.nodes.map((n) => (n.id === nodeId
        ? { ...n, data: { ...n.data, question: n.data.source!.question, response: n.data.source!.response } } : n)),
    }));
    s.pushHistory();
    toast('success', t('panel.reverted'));
  };

  const [menuOpen, setMenuOpen] = useState(false);
  const [instructionOpen, setInstructionOpen] = useState(false);
  const [instructionPosition, setInstructionPosition] = useState({ right: 16, top: 80 });
  const [previousLoading, setPreviousLoading] = useState(isLoading);
  if (previousLoading !== isLoading) {
    setPreviousLoading(isLoading);
    if (!isLoading) setInstructionOpen(false);
  }
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const canSteer = isLoading && canSteerAgentNode(nodeId);
  const threadId = nodeData && displayedCodexThreadId(nodeData);

  const openInstructions = () => {
    const rect = menuButtonRef.current ? uiRect(menuButtonRef.current) : null;
    if (rect) setInstructionPosition({ right: Math.max(16, uiViewport().width - rect.right), top: rect.bottom + 8 });
    setMenuOpen(false);
    setInstructionOpen(true);
  };

  useDismissableLayer({ dismissOnFocusOutside: true, open: menuOpen, refs: [menuRef], onDismiss: () => setMenuOpen(false) });

  const iconBtn = 'text-ink-faint hover:text-ink hover:bg-line/50 rounded-control w-8 h-8 flex items-center justify-center transition-colors';
  const menuItem = 'w-full text-left px-3 py-2 text-control text-ink-muted hover:bg-wash transition-colors flex items-center gap-2';

  return (
    <div className="focus-panel-header-actions relative flex items-center gap-1 shrink-0">
      {isLoading && (
        <button
          onClick={() => stopGeneration(nodeId)}
          data-agent-stop
          aria-label={t('actions.stop')}
          data-button="danger" data-icon-only className="transition-colors"
        >
          <Square size={12} strokeWidth={1.75} fill="currentColor" />
        </button>
      )}
      {nodeData && <NodeExecutionBadge data={nodeData} />}

      <div ref={menuRef} data-export-omit="edit" className="relative">
        <button ref={menuButtonRef} onClick={() => setMenuOpen((v) => !v)} aria-label={t('panel.more')} aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'node-details-more-menu' : undefined} className={`${iconBtn} ${menuOpen ? 'bg-line/50 text-ink' : ''}`}>
          <Ellipsis size={17} strokeWidth={1.75} />
        </button>
        {menuOpen && (
          <div id="node-details-more-menu" data-focus-more-menu className="absolute right-0 top-full mt-1 bg-card border border-line rounded-overlay shadow-lg py-1 w-[210px] z-30 animate-fade-in">
            <StructureEntry nodeId={nodeId} data={nodeData} label className={menuItem}
              restoreFocusRef={menuButtonRef} onOpen={() => setMenuOpen(false)} />
            {threadId && <button type="button" className={menuItem} onClick={() => { setMenuOpen(false); void openOriginalCodexThread(threadId); }}>
              <ExternalLink size={15} strokeWidth={1.75} /> {t('ctx.openCodexThread')}
            </button>}
            {canSteer && <button className={menuItem} data-agent-instruction-trigger onClick={openInstructions}>
              <MessageSquarePlus size={15} strokeWidth={1.75} /> {t('agent.addInstructions')}
            </button>}
            <button className={menuItem} disabled={isLoading} onClick={() => { setMenuOpen(false); void rerunNode(nodeId); }}>
              <RefreshCw size={15} strokeWidth={1.75} /> {t('common.regenerate')}
            </button>
            <button className={menuItem} onClick={() => { setMenuOpen(false); setArchived([nodeId], !isArchived); }}>
              {isArchived ? <ArchiveRestore size={15} strokeWidth={1.75} /> : <Archive size={15} strokeWidth={1.75} />}
              {t(isArchived ? 'archive.restoreTitle' : 'archive.title')}
            </button>
            <button className={menuItem} onClick={() => { setMenuOpen(false); void regenerate(nodeId); }} >
              <GitFork size={15} strokeWidth={1.75} /> {t('actions.regenBranch')}
            </button>
            <button className={menuItem} onClick={() => { setMenuOpen(false); duplicateNode(nodeId); }}>
              <Files size={15} strokeWidth={1.75} /> {t('common.duplicate')}
            </button>
            <button className={menuItem} onClick={() => { setMenuOpen(false); downloadMarkdown(contextChainMarkdown(nodeId)); }} data-tooltip={t('actions.exportTitle')}>
              <FileDown size={15} strokeWidth={1.75} /> {t('common.export')}
            </button>
            <button className={menuItem} onClick={() => { setMenuOpen(false); void copyText(contextChainMarkdown(nodeId)); }} data-tooltip={t('actions.copyTitle')}>
              <ClipboardCopy size={15} strokeWidth={1.75} /> {t('actions.copyMd')}
            </button>
            {diverged && (
              <button className={menuItem} onClick={() => { setMenuOpen(false); revertToSource(); }} data-revert-source>
                <Undo2 size={15} strokeWidth={1.75} /> {t('panel.revertToSource')}
              </button>
            )}
            <div className="border-t border-line my-1" />
            <button
              className="w-full text-left px-3 py-2 text-control object-action-danger transition-colors flex items-center gap-2"
              onClick={() => { setMenuOpen(false); void confirmNodeDeletion({ nodeIds: [nodeId] }); }}
            >
              <Trash2 size={15} strokeWidth={1.75} /> {t('common.delete')}
            </button>
          </div>
        )}
      </div>

      <AgentInstructionInput nodeId={nodeId} open={instructionOpen && canSteer} position={instructionPosition}
        triggerRef={menuButtonRef} onClose={() => setInstructionOpen(false)} />
    </div>
  );
}
