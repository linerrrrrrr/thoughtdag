import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import type { Attachment } from '../types';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { encodeBytes } from '../lib/attachment-vault';
import { condenseGuard } from '../lib/condense-guard';
import { nodeDraftKey } from '../lib/node-draft-key';
import { saveNodeFile } from '../lib/node-files';
import { questionAttachmentPatch } from '../lib/question-attachment-edit';
import { toast, useUiStore } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import FileAttachmentHeader from './FileAttachmentHeader';
import { Markdown } from './Markdown';

/** Keep the managed file as the only saved source. Drafts, including a cleared
 * editor, stay local until an explicit save succeeds against the same revision. */
export default function AgentRulesFile({ canvasId, nodeId, attachment, fill, onEditingChange }: {
  canvasId: string; nodeId: string; attachment: Attachment; fill: boolean;
  onEditingChange: (attachmentId: string, editing: boolean) => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const key = nodeDraftKey('agent-rules', canvasId, nodeId, attachment.id);
  const baseKey = key + ':revision';
  const draft = useUiStore(s => s.drafts[key]);
  const setDraft = useUiStore(s => s.setDraft);
  const discard = () => {
    setDraft(key, '');
    setDraft(baseKey, '');
    setEditing(false);
  };
  useEffect(() => {
    if (!editing) return;
    onEditingChange(attachment.id, true);
    return () => onEditingChange(attachment.id, false);
  }, [editing, attachment.id, onEditingChange]);
  const dismiss = useInlineEditDismiss({
    active: editing, ref: editor, restoreFocusRef: trigger,
    onOutside: () => setEditing(false), onCancel: discard,
  });
  const save = async () => {
    if (saving || condenseGuard()) return;
    if (draft === undefined || draft === attachment.content) return discard();
    const base = useUiStore.getState().drafts[baseKey];
    const assertCurrent = () => {
      const project = useProjects.getState();
      const live = useStore.getState().nodes.find(n => n.id === nodeId)?.data.attachments[0];
      if (project.switching || project.activeId !== canvasId || live?.id !== attachment.id
        || live.nodeFileRevision !== base || live.content !== attachment.content) throw new Error(t('document.editChanged'));
    };
    setSaving(true);
    try {
      await saveNodeFile(canvasId, nodeId, attachment, encodeBytes(new TextEncoder().encode(draft)), assertCurrent, revision => {
        const store = useStore.getState();
        store.pushHistory();
        store.setAttachmentData(nodeId, attachment.id, { ...questionAttachmentPatch(attachment, attachment.name, draft), nodeFileRevision: revision });
        store.pushHistory();
      });
      if (useUiStore.getState().drafts[key] === draft) discard();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('storage.writeFailed'));
    } finally {
      setSaving(false);
    }
  };
  return <div className="flex-auto min-h-0 flex flex-col gap-related" data-agent-rules-file>
    <FileAttachmentHeader attachment={attachment}>
      {!editing && <button ref={trigger} type="button" data-edit-agent-rules data-export-omit="edit"
        className="shrink-0 text-control text-accent hover:bg-wash px-2 py-1 rounded-control"
        onClick={() => setEditing(true)}>{t(draft === undefined ? 'agent.rulesEdit' : 'content.resumeDraft')}</button>}
    </FileAttachmentHeader>
    {editing ? (
      <div ref={editor} onBlur={dismiss.onBlur} data-agent-rules-editor className="material-editor"
        onDoubleClick={event => event.stopPropagation()}>
        <textarea autoFocus rows={7} value={draft ?? attachment.content} readOnly={saving}
          aria-label={t('agent.rulesEdit')} placeholder={t('agent.rulesPlaceholder')}
          data-editor="body" data-editor-border="line" className="min-h-0 nopan nowheel"
          onChange={event => {
            if (draft === undefined && attachment.nodeFileRevision) setDraft(baseKey, attachment.nodeFileRevision);
            setDraft(key, event.target.value, true);
          }} />
        <div data-type-surface="material-control" data-node-control className="editor-actions" data-export-omit="edit">
          <p className="material-edit-hint editor-hint">{t('content.draftExitHint')}</p>
          <div data-action-pair>
            <button type="button" data-editor-action="cancel" disabled={saving} onClick={discard}>{t('common.cancel')}</button>
            <button type="button" data-editor-action="save" disabled={saving} onClick={() => void save()}>{t('common.save')}</button>
          </div>
        </div>
      </div>
    ) : (
      <div className={`material-preview nowheel ${fill ? '' : 'min-h-[10lh]! max-h-[380px]'}`} data-content-body>
        <div data-cursor="text" className="markdown-body text-body text-ink nopan">
          {attachment.content.trim() ? <Markdown>{attachment.content}</Markdown>
            : <span className="text-ink-muted">{t('agent.rulesPlaceholder')}</span>}
        </div>
      </div>
    )}
  </div>;
}
