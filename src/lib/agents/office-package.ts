import JSZip from 'jszip';
import { docxHeadingDepth } from '../docx-chapters';
import { readOfficeIndex } from '../office-index';
import type { OfficeFormat } from '../office-formats';

export type FieldType = 'text' | 'number' | 'formula';
export type OfficeChange = { target: string; before: string; after: string; type?: FieldType };
export type OfficeField = { target: string; value: string; type: FieldType; result?: string; heading?: number; editable: boolean };
const all = (root: Document | Element, local: string) => Array.from(root.getElementsByTagNameNS('*', local));
const invalid = () => new Error('The target is ambiguous, unsupported or has changed. Read it again before proposing changes.');

async function xml(zip: JSZip, path: string) {
  const file = zip.file(path);
  if (!file || ((file as unknown as { _data?: { uncompressedSize: number } })._data?.uncompressedSize ?? Infinity) > 24 * 1024 * 1024) throw invalid();
  const source = await file.async('string');
  if (source.length > 24 * 1024 * 1024 || /<!DOCTYPE/i.test(source)) throw invalid();
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.querySelector('parsererror')) throw invalid();
  return doc;
}

const signed = (zip: JSZip) => Object.keys(zip.files).some(path => /^_xmlsignatures\//i.test(path));

/** IDs below are valid only for the revision issued with the inspection. */
export async function inspectOfficePackage(format: OfficeFormat, content: string) {
  const fields: OfficeField[] = [];
  if (format === 'docx') {
    const zip = await JSZip.loadAsync(content, { base64: true });
    const doc = await xml(zip, 'word/document.xml');
    const ns = doc.documentElement.namespaceURI;
    const heading = docxHeadingDepth(ns, zip.file('word/styles.xml') ?
      new XMLSerializer().serializeToString(await xml(zip, 'word/styles.xml')) : undefined);
    const paragraphs = Array.from(doc.getElementsByTagNameNS(ns, 'p'));
    const protectedDocument = signed(zip) || !!zip.file('word/settings.xml') &&
      all(await xml(zip, 'word/settings.xml'), 'documentProtection').some(element =>
        !['0', 'false', 'off'].includes(element.getAttributeNS(ns, 'enforcement') ?? '0'));
    const protectedParts = new Set(['fldChar', 'fldSimple', 'instrText', 'p', 'oMath', 'tab', 'br', 'cr', 'pict',
      'drawing', 'object', 'del', 'ins', 'moveFrom', 'moveTo', 'footnoteReference', 'endnoteReference', 'sdt']);
    paragraphs.slice(0, 30000).forEach((p, index) => {
      const text = Array.from(p.getElementsByTagNameNS(ns, 't')).map(t => t.textContent).join('');
      fields.push({ target: 'p:' + (index + 1), value: text, heading: heading(p) || undefined, type: 'text',
        editable: !protectedDocument && !!text && !Array.from(p.getElementsByTagName('*')).some(e => protectedParts.has(e.localName)) });
    });
    return { fields, overview: { tables: all(doc, 'tbl').length,
      equations: all(doc, 'oMath').slice(0, 200).map(eq => eq.textContent), truncated: fields.length < paragraphs.length } };
  }
  const index = await readOfficeIndex(format, content);
  if (index.format === 'xlsx') {
    const sheets = index.sheets.map(({ cells, ...sheet }, i) => {
      for (const cell of cells) {
        const formula = cell.formula !== undefined;
        fields.push({ target: 'sheet:' + (i + 1) + '!' + cell.address,
          value: formula ? '=' + cell.formula : cell.value ?? '', result: formula ? cell.value : undefined,
          type: formula ? 'formula' : cell.type === 'n' ? 'number' : 'text', editable: cell.sharedFormula === undefined });
      }
      return sheet;
    });
    return { fields, overview: { sheets, truncated: index.truncated } };
  }
  const slides = index.slides.map(({ objects, ...slide }, i) => ({ ...slide,
    objects: objects.map(({ text, ...object }) => {
      if (text) fields.push({ target: 'slide:' + (i + 1) + '/object:' + object.id, value: text,
        type: 'text', editable: object.kind === 'sp' && !text.includes('\n') });
      return object;
    }),
  }));
  return { fields, overview: { slides, truncated: index.truncated } };
}

export type OfficeInspection = Awaited<ReturnType<typeof inspectOfficePackage>>;

/** Replace the changed span only. Prefix/suffix runs keep their properties,
 * and unrelated media, layouts, notes and equations keep their package parts. */
export function replaceRuns(runs: Element[], before: string, after: string) {
  if (!runs.length || runs.map(e => e.textContent).join('') !== before || /[\n\r\t]/.test(after)) throw invalid();
  let start = 0, end = before.length, newEnd = after.length;
  while (start < end && before[start] === after[start]) start++;
  while (end > start && newEnd > start && before[end - 1] === after[newEnd - 1]) { end--; newEnd--; }
  // Do not split a supplementary character at a run boundary.
  if (start && /[\uD800-\uDBFF]/.test(before[start - 1])) start--;
  if (end < before.length && /[\uDC00-\uDFFF]/.test(before[end])) { end++; newEnd++; }
  let offset = 0, inserted = false;
  for (const run of runs) {
    const text = run.textContent ?? '';
    const next = offset + text.length;
    // A replacement at a run boundary inherits the characters being replaced.
    // A pure insertion can still take the preceding run's formatting.
    if (start === end ? !inserted && next >= start : next > start && offset < end) {
      const replacement = text.slice(0, Math.max(0, start - offset)) + (inserted ? '' : after.slice(start, newEnd))
        + text.slice(Math.max(0, end - offset));
      if (replacement !== text) {
        run.textContent = replacement;
        if (/^\s|\s$/.test(replacement)) run.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      }
      inserted = true;
    }
    offset = next;
  }
}

function updateCell(cell: Element, type: FieldType, value: string) {
  const doc = cell.ownerDocument;
  const child = (name: string) => doc.createElementNS(cell.namespaceURI, name);
  const formula = all(cell, 'f')[0];
  if (formula?.hasAttribute('t') || all(cell, 'r').length || all(cell, 'extLst').length || value.length > 32767) throw invalid();
  if (type === 'number' && (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value)))) throw invalid();
  if (type === 'formula' && (!/^=.+/.test(value) || value.length > 8192)) throw invalid();
  cell.replaceChildren();
  cell.removeAttribute('t');
  if (type === 'text') {
    const inline = child('is'), run = child('t');
    cell.setAttribute('t', 'inlineStr');
    run.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    run.textContent = value;
    inline.append(run);
    cell.append(inline);
  } else {
    const item = child(type === 'formula' ? 'f' : 'v');
    item.textContent = type === 'formula' ? value.slice(1) : value;
    cell.append(item);
  }
}

/** This function has no access to a canvas or editor. Its output is always
 * detached and must pass a second revision check before publication. */
export async function patchOfficePackage(format: OfficeFormat, content: string, original: OfficeInspection, edits: OfficeChange[]) {
  const zip = await JSZip.loadAsync(content, { base64: true });
  if (signed(zip)) throw new Error('Signed packages cannot be changed here.');
  const parts = new Map<string, Document>();
  const part = async (path: string) => {
    if (!parts.has(path)) parts.set(path, await xml(zip, path));
    return parts.get(path)!;
  };
  const done = new Set<string>();
  for (const edit of edits) {
    const field = original.fields.find(item => item.target === edit.target);
    if (!field?.editable || done.has(edit.target) || field.value !== edit.before || edit.before === edit.after
      || Array.from(edit.after).some(char => char.charCodeAt(0) < 32 && !'\t\n\r'.includes(char))) throw invalid();
    done.add(edit.target);
    const type = edit.type ?? field.type;
    const index = Number(edit.target.match(/^\w+:(\d+)/)?.[1]) - 1;
    const { overview } = original;
    if (format === 'docx' && type === 'text') {
      const doc = await part('word/document.xml');
      const ns = doc.documentElement.namespaceURI;
      const p = doc.getElementsByTagNameNS(ns, 'p')[index];
      if (!p) throw invalid();
      replaceRuns(Array.from(p.getElementsByTagNameNS(ns, 't')), edit.before, edit.after);
    } else if ('sheets' in overview && overview.sheets) {
      const data = await part(overview.sheets[index].part);
      const address = edit.target.split('!')[1];
      const cells = all(data, 'c').filter(cell => cell.getAttribute('r') === address);
      if (cells.length !== 1 || all(data, 'sheetProtection').length) throw invalid();
      updateCell(cells[0], type, edit.after);
      const book = await part('xl/workbook.xml');
      const calc = all(book, 'calcPr')[0];
      if (calc) { calc.setAttribute('fullCalcOnLoad', '1'); calc.setAttribute('forceFullCalc', '1'); }
    } else if (type === 'text' && 'slides' in overview && overview.slides) {
      const doc = await part(overview.slides[index].part);
      const shapes = all(doc, 'sp').filter(sp => all(sp, 'cNvPr')[0]?.getAttribute('id') === edit.target.split('/object:')[1]);
      if (shapes.length !== 1) throw invalid();
      replaceRuns(all(shapes[0], 't'), edit.before, edit.after);
    } else throw invalid();
  }
  for (const [path, doc] of parts) zip.file(path, new XMLSerializer().serializeToString(doc));
  const next = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  const checked = await inspectOfficePackage(format, next);
  for (const edit of edits) {
    const field = checked.fields.find(item => item.target === edit.target);
    if (field?.value !== edit.after || (edit.type && field.type !== edit.type)) throw invalid();
  }
  return next;
}
