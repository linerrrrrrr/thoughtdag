import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { fmt, useT } from '../i18n';
import { passageLabel } from '../lib/ruler-reference-labels';
import { DEFAULT_HIGHLIGHT_PROMPT, highlightPromptFor, readHighlightPrompt, subscribeHighlightPrompt } from '../lib/highlight-prompt';
import { editPromptText, promptText, samePrompt } from '../lib/highlight-prompt-text';
import { hasHighlightInput, inputGraph } from '../lib/node-input-sources';
import { branchDraft, finishBranchDrafts, questionBranches } from '../lib/question-highlight-drafts';
import { toast, useUiStore } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { isViewerMode } from '../lib/viewer';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { isImeComposing } from '../utils';
import { renderQuestionBubble } from './QuestionBubble';

interface Props {
  nodeId: string;
  canvas?: boolean;
  editorRef: RefObject<HTMLDivElement | null>;
}

export function NodeHighlightMessages({ nodeId, canvas, editorRef }: Props) {
  const graph = useStore(state => hasHighlightInput(state.edges, nodeId) ? inputGraph(state) : undefined);
  const projectId = useProjects(state => state.activeId);
  const inputs = graph && questionBranches(graph, nodeId, projectId);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  if (activeKey && !inputs?.some(item => item.draftKey === activeKey && !item.target.isLoading)) setActiveKey(null);
  if (!inputs?.length) return null;
  const numbered = new Set<string>();
  const documents = new Set<string>();
  for (const { edge, mark } of inputs) {
    if (mark.chapter || (mark.page && documents.has(edge.source))) numbered.add(edge.source);
    if (mark.page) documents.add(edge.source);
  }
  return <div className="branch-messages nowheel nopan nodrag" ref={editorRef}>
    {inputs.map(input => <BranchMessage key={input.draftKey} input={input} canvas={canvas}
      showNumber={numbered.has(input.edge.source)} editing={input.draftKey === activeKey} setActiveKey={setActiveKey} />)}
  </div>;
}

function BranchMessage({ input, canvas, showNumber, editing, setActiveKey }: {
  showNumber: boolean;
  input: ReturnType<typeof questionBranches>[number];
  canvas?: boolean;
  editing: boolean;
  setActiveKey: (key: string | null) => void;
}) {
  const { edge, mark, number, target, draftKey } = input;
  const t = useT();
  const id = useId();
  const editor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const selectionStart = useRef(Infinity);
  const global = useSyncExternalStore(subscribeHighlightPrompt, readHighlightPrompt, readHighlightPrompt);
  const fallback = mark.chapter ? { before: '', after: '' } : isViewerMode ? DEFAULT_HIGHLIGHT_PROMPT : global;
  const saved = edge.data?.highlightPrompt || fallback;
  const draft = branchDraft(useUiStore(state => state.drafts[draftKey]));
  const locked = target.isLoading || isViewerMode;
  const prompt = !mark.chapter && (target.liveHighlightPrompt || (isViewerMode && target.response))
    ? highlightPromptFor(target, edge) : (draft ?? saved) || fallback;
  const parts = promptText(prompt);
  const word = mark.text.replace(/\r\n?/g, '\n');
  const value = parts.before + word + parts.after;
  const occurrence = mark.nearby && mark.occurrence != null
    ? fmt(t('highlight.occurrence'), { n: mark.occurrence + 1 }) : '';
  // Collapsing on pointerdown would move the next bubble out from under the click.
  const switching = (target: EventTarget | null) => target instanceof Element &&
    !!target.closest('button[data-highlight-branch-for]') && target.closest('.branch-messages') === editor.current?.parentElement;
  const dismiss = useInlineEditDismiss({
    active: editing && !locked, ref: editor, restoreFocusRef: trigger,
    ignoreOutside: event => switching(event.target),
    ignoreFocusOutside: switching,
    onOutside: () => setActiveKey(null),
    onCancel: () => {
      useUiStore.getState().setDraft(draftKey, '');
      setActiveKey(null);
    },
  });
  useLayoutEffect(() => {
    if (!editing || locked) return;
    const field = textarea.current!;
    const remember = () => { selectionStart.current = field.selectionStart; };
    field.addEventListener('beforeinput', remember);
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, 0);
    field.closest('.conversation-question-body')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    editor.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return () => field.removeEventListener('beforeinput', remember);
  }, [editing, locked]);
  const save = () => {
    if (!finishBranchDrafts(edge.target, 'save', edge.id).ok) {
      toast('error', t('edgeEditor.error.saveFailed'));
      return;
    }
    setActiveKey(null);
  };

  if (editing && !locked) return <div ref={editor} data-branch-prompt-editor={edge.id} data-export-omit
    className="flex min-w-0 flex-col gap-related" onBlur={dismiss.onBlur} onDoubleClick={event => event.stopPropagation()}>
    <label htmlFor={id} className="branch-passage whitespace-pre-wrap wrap-anywhere">{word}
      {occurrence && <span className="text-meta text-ink-muted"> · {occurrence}</span>}
    </label>
    <div className="branch-prompt-input">
      <div ref={mirror} aria-hidden="true" data-editor="body">{parts.before}<mark>{word}</mark>{parts.after}{'\n'}</div>
      <textarea ref={textarea} id={id} data-editor="body" rows={3} value={value}
        aria-label={t('highlight.localPrompt') + ' · ' + word + (occurrence ? ' · ' + occurrence : '')} aria-describedby={id + '-hint'}
        onScroll={event => { if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop; }}
        onKeyDown={event => {
          if (event.key === 'Escape') return;
          event.stopPropagation();
          if (isImeComposing(event)) return;
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            save();
          }
        }}
        onChange={event => {
          const field = event.currentTarget;
          const next = editPromptText(parts, word, field.value, field.selectionEnd, selectionStart.current);
          selectionStart.current = Infinity;
          const protectedValue = next.text.before + word + next.text.after;
          if (field.value !== protectedValue) {
            field.value = protectedValue;
            field.setSelectionRange(next.caret, next.caret);
          }
          if (samePrompt(next.text, parts)) return;
          const unchanged = samePrompt(next.text, promptText(saved));
          useUiStore.getState().setDraft(draftKey, unchanged ? '' : JSON.stringify(next.text));
        }} />
    </div>
    <div className="editor-actions">
      <span className="editor-hint" id={id + '-hint'}>{t('highlight.localHint')}</span>
      <button type="button" data-button="quiet" data-branch-prompt-inherit
        onClick={() => {
          useUiStore.getState().setDraft(draftKey, '', !!edge.data?.highlightPrompt);
          textarea.current?.focus();
          textarea.current?.setSelectionRange(0, 0);
        }}>{t(mark.chapter ? 'rulerRefs.reset' : 'highlight.promptReset')}</button>
      <button type="button" data-editor-action="save" onClick={save}>{t('highlight.savePrompt')}</button>
    </div>
  </div>;

  const content = <span className="whitespace-pre-wrap">
    {draft !== undefined && !locked && <span className="block text-meta">{t('highlight.promptUnsaved')}</span>}
    {number && showNumber && <span className="font-medium">{passageLabel(mark, number, t)}{'　'}</span>}
    {parts.before}<span className="font-medium">{word}</span>{showNumber && prompt === DEFAULT_HIGHLIGHT_PROMPT ? null : parts.after}
    {occurrence && <span className="block text-meta">{occurrence}</span>}
  </span>;
  return <div className={canvas ? 'conversation-question' : 'focus-user-turn'}>
    {renderQuestionBubble({
      text: value, branch: { edgeId: edge.id, content, buttonRef: trigger, onEdit: locked ? undefined : () => setActiveKey(draftKey) },
      canvas, highlights: [], penActive: false,
    })}
  </div>;
}
