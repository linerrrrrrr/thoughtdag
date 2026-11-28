import type { Attachment } from '../../src/types';
import { html, notebook, paragraph, plain, webPage } from '../examples/content/fixtures';
import docxFile from '../examples/content/field-note.docx?url&inline';
import pdfFile from '../examples/content/field-note.pdf?url&inline';
import cardImage from '../../design-reviews/node-header.png?url&inline';

export const observationDate = '2025-06-01T10:00:00Z';

function binary(id: string, name: string, type: string, url: string): Attachment {
  const content = url.slice(url.indexOf(',') + 1);
  return { id, name, type, size: atob(content).length, content, addedAt: observationDate };
}

export function makeScenarioMaterials() {
  const pdf: Attachment = {
    ...binary('survey-pdf', '路线采样.pdf', 'application/pdf', pdfFile),
    renderMode: 'full', numPages: 2, extractedText: 'Field notes\nRoute A: river path.\nRoute B: market lane.',
    pdfAnnotations: [{ id: 'survey-mark', page: 1, kind: 'note', rects: [[0.08, 0.22, 0.35, 0.03]],
      text: 'Field notes', comment: '在同一时段记录两条路线。', color: '#ffe467', createdAt: observationDate }],
  };
  const docx: Attachment = {
    ...binary('survey-docx', '街区观察记录.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docxFile),
    documentHtml: html, extractedText: paragraph,
  };
  const image: Attachment = {
    ...binary('survey-image', '记录卡界面.png', 'image/png', cardImage),
    extractedText: '观察记录卡的界面截图，标记了标题栏与操作入口。', renderMode: 'full',
  };
  return { pdf, docx, image, html: structuredClone(webPage), notebook: structuredClone(notebook), text: structuredClone(plain) };
}
