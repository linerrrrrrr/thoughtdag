import { AlertTriangle, Check, ChevronRight, Loader2, Minus, X } from 'lucide-react';
import { fileIdentity } from '../../lib/file-identity';
import { fileKindIcons } from '../../lib/content-icons';
import { isFileMaterial } from '../../lib/node-files';
import { AttachmentButton } from '../AttachmentMenu';
import { nodeAttachmentSource, openAttachment } from '../../lib/open-attachment';
import { attachmentOpenSurface } from '../../lib/attachment-open-target';
import { isNotebook } from '../../lib/notebook';
import { useT, fmt } from '../../i18n';
import { isViewerMode } from '../../lib/viewer';
import type { Attachment } from '../../types';

export default function AttachmentsSection({
  nodeId,
  attachments: allAttachments,
  excludedAttachmentIds,
  includedAttachmentIds,
  removeAttachment,
  toggleExcludeAttachment,
  setAttachmentRenderMode,
  getInheritedAttachments,
}: {
  nodeId: string;
  attachments: Attachment[];
  excludedAttachmentIds: string[];
  includedAttachmentIds: string[];
  removeAttachment: (nodeId: string, attachmentId: string) => void;
  toggleExcludeAttachment: (nodeId: string, attachmentId: string, ancestorExcluded?: boolean) => void;
  setAttachmentRenderMode: (nodeId: string, attachmentId: string, mode: 'full' | 'text-only') => void;
  getInheritedAttachments: (nodeId: string) => { attachment: Attachment; sourceNodeId: string; sourceQuestion: string; excludedByAncestor: boolean }[];
}) {
  const t = useT();
  const attachments = allAttachments.filter(isFileMaterial);
  const inherited = getInheritedAttachments(nodeId).filter(item => isFileMaterial(item.attachment));
  const excludeSet = new Set(excludedAttachmentIds);

  const hasContent = attachments.length > 0 || inherited.length > 0;

  return (
    <div className="panel-card px-4 py-3">
      <details open className="group">
        <summary className="text-control font-semibold text-warm-ink hover:text-ink transition-colors flex items-center gap-1.5 select-none">
          <ChevronRight size={12} strokeWidth={1.75} className="transition-transform group-open:rotate-90" />
          {t('attach.title')}
          {hasContent && (
            <span className="text-ink-faint font-normal ml-1">
              {fmt(t('attach.local'), { n: attachments.length })}{inherited.length > 0 ? ` ${fmt(t('attach.inheritedBadge'), { n: inherited.length })}` : ''}
            </span>
          )}
        </summary>
        <div className="mt-2 space-y-3">
          {/* Local attachments */}
          {attachments.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-control text-ink-faint font-medium">{t('attach.thisNode')}</span>
              {attachments.map((att) => {
                return <div key={att.id} className="flex items-center gap-2 bg-wash rounded-content px-3 py-2 group">
                  <div className="min-w-0 flex-1">
                    <AttachmentRowButton attachment={att} owner={nodeId} origin={nodeId}>
                    <span className="text-meta text-ink-faint">
                      {(att.size / 1024).toFixed(1)} KB
                      {att.isExtracting && <span className="ml-1 text-accent"><Loader2 className="animate-spin inline" size={12} strokeWidth={1.75} /> {t('attach.extracting')}</span>}
                      {att.numPages != null && <span className="ml-1 text-ink-muted">• {fmt(t('attach.pages'), { n: att.numPages })}</span>}
                      {att.renderMode && <span className="ml-1 text-ink-muted">• {att.renderMode === 'full' ? t('attach.textVision') : t('attach.textOnly')}</span>}
                    </span>
                    </AttachmentRowButton>
                    {/* Render mode toggle for PDFs with >10 pages */}
                    {att.type === 'application/pdf' && att.numPages != null && att.numPages > 10 && !att.isExtracting && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-control text-warning"><AlertTriangle size={13} strokeWidth={1.75} aria-hidden />{fmt(t('attach.pagesWarning'), { n: att.numPages, tok: (att.numPages * 1500).toLocaleString() })}</span>
                        <button
                          data-export-omit="edit" onClick={() => setAttachmentRenderMode(nodeId, att.id, att.renderMode === 'full' ? 'text-only' : 'full')}
                          className={`text-control px-2 py-0.5 rounded-tag transition-colors ${
                            att.renderMode === 'full'
                              ? 'bg-accent/10 text-accent-strong'
                              : 'bg-line text-ink-muted'
                          }`}
                        >
                          {att.renderMode === 'full' ? t('attach.switchTextOnly') : t('attach.enableVision')}
                        </button>
                      </div>
                    )}
                    {/* A notebook's figures go with its cells unless switched off */}
                    {isNotebook(att) && !!att.figures?.length && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <span className="text-meta text-ink-faint">{fmt(t('attach.figures'), { n: att.figures.length })}</span>
                        <button
                          data-export-omit="edit" onClick={() => setAttachmentRenderMode(nodeId, att.id, att.renderMode === 'full' ? 'text-only' : 'full')}
                          className={`text-control px-2 py-0.5 rounded-tag transition-colors ${
                            att.renderMode === 'full'
                              ? 'bg-accent/10 text-accent-strong'
                              : 'bg-line text-ink-muted'
                          }`}
                        >
                          {att.renderMode === 'full' ? t('attach.switchTextOnly') : t('attach.enableVision')}
                        </button>
                      </div>
                    )}
                  </div>
                  {!isViewerMode && <button
                    data-export-omit="edit" onClick={() => removeAttachment(nodeId, att.id)}
                    aria-label={t('actions.removeAttachment')}
                    className="text-ink-faint hover:text-danger transition-colors shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <X size={14} strokeWidth={1.75} />
                  </button>}
                </div>;
              })}
            </div>
          )}

          {/* Inherited attachments */}
          {inherited.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-control text-ink-faint font-medium">{t('attach.inheritedFrom')}</span>
              {inherited.map(({ attachment: att, sourceNodeId, sourceQuestion, excludedByAncestor }) => {
                const isExcludedSelf = excludeSet.has(att.id);
                const includeSet = new Set(includedAttachmentIds);
                const isOverridden = includeSet.has(att.id); // re-included despite ancestor exclusion
                const isEffectivelyExcluded = isExcludedSelf || (excludedByAncestor && !isOverridden);
                return (
                  <div key={JSON.stringify([sourceNodeId, att.id])} className={`flex items-center gap-2 rounded-content px-3 py-2 transition-all ${isEffectivelyExcluded ? 'bg-danger-wash' : 'bg-wash'}`}>
                    <AttachmentRowButton attachment={att} owner={sourceNodeId} origin={nodeId} excluded={isEffectivelyExcluded}>
                      <span className="flex items-center gap-1 text-meta text-ink-faint">
                        <span className="truncate" data-tooltip={sourceQuestion} data-tooltip-overflow>← {sourceQuestion}</span>
                        {excludedByAncestor && !isOverridden && !isExcludedSelf && <span className="shrink-0 text-warning">• {t('attach.excludedUpstream')}</span>}
                        {isOverridden && <span className="shrink-0 text-success">• {t('attach.reIncluded')}</span>}
                      </span>
                    </AttachmentRowButton>
                    <button
                      data-export-omit="edit" onClick={() => toggleExcludeAttachment(nodeId, att.id, excludedByAncestor)}
                      aria-pressed={!isEffectivelyExcluded}
                      className={`inline-flex items-center gap-1 text-control px-2 py-1 rounded-control transition-colors shrink-0 ${
                        isEffectivelyExcluded
                          ? 'bg-danger/5 text-danger hover:bg-danger/10'
                          : isOverridden
                          ? 'bg-success-wash text-success hover:bg-success/10'
                          : 'bg-line text-ink-muted hover:bg-accent/10 hover:text-accent'
                      }`}
                      data-tooltip={excludedByAncestor && !isOverridden ? t('attach.titleExcludedUpstream') : isOverridden ? t('attach.titleReIncluded') : isExcludedSelf ? t('attach.titleInclude') : t('attach.titleExclude')}
                    >
                      {isEffectivelyExcluded ? <Minus size={14} aria-hidden /> : <Check size={14} aria-hidden />}
                      {excludedByAncestor && !isOverridden && !isExcludedSelf ? t('attach.btnUpstream') : isOverridden ? t('attach.btnReIncluded') : isExcludedSelf ? t('attach.btnExcluded') : t('attach.btnIncluded')}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {!hasContent && (
            <p className="text-control text-ink-faint italic">{t('attach.empty')}</p>
          )}
        </div>
      </details>
    </div>
  );
}

function AttachmentRowButton({ attachment, owner, origin, excluded, children }: {
  attachment: Attachment; owner: string; origin: string; excluded?: boolean; children: React.ReactNode;
}) {
  const t = useT();
  const Icon = fileKindIcons[fileIdentity(attachment.name, attachment.type).kind];
  const pdf = attachment.type === 'application/pdf';
  return <AttachmentButton file={attachment} type="button" data-attachment-open={attachment.id} data-export-reading-label
    data-open-export-reader={pdf ? owner : undefined} data-document-open={pdf ? attachment.id : undefined}
    aria-haspopup={attachmentOpenSurface(attachment) === 'image-dialog' ? 'dialog' : undefined}
    aria-label={fmt(t('inputRegion.open'), { name: attachment.name })} data-tooltip={attachment.name} data-tooltip-overflow
    className="flex items-center gap-2 min-w-0 w-full flex-1 text-left rounded-control hover:text-accent"
    onClick={() => openAttachment(nodeAttachmentSource(owner, origin), attachment)}>
    {attachment.thumbnailUrl ? <img src={attachment.thumbnailUrl} className="w-8 h-8 rounded-content object-cover shrink-0" alt="" /> :
      <span className="w-8 h-8 rounded-tag bg-line flex items-center justify-center text-ink-muted shrink-0"><Icon size={16} strokeWidth={1.75} /></span>}
    <span className="min-w-0 flex-1">
      <span className={`block text-control truncate ${excluded ? 'text-ink-faint line-through' : ''}`}>{attachment.name}</span>
      {children}
    </span>
  </AttachmentButton>;
}
