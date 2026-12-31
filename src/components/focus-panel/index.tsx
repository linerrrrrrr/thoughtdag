import { useId, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../../store';
import type { ThoughtNode } from '../../types';
import { usesRecall } from '../../lib/context-policy';
import { useUiStore } from '../../lib/ui-store';
import { activeSummary } from '../../utils';
import { useT } from '../../i18n';
import { isViewerMode } from '../../lib/viewer';
import NodeInfoLine from './NodeInfoLine';
import AttachmentsSection from './AttachmentsSection';
import RecallSection from './RecallSection';
import RelatedSection from './RelatedSection';
import QuestionSection from './QuestionSection';
import ResponseSection from './ResponseSection';
import NodeHighlightsSection from '../NodeHighlightsSection';
import { canHighlightConversation, conversationHighlightScope, hasConversationHighlightText, useConversationHighlights, useTextHighlighter } from '../../lib/use-text-highlighter';
import HeaderActions from './HeaderActions';
import AgentInstructionInput from './AgentInstructionInput';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { getNodeNameSource } from '../../lib/node-display-name';
import { questionPresentation } from '../../lib/question-presentation';
import NodeMetadataEditor from '../NodeMetadataEditor';
import ConversationSplit from '../ConversationSplit';
import ReadingPanelShell from './ReadingPanelShell';
import { TodoBody } from '../TodoNode';
import { activeAgentActivity, originalQuestionBeforeInstructions } from '../../lib/agent-activity';
import { focusPanelTabs, handleFocusPanelTabKey, type FocusPanelTab } from '../../lib/focus-panel-tabs';

// The panel reads one turn. Its output queue is shared with the canvas.

export default function FocusPanel({ nodeId, onFocusNode, snapshotNode, inactive = false }: { nodeId: string; onFocusNode?: (id: string) => void; snapshotNode?: ThoughtNode; inactive?: boolean }) {
  const {
    nodes,
    removeAttachment, toggleExcludeAttachment, setAttachmentRenderMode, getInheritedAttachments,
  } = useStore();
  const t = useT();
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  const [tab, setTab] = useState<FocusPanelTab>('conversation');
  const approvalId = useUiStore(s => s.panelNodeId === nodeId ? s.panelApprovalId : undefined);
  if (approvalId && tab !== 'conversation') setTab('conversation');
  useLayoutEffect(() => {
    if (!approvalId || inactive) return;
    const card = contentRef.current?.querySelector<HTMLElement>(`[data-approval-card="${CSS.escape(approvalId)}"]`);
    const frame = requestAnimationFrame(() => {
      if (card?.isConnected) card.scrollIntoView({ block: 'start', inline: 'nearest' });
      useUiStore.setState({ panelApprovalId: undefined });
    });
    return () => cancelAnimationFrame(frame);
  }, [approvalId, inactive]);
  // This working panel can outlive its opener; restoring stale canvas focus would reselect it.
  useDismissableLayer({ open: !inactive, refs: [panelRef], dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => useUiStore.getState().setPanelOpen(false) });

  const [metadataOpen, setMetadataOpen] = useState(false);

  // the recall switch's current default, for a node asked before it existed
  const recallEnabled = useUiStore(usesRecall);
  // Close transient editors when switching nodes (adjust-during-render).
  const [prevNodeId, setPrevNodeId] = useState(nodeId);
  if (prevNodeId !== nodeId) {
    setPrevNodeId(nodeId);
    setMetadataOpen(false);
    setTab('conversation');
  }

  const node = snapshotNode ?? nodes.find((n) => n.id === nodeId);
  const canHighlight = !!node && canHighlightConversation(node.data);
  const highlighter = useTextHighlighter({
    nodeId,
    scopeKey: conversationHighlightScope(nodeId, node?.data),
    enabled: !inactive && canHighlight && tab === 'conversation',
    surfaceRef: contentRef,
  });
  const { highlights, questionHighlights, responseHighlights: highlightedTexts } = useConversationHighlights(node?.data);

  if (!node) {
    return null;
  }

  const data = node.data;
  const questionEditing = questionPresentation(data, 'panel', data.question, data.question).showEditor;
  const hasMultipleVersions = data.responses.length > 1;
  const hasAnswer = !!(data.response || data.isLoading || data.isEditingResponse
    || data.generationFailed || activeAgentActivity(data).length);

  return (
    <ReadingPanelShell ref={panelRef} id="canvas-node-details" inactive={inactive} data-export-omit={inactive ? 'hidden-page' : undefined}
      data-focus-node-id={nodeId} aria-label={t('panel.reading')}>
      {/* Reading identity stays quiet; operational details follow the conversation. */}
      <div className="focus-panel-header flex items-center gap-related shrink-0">
        <div className="min-w-0 flex-1">
          <h2 className="focus-panel-title" data-tooltip={getNodeNameSource(data, t('ctx.unnamedNode'))} data-tooltip-overflow data-reading-node-name>{getNodeNameSource(data, t('ctx.unnamedNode'))}</h2>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!isViewerMode && data.stepKind !== 'todo' && <HeaderActions key={nodeId} nodeId={nodeId} isLoading={data.isLoading} />}
          <button
            onClick={() => useUiStore.getState().setPanelOpen(false)}
            aria-label={t('panel.close')} data-node-details-close
            className="text-ink-faint hover:text-ink hover:bg-wash rounded-control transition-colors shrink-0 w-control-size h-control-size flex items-center justify-center"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {data.stepKind === 'todo' ? <TodoBody key={nodeId} id={nodeId} data={data} panel /> : <>
      <div role="tablist" aria-label={t('panel.reading')} className="focus-panel-tabs"
        onKeyDown={event => handleFocusPanelTabKey(event.nativeEvent)}>
        {focusPanelTabs.map(item => <button key={item} type="button" role="tab" data-focus-tab={item}
          id={`${tabsId}-tab-${item}`} aria-controls={`${tabsId}-${item}`}
          aria-selected={tab === item} tabIndex={tab === item ? 0 : -1} onClick={() => setTab(item)}>
          {item === 'conversation' ? t('reader.conversation') : t('panel.materials')}
        </button>)}
      </div>
      <div className="focus-panel-pages nowheel nopan relative">
        <div key={`conversation-${nodeId}`} ref={contentRef} data-conversation-scroll-page role="tabpanel" id={`${tabsId}-conversation`}
          aria-labelledby={`${tabsId}-tab-conversation`} inert={tab !== 'conversation'}
          className={`focus-panel-content ${hasAnswer ? 'focus-panel-content--split' : ''}`}>
          <div className="focus-panel-prelude-frame">
            <div className="focus-panel-prelude" data-disclosure-viewport>
              <NodeMetadataEditor id={nodeId} data={data}
                name={getNodeNameSource(data, t('ctx.unnamedNode'))}
                preview={data.displaySummary ?? activeSummary(data)} overview={false}
                open={metadataOpen} onOpenChange={setMetadataOpen} variant="panel" />
              {(hasConversationHighlightText(data) || highlights.length > 0) && <NodeHighlightsSection
                nodeId={nodeId} highlights={highlights} highlightMode={data.highlightMode}
                highlighter={highlighter} canHighlight={canHighlight} />}
            </div>
          </div>
          <div data-cursor="native" onMouseUp={highlighter.markSelection}
            className={`focus-panel-conversation${hasAnswer ? '' : ' focus-panel-conversation--unsplit'}`}>
            <ConversationSplit nodeId={nodeId} surface="panel" enabled={hasAnswer} questionEditing={questionEditing}
              question={
                <QuestionSection
                  nodeId={nodeId}
                  data={data}
                  highlights={questionHighlights}
                  penActive={highlighter.active}
                  displayQuestion={originalQuestionBeforeInstructions(data.question, activeAgentActivity(data))}
                />
              }
              answer={
                <ResponseSection
                  nodeId={nodeId}
                  data={data}
                  hasMultipleVersions={hasMultipleVersions}
                  highlightedTexts={highlightedTexts}
                  highlighter={highlighter}
                  onFocusNode={onFocusNode}
                />
              }
            />
          </div>
          {!isViewerMode && !snapshotNode && <AgentInstructionInput key={nodeId} nodeId={nodeId} active={!inactive && tab === 'conversation'} />}
        </div>
        <div key={`materials-${nodeId}`} className="focus-panel-inspect" role="tabpanel" id={`${tabsId}-materials`}
          aria-labelledby={`${tabsId}-tab-materials`} inert={tab !== 'materials'}>
          <div className="focus-panel-info">
            <NodeInfoLine data={data} />
          </div>
          <AttachmentsSection
            nodeId={nodeId}
            attachments={data.attachments || []}
            excludedAttachmentIds={data.excludedAttachmentIds || []}
            includedAttachmentIds={data.includedAttachmentIds || []}
            removeAttachment={removeAttachment}
            toggleExcludeAttachment={toggleExcludeAttachment}
            setAttachmentRenderMode={setAttachmentRenderMode}
            getInheritedAttachments={getInheritedAttachments}
          />
          <RecallSection nodeId={nodeId} items={data.recallItems} meta={data.recallMeta} recallOn={recallEnabled && data.recall !== false} progress={data.recallProgress} />
          <RelatedSection question={data.question} answer={data.response ?? ''} />
        </div>
      </div>
      </>}
    </ReadingPanelShell>
  );
}
