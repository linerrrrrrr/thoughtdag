import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, fill, rectangle, setFillingRgbColor, setGraphicsState } from 'pdf-lib';
import type { PdfAnnotation } from '../types';
import { DocumentSourceError } from './document-errors';
import { isPdfPointNote, pdfInkOpacity } from './pdf-mark';
import { annotationString, annotationType } from './pdf-native-highlights';
export { readSavedCanvasMarks } from './pdf-native-highlights';

function bounds(points: number[][]) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** On display detach editable overlays. On save operate on the full original
 * objects: retain foreign appearance streams, authors, replies and unknown keys. */
function reconcile(pdf: PDFDocument, saved: PdfAnnotation[], next?: PdfAnnotation[]) {
  const local = new Map(saved.filter(mark => !mark.native).map(mark => [mark.id, mark]));
  const imported = new Map(saved.filter(mark => mark.native).map(mark => [mark.page + ':' + mark.native!.index, mark]));
  const kept = new Map(next?.filter(mark => mark.native).map(mark => [mark.id, mark]));
  const retained = new Map<string, PdfAnnotation>();
  let changed = false;
  for (const [index, page] of pdf.getPages().entries()) {
    let items;
    try { items = page.node.Annots(); } catch { continue; }
    if (!items?.size()) continue;
    const drop = new Set<PDFDict>();
    const retainedOnPage = new Map<PDFDict, PdfAnnotation>();
    for (let i = 0; i < items.size(); i++) {
      const dict = items.lookup(i);
      if (!(dict instanceof PDFDict)) continue;
      const original = imported.get((index + 1) + ':' + i);
      if (original && annotationType(dict) === '/Highlight') {
        const update = kept.get(original.id);
        if (!update) drop.add(dict);
        else {
          if (update.comment !== original.comment) {
            dict.set(PDFName.of('Contents'), PDFHexString.fromText(update.comment ?? ''));
            dict.delete(PDFName.of('RC'));
            dict.set(PDFName.of('M'), PDFString.fromDate(new Date()));
          }
          retainedOnPage.set(dict, update);
        }
      } else {
        const name = annotationString(dict, 'NM');
        const mark = local.get(name);
        if (mark && mark.page === index + 1 && annotationType(dict) === (isPdfPointNote(mark) ? '/Text' : '/Highlight')) {
          drop.add(dict);
          local.delete(name);
        }
      }
    }
    if (drop.size) {
      // Remove dependent popup annotations as well. Never remove a different
      // annotation just because its human-readable name is duplicated.
      const survivors = pdf.context.obj([]);
      for (let i = 0; i < items.size(); i++) {
        const dict = items.lookup(i);
        if (dict instanceof PDFDict && (drop.has(dict) || (annotationType(dict) === '/Popup' &&
          drop.has(dict.lookup(PDFName.of('Parent')) as PDFDict)))) continue;
        survivors.push(items.get(i));
      }
      page.node.set(PDFName.of('Annots'), survivors);
      changed = true;
    }
    if (retainedOnPage.size) {
      const entries = page.node.Annots()!;
      for (let i = 0; i < entries.size(); i++) {
        const mark = retainedOnPage.get(entries.lookup(i) as PDFDict);
        if (mark) retained.set(mark.id, mark.native!.index === i ? mark : { ...mark, native: { ...mark.native!, index: i } });
      }
    }
  }
  if (retained.size !== kept.size) throw new DocumentSourceError('document.editChanged');
  return { changed, retained };
}

export async function canvasPdfPages(bytes: Uint8Array, saved: PdfAnnotation[]): Promise<Uint8Array> {
  if (!saved.length) return bytes;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return reconcile(pdf, saved).changed ? pdf.save({ updateFieldAppearances: false }) : bytes;
}

export async function writeAnnotatedPdf(original: PDFDocumentProxy, annotations: PdfAnnotation[],
  source?: { bytes: Uint8Array; saved: PdfAnnotation[] }) {
  const bytes = new Uint8Array(source?.bytes ?? await original.getData());
  const { PermissionFlag } = await import('pdfjs-dist');
  const permissions = await original.getPermissions();
  if (permissions && !permissions.includes(PermissionFlag.MODIFY_ANNOTATIONS)) {
    throw new DocumentSourceError('document.pdfProtected');
  }
  let pdf: PDFDocument;
  try { pdf = await PDFDocument.load(bytes, { updateMetadata: false }); }
  catch (error) {
    if (error instanceof Error && error.message.includes('encrypted')) throw new DocumentSourceError('document.pdfProtected');
    throw error;
  }
  const { context } = pdf;
  const retained = source ? reconcile(pdf, source.saved, annotations).retained : new Map<string, PdfAnnotation>();
  const byPage = new Map<number, PdfAnnotation[]>();
  for (const mark of annotations) {
    if (retained.has(mark.id)) continue;
    if (!byPage.has(mark.page)) byPage.set(mark.page, []);
    byPage.get(mark.page)!.push(mark);
  }
  for (const [pageNo, pageMarks] of byPage) {
    const page = pdf.getPage(pageNo - 1);
    const viewport = (await original.getPage(pageNo)).getViewport({ scale: 1 });
    const point = (x: number, y: number) => viewport.convertToPdfPoint(x * viewport.width, y * viewport.height);
    for (const annotation of pageMarks) {
      const quads = annotation.rects.map(([x, y, w, h]) => [point(x, y), point(x + w, y), point(x, y + h), point(x + w, y + h)]);
      if (!quads.length || quads.flat(2).some(value => !Number.isFinite(value))) throw new DocumentSourceError('document.writeFailed');
      const rect = bounds(quads.flat());
      const hex = /^#[\da-f]{6}$/i.test(annotation.color) ? annotation.color.slice(1) : 'f4cc48';
      const rgb = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
      const note = isPdfPointNote(annotation);
      const dict = context.obj({
        Type: 'Annot', Subtype: note ? 'Text' : 'Highlight', P: page.ref, Rect: rect, F: 4, C: rgb,
        NM: PDFHexString.fromText(annotation.id), Contents: PDFHexString.fromText(annotation.comment ?? annotation.text ?? ''),
      });
      const created = new Date(annotation.createdAt);
      if (Number.isFinite(created.getTime())) dict.set(PDFName.of('CreationDate'), PDFString.fromDate(created));
      if (note) {
        dict.set(PDFName.of('Name'), PDFName.of('Comment'));
      } else {
        dict.set(PDFName.of('QuadPoints'), context.obj(quads.flat(2)));
        // Supply an appearance as well as semantic quads. Readers can paint
        // the highlight, including scanned regions, without generating one.
        const shapes = quads.map(quad => {
          const [x, y, right, top] = bounds(quad);
          return rectangle(x, y, right - x, top - y);
        });
        const opacity = pdfInkOpacity(annotation) * .82;
        const appearance = context.formXObject([
          setGraphicsState('Highlight'), setFillingRgbColor(rgb[0], rgb[1], rgb[2]), ...shapes, fill(),
        ], { BBox: rect, Resources: { ExtGState: { Highlight: { Type: 'ExtGState', BM: 'Multiply', ca: opacity } } } });
        dict.set(PDFName.of('CA'), context.obj(opacity));
        dict.set(PDFName.of('AP'), context.obj({ N: context.register(appearance) }));
      }
      page.node.addAnnot(context.register(dict));
    }
  }
  const blob = new Blob([new Uint8Array(await pdf.save({ updateFieldAppearances: false }))], { type: 'application/pdf' });
  return { blob, marks: annotations.map(mark => retained.get(mark.id) ?? mark) };
}

export async function annotatedPdf(original: PDFDocumentProxy, annotations: PdfAnnotation[]): Promise<Blob> {
  return (await writeAnnotatedPdf(original, annotations)).blob;
}
