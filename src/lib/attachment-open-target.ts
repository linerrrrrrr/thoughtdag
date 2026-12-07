import type { Attachment } from '../types';

export type AttachmentOpenSource =
  | { kind: 'node'; ownerNodeId: string; originNodeId: string }
  | { kind: 'landing' }
  | { kind: 'snapshot'; snapshotKey: string; ownerNodeId: string; originNodeId: string };

export interface AttachmentOpenTarget {
  projectId: string | null;
  source: AttachmentOpenSource;
  attachmentId: string;
  mode: 'read' | 'edit';
}

export interface AttachmentOpenEnvironment {
  projectId: string | null;
  switching: boolean;
  readOnly: boolean;
  hasNode: (nodeId: string) => boolean;
  getNodeAttachment: (ownerNodeId: string, attachmentId: string) => Attachment | undefined;
  getLandingAttachment: (attachmentId: string) => Attachment | undefined;
  getSnapshotAttachment: (snapshotKey: string, ownerNodeId: string, attachmentId: string) => Attachment | undefined;
}

export interface ResolvedAttachmentOpenTarget {
  attachment: Attachment;
  surface: 'image-dialog' | 'right-details';
  readOnly: boolean;
  canSaveText: boolean;
  identityKey: string;
  /** Legacy question-attachment draft base; read-only views never bind editable drafts. */
  draftKey: string | null;
}

/** Use this same MIME rule in routing, tile ARIA attributes and the image-dialog guard. */
export function attachmentOpenSurface(attachment: Pick<Attachment, 'type'>): ResolvedAttachmentOpenTarget['surface'] {
  return attachment.type.trim().toLowerCase().startsWith('image/') ? 'image-dialog' : 'right-details';
}

/** Callers filter tool records with isFileMaterial; an unfinished pending file has no Attachment. */
export function createAttachmentOpenTarget(input: {
  projectId: string | null;
  source: AttachmentOpenSource;
  attachment: Attachment | undefined;
  mode?: AttachmentOpenTarget['mode'];
}): AttachmentOpenTarget | null {
  if (!input.attachment?.id) return null;
  return {
    projectId: input.projectId,
    source: { ...input.source },
    attachmentId: input.attachment.id,
    mode: input.mode ?? 'read',
  };
}

/** Resolve current ownership on every render and again immediately before any save. */
export function resolveAttachmentOpenTarget(
  target: AttachmentOpenTarget | null,
  env: AttachmentOpenEnvironment,
): ResolvedAttachmentOpenTarget | null {
  if (!target || env.switching || target.projectId !== env.projectId) return null;
  const { source, attachmentId } = target;
  let attachment: Attachment | undefined;
  if (source.kind === 'node') {
    if (!env.hasNode(source.ownerNodeId) || !env.hasNode(source.originNodeId)) return null;
    attachment = env.getNodeAttachment(source.ownerNodeId, attachmentId);
  } else if (source.kind === 'landing') {
    attachment = env.getLandingAttachment(attachmentId);
  } else {
    // A historical view must never fall back to a current node with the same IDs.
    attachment = env.getSnapshotAttachment(source.snapshotKey, source.ownerNodeId, attachmentId);
  }
  if (!attachment || attachment.id !== attachmentId) return null;
  const readOnly = env.readOnly || target.mode === 'read' || source.kind === 'snapshot'
    || (source.kind === 'node' && source.ownerNodeId !== source.originNodeId);
  const owner = source.kind === 'landing' ? null : source.ownerNodeId;
  const identityKey = JSON.stringify([
    target.projectId, source.kind, source.kind === 'snapshot' ? source.snapshotKey : null,
    owner, source.kind === 'landing' ? null : source.originNodeId, attachmentId, target.mode,
  ]);
  const mime = attachment.type.split(';', 1)[0].trim().toLowerCase();
  return {
    attachment: mime === attachment.type ? attachment : { ...attachment, type: mime },
    // MIME is authoritative; a PDF thumbnail or a filename suffix cannot make it an image.
    surface: attachmentOpenSurface(attachment),
    readOnly,
    canSaveText: !readOnly && !attachment.isExtracting,
    identityKey,
    // Keep the existing name/text prefixes and base so even empty saved session drafts survive.
    draftKey: readOnly ? null : JSON.stringify([target.projectId, source.kind === 'landing' ? 'landing' : owner, attachmentId]),
  };
}
