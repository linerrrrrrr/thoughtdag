import type { Attachment } from '../types';
import { decodeBytes, loadAttachmentContent, loadDocumentContent, loadNodePdfFile } from './attachment-vault';
import { hasNativeOfficeSource } from './office-formats';
import { downloadFile } from './export';

export type AttachmentSource = Attachment | { name: string; imageUrl: string };

/** Read the selected file revision only when the user requests its bytes. */
async function fileBlob(file: AttachmentSource): Promise<Blob> {
  if ('imageUrl' in file) {
    // Inline figures have no attachment record. Never fetch a remote image here.
    if (!/^data:image\//i.test(file.imageUrl)) throw new Error('Missing inline image');
    return (await fetch(file.imageUrl)).blob();
  }
  const type = file.type.split(';', 1)[0].trim().toLowerCase() || 'application/octet-stream';
  if (type.startsWith('video/') || file.videoChunks) return (await import('./video-storage')).videoBlob(file);
  const office = hasNativeOfficeSource(file);
  const pdf = type === 'application/pdf';
  const content = await (office ? loadDocumentContent(file) : pdf ? loadNodePdfFile(file) : loadAttachmentContent(file));
  if (!content && (file.size > 0 || file.contentInVault || type.startsWith('image/') || pdf || office)) {
    throw new Error('Missing original');
  }
  const binary = file.opaqueFile || type.startsWith('image/') || pdf || office;
  return new Blob([binary ? decodeBytes(content) : content], { type });
}

export async function downloadAttachment(file: AttachmentSource) {
  const blob = await fileBlob(file);
  let name = file.name;
  if ('imageUrl' in file) {
    const ext = blob.type.split(/[;+]/)[0].slice('image/'.length).replace(/^jpeg$/, 'jpg');
    name = name.trim() || 'image';
    if (ext && !name.toLowerCase().replace(/\.jpeg$/, '.jpg').endsWith('.' + ext)) name += '.' + ext;
  }
  downloadFile(name, blob, blob.type);
}

async function clipboardPng(file: AttachmentSource) {
  const blob = await fileBlob(file);
  if (blob.type === 'image/png') return blob;
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Cannot render image');
    ctx.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      png => png ? resolve(png) : reject(new Error('Cannot encode image')), 'image/png'));
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export function copyAttachmentImage(file: AttachmentSource) {
  // Start the write within the user gesture, including for a vaulted image.
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': clipboardPng(file) })]);
}
