import { encodeBytes } from '../attachment-vault';
import { replaceRuns } from '../agents/office-package';
import { all, attr, child, first, main, pptxToHtml, relPath, serialize, units, type Presentation, type SlideObject } from './pptx-html';
import { changedText, invalidEdit, type CardEdit, type CardResponse } from './response';
import { renderSlides } from './render';

const ns = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
};
function add(el: Element, tag: string, props: Record<string, string>, namespace = el.namespaceURI) {
  const node = el.ownerDocument.createElementNS(namespace, tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  el.append(node);
  return node;
}
function fill(props: Element, hex: string) {
  const old = Array.from(props.children).find(el => /^(noFill|solidFill|gradFill|pattFill|blipFill|grpFill)$/.test(el.localName));
  const next = props.ownerDocument.createElementNS(ns.a, 'a:solidFill');
  add(next, 'a:srgbClr', { val: hex.slice(1).toUpperCase() });
  const trailing = Array.from(props.children).find(el =>
    !['xfrm', 'prstGeom', 'custGeom', ...(props.localName === 'rPr' ? ['ln'] : [])].includes(el.localName));
  if (old) old.replaceWith(next);
  else props.insertBefore(next, trailing ?? null);
}

/** Mutate the HTML first. Only explicitly addressed attributes can cross back into the original package. */
function editShape(shape: SlideObject, edit: CardEdit, deck: Presentation) {
  const { el, runs, node } = shape;
  const textStyle = !!edit.color || !!edit.fontSize || edit.bold !== undefined;
  if ((textStyle || edit.align || edit.before) && (!runs.length || shape.protectedText)) throw invalidEdit();
  if (edit.before) {
    // Formatting runs may split one word. A paragraph or an explicit line break
    // is a real boundary and must never disappear into a substring match.
    const lines: HTMLSpanElement[][] = [];
    for (const { span } of runs) {
      if (span.previousElementSibling?.localName !== 'span') lines.push([]);
      lines.at(-1)!.push(span);
    }
    const { before } = edit;
    const matches = lines.map(spans => ({ spans, text: spans.map(s => s.textContent).join('') }))
      .filter(line => line.text.includes(before));
    if (matches.length !== 1) throw invalidEdit();
    const { spans, text } = matches[0];
    replaceRuns(spans, text, changedText(text, edit));
  }
  if (textStyle) {
    const changes = {
      ...(edit.color && { color: edit.color }),
      ...(edit.fontSize && { fontSize: edit.fontSize + 'pt' }),
      ...(edit.bold !== undefined && { fontWeight: edit.bold ? 'bold' : 'normal' }),
    };
    for (const { span } of runs) Object.assign(span.style, changes);
  }
  if (edit.align) {
    for (const line of el.querySelectorAll('p')) line.style.textAlign = edit.align;
  }
  if (edit.fill) {
    if (node.localName !== 'sp' || !child(node, 'spPr')) throw invalidEdit();
    el.style.backgroundColor = edit.fill;
  }
  const x = edit.x ?? shape.x, y = edit.y ?? shape.y;
  const width = edit.width ?? shape.width, height = edit.height ?? shape.height;
  if (edit.x !== undefined || edit.y !== undefined || edit.width !== undefined || edit.height !== undefined) {
    if (!shape.off || !shape.ext || x + width > deck.width + .5 || y + height > deck.height + .5) throw invalidEdit();
    Object.assign(el.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
    Object.assign(shape, { x, y, width, height });
  }
  return { shape, edit };
}

type Mutation = ReturnType<typeof editShape>;

async function applyTextChanges(mutations: Mutation[]) {
  const visible = mutations.flatMap(({ shape }) => shape.runs).filter(run =>
    run.xml.textContent !== run.span.textContent && run.span.textContent.trim());
  // Compile just the changed text. Importing whole slides from the layout engine
  // would flatten user-authored groups, charts, animations and embedded files.
  for (let i = 0; i < visible.length; i += 16) {
    const batch = visible.slice(i, i + 16);
    const html = batch.map(run => {
      const text = run.span.cloneNode(true) as HTMLElement;
      Object.assign(text.style, { fontSize: '18px', whiteSpace: 'pre-wrap' });
      return '<section><p>' + text.outerHTML + '</p></section>';
    });
    const parts = await pptxToHtml(encodeBytes(await renderSlides(html)));
    for (const [index, run] of batch.entries()) {
      const source = run.span.textContent;
      const converted = Array.from(parts.pages[index].objects.values()).map(o => o.text).join('');
      if (source.replace(/\s/g, '') !== converted.replace(/\s/g, '')) throw invalidEdit();
      run.xml.textContent = source === converted ? converted : source;
    }
  }
  for (const { shape, edit } of mutations) {
    for (const { span, xml } of shape.runs) {
      if (xml.textContent !== span.textContent) xml.textContent = span.textContent;
      if (!edit.color && !edit.fontSize && edit.bold === undefined) continue;
      const parent = xml.parentElement!;
      let props = child(parent, 'rPr');
      if (!props) {
        props = parent.ownerDocument.createElementNS(ns.a, 'a:rPr');
        parent.prepend(props);
      }
      if (edit.color) fill(props, edit.color);
      if (edit.fontSize) props.setAttribute('sz', String(Math.round(parseFloat(span.style.fontSize) * 100)));
      if (edit.bold !== undefined) props.setAttribute('b', edit.bold ? '1' : '0');
    }
    if (edit.align) {
      const code = { left: 'l', center: 'ctr', right: 'r' }[edit.align];
      for (const paragraph of Array.from(child(shape.node, 'txBody')!.children)) {
        if (paragraph.localName !== 'p') continue;
        const props = child(paragraph, 'pPr') ?? paragraph.ownerDocument.createElementNS(ns.a, 'a:pPr');
        if (!props.parentElement) paragraph.prepend(props);
        props.setAttribute('algn', code);
      }
    }
    if (edit.fill) fill(child(shape.node, 'spPr')!, edit.fill);
    const css = shape.el.style;
    for (const [key, value, host, axis] of [
      ['x', css.left, shape.off, 'x'], ['y', css.top, shape.off, 'y'],
      ['width', css.width, shape.ext, 'cx'], ['height', css.height, shape.ext, 'cy'],
    ] as const) {
      if (edit[key] !== undefined) host!.setAttribute(axis, String(Math.round(parseFloat(value) * units)));
    }
  }
}

type Slide = Presentation['pages'][number];

function setPageFill(page: Slide, hex: string) {
  const content = child(page.xml.documentElement, 'cSld');
  if (!content) throw invalidEdit();
  const bg = child(content, 'bg') ?? page.xml.createElementNS(ns.p, 'p:bg');
  if (!bg.parentElement) content.prepend(bg);
  child(bg, 'bgRef')?.remove();
  fill(child(bg, 'bgPr') ?? add(bg, 'p:bgPr', {}, ns.p), hex);
  page.section.style.backgroundColor = hex;
}

/** Import native shapes from a transparent HTML layer. All old shape IDs,
 * relationships, z-order and geometry stay in the original slide. */
function insertShapes(page: Slide, layer: Slide, target: string) {
  const tree = first(page.xml, 'spTree')!;
  const used = new Set(all(page.xml, 'cNvPr').map(item => attr(item, 'id')));
  const occupied = [...page.objects.values()].filter(item => item.node.parentElement === tree
    && (item.text.trim() || ['pic', 'graphicFrame', 'grpSp'].includes(item.node.localName)));
  const added = new Map<string, string>();
  let id = 2;
  for (const item of layer.objects.values()) {
    if (item.node.localName !== 'sp' || !item.off || !item.ext
      || [item.node, ...item.node.querySelectorAll('*')].some(node => Array.from(node.attributes).some(a => a.namespaceURI === ns.r))) {
      throw invalidEdit();
    }
    if (occupied.some(box => item.x + item.width > box.x + 1 && item.x < box.x + box.width - 1
      && item.y + item.height > box.y + 1 && item.y < box.y + box.height - 1)) throw invalidEdit();
    while (used.has(String(id))) id++;
    const node = page.xml.importNode(item.node, true);
    const meta = first(node, 'cNvPr')!;
    meta.setAttribute('id', String(id));
    meta.setAttribute('name', 'TextBox ' + id);
    tree.insertBefore(node, child(tree, 'extLst') ?? null);
    added.set(target + ':' + id++, item.text);
  }
  if (![...added.values()].some(text => text.trim())) throw invalidEdit();
  return added;
}

async function editPages(deck: Presentation, edits: CardEdit[]) {
  const layers = edits.flatMap(e => e.insertHtml ? ['<section style="background:transparent">' + e.insertHtml + '</section>'] : []);
  const overlay = layers.length ? await pptxToHtml(encodeBytes(await renderSlides(layers, deck.width, deck.height))) : undefined;
  const added = new Map<number, Map<string, string>>();
  let layer = 0;
  for (const edit of edits) {
    const number = Number(edit.target.slice(1));
    const page = deck.pages[number - 1];
    if (!page) throw invalidEdit();
    if (edit.fill) setPageFill(page, edit.fill);
    if (edit.insertHtml && overlay) added.set(number, insertShapes(page, overlay.pages[layer++], edit.target));
  }
  return added;
}

async function appendSlides(deck: Presentation, extra: Presentation) {
  const { zip, reader, pres, ids } = deck;
  const rels = (await reader.xml(relPath(main), true))!;
  const types = (await reader.xml('[Content_Types].xml', true))!;
  const layout = Array.from(deck.pages[0].links.values()).find(link => link.kind === 'slideLayout')?.path;
  if (!layout?.startsWith('ppt/slideLayouts/')) throw invalidEdit();
  let slide = Math.max(0, ...Object.keys(zip.files).map(path => Number(path.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1]) || 0));
  let sid = Math.max(255, ...all(ids, 'sldId').map(e => Number(attr(e, 'id'))));
  let rid = Math.max(0, ...all(rels, 'Relationship').map(e => Number(attr(e, 'Id').replace(/^rId/, '')) || 0));
  for (const page of extra.pages) {
    const path = 'ppt/slides/slide' + (++slide) + '.xml';
    const id = 'rId' + (++rid);
    add(ids, 'p:sldId', { id: String(++sid) }, ns.p).setAttributeNS(ns.r, 'r:id', id);
    add(rels.documentElement, 'Relationship', { Id: id, Type: ns.r + '/slide', Target: path.slice(4) });
    add(types.documentElement, 'Override', { PartName: '/' + path,
      ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml' });
    const incoming = (await extra.reader.xml(relPath(page.path), true))!;
    for (const relation of all(incoming, 'Relationship')) {
      const link = page.links.get(attr(relation, 'Id'));
      if (link?.kind === 'slideLayout') relation.setAttribute('Target', '../' + layout.slice(4));
      else if (link?.kind === 'notesSlide' && !page.section.querySelector('aside')?.textContent) relation.remove();
      else if (link?.kind === 'image' && /^ppt\/media\/[^/]+\.(png|jpeg|jpg|svg)$/i.test(link.path)) {
        const ext = link.path.split('.').at(-1)!.toLowerCase();
        const target = 'media/card-' + crypto.randomUUID() + '.' + ext;
        zip.file('ppt/' + target, await extra.zip.file(link.path)!.async('uint8array'));
        relation.setAttribute('Target', '../' + target);
        if (!all(types, 'Default').some(n => attr(n, 'Extension') === ext)) {
          const mime = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext;
          types.documentElement.prepend(add(types.documentElement, 'Default', { Extension: ext, ContentType: 'image/' + mime }));
        }
      } else throw invalidEdit();
    }
    zip.file(path, serialize(page.xml));
    zip.file(relPath(path), serialize(incoming));
  }
  const app = await reader.xml('docProps/app.xml');
  if (app && first(app, 'Slides')) {
    first(app, 'Slides')!.textContent = String(ids.childElementCount);
    zip.file('docProps/app.xml', serialize(app));
  }
  zip.file(main, serialize(pres));
  zip.file(relPath(main), serialize(rels));
  zip.file('[Content_Types].xml', serialize(types));
}

export function blankSlide(deck: Presentation) {
  return deck.pages.length === 1 && !deck.pages[0].section.querySelector('aside')
    && Array.from(deck.pages[0].objects.values()).every(o => !o.text.trim() && !!first(o.node, 'ph'));
}

export async function reviseSlides(deck: Presentation | undefined, change: CardResponse, replaceBlank = false) {
  if (change.paragraphs.length) throw invalidEdit();
  const extra = change.slides.length ? encodeBytes(await renderSlides(change.slides, deck?.width, deck?.height)) : undefined;
  const incoming = extra && await pptxToHtml(extra);
  if (incoming && incoming.pages.some(p => !Array.from(p.objects.values()).some(o => o.text.trim()))) throw invalidEdit();
  if (!deck || (replaceBlank && blankSlide(deck) && extra && !change.edits.length)) {
    if (!extra || change.edits.length) throw invalidEdit();
    return { content: extra, page: 1 };
  }
  if (!change.edits.length && !extra) throw invalidEdit();
  if (Object.keys(deck.zip.files).some(path => /^_xmlsignatures\//i.test(path))) throw invalidEdit();
  const pageEdits = change.edits.filter(edit => /^s\d+$/.test(edit.target));
  const touched = new Set(pageEdits.map(edit => Number(edit.target.slice(1))));
  const mutations = change.edits.filter(edit => edit.target.includes(':')).map(edit => {
    const page = Number(edit.target.match(/^s(\d+):/)?.[1]);
    const shape = deck.pages[page - 1]?.objects.get(edit.target);
    if (!shape) throw invalidEdit();
    touched.add(page);
    return editShape(shape, edit, deck);
  });
  await applyTextChanges(mutations);
  const added = await editPages(deck, pageEdits);
  for (const number of touched) {
    const page = deck.pages[number - 1];
    deck.zip.file(page.path, serialize(page.xml));
  }
  if (incoming) await appendSlides(deck, incoming);
  const content = await deck.zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  const checked = await pptxToHtml(content);
  if (checked.pages.length !== deck.pages.length + change.slides.length) throw invalidEdit();
  for (const [i, page] of deck.pages.entries()) {
    const after = checked.pages[i];
    const inserted = added.get(i + 1);
    if (page.path !== after.path || page.objects.size + (inserted?.size ?? 0) !== after.objects.size
      || after.section.style.backgroundColor !== page.section.style.backgroundColor ||
      page.section.querySelector('aside')?.textContent !== after.section.querySelector('aside')?.textContent) throw invalidEdit();
    for (const [id, text] of inserted ?? []) if (after.objects.get(id)?.text !== text) throw invalidEdit();
    for (const [id, shape] of page.objects) {
      const next = after.objects.get(id);
      if (!next || next.el.textContent !== shape.el.textContent) throw invalidEdit();
      if (shape.node.localName !== 'grpSp' && !mutations.some(m => m.shape === shape)) {
        // The inferred heading can move when a new item is added above it.
        if (shape.el.dataset.title) next.el.dataset.title = shape.el.dataset.title;
        else delete next.el.dataset.title;
        if (shape.el.outerHTML !== next.el.outerHTML) throw invalidEdit();
      }
    }
  }
  return { content, page: extra ? deck.pages.length + 1 : touched.values().next().value ?? 1 };
}
