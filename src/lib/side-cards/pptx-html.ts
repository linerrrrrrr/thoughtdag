import JSZip from 'jszip';
import { packageReader } from '../office-index';

export const main = 'ppt/presentation.xml';
export const relPath = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');
export const all = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
export const first = (el: Element | Document | undefined, name: string) => el?.getElementsByTagNameNS('*', name)[0];
export const child = (el: Element | undefined, name: string) => el && Array.from(el.children).find(c => c.localName === name);
export const attr = (el: Element | undefined, key: string) => el?.getAttribute(key) ?? '';
export const serialize = (doc: Document) => new XMLSerializer().serializeToString(doc);
export const units = 9525;
const pixels = (el: Element | undefined, prop: string) => Math.round(Number(attr(el, prop)) / units * 1000) / 1000;
const color = (el?: Element) => {
  const value = attr(first(child(el, 'solidFill'), 'srgbClr'), 'val');
  return /^[a-f\d]{6}$/i.test(value) ? '#' + value : '';
};
const relId = (el: Element) => Array.from(el.attributes).find(a => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value;
type Reader = ReturnType<typeof packageReader>;

function textBody(parent: HTMLElement, body: Element) {
  const runs: { xml: Element; span: HTMLSpanElement }[] = [];
  const doc = parent.ownerDocument;
  for (const paragraph of Array.from(body.children).filter(el => el.localName === 'p')) {
    const line = doc.createElement('p');
    const props = child(paragraph, 'pPr');
    const align = attr(props, 'algn');
    if (align) line.style.textAlign = align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left';
    for (const element of paragraph.children) {
      if (element.localName === 'br') { line.append(doc.createElement('br')); continue; }
      const text = child(element, 't');
      if (!text) continue;
      const run = child(element, 'rPr') ?? child(props, 'defRPr');
      const span = doc.createElement('span');
      const size = Number(attr(run, 'sz'));
      // Preserve the document's own run formatting, in hundredths of a point.
      const font = attr(child(run, 'latin'), 'typeface');
      Object.assign(span.style, {
        fontSize: Number.isFinite(size) && size > 0 ? (size / 100) + 'pt' : '',
        fontWeight: attr(run, 'b') === '1' ? 'bold' : '',
        fontStyle: attr(run, 'i') === '1' ? 'italic' : '',
        color: color(run),
        fontFamily: font,
      });
      span.textContent = text.textContent;
      line.append(span);
      runs.push({ xml: text, span });
    }
    parent.append(line);
  }
  return runs;
}

function objectHtml(doc: Document, node: Element, page: number) {
  const meta = first(node, 'cNvPr');
  const id = attr(meta, 'id');
  const target = 's' + page + ':' + id;
  const xfrm = first(node, 'xfrm');
  const off = child(xfrm, 'off'), ext = child(xfrm, 'ext');
  const x = pixels(off, 'x'), y = pixels(off, 'y'), width = pixels(ext, 'cx'), height = pixels(ext, 'cy');
  const body = child(node, 'txBody');
  const role = attr(first(node, 'ph'), 'type');
  const title = body && (['title', 'ctrTitle'].includes(role) || /^(title|标题)(\s+\d+)?$/i.test(attr(meta, 'name')));
  const el = doc.createElement(title ? 'header' : 'div');
  el.dataset.target = target;
  el.dataset.kind = node.localName;
  if (attr(meta, 'name')) el.dataset.name = attr(meta, 'name');
  if (off && ext) Object.assign(el.style, { position: 'absolute', left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
  const angle = Number(attr(xfrm, 'rot')) / 60000;
  if (angle) el.style.transform = 'rotate(' + angle + 'deg)';
  const fill = color(child(node, 'spPr'));
  if (fill) el.style.backgroundColor = fill;
  const runs = body ? textBody(el, body) : [];
  const protectedText = !!body && ['fld', 'oMath'].some(tag => first(body, tag));
  const text = runs.map(r => r.span.textContent).join('');
  if (node.localName === 'pic') {
    // Model input contains geometry and alt text, never image bytes or external URLs.
    const image = doc.createElement('img');
    image.alt = attr(meta, 'descr');
    el.append(image);
  } else if (node.localName === 'graphicFrame') {
    const table = first(node, 'tbl');
    if (table) {
      const html = doc.createElement('table');
      for (const tr of all(table, 'tr')) {
        const row = html.insertRow();
        for (const tc of all(tr, 'tc')) {
          const cell = row.insertCell(), text = child(tc, 'txBody');
          if (text) textBody(cell, text);
        }
      }
      el.append(html);
    }
  }
  if (protectedText || !runs.length) el.dataset.readonlyText = 'true';
  return { target, node, el, runs, text, protectedText, off, ext, x, y, width, height };
}
export type SlideObject = ReturnType<typeof objectHtml>;

async function slideHtml(reader: Reader, doc: Document, path: string, page: number, width: number, height: number) {
  const xml = (await reader.xml(path, true))!;
  const links = await reader.relations(path);
  const tree = first(xml, 'spTree');
  if (!tree) throw new Error('Missing slide tree');
  const section = doc.createElement('section');
  section.dataset.slide = String(page);
  section.dataset.target = 's' + page;
  Object.assign(section.style, { position: 'relative', width: width + 'px', height: height + 'px' });
  const background = color(first(xml, 'bgPr'));
  if (background) section.style.backgroundColor = background;
  const objects = new Map<string, SlideObject>();
  function walk(parent: HTMLElement, container: Element, depth: number) {
    if (depth > 20) throw new Error('Slide group depth exceeded');
    for (const node of container.children) {
      if (!['sp', 'pic', 'graphicFrame', 'cxnSp', 'grpSp'].includes(node.localName)) continue;
      const object = objectHtml(doc, node, page);
      if (!/^s\d+:\d+$/.test(object.target) || objects.has(object.target)) throw new Error('Ambiguous slide identity');
      objects.set(object.target, object);
      parent.append(object.el);
      if (node.localName === 'grpSp') {
        const group = doc.createElement('div');
        const offset = first(node, 'chOff'), extent = first(node, 'chExt');
        const scaleX = object.width / (pixels(extent, 'cx') || object.width || 1);
        const scaleY = object.height / (pixels(extent, 'cy') || object.height || 1);
        group.style.transformOrigin = 'top left';
        group.style.transform = 'scale(' + scaleX + ',' + scaleY + ') translate(' + -pixels(offset, 'x') + 'px,' + -pixels(offset, 'y') + 'px)';
        object.el.append(group);
        walk(group, node, depth + 1);
      }
    }
  }
  walk(section, tree, 0);
  const heading = Array.from(objects.values()).find(o => o.el.localName === 'header')
    ?? Array.from(objects.values()).filter(o => o.text.trim() && o.y < height / 4).sort((a, b) => a.y - b.y)[0];
  if (heading) heading.el.dataset.title = 'true';
  const note = Array.from(links.values()).find(l => l.kind === 'notesSlide');
  const notes = note && await reader.xml(note.path, true);
  if (notes) {
    const aside = doc.createElement('aside');
    aside.dataset.notes = '';
    aside.hidden = true;
    aside.textContent = all(notes, 'sp').filter(sp => attr(first(sp, 'ph'), 'type') === 'body')
      .flatMap(sp => all(sp, 'p').map(p => all(p, 't').map(t => t.textContent).join(''))).join('\n');
    if (aside.textContent) section.append(aside);
  }
  return { path, xml, links, section, objects };
}

/** Lossless backing package plus a bounded, inspectable HTML projection. */
export async function pptxToHtml(content: string) {
  if (!content || content.length > 90_000_000) throw new Error('Invalid card size');
  const zip = await JSZip.loadAsync(content, { base64: true });
  const parts = Object.values(zip.files);
  const size = parts.reduce((total, file) => total + ((file as { _data?: { uncompressedSize: number } })._data?.uncompressedSize ?? 0), 0);
  if (parts.length > 12000 || size > 256 * 1024 * 1024) throw new Error('Card is too large');
  const reader = packageReader(zip);
  const pres = (await reader.xml(main, true))!;
  const links = await reader.relations(main);
  const extent = first(pres, 'sldSz');
  const width = pixels(extent, 'cx'), height = pixels(extent, 'cy');
  const ids = child(pres.documentElement, 'sldIdLst');
  if (!ids || !width || !height || ids.childElementCount > 200 || !ids.childElementCount) throw new Error('Unsupported slide list');
  const doc = document.implementation.createHTMLDocument();
  const pages = [];
  for (const id of ids.children) {
    const link = links.get(relId(id) ?? '');
    if (link?.kind !== 'slide' || !link.path.startsWith('ppt/slides/')) throw new Error('Missing slide');
    const page = await slideHtml(reader, doc, link.path, pages.length + 1, width, height);
    doc.body.append(page.section);
    pages.push(page);
  }
  if (reader.budget.truncated) throw new Error('Incomplete slide projection');
  return { zip, reader, pres, ids, pages, width, height, html: doc.body.innerHTML };
}
export type Presentation = Awaited<ReturnType<typeof pptxToHtml>>;
