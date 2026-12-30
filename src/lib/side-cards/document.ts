import JSZip from 'jszip';
import { encodeBytes } from '../attachment-vault';
import { inspectOfficePackage, patchOfficePackage, type OfficeInspection } from '../agents/office-package';
import { documentDocxBlob } from '../docx-export';
import { packageReader } from '../office-index';
import { changedText, invalidEdit, type CardResponse } from './response';

export async function readCardDocument(content: string) {
  return inspectOfficePackage('docx', content);
}

export async function reviseDocument(source: { content: string; index: OfficeInspection } | undefined, change: CardResponse) {
  if (change.slides.length || (!change.paragraphs.length && !change.edits.length)) throw invalidEdit();
  if (!source) {
    if (change.edits.length) throw invalidEdit();
    const article = document.createElement('article');
    for (const text of change.paragraphs) {
      const p = document.createElement('p');
      p.textContent = text;
      article.append(p);
    }
    return { page: 1, content: encodeBytes(new Uint8Array(await (await documentDocxBlob(article.innerHTML)).arrayBuffer())) };
  }
  const edits = change.edits.map(edit => {
    const field = source.index.fields.find(f => f.target === edit.target);
    if (!field?.editable || Object.keys(edit).some(key => !['target', 'before', 'after'].includes(key))) throw invalidEdit();
    return { target: edit.target, before: field.value, after: changedText(field.value, edit) };
  });
  // The package writer checks digital signatures and preserves unmodified runs and media.
  let content = await patchOfficePackage('docx', source.content, source.index, edits);
  if (change.paragraphs.length) {
    const zip = await JSZip.loadAsync(content, { base64: true });
    const doc = (await packageReader(zip).xml('word/document.xml', true))!;
    const ns = doc.documentElement.namespaceURI;
    const body = doc.getElementsByTagNameNS(ns, 'body')[0];
    const section = Array.from(body.children).find(el => el.localName === 'sectPr');
    for (const text of change.paragraphs) {
      const p = doc.createElementNS(ns, 'w:p'), run = doc.createElementNS(ns, 'w:r');
      const value = doc.createElementNS(ns, 'w:t');
      value.textContent = text;
      value.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      run.append(value);
      p.append(run);
      body.insertBefore(p, section ?? null);
    }
    zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));
    content = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
    const checked = await readCardDocument(content);
    if (change.paragraphs.some((text, i) => checked.fields[source.index.fields.length + i]?.value !== text)) throw invalidEdit();
  }
  return { page: 1, content };
}
