import { useId, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { DEFAULT_HIGHLIGHT_PROMPT, readHighlightPrompt, saveHighlightPrompt } from '../../lib/highlight-prompt';
import { useUiStore } from '../../lib/ui-store';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';

const DRAFT_KEY = 'highlight-branch-prompt';

export default function HighlightPromptSettings() {
  const t = useT();
  const id = useId();
  const editor = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [saved, setSaved] = useState(readHighlightPrompt);
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState(false);
  const draft = useUiStore(state => state.drafts[DRAFT_KEY]);
  const text = draft ?? saved;
  const dirty = text !== saved;
  const change = (value: string) => {
    setEditing(true);
    setFailed(false);
    useUiStore.getState().setDraft(DRAFT_KEY, value === saved ? '' : value, value !== saved);
  };
  const finish = () => {
    useUiStore.getState().setDraft(DRAFT_KEY, '');
    setFailed(false);
    setEditing(false);
    field.current?.focus();
  };
  const save = () => {
    try {
      setSaved(saveHighlightPrompt(text));
      finish();
    } catch {
      setFailed(true);
    }
  };
  const dismiss = useInlineEditDismiss({
    ref: editor, active: editing && dirty, restoreFocus: false,
    onOutside: () => setEditing(false), onCancel: finish,
  });

  return <section className="settings-field-section" ref={editor} data-highlight-prompt
    onFocus={() => setEditing(true)} onBlur={dismiss.onBlur}>
    <h4 className="text-title font-semibold"><label htmlFor={id}>{t('highlight.branchPrompt')}</label></h4>
    <p className="text-control text-ink-muted" id={`${id}-description`}>{t('highlight.promptDescription')}</p>
    <div>
      <textarea ref={field} id={id} data-editor="body" rows={6}
        aria-describedby={`${id}-description ${id}-hint`} value={text} onChange={event => change(event.target.value)} />
      <p className="settings-field-hint" id={`${id}-hint`}>{t('highlight.promptHint')}</p>
    </div>
    <div className="editor-actions">
      <span className="editor-hint" role="status">{dirty ? t('highlight.promptUnsaved')
        : saved === DEFAULT_HIGHLIGHT_PROMPT ? t('highlight.promptDefault') : t('highlight.promptCustom')}</span>
      <button type="button" data-button="quiet" data-highlight-prompt-reset disabled={text === DEFAULT_HIGHLIGHT_PROMPT}
        onClick={() => { change(DEFAULT_HIGHLIGHT_PROMPT); field.current?.focus(); }}>{t('highlight.promptReset')}</button>
      <div data-action-pair>
        <button type="button" data-editor-action="cancel" disabled={!dirty} onClick={finish}>{t('common.cancel')}</button>
        <button type="button" data-editor-action="save" disabled={!dirty} onClick={save}>{t('common.save')}</button>
      </div>
    </div>
    {failed && <p className="editor-error" role="alert">{t('storage.writeFailed')}</p>}
  </section>;
}
