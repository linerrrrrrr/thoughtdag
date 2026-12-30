import type { Attachment } from '../types';

const mimeTypes = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export type OfficeFormat = keyof typeof mimeTypes;
export function officeMime(format: OfficeFormat) { return mimeTypes[format]; }
export function officeFormat(name: string): OfficeFormat | undefined {
  return /\.(docx|xlsx|pptx)$/i.exec(name)?.[1].toLowerCase() as OfficeFormat | undefined;
}

export type OfficeFile = Pick<Attachment, 'name' | 'type' | 'opaqueFile'>;
const byMime = new Map(Object.entries(mimeTypes).map(([format, mime]) => [mime as string, format as OfficeFormat]));

/** A preview PDF can intentionally keep the name of the native file. */
export function attachmentOfficeFormat(file: OfficeFile): OfficeFormat | undefined {
  if (file.opaqueFile) return;
  const mime = (file.type ?? '').split(';', 1)[0].trim().toLowerCase();
  const known = byMime.get(mime);
  if (known) return known;
  const ext = officeFormat(file.name);
  if (!mime || mime === 'application/octet-stream' || (ext === 'docx' && mime.startsWith('text/'))) return ext;
}
export function isOfficeDocument(file: OfficeFile): boolean {
  return attachmentOfficeFormat(file) !== undefined;
}
export function hasNativeOfficeSource(file: Attachment): boolean {
  const format = attachmentOfficeFormat(file);
  return !!format && (!!file.editedDocxRevision || !!file.editedDocxContent
    || (!file.type?.startsWith('text/') && (!!file.content || !!file.contentInVault)));
}

export async function blankOfficeBlob(format: OfficeFormat): Promise<Blob> {
  if (format === 'docx') {
    const { documentDocxBlob } = await import('./docx-export');
    return documentDocxBlob('');
  }
  const { blankPackage } = await import('./office-blank');
  return blankPackage(format);
}
