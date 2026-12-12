import type { Attachment, PdfAnnotation } from '../types';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { decodeBytes, saveDocumentRevision, savePdfFileRevision } from './attachment-vault';
import { attachmentOfficeFormat, hasNativeOfficeSource } from './office-formats';
import { DocumentSourceError } from './document-errors';
import { openPdf } from './attachments';

export { fileEditPreview } from './document-edit-preview';
export { loadNodePdfFile } from './attachment-vault';

export async function officeRevisionPatch(attachment: Attachment, blob: Blob): Promise<Partial<Attachment>> {
  const format = attachmentOfficeFormat(attachment);
  if (!format) throw new Error('Unsupported Office file.');
  if (format === 'docx') return docxRevisionPatch(attachment, blob);
  const { officeReadingMetadata } = await import('./office-index');
  const { text, ...metadata } = await officeReadingMetadata(format, await blob.arrayBuffer());
  const revision = await saveDocumentRevision(attachment, blob);
  return { ...revision, ...metadata, size: blob.size, editedText: text, editedHtml: undefined,
    digest: undefined, digestBy: undefined };
}

export async function docxRevisionPatch(attachment: Attachment, blob: Blob): Promise<Partial<Attachment>> {
  const { readDocxTableProjection } = await import('./docx-preview-tables');
  const { docxReadingMetadata } = await import('./document-highlights');
  const bytes = await blob.arrayBuffer();
  const [{ text, tables }, metadata] = await Promise.all([
    readDocxTableProjection(bytes), docxReadingMetadata(bytes, attachment.documentHighlights, attachment.docxChapters),
  ]);
  const revision = await saveDocumentRevision(attachment, blob);
  const hasRevision = attachment.editedDocxRevision || attachment.editedDocxContent !== undefined || attachment.editedDocxSavedAt;
  return {
    ...revision, ...metadata, size: blob.size, editedText: text, docxPreviewTables: tables, editedHtml: undefined, digest: undefined, digestBy: undefined,
    ...(!hasRevision && {
      legacyDocumentHtml: attachment.legacyDocumentHtml ?? attachment.editedHtml,
      legacyDocumentText: attachment.legacyDocumentText ?? attachment.editedText,
    }),
  };
}

function mergePdfMarks(current: PdfAnnotation[], saved: PdfAnnotation[], incoming: PdfAnnotation[]) {
  const base = new Map(saved.map(mark => [mark.id, mark]));
  const remote = new Map(incoming.map(mark => [mark.id, mark]));
  return current.flatMap(mark => {
    // Preserve locally added or edited overlays. Untouched overlays follow
    // the ordinary PDF editor, including its deletions and page changes.
    if (JSON.stringify(base.get(mark.id)) !== JSON.stringify(mark)) return [mark];
    const updated = remote.get(mark.id);
    return updated ? [updated] : [];
  });
}

async function pdfRevisionPatch(attachment: Attachment, content: string): Promise<Partial<Attachment>> {
  const doc = await openPdf(content);
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const text = await page.getTextContent();
      pages.push(text.items.map(item => 'str' in item ? item.str : '').join(' '));
      page.cleanup();
    }
    const bytes = await doc.getData();
    const saved = attachment.pdfSavedAnnotations ?? [];
    const { readSavedCanvasMarks } = await import('./pdf-annotations');
    const incoming = await readSavedCanvasMarks(bytes, doc, saved);
    return {
      pdfFileRevision: await savePdfFileRevision(content), pdfFileContent: undefined, size: bytes.length,
      pdfSavedAnnotations: incoming, pdfAnnotations: mergePdfMarks(attachment.pdfAnnotations ?? [], saved, incoming),
      numPages: doc.numPages, extractedText: pages.join('\n\n').trim(), editedText: undefined,
      editedHtml: undefined, extractedBy: undefined, digest: undefined, digestBy: undefined,
      pageImages: undefined, isExtracting: false,
    };
  } finally { await doc.destroy(); }
}

export async function applyNodeFile(projectId: string, nodeId: string, attachment: Attachment,
  content: string, encoding: 'utf8' | 'base64', isCurrent: () => boolean, diskRevision: string): Promise<void> {
  if (encoding !== 'base64') throw new Error('A binary node file must supply its complete bytes.');
  let patch: Partial<Attachment>;
  if (hasNativeOfficeSource(attachment)) {
    patch = await officeRevisionPatch(attachment, new Blob([decodeBytes(content)], { type: attachment.type }));
  } else if (attachment.type === 'application/pdf') {
    patch = await pdfRevisionPatch(attachment, content);
  } else throw new Error('Unsupported document format.');
  const project = useProjects.getState();
  const state = useStore.getState();
  const live = state.nodes.find(node => node.id === nodeId)?.data.attachments?.find(att => att.id === attachment.id);
  if (!live || project.switching || (project.activeId ?? 'default') !== projectId || !isCurrent()
    || live.editedDocxRevision !== attachment.editedDocxRevision || live.pdfFileRevision !== attachment.pdfFileRevision
    || live.pdfAnnotations !== attachment.pdfAnnotations) throw new DocumentSourceError('document.editChanged');
  state.pushHistory();
  state.setAttachmentData(nodeId, attachment.id, { ...patch, nodeFileRevision: diskRevision });
  state.pushHistory();
}
