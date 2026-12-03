/** Logical CSS pixels before the canvas camera and the viewer's fit-width zoom. */
export interface DocxPaper {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DOCX_FIT_GUTTER = 16;
export const defaultDocxPaper: DocxPaper = { width: 794, height: 1123, top: 96, right: 96, bottom: 96, left: 96 };

export function validDocxPaper(paper?: DocxPaper): paper is DocxPaper {
  return !!paper && Object.keys(defaultDocxPaper).every(key => {
    const value = paper[key as keyof DocxPaper];
    return Number.isFinite(value) && value >= 0 && value <= 10000;
  }) && paper.width > paper.left + paper.right && paper.height > paper.top + paper.bottom;
}

/** The first live section describes the start of the reading copy. The XML
 * is already open for indexing during import/save; mounting a card does no I/O. */
export function readDocxPaper(doc: XMLDocument): DocxPaper | undefined {
  const ns = doc.documentElement.namespaceURI;
  const section = Array.from(doc.getElementsByTagNameNS(ns, 'sectPr')).find(el =>
    el.parentElement?.localName === 'body' || el.parentElement?.localName === 'pPr');
  if (!section) return;
  const child = (name: string) => Array.from(section.children).find(el => el.namespaceURI === ns && el.localName === name);
  const size = child('pgSz'), margins = child('pgMar');
  const pixels = (el: Element | undefined, name: string, fallback: number) => {
    const raw = el?.getAttributeNS(ns, name);
    return raw ? Math.abs(Number(raw)) / 15 : fallback;
  };
  const paper = { width: pixels(size, 'w', defaultDocxPaper.width), height: pixels(size, 'h', defaultDocxPaper.height),
    top: pixels(margins, 'top', 96), right: pixels(margins, 'right', 96), bottom: pixels(margins, 'bottom', 96), left: pixels(margins, 'left', 96) };
  return validDocxPaper(paper) ? paper : undefined;
}
