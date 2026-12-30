import JSZip from 'jszip';

export interface WorkbookSheet {
  id: string;
  title: string;
  /** Zero-based package position, including hidden sheets. */
  index: number;
}

export interface WorkbookInfo {
  sheets: WorkbookSheet[];
  active: WorkbookSheet;
  /** The stored tab is unavailable, so even the default preview needs a projected copy. */
  needsActivation: boolean;
}

const part = 'xl/workbook.xml';
const invalid = () => new Error('Invalid or unsupported workbook.');
const children = (parent: Element, name: string) => Array.from(parent.children)
  .filter(child => child.namespaceURI === parent.namespaceURI && child.localName === name);

/** Read only the workbook directory. Worksheets can contain large, unrelated cell ranges. */
async function readWorkbook(content: string) {
  const zip = await JSZip.loadAsync(content, { base64: true });
  const file = zip.file(part);
  if (!file) throw invalid();
  // Match the service's package limits and the indexer's XML metadata budget.
  const entries = Object.values(zip.files);
  if (entries.length > 10000) throw invalid();
  let remaining = 512 * 1024 * 1024;
  for (const entry of entries) {
    const size = (entry as JSZip.JSZipObject & { _data?: { uncompressedSize: number } })._data?.uncompressedSize ?? 0;
    remaining -= size;
    if (remaining < 0 || (entry === file && size > 16 * 1024 * 1024)
      || (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name)) throw invalid();
  }
  const bytes = await file.async('uint8array');
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (/<!DOCTYPE/i.test(xml)) throw invalid();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'workbook' || doc.getElementsByTagNameNS('*', 'parsererror').length) throw invalid();
  const list = children(root, 'sheets')[0];
  if (!list) throw invalid();
  const sheets: WorkbookSheet[] = [];
  for (const [index, sheet] of children(list, 'sheet').entries()) {
    const state = sheet.getAttribute('state');
    if (state === 'hidden' || state === 'veryHidden') continue;
    const id = sheet.getAttribute('sheetId'), title = sheet.getAttribute('name');
    if (!id || !title) throw invalid();
    sheets.push({ id, title, index });
  }
  if (!sheets.length) throw invalid();
  const views = children(root, 'bookViews')[0];
  const view = views && children(views, 'workbookView')[0];
  const tab = view?.getAttribute('activeTab')?.trim() ?? '0';
  const activeIndex = /^\d+$/.test(tab) ? Number(tab) : -1;
  return { zip, file, doc, root, list, views, view, sheets, activeIndex };
}

export async function workbookInfo(content: string): Promise<WorkbookInfo> {
  const { sheets, activeIndex } = await readWorkbook(content);
  const active = sheets.find(sheet => sheet.index === activeIndex);
  return { sheets, active: active ?? sheets[0], needsActivation: !active };
}

/** ONLYOFFICE prints the active tab. Change only the preview copy, keeping cross-sheet references intact. */
export async function workbookSheetContent(content: string, sheet: WorkbookSheet): Promise<string> {
  const { zip, file, doc, root, list, views, view, sheets, activeIndex } = await readWorkbook(content);
  if (!sheets.some(item => item.id === sheet.id && item.index === sheet.index)) throw invalid();
  if (sheet.index === activeIndex) return content;
  const create = (name: string) => doc.createElementNS(root.namespaceURI, root.prefix ? root.prefix + ':' + name : name);
  const bookViews = views ?? root.insertBefore(create('bookViews'), list);
  const current = view ?? bookViews.appendChild(create('workbookView'));
  current.setAttribute('activeTab', String(sheet.index));
  // Retain the original timestamp and avoid creating directory entries with today's date.
  zip.file(part, new XMLSerializer().serializeToString(doc), { date: file.date, createFolders: false });
  return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
}
