import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import type { Attachment } from '../types';
import { useT } from '../i18n';
import { hasNativeOfficeSource } from '../lib/office-formats';
import { isDocxDocument } from '../lib/document-copy';
import { isViewerMode } from '../lib/viewer';
import FileAttachmentHeader from './FileAttachmentHeader';
import DocumentFreezeButton from './DocumentFreezeButton';
import { StructureEntry } from './StructureEntry';
import DocumentRichBody from './DocumentRichBody';
import type { OfficeDocumentEditorProps } from './OfficeDocumentEditor';
const OfficeDocumentEditor = lazy(() => import('./OfficeDocumentEditor'));
const PdfDocumentView = lazy(() => import('./PdfDocumentView'));

function DocumentAttachmentCard({ nodeId, attachment, fill, short, onRemove, onAnnotationEditingChange, onNativeEditingChange, actionsHost, nodeStatusHost, renderNodeTools }: {
  nodeId: string; attachment: Attachment; fill?: boolean; short?: boolean;
  onRemove: (nodeId: string, attachmentId: string) => void;
  onAnnotationEditingChange?: (attachmentId: string, active: boolean) => void;
  onNativeEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null;
  renderNodeTools?: OfficeDocumentEditorProps['renderNodeTools'];
  nodeStatusHost?: HTMLSpanElement | null;
}) {
  const t = useT();
  const cardRef = useRef<HTMLElement>(null);
  const [localStatus, setStatusHost] = useState<HTMLSpanElement | null>(null);
  const nodeHeader = nodeStatusHost !== undefined;
  const statusHost = nodeHeader ? nodeStatusHost : localStatus;
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    // React Flow listens for native mousedown events above the card. Let the
    // document and browser handle middle-button auto-scroll before stopping
    // that event from starting a competing canvas pan.
    const onMouseDown = (event: MouseEvent) => { if (event.button === 1) event.stopPropagation(); };
    card.addEventListener('mousedown', onMouseDown);
    return () => card.removeEventListener('mousedown', onMouseDown);
  }, []);
  const isDocx = isDocxDocument(attachment);
  const nativeOffice = hasNativeOfficeSource(attachment);
  return <section ref={cardRef} data-document-card={nodeHeader ? undefined : attachment.id} data-document-fill={fill || undefined}
    className={`flex min-w-0 min-h-0 flex-col ${fill ? 'flex-auto' : ''}`}
    onDoubleClick={event => event.stopPropagation()}>
    {!nodeHeader && <FileAttachmentHeader attachment={attachment} onRemove={() => onRemove(nodeId, attachment.id)} statusRef={setStatusHost}>
      {!isViewerMode && <DocumentFreezeButton nodeId={nodeId} attachment={attachment} />}
      <StructureEntry nodeId={nodeId} file={attachment} />
    </FileAttachmentHeader>}
    <Suspense fallback={<p data-type-surface="material-control" data-node-control className="text-control text-ink-faint">{t(isDocx ? 'richDocument.loading' : 'reader.loading')}</p>}>
      {attachment.type === 'application/pdf'
        ? <PdfDocumentView nodeId={nodeId} attachment={attachment} compact onEditingChange={active => onAnnotationEditingChange?.(attachment.id, active)} actionsHost={actionsHost} statusHost={statusHost} />
        : nativeOffice
          ? <OfficeDocumentEditor nodeId={nodeId} attachment={attachment} compact readOnly={isViewerMode}
            onEditingChange={onNativeEditingChange} actionsHost={actionsHost} statusHost={statusHost} renderNodeTools={renderNodeTools} />
          : <>
            {!isViewerMode && isDocx && <p data-type-surface="material-control" data-node-control className={`shrink-0 text-control text-ink-faint ${short ? 'truncate' : 'mb-3'}`}>{t('document.legacySource')}</p>}
            <div data-content-body data-document-body={attachment.id} className="min-h-0 flex-auto overflow-auto overscroll-contain nowheel nopan">
              <DocumentRichBody attachment={attachment} />
            </div>
          </>}
    </Suspense>
  </section>;
}

export default memo(DocumentAttachmentCard);
