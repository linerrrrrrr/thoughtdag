import JSZip from 'jszip';
import { officeMime } from './office-formats';

type Format = 'xlsx' | 'pptx';
type Entry = { id: string; part: string; title: string };
export interface OfficeOverview {
  format: Format;
  entries: Entry[];
  truncated: boolean;
}
export interface OfficeCell {
  address: string;
  type: string;
  /** Stored result. A missing value means the producer did not cache the calculation. */
  value?: string;
  formula?: string;
  sharedFormula?: string;
  style?: string;
}
export interface OfficeChart {
  part: string;
  title: string;
  series: { references: string[]; cache: string[] }[];
}
export interface OfficeSheet extends Entry {
  cells: OfficeCell[];
  merges: string[];
  charts: OfficeChart[];
}
export interface OfficeSlide extends Entry {
  objects: { id: string; kind: string; name: string; text: string; chart?: OfficeChart }[];
  notes: string;
}
export type OfficeIndex = { format: 'xlsx'; sheets: OfficeSheet[]; truncated: boolean }
  | { format: 'pptx'; slides: OfficeSlide[]; truncated: boolean };

const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
const first = (node: Document | Element, name: string) => node.getElementsByTagNameNS('*', name).item(0);
const relId = (el: Element) => Array.from(el.attributes).find(a => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value;
const textRuns = (node: Element) => all(node, 't').filter(run => run.parentElement?.localName !== 'rPh')
  .map(run => run.textContent).join('');
const paragraphs = (node: Element) => all(node, 'p').map(textRuns).filter(Boolean).join('\n');
type Links = Map<string, { kind: string; path: string }>;
const linked = (links: Links, el: Element) => links.get(relId(el) ?? '')?.path;

/** Only package-local relationships can contribute to an index. Do not load URLs. */
function resolvePart(part: string, target: string) {
  if (!target || /[\\?#]|^[a-z]+:|^\/\//i.test(target)) return;
  const segments = target.startsWith('/') ? [] : part.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '..') {
      if (!segments.length) return;
      segments.pop();
    } else if (segment && segment !== '.') segments.push(segment);
  }
  return segments.join('/');
}

export function packageReader(zip: JSZip) {
  // A bounded index is derived data. Never truncate the underlying file to fit it.
  let remaining = 48 * 1024 * 1024;
  const budget = { cells: 50000, chars: 1500000, truncated: false };
  async function xml(path: string, required = false) {
    const file = zip.file(path);
    if (!file) {
      if (required) throw new Error('Missing Office package part: ' + path);
      return;
    }
    const size = (file as JSZip.JSZipObject & { _data?: { uncompressedSize: number } })._data?.uncompressedSize;
    if (size === undefined || size > Math.min(remaining, 16 * 1024 * 1024)) {
      if (required) throw new Error('Oversized Office package metadata.');
      budget.truncated = true;
      return;
    }
    remaining -= size;
    const raw = await file.async('string');
    if (/<!DOCTYPE/i.test(raw)) throw new Error('Unsupported XML declaration.');
    const doc = new DOMParser().parseFromString(raw, 'application/xml');
    if (first(doc, 'parsererror')) throw new Error('Invalid Office XML part: ' + path);
    return doc;
  }
  async function relations(part: string) {
    const links: Links = new Map();
    const doc = await xml(part.replace(/([^/]*)$/, '_rels/$1.rels'));
    if (doc) for (const rel of all(doc, 'Relationship')) {
      if (rel.getAttribute('TargetMode') === 'External') continue;
      const id = rel.getAttribute('Id');
      const kind = rel.getAttribute('Type')?.split('/').pop();
      const path = resolvePart(part, rel.getAttribute('Target') ?? '');
      if (id && path && kind) links.set(id, { kind, path });
    }
    return links;
  }
  async function chart(ref: Element, links: Links): Promise<OfficeChart | undefined> {
    const part = linked(links, ref);
    if (!part) return;
    const data = await xml(part);
    if (!data) return;
    const title = first(data, 'title');
    return { part, title: title ? textRuns(title) : '', series: all(data, 'ser').map(ser => ({
      references: all(ser, 'f').map(el => el.textContent ?? ''),
      cache: all(ser, 'v').map(el => el.textContent ?? ''),
    })) };
  }
  return { xml, relations, chart, budget };
}
type Reader = ReturnType<typeof packageReader>;

function label(column: number): string {
  let result = '';
  while (column > 0) {
    column--;
    result = String.fromCharCode(65 + column % 26) + result;
    column = Math.floor(column / 26);
  }
  return result;
}

async function workbook(reader: Reader, doc: Document, links: Links): Promise<OfficeIndex> {
  const { xml, relations, chart, budget } = reader;
  const sharedPath = [...links.values()].find(ref => ref.kind === 'sharedStrings')?.path;
  const shared = sharedPath && await xml(sharedPath);
  const strings = shared ? all(shared, 'si').map(textRuns) : [];
  const sheets: OfficeSheet[] = [];
  for (const entry of all(doc, 'sheet')) {
    const part = linked(links, entry);
    if (!part) throw new Error('Missing worksheet relationship.');
    const sheet: OfficeSheet = { part, id: entry.getAttribute('sheetId') ?? part, title: entry.getAttribute('name') ?? '',
      cells: [], merges: [], charts: [] };
    sheets.push(sheet);
    const data = await xml(part);
    if (!data) { budget.truncated = true; continue; }
    let rowIndex = 0;
    rows: for (const row of all(data, 'row')) {
      rowIndex = Number(row.getAttribute('r')) || rowIndex + 1;
      let column = 0;
      for (const cell of row.children) {
        if (cell.localName !== 'c') continue;
        const address = cell.getAttribute('r') || label(column + 1) + rowIndex;
        column = 0;
        for (const ch of address.match(/^[A-Z]{1,3}/)?.[0] ?? '') column = column * 26 + ch.charCodeAt(0) - 64;
        const type = cell.getAttribute('t') ?? 'n';
        const formula = first(cell, 'f');
        const raw = first(cell, 'v')?.textContent ?? undefined;
        const value = type === 'inlineStr' ? textRuns(cell) : type === 's' ? strings[Number(raw)] : raw;
        if (value === undefined && !formula) continue;
        budget.chars -= (value?.length ?? 0) + (formula?.textContent?.length ?? 0);
        if (--budget.cells < 0 || budget.chars < 0) { budget.truncated = true; break rows; }
        sheet.cells.push({ address, type, value, formula: formula?.textContent ?? undefined,
          sharedFormula: formula?.getAttribute('si') ?? undefined, style: cell.getAttribute('s') ?? undefined });
      }
    }
    sheet.merges = all(data, 'mergeCell').map(el => el.getAttribute('ref') ?? '').filter(Boolean);
    for (const drawing of (await relations(part)).values()) {
      if (drawing.kind !== 'drawing') continue;
      const drawingXml = await xml(drawing.path);
      if (!drawingXml) continue;
      const refs = await relations(drawing.path);
      for (const node of all(drawingXml, 'chart')) {
        const item = await chart(node, refs);
        if (item) sheet.charts.push(item);
      }
    }
  }
  return { format: 'xlsx', sheets, truncated: budget.truncated };
}

async function presentation(reader: Reader, doc: Document, links: Links): Promise<OfficeIndex> {
  const { xml, relations, chart, budget } = reader;
  const slides: OfficeSlide[] = [];
  const list = first(doc, 'sldIdLst');
  if (list) for (const entry of all(list, 'sldId')) {
    const part = linked(links, entry);
    if (!part) throw new Error('Missing slide relationship.');
    const slide: OfficeSlide = { part, id: entry.getAttribute('id') ?? part, title: '', objects: [], notes: '' };
    slides.push(slide);
    const data = await xml(part);
    if (!data) { budget.truncated = true; continue; }
    const refs = await relations(part);
    const tree = first(data, 'spTree');
    if (tree) for (const item of tree.getElementsByTagNameNS(tree.namespaceURI, '*')) {
      if (!['sp', 'pic', 'cxnSp', 'graphicFrame', 'grpSp'].includes(item.localName)) continue;
      const identity = first(item, 'cNvPr');
      if (!identity) continue;
      const placeholder = first(item, 'ph')?.getAttribute('type');
      const text = item.localName === 'grpSp' ? '' : paragraphs(item);
      if (placeholder === 'title' || placeholder === 'ctrTitle') slide.title = text;
      const ref = item.localName === 'graphicFrame' ? first(item, 'chart') : null;
      const plot = ref ? await chart(ref, refs) : undefined;
      slide.objects.push({ id: identity.getAttribute('id') ?? '', name: identity.getAttribute('name') ?? '',
        kind: plot ? 'chart' : first(item, 'tbl') ? 'table' : item.localName, text, chart: plot });
    }
    slide.title ||= first(data, 'cSld')?.getAttribute('name') || slide.objects.find(item => item.text)?.text.split('\n')[0] || '';
    const notes = [...refs.values()].find(ref => ref.kind === 'notesSlide');
    const notesXml = notes && await xml(notes.path);
    if (notesXml) slide.notes = all(notesXml, 'sp').filter(item =>
      !['sldImg', 'sldNum', 'dt', 'hdr', 'ftr'].includes(first(item, 'ph')?.getAttribute('type') ?? '')
    ).map(paragraphs).filter(Boolean).join('\n');
  }
  return { format: 'pptx', slides, truncated: budget.truncated };
}

/** Read an immutable revision or a supplied draft. Do not initiate document IO or model calls. */
export async function readOfficeIndex(format: Format, source: ArrayBuffer | string): Promise<OfficeIndex> {
  const zip = await JSZip.loadAsync(source, { base64: typeof source === 'string' });
  const reader = packageReader(zip);
  const main = format === 'xlsx' ? 'xl/workbook.xml' : 'ppt/presentation.xml';
  const types = await reader.xml('[Content_Types].xml', true);
  if (!types || !all(types, 'Override').some(el => el.getAttribute('PartName') === '/' + main &&
    el.getAttribute('ContentType') === officeMime(format) + '.main+xml')) throw new Error('Mismatched Office package type.');
  const doc = await reader.xml(main, true);
  if (doc?.documentElement.localName !== (format === 'xlsx' ? 'workbook' : 'presentation')) {
    throw new Error('Mismatched Office package part.');
  }
  const links = await reader.relations(main);
  return format === 'xlsx' ? workbook(reader, doc, links) : presentation(reader, doc, links);
}

function chartText(chart: OfficeChart) {
  return [chart.title, ...chart.series.flatMap(series => [...series.references, ...series.cache])].filter(Boolean).join(' ');
}

/** Keep a compact table of contents in the graph. Cells and objects are decoded on demand. */
export async function officeReadingMetadata(format: Format, source: ArrayBuffer | string) {
  const index = await readOfficeIndex(format, source);
  const items = index.format === 'xlsx' ? index.sheets : index.slides;
  const officeIndex: OfficeOverview = { format, truncated: index.truncated,
    entries: items.map(({ id, part, title }) => ({ id, part, title: title.slice(0, 180) })) };
  const body = index.format === 'xlsx'
    ? index.sheets.map(sheet => [`[${sheet.title}]`, ...sheet.cells.map(cell =>
      [cell.address, cell.formula && '=' + cell.formula, cell.value].filter(Boolean).join(' ')), ...sheet.charts.map(chartText)].join('\n'))
    : index.slides.map((slide, i) => [`[${i + 1}]`, ...slide.objects.map(obj =>
      obj.chart ? chartText(obj.chart) : obj.text || (obj.kind === 'sp' ? '' : obj.name)), slide.notes].filter(Boolean).join('\n'));
  const text = body.join('\n\n');
  if (text.length > 1500000) officeIndex.truncated = true;
  return { officeIndex, text: text.slice(0, 1500000), numPages: index.format === 'pptx' ? index.slides.length : undefined };
}
