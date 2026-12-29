import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, Plus, Send, X } from 'lucide-react';
import { useT } from '../i18n';
import type { ThoughtData } from '../types';
import { nodeExecutionKind } from '../lib/node-execution';
import { importNodeFiles } from '../lib/node-file-import';
import { QuestionFilePicker } from './QuestionAttachments';
import NodeExecutionPicker from './ui/NodeExecutionPicker';
import SearchToggles from './ui/SearchToggles';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

interface Props {
  nodeId: string;
  surface: 'canvas' | 'panel';
  canResend: boolean;
  bubble: ReactNode;
  /** Multi-turn nodes select a model per message and manage files at node level. */
  messagePicker?: ReactNode;
  /** Keep the attachment/tools menu and settings visible together on compact surfaces. */
  compactSettings?: ReactNode;
  disabled: boolean;
  draftExecution?: Partial<ThoughtData>;
  onSubmit: () => void;
  onCancel?: () => void;
  onModelOpenChange?: (open: boolean) => void;
}

export default function QuestionComposerBar({
  nodeId, surface, canResend, bubble, disabled, draftExecution, onSubmit, onCancel, onModelOpenChange, messagePicker, compactSettings,
}: Props) {
  const t = useT();
  const revising = !!onCancel;
  const canvas = surface === 'canvas';
  const submitLabel = t(revising ? 'question.editSubmit' : 'common.send');
  const more = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [overflow, setOverflow] = useState<'tools' | 'all' | null>(null);
  const menuMode = (button: HTMLElement) => getComputedStyle(button).getPropertyValue('--overflow-picker').trim() === '1' ? 'all' : 'tools';
  useDismissableLayer({ open: !!overflow, refs: [more, menu], restoreFocusRef: more,
    dismissOnFocusOutside: true, onDismiss: () => setOverflow(null) });
  useLayoutEffect(() => {
    const button = more.current, popup = menu.current;
    if (!overflow || !button || !popup) return;
    const stop = followAnchoredMenu(button, popup, 'start');
    const resize = new ResizeObserver(() => {
      if (!button.offsetWidth || menuMode(button) !== overflow) setOverflow(null);
    });
    resize.observe(button.parentElement!);
    return () => { stop(); resize.disconnect(); };
  }, [overflow]);
  useEffect(() => {
    if (overflow) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [overflow]);

  const tools = messagePicker ? <div className="question-composer-tools">{bubble}</div> : <div className="question-composer-tools" data-cursor="native"
    data-ask-toggles={!revising || undefined} data-edit-toggles={revising || undefined}
    onMouseDown={revising ? event => event.preventDefault() : undefined}>
    {!revising && <QuestionFilePicker onAttach={files => void importNodeFiles(nodeId, files)} />}
    <SearchToggles nodeId={revising || canResend ? nodeId : undefined} executionNodeId={nodeId}
      draftExecution={draftExecution && { kind: nodeExecutionKind(draftExecution), model: draftExecution.model }}>
      {bubble}
    </SearchToggles>
  </div>;
  const picker = messagePicker ?? <NodeExecutionPicker nodeId={nodeId} revision={revising} onOpenChange={onModelOpenChange} />;

  return (
    <div className="question-composer-bar node-ask-actions nodrag nopan" data-cursor="native"
      data-revising={revising || undefined}
      onMouseDown={canvas ? event => event.stopPropagation() : undefined}
      onClick={canvas ? event => event.stopPropagation() : undefined}>
      <button ref={more} type="button" className="question-composer-more" aria-label={t('question.moreTools')}
        data-button={compactSettings ? 'quiet' : undefined} data-icon-only={!!compactSettings || undefined}
        aria-expanded={!!overflow} aria-controls={overflow ? menuId : undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={event => setOverflow(overflow ? null : menuMode(event.currentTarget))}>
        {compactSettings ? <Plus size={18} strokeWidth={1.75} aria-hidden /> : <Ellipsis size={16} strokeWidth={1.75} aria-hidden />}
      </button>
      {compactSettings}
      {overflow ? createPortal(
        <div ref={menu} id={menuId} role="group" aria-label={t('question.moreTools')}
          data-question-tools-popup data-type-surface="portal" className="question-tools-popup">
          {tools}
          {overflow === 'all' && <div className="node-ask-execution">{picker}</div>}
        </div>, document.body) : compactSettings ? null : tools}
      <div className="node-ask-execution" data-question-revision={revising || undefined}>
        {overflow !== 'all' && picker}
        {onCancel && (
          <button type="button" className="question-composer-cancel" data-edit-cancel aria-label={t('question.editCancel')}
            data-tooltip={t('question.editCancelHint')} data-tooltip-icon-only aria-keyshortcuts="Escape"
            onMouseDown={event => event.preventDefault()} onClick={onCancel}>
            <X size={16} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        <button type="button" className="question-composer-primary node-ask-send"
          data-ask-submit={!revising && canvas || undefined} data-question-send={!revising && !canvas || undefined}
          data-edit-submit={revising || undefined} aria-label={submitLabel} disabled={disabled}
          onMouseDown={event => event.preventDefault()} onClick={onSubmit}>
          <Send size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}
