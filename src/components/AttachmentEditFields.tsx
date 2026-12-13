import type { Attachment } from '../types';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import { attachmentOpenSurface } from '../lib/attachment-open-target';
import { isEditableDocument } from '../lib/document-copy';
import { isNotebook } from '../lib/notebook';
import { isHtmlFile } from '../lib/html-file';
import { questionAttachmentText } from '../lib/question-attachment-edit';
import { useSessionDraft } from '../lib/use-session-draft';
import { discardAttachmentDraft } from '../lib/open-attachment';

export interface FileViewProps {
  attachment: Attachment;
  draftKey: string | null;
  onClose: () => void;
  onSave: (name: string, text: string) => boolean;
}

export default function AttachmentEditFields({ attachment, draftKey, onClose, onSave }: FileViewProps & { draftKey: string }) {
  const t = useT();
  const isImage = attachmentOpenSurface(attachment) === 'image-dialog';
  const textLabel = isImage ? 'attach.imageDescription'
    : isEditableDocument(attachment) || isNotebook(attachment) || isHtmlFile(attachment)
      ? 'attach.modelText' : 'attach.fileText';
  const lastDot = attachment.name.lastIndexOf('.');
  const extension = lastDot > 0 ? attachment.name.slice(lastDot) : '';
  const stem = extension ? attachment.name.slice(0, lastDot) : attachment.name;
  const nameKey = `question-attachment-name:${draftKey}`;
  const textKey = `question-attachment-text:${draftKey}`;
  const [name, setName] = useSessionDraft(nameKey, stem);
  const savedText = questionAttachmentText(attachment);
  const [text, setText] = useSessionDraft(textKey, savedText);
  const canSave = !attachment.isExtracting && !!name.trim() && (name.trim() !== stem || text !== savedText);
  const discardAndClose = () => { discardAttachmentDraft(draftKey); onClose(); };
  const save = () => {
    if (canSave && onSave(name.trim() + extension, text)) discardAndClose();
  };
  return <div className="attachment-edit-fields" onKeyDown={event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !isImeComposing(event)) {
      event.preventDefault();
      event.stopPropagation();
      save();
    }
  }}>
    <label className="question-attachment-field text-control">
      <span>{t('attach.fileName')}</span>
      <span data-editor-frame="field" className="question-attachment-name-field">
        <input data-editor="embedded" data-attachment-name value={name} aria-label={t('attach.fileName')} onChange={event => setName(event.target.value)} />
        {extension && <span aria-hidden="true">{extension}</span>}
      </span>
    </label>
    <label className="question-attachment-field text-control">
      <span>{t(textLabel)}</span>
      <textarea rows={isImage ? 2 : 9} value={text} data-attachment-text data-editor="body" data-editor-border="line" className="resize-y"
        disabled={!!attachment.isExtracting} placeholder={attachment.isExtracting ? t('attach.extracting') : undefined}
        onChange={event => setText(event.target.value)} />
    </label>
    <footer className="editor-actions">
      <button type="button" onClick={discardAndClose} data-editor-action="cancel">{t('common.cancel')}</button>
      <button type="button" data-attachment-save disabled={!canSave} onClick={save} data-editor-action="save">{t('common.save')}</button>
    </footer>
  </div>;
}
