import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Region } from './use-region-selection';

const DPI = 300;
const SCALE = DPI / 72;
type PageSize = { width: number; height: number };

/** Fractions are relative to the visible, rotated CropBox, including UserUnit. */
export function pdfClipSize(page: PageSize, rect: Region) {
  const width = Math.max(1, Math.round(page.width * rect[2] * SCALE));
  const height = Math.max(1, Math.round(page.height * rect[3] * SCALE));
  return { width, height };
}

// Canvas encoders either omit the resolution or write 96 DPI. Replace pHYs
// before IDAT so pasted/exported files also have the correct physical size.
function resolutionChunk() {
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  view.setUint32(4, 0x70485973); // pHYs
  const perMetre = Math.round(DPI / .0254);
  view.setUint32(8, perMetre);
  view.setUint32(12, perMetre);
  chunk[16] = 1;
  let crc = -1;
  for (const byte of chunk.subarray(4, 17)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(17, ~crc);
  return chunk;
}

const resolution = resolutionChunk();
async function encodePng(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const png = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
  signal.throwIfAborted();
  if (!png) throw new Error('Could not encode PDF selection');
  const bytes = new Uint8Array(await png.arrayBuffer());
  signal.throwIfAborted();
  const view = new DataView(bytes.buffer);
  // Skip the signature and the fixed-length IHDR chunk.
  let offset = 33;
  while (offset + 12 <= bytes.length) {
    const type = view.getUint32(offset + 4);
    if (type === 0x70485973 && view.getUint32(offset) === 9) {
      bytes.set(resolution, offset);
      return bytes;
    }
    if (type === 0x49444154) break; // IDAT
    offset += view.getUint32(offset) + 12;
  }
  const result = new Uint8Array(bytes.length + resolution.length);
  result.set(bytes.subarray(0, 33));
  result.set(resolution, 33);
  result.set(bytes.subarray(33), 33 + resolution.length);
  return result;
}

export class PdfClipTooLarge extends Error {}

/** Render just the selection into its own backing store. Never resize or
 * sample the shared display bitmap, even when the page is being repainted. */
export async function renderPdfClip(doc: PDFDocumentProxy, pageNo: number, rect: Region, signal: AbortSignal) {
  const page = await doc.getPage(pageNo);
  signal.throwIfAborted();
  const { width, height } = pdfClipSize(page.getViewport({ scale: 1 }), rect);
  if (!Number.isFinite(width * height) || width > 16384 || height > 16384 || width * height > 36_000_000) {
    throw new PdfClipTooLarge();
  }
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const canvasContext = canvas.getContext('2d', { alpha: false });
  if (!canvasContext) throw new Error('Could not allocate PDF selection');
  const task = page.render({
    canvasContext, viewport, background: 'white',
    transform: [1, 0, 0, 1, -rect[0] * viewport.width, -rect[1] * viewport.height],
  });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
    signal.throwIfAborted();
    const bytes = await encodePng(canvas, signal);
    return { canvas, bytes };
  } finally {
    signal.removeEventListener('abort', cancel);
    page.cleanup();
  }
}
