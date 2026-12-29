import { docxPaperLines } from './docx-alignment';
import type { PdfRow } from './pdf-layout';

globalThis.onmessage = ({ data }: MessageEvent<{ body: string; rows: PdfRow[] }>) => {
  try {
    globalThis.postMessage(docxPaperLines(data.body, data.rows));
  } catch (error) {
    globalThis.postMessage(error instanceof Error ? error : new Error('DOCX text alignment failed'));
  }
};
