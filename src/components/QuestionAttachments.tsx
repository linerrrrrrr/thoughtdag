import { useRef } from 'react';
import { Loader2, Paperclip, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import type { Attachment } from '../types';
import { attachmentFileAccept } from '../lib/attachments';
import { isFileMaterial } from '../lib/node-files';
import { attachmentOpenSurface, type AttachmentOpenSource } from '../lib/attachment-open-target';
import { nodeAttachmentSource, openAttachment } from '../lib/open-attachment';
import { fileSizeLabel } from '../lib/file-identity';
import FileIdentity from './FileIdentity';
import { AttachmentButton } from './AttachmentMenu';
import { nodeImportScope, removePendingAttachmentFile, usePendingAttachmentFiles, type PendingAttachmentFile } from '../lib/node-file-import';
import { useStore } from '../store';
import './QuestionAttachments.css';

export function QuestionFilePicker({ onAttach }: { onAttach: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const t = useT();
  return <>
    <button type="button" className="question-attach-button" onClick={() => input.current?.click()}
      aria-label={t('landing.attach')}><Paperclip size={17} strokeWidth={1.75} aria-hidden /></button>
    <input ref={input} hidden type="file" multiple accept={attachmentFileAccept()}
      onChange={event => { onAttach(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
  </>;
}

interface TrayProps {
  source: AttachmentOpenSource;
  files?: Attachment[];
  pendingFiles: PendingAttachmentFile[];
  onRemove: (id: string) => void;
}

function QuestionAttachmentTile({ file, onOpen, onRemove }: {
  file: Attachment | PendingAttachmentFile;
  onOpen: (attachment: Attachment) => void;
  onRemove?: (id: string) => void;
}) {
  const t = useT();
  const attachment = 'content' in file ? file : undefined;
  const busy = !attachment || !!attachment.isExtracting;
  const image = attachment && attachmentOpenSurface(attachment) === 'image-dialog' &&
    (attachment.thumbnailUrl || (attachment.content && `data:${attachment.type.trim().toLowerCase()};base64,${attachment.content}`));
  const progress = !attachment && 'progress' in file ? file.progress : undefined;
  const progressDetail = !progress ? t('attach.readingFile') : progress.phase === 'queued' ? t('content.pdfQueued')
    : progress.phase === 'saving' ? t('content.pdfSaving')
    : progress.phase === 'transfer' ? fmt(t('content.pdfTransfer'), { percent: Math.round(progress.done / progress.total * 100) })
    : progress.total ? fmt(t('content.pdfExtractProgress'), { done: progress.done, total: progress.total }) : t('content.pdfExtracting');
  const detail = !attachment ? progressDetail : attachment.isExtracting ? t('attach.extracting')
    : attachment.numPages != null ? fmt(t('attach.pages'), { n: attachment.numPages }) : fileSizeLabel(attachment.size);
  const contents = <>
    <span className="question-attachment-art" aria-hidden="true">
      {image ? <img src={image} alt="" /> : busy ? <Loader2 size={19} className="animate-spin" /> : <FileIdentity name={file.name} mime={file.type} />}
    </span>
    <span className="question-file-copy">
      <span className="question-attachment-name text-control">{file.name}</span>
      <span className="question-attachment-detail text-meta" role={busy ? 'status' : undefined}
        aria-label={busy ? `${file.name} · ${detail}` : undefined}>{detail}</span>
    </span>
  </>;
  return <div className="question-attachment" data-action-scope data-question-attachment={attachment?.id}
    data-pending-attachment={attachment ? undefined : file.id}>
    {attachment ? <AttachmentButton file={attachment} type="button" className="question-attachment-face" data-attachment-open data-export-reading-label
      aria-haspopup={attachmentOpenSurface(attachment) === 'image-dialog' ? 'dialog' : undefined} aria-label={fmt(t('inputRegion.open'), { name: file.name })}
      data-tooltip={`${file.name}\n${detail}`} data-tooltip-overflow onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); onOpen(attachment); }}>{contents}</AttachmentButton>
      : <div className="question-attachment-face" data-tooltip={`${file.name}\n${detail}`} data-tooltip-overflow>{contents}</div>}
    {onRemove && <button type="button" data-attachment-remove data-reveal-action className="question-attachment-remove"
      aria-label={`${t('actions.removeAttachment')} · ${file.name}`} data-tooltip={t('actions.removeAttachment')}
      onClick={() => onRemove(file.id)}><X size={13} aria-hidden /></button>}
  </div>;
}

export function QuestionAttachmentTray({ source, files, pendingFiles = [], onRemove }: TrayProps) {
  const t = useT();
  // The read queue and the owning composer publish their updates separately.
  const unread = pendingFiles.filter(pending => !files?.some(file => file.id === pending.id));
  const items = [...(files?.filter(isFileMaterial) ?? []), ...unread];
  if (!items.length) return null;
  return <div className="question-attachments nodrag nopan nowheel" data-question-attachments role="group" aria-label={t('attach.title')}>
    {items.map(file =>
      <QuestionAttachmentTile key={file.id} file={file} onOpen={attachment => openAttachment(source, attachment, 'edit')} onRemove={onRemove} />)}
  </div>;
}

export function SentQuestionAttachments({ nodeId, files, snapshotKey }: { nodeId: string; files?: Attachment[]; snapshotKey?: string }) {
  const t = useT();
  const materials = files?.filter(isFileMaterial);
  if (!materials?.length) return null;
  return <div className="question-attachments question-attachments--sent nodrag nopan nowheel"
    data-question-attachments role="group" aria-label={t('attach.title')}>
    {materials.map(file => <QuestionAttachmentTile key={file.id} file={file}
      onOpen={attachment => openAttachment(snapshotKey
        ? { kind: 'snapshot', snapshotKey, ownerNodeId: nodeId, originNodeId: nodeId } : nodeAttachmentSource(nodeId), attachment)} />)}
  </div>;
}

/** Both question editors edit the same node attachments. */
export default function QuestionAttachments({ nodeId }: { nodeId: string }) {
  const files = useStore(state => state.nodes.find(node => node.id === nodeId)?.data.attachments);
  const scope = nodeImportScope(nodeId);
  const pendingFiles = usePendingAttachmentFiles(scope);
  return <QuestionAttachmentTray source={nodeAttachmentSource(nodeId)} files={files} pendingFiles={pendingFiles}
    onRemove={id => { if (!removePendingAttachmentFile(scope, id)) useStore.getState().removeAttachment(nodeId, id); }} />;
}
