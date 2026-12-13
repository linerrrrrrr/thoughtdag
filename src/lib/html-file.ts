import type { Attachment } from '../types';

// Legacy files may have only a suffix, or a MIME type with a charset.
// The raw HTML and the extracted reading copy must stay separate.
export const HTML_EXTENSIONS = /\.x?html?$/i;

export function isHtmlFile(file: Pick<Attachment, 'name' | 'type' | 'opaqueFile'>): boolean {
  return !file.opaqueFile && (/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(file.type) || HTML_EXTENSIONS.test(file.name));
}
