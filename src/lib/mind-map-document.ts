import { createElement } from 'react';
import Markdown from 'react-markdown';
import math from 'remark-math';
import gfm from 'remark-gfm';
import katex from 'rehype-katex';
import type { MindMapTopicData } from '../types';
import { t } from '../i18n';
import { decodeBytes, encodeBytes } from './attachment-vault';
import { figureLabel, rasterData } from './answer-assets';
import { readFileToAttachment } from './attachments';
import { loadPdfjs } from './pdf-document-cache';
import { normalizeMath } from './markdown-math';
import { officeMime } from './office-formats';

export type TopicDocument = NonNullable<MindMapTopicData['bodyDocument']>;
export type TopicInsert = { markdown: string; images: File[] };
export interface TopicPaper { width: number; inset: number }

// Canvas units are CSS pixels at 100% camera zoom. DOCX uses 1/20 pt.
const twips = (px: number) => Math.round(px * 15);
const edge = 3;

// Reuse only the PDF runtime. Each topic still releases its own document,
// decoded pages and text on unmount. Retire the worker after a quiet period.
let worker: import('pdfjs-dist').PDFWorker | undefined;
let readers = 0;
let expiry: ReturnType<typeof setTimeout>;
function retireWorker() {
  if (readers) return;
  clearTimeout(expiry);
  expiry = setTimeout(() => { worker?.destroy(); worker = undefined; }, 30000);
}

export function warmTopicPdf() {
  if (worker) return;
  void loadPdfjs().then(pdfjs => {
    worker ??= new pdfjs.PDFWorker({ verbosity: 0 });
    retireWorker();
  }).catch(() => {});
}

export async function openTopicPdf(source: string | Uint8Array<ArrayBuffer>) {
  const pdfjs = await loadPdfjs();
  const data = typeof source === 'string' ? decodeBytes(source) : source;
  worker ??= new pdfjs.PDFWorker({ verbosity: 0 });
  const task = pdfjs.getDocument({ worker, data, verbosity: 0 });
  clearTimeout(expiry);
  readers++;
  const release = async () => {
    try { await task.destroy(); }
    finally { readers--; retireWorker(); }
  };
  try { return { doc: await task.promise, release }; }
  catch (error) { await release(); throw error; }
}

async function sizePage(content: string, paper: TopicPaper, height: number) {
  const { default: JSZip } = await import('jszip');
  const pkg = await JSZip.loadAsync(content, { base64: true });
  const path = 'word/document.xml';
  const xml = await pkg.file(path)!.async('string');
  const size = '<w:pgSz w:w="' + twips(paper.width) + '" w:h="' + twips(height) +
    '" w:orient="' + (paper.width > height ? 'landscape' : 'portrait') + '"/>';
  const margin = '<w:pgMar w:top="' + twips(edge) + '" w:bottom="' + twips(edge) +
    '" w:left="' + twips(paper.inset) + '" w:right="' + twips(paper.inset) +
    '" w:header="0" w:footer="0" w:gutter="0"/>';
  const updated = xml.replace(/<w:pgSz\b[^>]*\/>/g, size).replace(/<w:pgMar\b[^>]*\/>/g, margin);
  if (updated === xml) return content;
  pkg.file(path, updated);
  return pkg.generateAsync({ type: 'base64', compression: 'DEFLATE' });
}

// The editor gets spare drawing space below the last line. It is clipped by
// the topic and is removed from both files before publishing the result.
export async function topicWorkingCopy(topic: MindMapTopicData, paper: TopicPaper, insert?: TopicInsert) {
  const content = await topicSource(topic, insert, paper.width - paper.inset * 2);
  const prior = (topic.bodyDocument?.aspect ?? 0) * (topic.bodyDocument?.width ?? paper.width);
  return sizePage(content, paper, Math.max(2400, Math.ceil(prior) + 640));
}

export const topicImageTypes = 'image/png,image/jpeg,image/webp,image/gif';

export async function topicImage(file: File) {
  if (!topicImageTypes.split(',').includes(file.type)) throw new Error('Unsupported image');
  const src = (await readFileToAttachment(file))?.thumbnailUrl;
  if (!rasterData(src)) throw new Error('Invalid image');
  const image = new Image();
  image.src = src;
  await image.decode();
  if (file.type !== 'image/webp') return src;
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

// Migrate legacy Markdown or append an explicit paste to the native package.
export async function topicSource(topic: MindMapTopicData, insert?: TopicInsert, maxImageWidth = 296): Promise<string> {
  const current = topic.bodyDocument?.docx;
  if (current && !insert) return current;
  const [{ Document, Packer, Paragraph, patchDocument, PatchType }, { htmlToContent }] =
    await Promise.all([import('docx'), import('docx/html')]);
  const markup = (current ? [] : [topic.body]).concat(insert?.markdown).filter(Boolean).join('\n\n');
  const template = document.createElement('template');
  if (markup) {
    const { renderToStaticMarkup } = await import('react-dom/server');
    template.innerHTML = renderToStaticMarkup(createElement(Markdown, {
      remarkPlugins: [math, gfm], rehypePlugins: [katex], skipHtml: true, children: normalizeMath(markup),
    }));
    for (const img of template.content.querySelectorAll('img')) {
      const index = topic.figures?.findIndex((_, i) => img.getAttribute('src') === figureLabel(i));
      const image = index == null ? null : topic.figures?.[index];
      if (!image || !rasterData(image.src)) { img.replaceWith(img.alt); continue; }
      img.src = image.src;
      img.width = Math.round(image.percent * maxImageWidth / 100);
      img.height = Math.round(img.width * image.height / image.width);
    }
    for (const math of template.content.querySelectorAll('.katex')) {
      const tex = math.querySelector('annotation')?.textContent;
      if (tex) {
        const span = document.createElement('span');
        span.dataset.latex = tex;
        span.textContent = tex;
        math.replaceWith(span);
      }
    }
  }
  for (const file of insert?.images ?? []) {
    const p = document.createElement('p');
    const image = document.createElement('img');
    image.src = await topicImage(file);
    p.append(image);
    template.content.append(p);
  }
  const children = htmlToContent(template.innerHTML, { maxImageWidth });
  if (!current) {
    return Packer.toBase64String(new Document({
      styles: { default: { document: { run: { size: 24 }, paragraph: { spacing: { after: 88 } } } } },
      sections: [{ properties: { page: { size: { width: 4755, height: 7020 },
        margin: { left: 132, right: 132, top: 132, bottom: 132, header: 0, footer: 0 } } },
        children: children.length ? children : [new Paragraph('')] }],
    }));
  }
  // Append to the package rather than rewriting the user's tables, drawings or equations.
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(current, { base64: true });
  const xml = await zip.file('word/document.xml')!.async('string');
  const token = crypto.randomUUID();
  const end = xml.lastIndexOf('<w:sectPr');
  const pos = end < 0 ? xml.lastIndexOf('</w:body>') : end;
  if (pos < 0 || xml.indexOf('</w:body>', pos) < 0) throw new Error('Invalid topic package');
  zip.file('word/document.xml', xml.slice(0, pos) + '<w:p><w:r><w:t>{{' + token + '}}</w:t></w:r></w:p>' + xml.slice(pos));
  return patchDocument({ outputType: 'base64', data: await zip.generateAsync({ type: 'uint8array' }),
    patches: { [token]: { type: PatchType.DOCUMENT, children } }, recursive: false });
}

export function exportTopicDocument(content: string, title: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([decodeBytes(content)], { type: officeMime('docx') }));
  link.download = (title.replace(/[\\/:*?"<>|]/g, '_') || 'topic') + '.docx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// Include non-text content in the measurements. A pasted image or table
// below the last glyph must not be cropped. PDF points use 72 units per inch.
export async function readTopicDocument(docx: string, bytes: Uint8Array<ArrayBuffer>, paper: TopicPaper, measured: number) {
  const { doc, release } = await openTopicPdf(bytes.slice());
  const pdf = import('pdf-lib');
  const sizes: { width: number; height: number; used: number }[] = [];
  const text: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const sheet = await doc.getPage(i);
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(1.5, 1024 / width, 4608 / height);
      const viewport = sheet.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d')!;
      const [, content] = await Promise.all([sheet.render({ canvasContext: ctx, viewport }).promise, sheet.getTextContent()]);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let last = pixels.length - 1;
      while (last >= 0 && pixels[last] >= 248) last--;
      const bottom = last < 0 ? 0 : Math.floor(last / (canvas.width * 4)) + 1;
      const used = bottom ? Math.min(height, bottom / scale + edge * .75) : 0;
      sizes.push({ width, height, used });
      canvas.width = canvas.height = 0;
      text.push(content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join(''));
      sheet.cleanup();
    }
  } finally { await release(); }
  const body = text.join('\n').trim();
  if (!body && !sizes.some(page => page.used)) return { body: '', bodyDocument: undefined };

  const { PDFDocument } = await pdf;
  const source = await PDFDocument.load(bytes);
  // An external service can keep its original paper size while its host
  // resizes. Preserve that print scale and let the reading view reflow.
  const printedWidth = Math.round(sizes[0].width / .75);
  if (Math.abs(printedWidth - paper.width) > 1) paper = { ...paper, width: printedWidth };
  const width = paper.width * .75;
  const total = sizes.reduce((sum, page) => sum + page.used * width / page.width, 0);
  const height = Math.max(24, Math.ceil(total / .75), measured);
  const output = await PDFDocument.create();
  const page = output.addPage([width, height * .75]);
  let top = page.getHeight();
  for (const [i, size] of sizes.entries()) {
    if (!size.used) continue;
    const content = await output.embedPage(source.getPage(i), {
      left: 0, right: size.width, top: size.height, bottom: size.height - size.used,
    });
    const h = size.used * width / size.width;
    page.drawPage(content, { x: 0, y: top - h, width, height: h });
    top -= h;
  }
  const [packageContent, preview] = await Promise.all([sizePage(docx, paper, height), output.save()]);
  return {
    body: body || t('map.picture'),
    bodyDocument: {
      docx: packageContent, pdf: encodeBytes(preview),
      width: paper.width, aspect: height / paper.width,
    },
  };
}
