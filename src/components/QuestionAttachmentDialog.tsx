import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize, Minimize, X } from 'lucide-react';
import { useT } from '../i18n';
import { attachmentOpenSurface } from '../lib/attachment-open-target';
import { discardAttachmentDraft, useAttachmentContent } from '../lib/open-attachment';
import AttachmentEditFields, { type FileViewProps } from './AttachmentEditFields';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './QuestionAttachmentDialog.css';

export default function QuestionAttachmentDialog(props: FileViewProps) {
  if (attachmentOpenSurface(props.attachment) !== 'image-dialog') return null;
  return <ImageDialog {...props} />;
}

function ImageDialog({ attachment, draftKey, onClose, onSave }: FileViewProps) {
  const t = useT();
  const heading = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  const image = useRef<HTMLImageElement>(null);
  const [originalWidth, setOriginalWidth] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string>();
  const original = useAttachmentContent(attachment);
  const imageUrl = original ? `data:${attachment.type.trim().toLowerCase()};base64,${original}` : attachment.thumbnailUrl;

  // The backdrop belongs to the modal too. Dismissing it must not dismiss
  // a question editor underneath or send the click through to the canvas.
  useDismissableLayer({ open: true, refs: [backdrop], modal: true, priority: 50,
    onDismiss: reason => { if (reason === 'escape') discardAttachmentDraft(draftKey); onClose(); } });

  return createPortal(<div ref={backdrop} className="question-attachment-backdrop nodrag nopan nowheel"
    data-type-surface="portal" data-cursor="neutral" data-export-omit="attachment"
    onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; event.stopPropagation(); }}
    onClick={event => {
      event.stopPropagation();
      if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
    }}
    onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <div role="dialog" aria-modal="true" aria-labelledby={heading} data-question-attachment-dialog
      className="question-attachment-dialog">
      <header>
        <h2 id={heading} className="text-title font-semibold truncate" data-tooltip={attachment.name} data-tooltip-overflow>{attachment.name}</h2>
        <button type="button" aria-label={t('common.close')} onClick={onClose} className="question-attachment-icon"><X size={18} aria-hidden /></button>
      </header>
      <div className="question-attachment-fields">
        <div className="question-attachment-image-frame">
          {imageUrl && imageUrl !== failedUrl ? <>
            <div className="question-attachment-image-scroll" data-actual-size={!!originalWidth || undefined}>
              <img ref={image} src={imageUrl} alt={attachment.name} data-attachment-original onError={() => setFailedUrl(imageUrl)}
                style={originalWidth ? { width: `calc(${originalWidth}px / var(--ui-scale))` } : undefined} />
            </div>
            <button type="button" aria-label={t(originalWidth ? 'attach.fitImage' : 'attach.actualSize')}
              className="question-attachment-icon" onClick={() => setOriginalWidth(originalWidth ? 0 : image.current?.naturalWidth ?? 0)}>
              {originalWidth ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
            </button>
          </> : <p className="p-4 text-control text-ink-muted" role="status">{t('attach.imageUnavailable')}</p>}
        </div>
        {draftKey !== null ? <AttachmentEditFields {...{ attachment, draftKey, onClose, onSave }} />
          : attachment.extractedText && <p className="text-body whitespace-pre-wrap">{attachment.extractedText}</p>}
      </div>
    </div>
  </div>, document.body);
}
