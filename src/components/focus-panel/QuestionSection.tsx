import { useRef } from 'react';
import type { Highlight, ThoughtData } from '../../types';
import { Check, Pencil } from 'lucide-react';
import { useStore } from '../../store';
import MarkdownViewportAnchor from '../MarkdownViewportAnchor';
import { useProjects } from '../../store/projects';
import { nodeDraftKey } from '../../lib/node-draft-key';
import { isImeComposing } from '../../utils';
import { questionPresentation } from '../../lib/question-presentation';
import { useT } from '../../i18n';
import { isViewerMode } from '../../lib/viewer';
import { toast, useUiStore } from '../../lib/ui-store';
import { useDraftModelUnavailable } from '../../lib/use-models';
import QuestionComposerBar from '../QuestionComposerBar';
import { focusComposerBackground } from '../../lib/editor-focus';
import { renderQuestionBubble } from '../QuestionBubble';
import { NodeHighlightMessages } from '../NodeHighlightMessages';
import { finishBranchDrafts } from '../../lib/question-highlight-drafts';
import { QuestionBubbleButton } from '../QuestionBubbleButton';
import { GuidanceBubbles } from '../prompt-queue/GuidanceBubbles';
import { shownGuidance } from '../../lib/prompt-queue/canvas-data';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { useSessionDraft } from '../../lib/use-session-draft';
import { useQuestionExecutionDraft } from '../../lib/use-question-execution-draft';
import { condenseGuard } from '../../lib/condense-guard';
import { clipboardFilePaste } from '../../lib/clipboard-files';
import { importNodeFiles, nodeFilesPending, useNodeFilesPending } from '../../lib/node-file-import';
import QuestionAttachments, { SentQuestionAttachments } from '../QuestionAttachments';
import AgentSessionLine from './AgentSessionLine';
import HandoffLine from './HandoffLine';

const isConversationResizeTarget = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('[data-conversation-divider]');

export default function QuestionSection({
  nodeId,
  data,
  displayQuestion,
  highlights,
  penActive,
}: {
  nodeId: string;
  data: ThoughtData;
  /** Reading only; the editor retains the complete canonical question. */
  displayQuestion: string;
  highlights: Highlight[];
  penActive: boolean;
}) {
  const editQuestion = useStore((s) => s.editQuestion);
  const submitHumanTurn = useStore((s) => s.submitHumanTurn);
  const setEditing = useStore((s) => s.setEditing);
  const t = useT();
  const filesPending = useNodeFilesPending(nodeId);
  const { question, attachments } = data;
  const isHuman = data.stepKind === 'human';
  const projectId = useProjects(state => state.activeId);
  const draftKey = nodeDraftKey('question-edit', projectId, nodeId);
  const [editValue, setEditValue] = useSessionDraft(draftKey, data.initialDraftText ?? question);
  const { awaiting, editing: isEditing, showEditor, draftBubble } =
    questionPresentation(data, 'panel', editValue, displayQuestion);
  const executionDraft = useQuestionExecutionDraft(nodeId, data, !isHuman && !awaiting);
  const checkedModel = executionDraft.pending ? executionDraft.effective : (awaiting === 'ask' || awaiting === 'stopped' ? data : undefined);
  const modelUnavailable = useDraftModelUnavailable(showEditor ? checkedModel : undefined);
  const canResend = awaiting === 'failed' || awaiting === 'stopped';
  const placeholder = awaiting ? data.instruction || t('node.askPlaceholder') : undefined;
  const sectionRef = useRef<HTMLElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const branchEditorRef = useRef<HTMLDivElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const cancelEdit = () => {
    useUiStore.getState().setDraft(draftKey, '');
    executionDraft.clear();
    setEditing(nodeId, false);
  };
  const dismiss = useInlineEditDismiss({
    active: isEditing,
    ref: editorRef,
    actionsRef: branchEditorRef,
    onOutside: () => setEditing(nodeId, false),
    onCancel: () => {
      if (!awaiting) { cancelEdit(); return; }
      setEditing(nodeId, false);
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && (editorRef.current?.contains(focused) || branchEditorRef.current?.contains(focused))) focused.blur();
    },
    restoreFocus: awaiting ? false : undefined,
    restoreFocusRef: editButtonRef,
    ignoreOutside: event => isConversationResizeTarget(event.target),
    ignoreFocusOutside: isConversationResizeTarget,
  });

  const handleDoubleClickQuestion = () => {
    if (isViewerMode) return;
    // Editing mid-generation is ambiguous by design: stop first, then edit.
    if (useStore.getState().nodes.find((n) => n.id === nodeId)?.data.isLoading) {
      toast('info', t('question.lockedWhileGenerating'));
      return;
    }
    const draft = useUiStore.getState().drafts[draftKey] ?? data.initialDraftText ?? question;
    setEditValue(draft);
    setEditing(nodeId, true, 'panel');
  };

  const handleEditSubmit = () => {
    if (!editValue.trim() || modelUnavailable || nodeFilesPending(nodeId) || condenseGuard()) return;
    const branches = finishBranchDrafts(nodeId, 'submit');
    if (!branches.ok) { toast('error', t('edgeEditor.error.saveFailed')); return; }
    useUiStore.getState().setDraft(draftKey, '');
    if (isHuman) {
      if (!branches.changed && editValue.trim() === question) { setEditing(nodeId, false); return; }
      submitHumanTurn(nodeId, editValue.trim());
    } else {
      editQuestion(nodeId, editValue.trim(), executionDraft.pending);
      executionDraft.clear();
    }
  };

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || isImeComposing(e)) return;
    e.preventDefault();
    handleEditSubmit();
  };

  const autoGrowTa = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    const splitEditor = !!el.closest('[data-question-editing]');
    if (splitEditor && CSS.supports('field-sizing', 'content')) {
      el.style.removeProperty('height');
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${splitEditor ? el.scrollHeight : Math.min(480, el.scrollHeight)}px`;
  };

  const bubbleButton = <QuestionBubbleButton nodeId={nodeId} editButton={editButtonRef} label={t('question.showBubble')} />;

  return (
    <section ref={sectionRef} className={`focus-question-section ${showEditor ? 'is-editing' : ''}`} aria-label={t('panel.question')} data-conversation-question>
      <MarkdownViewportAnchor root={sectionRef} reading="[data-conversation-user-message]" editor=".focus-message-editor textarea"
        editing={!!showEditor} focusOnEdit={!!isEditing} source={showEditor || draftBubble ? editValue : displayQuestion} />
      <AgentSessionLine data={data} />
      <HandoffLine nodeId={nodeId} data={data} />
      <NodeHighlightMessages nodeId={nodeId} editorRef={branchEditorRef} />
      {showEditor ? (
        <div ref={editorRef} onBlur={dismiss.onBlur} className={isHuman ? 'focus-message-editor' : 'focus-message-editor question-composer'}
          data-cursor={isHuman ? 'neutral' : 'text'} onMouseDown={isHuman ? undefined : focusComposerBackground}
          onFocusCapture={() => { if (awaiting && !isEditing) setEditing(nodeId, true, 'panel'); }}>
          <div className={isHuman ? undefined : 'question-composer-viewport'}>
            <div className="question-composer-content" data-editor-frame={isHuman ? 'composer' : undefined}
              data-cursor="text" onMouseDown={isHuman ? focusComposerBackground : undefined}>
              <QuestionAttachments nodeId={nodeId} />
              <textarea
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onPaste={(event) => {
                  const { files, preventText } = clipboardFilePaste(event.clipboardData);
                  if (!files.length) return;
                  if (preventText) event.preventDefault();
                  void importNodeFiles(nodeId, files);
                }}
                onKeyDown={handleEditKeyDown}
                onInput={(e) => autoGrowTa(e.currentTarget)}
                ref={autoGrowTa}
                placeholder={placeholder}
                aria-label={t('panel.question')}
                data-editor={isHuman ? 'embedded' : undefined} className={isHuman ? 'resize-none' : 'question-composer-input'}
                rows={isHuman ? 3 : 1}
                autoFocus={isEditing}
              />
            </div>
          </div>
          {isHuman ? (
            <div className="editor-actions mt-1.5">
              <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1" data-cursor="native">{bubbleButton}</div>
              <button type="button" onMouseDown={e => e.preventDefault()} onClick={handleEditSubmit}
                disabled={!editValue.trim() || filesPending || modelUnavailable}
                data-question-send
                className="text-control bg-action hover:bg-action-strong disabled:opacity-30 when-unavailable text-white px-3.5 py-1.5 rounded-control transition-colors flex items-center gap-1.5">
                <Check size={12} strokeWidth={2.25} aria-hidden />{t('common.confirm')}
              </button>
            </div>
          ) : (
            <QuestionComposerBar nodeId={nodeId} surface="panel" canResend={canResend} bubble={bubbleButton}
              draftExecution={executionDraft.pending ? executionDraft.effective : undefined}
              onSubmit={handleEditSubmit} onCancel={awaiting ? undefined : cancelEdit}
              disabled={!editValue.trim() || filesPending || modelUnavailable} />
          )}
        </div>
      ) : (
        <div className="focus-user-turn">
          <SentQuestionAttachments nodeId={nodeId} files={attachments} />
          {renderQuestionBubble({
            text: displayQuestion || (isViewerMode && placeholder) || '', draft: draftBubble ? { text: editValue, label: t('question.unsentDraft') } : undefined,
            base: data.agentSession?.cwd ?? data.importSource?.cwd, highlights, penActive, onDoubleClick: handleDoubleClickQuestion,
          })}
        </div>
      )}
      {!!data.promptGuidance?.length && <GuidanceBubbles nodeId={nodeId} records={shownGuidance(data)}
        highlights={data.highlights} penActive={penActive} base={data.agentSession?.cwd ?? data.importSource?.cwd} canvas={false} />}
      {!showEditor && !isViewerMode && <button ref={editButtonRef} type="button" onClick={handleDoubleClickQuestion}
        aria-label={t(editValue !== question || executionDraft.pending ? 'edit.resumeDraft' : 'actions.editQuestion')} data-edit-question
        className="question-presentation-action mt-control-gap ml-auto">
        <Pencil size={16} strokeWidth={1.75} aria-hidden />
      </button>}
    </section>
  );
}
