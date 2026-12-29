import { useEffect, useId, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useT } from '../../i18n';
import { isLocalRunnableApp, validateLocalPython } from '../../lib/runnable-node';
import { readDefaultPythonPath, saveDefaultPythonPath } from '../../lib/runnable-preferences';
import { useUiStore } from '../../lib/ui-store';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';

const draftKey = 'default-python-path';

export default function CodeSettings() {
  const t = useT();
  const id = useId();
  const editor = useRef<HTMLElement>(null);
  const validation = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState(readDefaultPythonPath);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const draft = useUiStore(state => state.drafts[draftKey]);
  const text = draft ?? saved;
  const dirty = text !== saved;
  const local = isLocalRunnableApp();
  useEffect(() => () => validation.current?.abort(), []);

  const cancel = () => {
    validation.current?.abort();
    setBusy(false);
    setEditing(false);
    setError('');
    useUiStore.getState().setDraft(draftKey, '');
  };
  const dismiss = useInlineEditDismiss({
    ref: editor, active: dirty && editing, restoreFocus: false,
    onOutside: () => setEditing(false), onCancel: cancel,
  });
  const save = async () => {
    if (!dirty || busy || !local) return;
    const path = text.trim();
    const controller = new AbortController();
    validation.current = controller;
    setBusy(true);
    setError('');
    try {
      if (path) await validateLocalPython(path, controller.signal);
      if (controller.signal.aborted) return;
      try { saveDefaultPythonPath(path); }
      catch { setError(t('storage.writeFailed')); return; }
      setSaved(path);
      useUiStore.getState().setDraft(draftKey, '');
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t('runnable.environmentUnavailable'));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return <section className="settings-field-section" data-code-settings ref={editor}
    onFocus={() => setEditing(true)} onBlur={dismiss.onBlur}>
    <h4 className="text-title font-semibold"><label htmlFor={id}>{t('settings.defaultPython')}</label></h4>
    <div>
      <input id={id} className="settings-field-control" data-editor="field" data-default-python
        autoComplete="off" spellCheck={false} disabled={!local || busy} placeholder={t('runnable.systemPython')}
        value={text} aria-describedby={id + '-hint'} onChange={event => {
          const value = event.target.value;
          setError('');
          setEditing(true);
          useUiStore.getState().setDraft(draftKey, value === saved ? '' : value, value !== saved);
        }} />
      <p className="settings-field-hint" id={id + '-hint'}>{t(local ? 'settings.defaultPythonHint' : 'runnable.localOnly')}</p>
    </div>
    {error && <p className="editor-error" role="alert">{error}</p>}
    {local && <div className="editor-actions">
      <button type="button" data-editor-action="cancel" disabled={!dirty} onClick={cancel}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save" disabled={!dirty || busy}
        aria-busy={busy || undefined} onClick={() => void save()}>
        <span data-button-label>{t('common.save')}</span>
        {busy && <Loader2 size={16} data-button-progress className="motion-safe:animate-spin" aria-hidden />}
      </button>
    </div>}
    <span className="sr-only" role="status">{busy ? t('runnable.checking') : ''}</span>
    <p className="text-control text-ink-muted">{t('settings.pythonScope')}</p>
  </section>;
}
