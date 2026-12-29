import type { ReactNode, RefCallback } from 'react';
import { X } from 'lucide-react';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { fileIdentity, fileSizeLabel } from '../lib/file-identity';
import { isViewerMode } from '../lib/viewer';
import FileIdentity, { FileName } from './FileIdentity';

export default function FileAttachmentHeader({ attachment, onRemove, statusRef, inNodeHeader, nodeName, children }: {
  attachment: Attachment; onRemove?: () => void;
  statusRef?: RefCallback<HTMLSpanElement>;
  inNodeHeader?: boolean;
  nodeName?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  const extension = fileIdentity(attachment.name).extension;
  const size = fileSizeLabel(attachment.size);
  const pages = attachment.numPages != null ? `${attachment.numPages}p` : '';
  if (inNodeHeader) {
    const details = [attachment.name, size, pages].filter(Boolean).join(' · ');
    return <div className="node-header-main w-full min-w-0">
      <div className="material-document-identity">
        <div className="node-header-identity"><FileIdentity name={attachment.name} mime={attachment.type} /></div>
        <div className="node-header-author min-w-0 flex-1">
          {nodeName}
          <div className="material-file-name" data-cursor="inherit" tabIndex={0} data-tooltip={details}>
            <FileName name={attachment.name} />
          </div>
          {attachment.isExtracting && <span className="text-meta text-accent truncate">{t('attach.extracting')}</span>}
          {statusRef && <span className="material-document-status empty:hidden" ref={statusRef} />}
        </div>
      </div>
      <div className="node-header-actions nodrag nopan"
        onDoubleClick={event => event.stopPropagation()}>
        {children}
      </div>
    </div>;
  }
  return <div data-type-surface="material-control" data-node-control="row" className="material-file-row material-file-header nodrag nopan" data-file-header={attachment.id}
    onDoubleClick={event => event.stopPropagation()}>
    <FileIdentity name={attachment.name} mime={attachment.type} />
    <div className="material-file-details min-w-0 flex-1">
      <div className="material-file-name" data-tooltip={attachment.name} data-tooltip-overflow>{attachment.name}</div>
      <div className="material-file-meta">
        {extension && <span>{extension.slice(1).toUpperCase()}</span>}
        {size && <span>{size}</span>}
        {attachment.isExtracting && <span className="text-accent">{t('attach.extracting')}</span>}
        {pages && <span>{pages}</span>}
        {statusRef && <span ref={statusRef} />}
      </div>
    </div>
    {children}
    {!isViewerMode && onRemove && <button type="button" data-attachment-remove data-export-omit="edit" onClick={event => { event.stopPropagation(); onRemove(); }}
      aria-label={t('actions.removeAttachment')}
      className="w-8 h-8 shrink-0 rounded-control flex items-center justify-center text-ink-faint hover:bg-wash hover:text-danger">
      <X size={15} strokeWidth={1.75} />
    </button>}
  </div>;
}
