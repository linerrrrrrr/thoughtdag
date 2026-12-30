// Frozen PDF permissions, warm page identity, scheduling and shared cache budget.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { clickDocumentAction, openDocumentMenu } from './fixtures/node-header-actions.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const { context, close } = await documentBrowser(appUrl, { executablePath,
  viewport: { width: 1500, height: 1000 }, reducedMotion: 'reduce', locale: 'zh-CN' });
try {
  await context.routeWebSocket('**', socket => socket.close());
  const writes = [], errors = [];
  await context.route('**/api/**', route => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(appUrl);
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching);
  const book = await PDFDocument.create();
  for (let number = 1; number <= 24; number++) book.addPage([500, 690]).drawText('Original page ' + number, { x: 40, y: 620 });
  const bytes = Buffer.from(await book.save());
  await page.evaluate(({ content, size }) => {
    const notes = [{ id: 'note', page: 1, text: 'Original page', kind: 'highlight', rects: [[.2, .2, .03, .02]], comment: 'Published note' }];
    const nodes = Array.from({ length: 3 }, (_, i) => ({
      id: 'book-' + i, type: 'thought', dragHandle: '.drag-handle', position: { x: 100 + i * 405, y: 110 }, width: 390, height: 490,
      data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [{
          id: 'pdf-' + i, name: 'Book ' + i + '.pdf', type: 'application/pdf', content, size, numPages: 24,
          extractedText: 'Original page 1', pdfAnnotations: notes, pdfSavedAnnotations: notes,
          documentFrozen: i !== 0,
        }] },
    }));
    window.__store.setState({ nodes, edges: [] });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('full');
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 });
  }, { content: bytes.toString('base64'), size: bytes.length });
  // Seeding several nodes also schedules the product's delayed move to the
  // newest one. Let that camera finish before positioning the first PDF for
  // pointer input, otherwise its controls can end up beneath the palette.
  await page.waitForFunction(() => {
    const { x, y } = window.__rf.getViewport();
    return Math.abs(x) > .1 || Math.abs(y) > .1;
  });
  await page.evaluate(async () => {
    const flow = document.querySelector('.react-flow');
    const viewport = flow.querySelector('.react-flow__viewport');
    let previous, repeats = 0;
    for (let attempt = 0; attempt < 120; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const current = getComputedStyle(viewport).transform;
      if (!flow.hasAttribute('data-reading-zoom-pending') && current === previous && ++repeats === 3) {
        await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
        return;
      }
      if (current !== previous || flow.hasAttribute('data-reading-zoom-pending')) repeats = 0;
      previous = current;
    }
    throw new Error('The initial document camera did not settle');
  });
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.react-flow__viewport');
    const camera = new DOMMatrix(getComputedStyle(viewport).transform);
    const button = document.querySelector('[data-document-card="pdf-0"] [data-document-more]');
    if (!button) return false;
    const box = button.getBoundingClientRect();
    return Math.abs(camera.a - 1) < .001 && Math.abs(camera.e) < .1 && Math.abs(camera.f) < .1
      && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  });
  const card = page.locator('[data-document-card="pdf-0"]');
  const pin = card.locator('[data-pdf-comment-pin="note"]');
  const toggle = '[data-document-freeze="pdf-0"]';
  const text = card.locator('[data-page="1"] .tdag-textlayer span').first();
  await text.waitFor();
  await text.evaluate(element => { window.__warmText = element; });
  await card.locator('[data-pdf-mode="comment"]').click();
  await card.locator('[data-pdf-annotation="note"]').click();
  await page.locator('[data-pdf-edit-comment]').click();
  await page.locator('[data-pdf-comment-editor] textarea').fill('Unsaved revision');
  await clickDocumentAction(card, toggle);
  await card.locator('[data-pdf-mode]').first().waitFor({ state: 'detached' });
  await pin.click();
  assert.equal(await page.locator('[data-pdf-comment-editor] textarea').count(), 0);
  assert.equal(await card.locator('[data-pdf-erasable], [data-pdf-save]').count(), 0);
  assert.match(await page.locator('[data-pdf-comment-preview]').innerText(), /Published note/);
  await page.keyboard.press('Escape');
  assert.equal(await text.evaluate(element => {
    const range = document.createRange(), selection = window.getSelection();
    range.selectNodeContents(element); selection.removeAllRanges(); selection.addRange(range);
    return element === window.__warmText && selection.toString() === element.textContent;
  }), true, 'A frozen original keeps its selectable text layer');
  const stored = await page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0]);
  assert.equal(stored.pdfAnnotations[0].comment, 'Published note');
  assert.equal(stored.pdfFileRevision, undefined);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('book-0', { attachmentId: 'pdf-0' }));
  const reader = page.locator('[data-reader-body] [data-pdf-document]');
  await reader.locator('[data-page="1"] .tdag-textlayer span').first().waitFor();
  assert.equal(await reader.locator('[data-pdf-mode]').count(), 0);
  await reader.locator('[data-pdf-comment-pin="note"]').click();
  assert.match(await page.locator('[data-pdf-comment-preview]').innerText(), /Published note/);
  const heading = page.locator('[data-reader-heading]');
  assert.equal(await heading.locator('[data-document-freeze], [data-pdf-save]').count(), 0);
  const readerMenu = await openDocumentMenu(heading);
  assert.equal(await readerMenu.locator(toggle).textContent(), '解冻文档');
  await page.keyboard.press('Escape');
  await readerMenu.waitFor({ state: 'detached' });
  assert.ok(await heading.locator('[data-document-more]').evaluate(button => document.activeElement === button));
  assert.equal(await reader.locator('[data-pdf-mode]').count(), 0, 'Dismissing the menu keeps the reader frozen');
  await clickDocumentAction(heading, toggle);
  await reader.locator('[data-pdf-mode="comment"]').click();
  await reader.locator('[data-pdf-annotation="note"]').click();
  assert.equal(await page.locator('[data-pdf-comment-editor] textarea').inputValue(), 'Unsaved revision');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await reader.waitFor({ state: 'detached' });
  // Closing the dock can animate the canvas back. Settle all three anchors
  // before checking each file's own menu and returning to the warm page.
  await setInitialCamera(page, { x: 0, y: 0, zoom: 1 });
  assert.equal(await (await openDocumentMenu(card)).locator(toggle).textContent(), '冻结文档');
  await clickDocumentAction(card, toggle);
  // Leave the selected document before opening an adjacent file. Its
  // properties panel otherwise occupies the final book's right-hand tools.
  await page.mouse.click(650, 760);
  for (const id of ['pdf-0', 'pdf-1', 'pdf-2']) {
    const bookCard = page.locator(`[data-document-card="${id}"]`);
    assert.equal(await bookCard.locator('.material-document-status').innerText(), '已冻结，只能阅读');
    const menu = await openDocumentMenu(bookCard);
    assert.equal(await menu.locator(`[data-document-freeze="${id}"]`).textContent(), '解冻文档');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
  }
  console.log('PASS frozen original pages, read-only notes and uncommitted comment drafts in both views');

  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  // Use the adjacent book, whose cached width has not been changed by the reader.
  const adjacent = page.locator('[data-document-card="pdf-1"]');
  const firstText = adjacent.locator('[data-page="1"] .tdag-textlayer span').first();
  await firstText.waitFor();
  const firstBitmap = adjacent.locator('[data-page="1"] canvas');
  await firstBitmap.evaluate(canvas => { window.__firstBitmap = canvas; });
  const scroll = adjacent.locator('.pdf-page-viewport');
  await scroll.evaluate(el => {
    const sheet = el.querySelector('[data-page="4"]').getBoundingClientRect(), bounds = el.getBoundingClientRect();
    el.scrollTop += (sheet.top + sheet.bottom - bounds.top - bounds.bottom) / 2 * el.offsetHeight / bounds.height;
  });
  await firstBitmap.waitFor({ state: 'detached' });
  await adjacent.locator('[data-page="4"] .tdag-textlayer span').first().waitFor();
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await firstText.waitFor();
  assert.ok(await firstBitmap.evaluate(canvas => canvas === window.__firstBitmap), 'Returning to a warm frozen page reuses its painted bitmap');
  console.log('PASS warm frozen bitmap reuse after scrolling out of view and back');

  await page.evaluate(async () => {
    const { peekPdfDocument, pdfDocumentKey } = await import('/src/lib/pdf-document-cache.ts');
    const resources = window.__store.getState().nodes.map(node => {
      const attachment = node.data.attachments[0];
      return peekPdfDocument(pdfDocumentKey(window.__projects.getState().activeId, node.id, attachment.id), attachment);
    });
    window.__books = resources;
    const started = [];
    let finish;
    const gate = new Promise(resolve => { finish = resolve; });
    window.__pdfGate = { started, finish };
    for (const [index, resource] of resources.entries()) {
      const getPage = resource.document.getPage.bind(resource.document);
      resource.document.getPage = async number => {
        const proxy = await getPage(number);
        if (number === 12) { started.push(index); await gate; }
        return proxy;
      };
    }
  });
  const beforePan = await page.evaluate(() => {
    for (let y = innerHeight - 140; y >= 120; y -= 35) {
      for (let x = 160; x < innerWidth - 180; x += 60) {
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y, viewport: window.__rf.getViewport() };
      }
    }
    throw new Error('No empty canvas found for the pan');
  });
  await page.mouse.move(beforePan.x, beforePan.y); await page.mouse.down({ button: 'middle' });
  try {
    await page.mouse.move(beforePan.x + 45, beforePan.y, { steps: 4 });
    await page.waitForFunction(x => window.__rf.getViewport().x !== x, beforePan.viewport.x);
    await card.locator('.pdf-page-viewport').evaluate(element => {
      const target = element.querySelector('[data-page="7"]').getBoundingClientRect(), root = element.getBoundingClientRect();
      element.scrollTop += (target.top + target.bottom - root.top - root.bottom) / 2 * element.offsetHeight / root.height;
    });
    await card.locator('[data-page="7"] canvas').waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.__books[0].pages.has(7)), false, 'A held canvas pan defers cold frozen bitmaps');
  } finally { await page.mouse.up({ button: 'middle' }); }
  await card.locator('[data-page="7"] .tdag-textlayer span').first().waitFor();
  console.log('PASS a real canvas pan pauses new frozen page work and resumes the current page on release');

  await page.evaluate(() => {
    for (const element of document.querySelectorAll('[data-document-card] .pdf-page-viewport')) {
      const page = element.querySelector('[data-page="12"]').getBoundingClientRect(), root = element.getBoundingClientRect();
      element.scrollTop += (page.top + page.bottom - root.top - root.bottom) / 2 * element.offsetHeight / root.height;
    }
  });
  await page.waitForFunction(() => window.__pdfGate.started.length > 0);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.__pdfGate.started.length), 1, 'Frozen documents share one page slot');
  const held = await page.evaluate(() => {
    const held = window.__pdfGate.started[0];
    const element = document.querySelector('[data-document-card="pdf-' + held + '"] .pdf-page-viewport');
    const target = element.querySelector('[data-page="20"]').getBoundingClientRect(), root = element.getBoundingClientRect();
    element.scrollTop += (target.top + target.bottom - root.top - root.bottom) / 2 * element.offsetHeight / root.height;
    return held;
  });
  await page.waitForFunction(() => window.__pdfGate.started.length > 1);
  await page.evaluate(() => window.__pdfGate.finish());
  const finalPage = page.locator('[data-document-card="pdf-' + held + '"] [data-page="20"] .tdag-textlayer span');
  await finalPage.first().waitFor();
  assert.equal(await page.evaluate(held => window.__books[held].pages.has(12), held), false, 'The obsolete held reply cannot repopulate the cache');
  console.log('PASS cross-document concurrency and cancellation of a late worker reply');

  const retained = await page.evaluate(async () => {
    const { cachePdfPage, getCachedPdfPage } = await import('/src/lib/pdf-document-cache.ts');
    const [one, two, three] = window.__books;
    const add = (resource, page) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1000; canvas.height = 1000;
      cachePdfPage(resource, page, { canvas, pixelRatio: 1, width: 1000, ratio: 1 });
    };
    add(one, 101); add(two, 102); add(three, 103); add(one, 104);
    getCachedPdfPage(one, 101, 1000, 1);
    add(three, 105);
    const sum = window.__books.reduce((pixels, resource) => pixels + [...resource.pages.values()]
      .reduce((sum, entry) => sum + entry.canvas.width * entry.canvas.height, 0), 0);
    return { sum, warm: one.pages.has(101), oldest: two.pages.has(102) };
  });
  assert.deepEqual(retained, { sum: 4_000_000, warm: true, oldest: false });
  console.log('PASS frozen bitmap cache shares its four-million-pixel limit and retains recently read pages');
  assert.deepEqual(writes, []); assert.deepEqual(errors, []);
} finally {
  await close();
}
