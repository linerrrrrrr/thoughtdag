import { rasterData } from './answer-assets';
import { decodeBytes } from './attachment-vault';
import type { TopicDocument } from './mind-map-document';

const math = 'http://www.w3.org/1998/Math/MathML';
const inline = new Set(['p', 'span', 'sub', 'sup', 'br', 'wbr', 'table', 'tr', 'td', 'th', 'thead', 'tbody', 'img']);
const notation = new Set(['math', 'mrow', 'ms', 'mo', 'mn', 'mi', 'mtext', 'msqrt', 'mroot', 'msub', 'msup',
  'msubsup', 'mfrac', 'mtable', 'mtr', 'mtd', 'mover', 'munder', 'munderover']);

// Only copy passive document content. Package stylesheets, page coordinates,
// external resources, links and element identifiers stay out of the app DOM.
function copyContent(from: Node, to: ParentNode) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      to.append(node.textContent ?? '');
      continue;
    }
    if (!(node instanceof Element)) continue;
    // The desktop converter may wrap a picture in a VML shape. The reader
    // exposes that as an SVG image, of which only the raster is needed.
    const embedded = node instanceof SVGImageElement;
    const name = embedded ? 'img' : node.localName;
    const isMath = node.namespaceURI === math;
    // The reader emits a whole run (e.g. "P=") as one string. Give each
    // operator and identifier its native MathML spacing and italicization.
    if (isMath && name === 'ms' && !node.childElementCount) {
      for (const token of node.textContent?.match(/\d+(?:\.\d+)?|\p{L}+|./gu) ?? []) {
        const kind = /^\d/.test(token) ? 'mn' : /^\p{L}/u.test(token) ? 'mi' : /[+−=*/<>≤≥±≈×÷-]/.test(token) ? 'mo' : 'mtext';
        const run = document.createElementNS(math, kind);
        run.textContent = token;
        to.append(run);
      }
      continue;
    }
    if (!(isMath ? notation : inline).has(name)) {
      copyContent(node, to);
      continue;
    }
    const target = isMath ? document.createElementNS(math, name) : document.createElement(name);
    if (target instanceof HTMLImageElement) {
      const src = node.getAttribute(embedded ? 'href' : 'src');
      if (!rasterData(src)) continue;
      target.src = src;
      target.alt = node.getAttribute('alt') ?? '';
      target.draggable = false;
      const width = embedded ? node.ownerSVGElement?.style.width : (node as HTMLImageElement).style.width;
      if (width && /^[\d.]+(?:pt|px)$/.test(width)) target.style.width = width;
    }
    if (target instanceof HTMLTableCellElement && node instanceof HTMLTableCellElement) {
      target.colSpan = node.colSpan;
      target.rowSpan = node.rowSpan;
    }
    if (node instanceof HTMLElement && target instanceof HTMLElement) {
      const { fontWeight, fontStyle, fontSize, textAlign, textDecorationLine } = node.style;
      // Keep explicit sizes from document runs on the native document surface.
      Object.assign(target.style, { fontWeight, fontStyle, textAlign, textDecorationLine,
        fontSize: /^[\d.]+(?:pt|px)$/.test(fontSize) ? fontSize : '' });
    }
    copyContent(node, target);
    const equation = name === 'p' && target.querySelector('math');
    if (equation && target.textContent === equation.textContent) target.setAttribute('data-equation', '');
    to.append(target);
  }
}

async function readFlow(file: TopicDocument) {
  const { parseAsync, renderDocument } = await import('docx-preview');
  const options = { inWrapper: false, ignoreHeight: true, ignoreWidth: true, ignoreFonts: true, breakPages: false,
    renderHeaders: false, renderFooters: false, renderFootnotes: false, renderEndnotes: false,
    renderComments: false, renderAltChunks: false, useBase64URL: true };
  const nodes = await renderDocument(await parseAsync(decodeBytes(file.docx), options), options);
  const content = document.createDocumentFragment();
  for (const section of nodes) {
    if (!(section instanceof HTMLElement) || section.localName !== 'section') continue;
    for (const article of section.querySelectorAll('article')) copyContent(article, content);
  }
  if (!content.childNodes.length) throw new Error('Empty document');
  return content;
}

// A resize never writes a package. The template expires with the latest
// source, including when a successful edit replaces it in history.
const flows = new WeakMap<TopicDocument, Promise<DocumentFragment>>();
export function prepareTopicFlow(file: TopicDocument) {
  let pending = flows.get(file);
  if (!pending) {
    pending = readFlow(file);
    flows.set(file, pending);
    void pending.catch(() => flows.delete(file));
  }
  return pending;
}

export async function topicReadingFlow(file: TopicDocument) {
  return (await prepareTopicFlow(file)).cloneNode(true);
}
