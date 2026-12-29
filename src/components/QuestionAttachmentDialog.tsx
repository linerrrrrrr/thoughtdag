import { useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Maximize, Minimize, X } from 'lucide-react';
import { useT } from '../i18n';
import { attachmentOpenSurface } from '../lib/attachment-open-target';
import { discardAttachmentDraft, useAttachmentContent } from '../lib/open-attachment';
import AttachmentEditFields, { type FileViewProps } from './AttachmentEditFields';
import { AttachmentImage } from './AttachmentMenu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './QuestionAttachmentDialog.css';

export default function QuestionAttachmentDialog({ attachment, draftKey, onClose, onSave }: FileViewProps) {
  const original = useAttachmentContent(attachment);
  if (attachmentOpenSurface(attachment) !== 'image-dialog') return null;
  const imageUrl = original ? `data:${attachment.type.trim().toLowerCase()};base64,${original}` : attachment.thumbnailUrl;
  return <ImageDialog name={attachment.name} attachment={attachment} imageUrl={imageUrl} onClose={onClose} onCancel={() => discardAttachmentDraft(draftKey)}>
    {draftKey !== null ? <AttachmentEditFields {...{ attachment, draftKey, onClose, onSave }} />
      : attachment.extractedText && <p className="text-body whitespace-pre-wrap">{attachment.extractedText}</p>}
  </ImageDialog>;
}

export function ImageDialog({ name, attachment, imageUrl, onClose, onCancel, navigation, children }: {
  attachment?: FileViewProps['attachment'];
  name: string; imageUrl?: string; onClose: () => void; onCancel?: () => void;
  navigation?: { index: number; count: number; select: (index: number) => void }; children?: ReactNode;
}) {
  const t = useT();
  const heading = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  const image = useRef<HTMLImageElement>(null);
  const [originalWidth, setOriginalWidth] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string>();
  const move = (delta: number) => {
    if (!navigation) return;
    setOriginalWidth(0);
    navigation.select((navigation.index + delta + navigation.count) % navigation.count);
  };

  // The backdrop belongs to the modal too. Dismissing it must not dismiss
  // a question editor underneath or send the click through to the canvas.
  useDismissableLayer({ open: true, refs: [backdrop], modal: true, priority: 50,
    onDismiss: reason => { if (reason === 'escape') onCancel?.(); onClose(); } });

  return createPortal(<div ref={backdrop} data-scrim="viewport" data-scrim-light="dim" className="question-attachment-backdrop nodrag nopan nowheel"
    data-type-surface="portal" data-cursor="neutral" data-export-omit="attachment"
    onKeyDown={event => {
      if (!navigation || event.nativeEvent.isComposing || event.keyCode === 229 || originalWidth) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }}
    onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; event.stopPropagation(); }}
    onClick={event => {
      event.stopPropagation();
      if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
    }}
    onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <div role="dialog" aria-modal="true" aria-labelledby={heading} data-question-attachment-dialog
      className="question-attachment-dialog">
      <header>
        <h2 id={heading} className="text-title font-semibold truncate flex-1" data-tooltip={name} data-tooltip-overflow>{name}</h2>
        {navigation && <>
          <button type="button" aria-label={t('activity.previousImage')} className="question-attachment-icon" onClick={() => move(-1)}><ChevronLeft size={16} aria-hidden /></button>
          <span className="text-control text-ink-muted tabular-nums shrink-0" aria-live="polite">{navigation.index + 1} / {navigation.count}</span>
          <button type="button" aria-label={t('activity.nextImage')} className="question-attachment-icon" onClick={() => move(1)}><ChevronRight size={16} aria-hidden /></button>
        </>}
        <button type="button" aria-label={t('common.close')} onClick={onClose} className="question-attachment-icon"><X size={18} aria-hidden /></button>
      </header>
      <div className="question-attachment-fields">
        <div className="question-attachment-image-frame">
          {imageUrl && imageUrl !== failedUrl ? <>
            <div key={navigation?.index} className="question-attachment-image-scroll" data-actual-size={!!originalWidth || undefined}>
              <AttachmentImage ref={image} file={attachment} src={imageUrl} alt={name} data-attachment-original onError={() => setFailedUrl(imageUrl)}
                style={originalWidth ? { width: `calc(${originalWidth}px / var(--ui-scale))` } : undefined} />
            </div>
            <button type="button" aria-label={t(originalWidth ? 'attach.fitImage' : 'attach.actualSize')}
              className="question-attachment-icon" onClick={() => setOriginalWidth(originalWidth ? 0 : image.current?.naturalWidth ?? 0)}>
              {originalWidth ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
            </button>
          </> : <p className="p-4 text-control text-ink-muted" role="status">{t('attach.imageUnavailable')}</p>}
        </div>
        {children}
      </div>
    </div>
  </div>, document.body);
}
