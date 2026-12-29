import { execFile, execSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { promisify } from 'node:util';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import localTemp from './local-temp.cjs';

function detectPoppler() {
  try {
    execSync('pdftoppm -v', { stdio: 'ignore' });
    return promisify(execFile);
  } catch {
    console.warn('⚠ pdftoppm (poppler) not found — PDF page rendering disabled, text-only fallback.');
    console.warn('  Install with: brew install poppler');
    return null;
  }
}

async function extractText(buffer, openDocument) {
  let text = '';
  let numPages = 0;
  let task;
  try {
    task = openDocument({ data: new Uint8Array(buffer), verbosity: 0 });
    const doc = await task.promise;
    numPages = doc.numPages;
    const pages = [];
    for (let i = 1; i <= numPages; i++) {
      try {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        pages.push(content.items.map(item => item.str).join(' '));
        page.cleanup();
      } catch { pages.push(''); }
      // Service stop requests and streaming responses between pages.
      await yieldToRequests();
    }
    text = pages.join('\n\n');
  } catch (err) {
    console.warn('pdfjs text extraction failed:', err.message);
  } finally {
    await task?.destroy();
  }
  return { text, numPages };
}

async function renderPages(buffer, dpi, runPoppler, tempRoot) {
  const images = [];
  let dir;
  try {
    dir = await mkdtemp(path.join(tempRoot(), 'pdf-'));
    const input = path.join(dir, 'input.pdf');
    await writeFile(input, buffer);
    await runPoppler('pdftoppm', ['-png', '-r', String(dpi), input, path.join(dir, 'page')], {
      timeout: 60000, windowsHide: true,
    });
    const files = (await readdir(dir)).filter(f => f.startsWith('page-') && f.endsWith('.png')).sort();
    for (const file of files) {
      images.push((await readFile(path.join(dir, file))).toString('base64'));
    }
  } catch (err) {
    console.warn('pdftoppm rendering failed:', err.message);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return images;
}

// Probe once after environment loading. Resolve the data owner's temp root
// at request time, after the server has selected its storage configuration.
export function createPdfExtractHandler({
  openDocument = getDocument, runPoppler = detectPoppler(), tempRoot = localTemp.thoughtdagTempRoot,
} = {}) {
  // Electron utility processes fail PDF.js's Node check. Its in-process worker
  // needs the local module URL even when the desktop app is completely offline.
  if (process.versions.electron) {
    GlobalWorkerOptions.workerSrc = import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
  }
  return async function pdfExtract(req, res) {
    try {
      const { base64, renderImages = true } = req.body;
      const dpi = Math.min(300, Math.max(72, Math.round(Number(req.body?.dpi)) || 150));
      if (!base64) return res.status(400).json({ error: 'Missing base64 field' });
      const buffer = Buffer.from(base64, 'base64');
      console.log(`PDF extract: ${buffer.length} bytes, header: ${buffer.slice(0, 5).toString()}`);
      const { text, numPages } = await extractText(buffer, openDocument);
      const images = renderImages && runPoppler ? await renderPages(buffer, dpi, runPoppler, tempRoot) : [];
      console.log(`PDF done: ${numPages} pages, ${text.length} chars, ${images.length} images`);
      res.json({
        text,
        numPages,
        images: images.length > 0 ? images : undefined,
        imagesUnavailable: !runPoppler || undefined,
      });
    } catch (err) {
      console.error('PDF extract error:', err);
      res.status(500).json({ error: err.message });
    }
  };
}
