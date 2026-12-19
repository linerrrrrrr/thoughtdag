import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { useT } from '../i18n';
import type { Attachment } from '../types';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { useUiStore } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { officeDocumentBoundaryRef } from '../lib/office-document-session';
import { discardAttachmentDraft, resolveOpenFile, useAttachmentContent, type useAttachmentNavigation } from '../lib/open-attachment';
import { hasNativeOfficeSource } from '../lib/office-formats';
import { isDocxDocument } from '../lib/document-copy';
import { isHtmlFile, TEXT_EXTENSIONS } from '../lib/attachments';
import { isMarkdownAttachment } from '../lib/ruler-chapters';
import { isNotebook } from '../lib/notebook';
import { questionAttachmentPatch } from '../lib/question-attachment-edit';
import AttachmentEditFields, { type FileViewProps } from './AttachmentEditFields';
import ReadingPanelShell from './focus-panel/ReadingPanelShell';
import QuestionAttachmentDialog from './QuestionAttachmentDialog';
import DocumentRichBody from './DocumentRichBody';
import { FileName } from './FileIdentity';
import { NotebookView } from './NotebookView';
import { HtmlMaterialView } from './HtmlMaterialView';
import { Markdown } from './Markdown';

const PdfDocumentView = lazy(() => import('./PdfDocumentView'));
const OfficeDocumentEditor = lazy(() => import('./OfficeDocumentEditor'));

export default function AttachmentHost({ navigation: { target, resolved }, landingFiles, updateLanding }: {
  navigation: ReturnType<typeof useAttachmentNavigation>;
  landingFiles: () => Attachment[];
  updateLanding: (id: string, patch: Partial<Attachment>) => void;
}) {
  if (!target || !resolved) return null;
  const close = () => {
    if (useUiStore.getState().attachmentTarget === target) useUiStore.setState({ attachmentTarget: null });
  };
  const save = (name: string, text: string) => {
    if (useUiStore.getState().attachmentTarget !== target) return false;
    const state = useStore.getState();
    const current = resolveOpenFile(target, state.nodes, landingFiles(), useProjects.getState());
    if (!current?.canSaveText) return false;
    const patch = questionAttachmentPatch(current.attachment, name, text);
    if (target.source.kind === 'landing') updateLanding(target.attachmentId, patch);
    else if (target.source.kind === 'node') {
      state.pushHistory();
      state.setAttachmentData(target.source.ownerNodeId, target.attachmentId, patch);
      state.pushHistory();
    } else return false;
    return true;
  };
  const props = { attachment: resolved.attachment, draftKey: resolved.draftKey, onClose: close, onSave: save };
  return resolved.surface === 'image-dialog' ? <QuestionAttachmentDialog key={resolved.identityKey} {...props} />
    : <AttachmentDetails key={resolved.identityKey} {...props} nodeId={target.source.kind === 'node' ? target.source.ownerNodeId : undefined} />;
}

function AttachmentDetails({ nodeId, ...props }: FileViewProps & { nodeId?: string }) {
  const { attachment, draftKey, onClose } = props;
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const [officeActions, setOfficeActions] = useState<HTMLDivElement | null>(null);
  const [officeStatus, setOfficeStatus] = useState<HTMLSpanElement | null>(null);
  const office = draftKey === null && nodeId && hasNativeOfficeSource(attachment);
  const paged = office || (draftKey === null && nodeId && attachment.type === 'application/pdf');
  const officeFrameRef = useMemo(() => ({ get current() { return officeDocumentBoundaryRef(panel).current; } }), []);
  useDismissableLayer({ open: true, refs: [panel, officeFrameRef], dismissOnOutside: false, onDismiss: () => {
    discardAttachmentDraft(draftKey);
    onClose();
  } });
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return <ReadingPanelShell ref={panel} tabIndex={-1} data-export-omit="attachment" data-attachment-details={attachment.id} aria-label={attachment.name}>
    <header className="focus-panel-header reader-heading flex items-center gap-related shrink-0">
      <button type="button" className="question-attachment-icon" data-attachment-back aria-label={t('attach.back')} onClick={onClose}><ArrowLeft size={16} /></button>
      <div className="min-w-0 flex-1">
        <h2 className="focus-panel-title" data-cursor="neutral" tabIndex={0} data-tooltip={attachment.name} data-tooltip-overflow>
          <span className="flex whitespace-nowrap"><FileName name={attachment.name} /></span>
        </h2>
        {office && <span ref={setOfficeStatus} className="reader-heading-status block truncate" />}
      </div>
      {office && <div className="reader-office-tools" ref={setOfficeActions} />}
      <button type="button" className="question-attachment-icon" aria-label={t('common.close')} onClick={onClose}><X size={16} /></button>
    </header>
    <div data-reader-body className={`min-h-0 flex-1 overflow-auto overscroll-contain ${paged ? '' : 'p-4'}`}>
      {draftKey !== null ? <AttachmentEditFields {...props} draftKey={draftKey} /> :
        <Suspense fallback={<p role="status">{t('reader.loading')}</p>}>
          {office && nodeId
            ? <OfficeDocumentEditor nodeId={nodeId} attachment={attachment} readOnly actionsHost={officeActions} statusHost={officeStatus} />
            : <AttachmentBody nodeId={nodeId} attachment={attachment} />}
        </Suspense>}
    </div>
  </ReadingPanelShell>;
}

function AttachmentBody({ nodeId, attachment }: { nodeId?: string; attachment: Attachment }) {
  const t = useT();
  if (nodeId && attachment.type === 'application/pdf') return <PdfDocumentView nodeId={nodeId} attachment={attachment} readOnly />;
  if (isDocxDocument(attachment)) {
    if (attachment.editedHtml || attachment.documentHtml || attachment.editedText || attachment.extractedText || attachment.content)
      return <DocumentRichBody attachment={attachment} />;
    return <p role="status">{t('document.originalUnavailable')}</p>;
  }
  if (isNotebook(attachment)) return <NotebookView att={attachment} />;
  return <FileContent nodeId={nodeId} attachment={attachment} />;
}

function FileContent({ nodeId, attachment }: { nodeId?: string; attachment: Attachment }) {
  const t = useT();
  const source = useAttachmentContent(attachment);
  if (source === undefined) return <p role="status">{t('reader.loading')}</p>;
  const binary = attachment.opaqueFile || !(isHtmlFile(attachment) || isMarkdownAttachment(attachment)
    || attachment.type.startsWith('text/') || TEXT_EXTENSIONS.test(attachment.name));
  if (binary || (!source && (attachment.contentInVault || attachment.size > 0))) return <>
    <p className="text-control text-ink-muted" role="status">{t(source ? 'attach.previewUnsupported' : 'pdfDocument.missing')}</p>
    {attachment.extractedText && <p className="text-body whitespace-pre-wrap">{attachment.extractedText}</p>}
    {binary && source && <a className="text-control text-accent" download={attachment.name}
      href={`data:application/octet-stream;base64,${source}`}>{t('attach.download')}</a>}
  </>;
  if (isHtmlFile(attachment)) return <HtmlMaterialView source={source} nodeId={nodeId} attachmentId={attachment.id} />;
  if (isMarkdownAttachment(attachment)) return <div className="markdown-body text-body"><Markdown>{source}</Markdown></div>;
  return <pre className="text-body whitespace-pre-wrap break-words">{source}</pre>;
}
