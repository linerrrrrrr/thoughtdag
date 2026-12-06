// Use a Vite test-mode server on port 5234 or supply APP_URL. --measure
// times the underlying native editor without exercising the freeze feature.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { createSuperdocFixture } from './fixtures/superdoc-fixture.mjs';

const output = 'local-tests/superdoc/freeze';
await mkdir(output, { recursive: true });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, locale: 'zh-CN' });
const page = await context.newPage();
page.setDefaultTimeout(45000);
const source = await createSuperdocFixture('FREEZE');
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5234', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated());
  const savedText = (await mammoth.extractRawText({ buffer: source.buffer })).value;
  await page.evaluate(({ content, savedText }) => {
    const nodes = [{ id: 'freeze-node', type: 'thought', position: { x: 60, y: 50 }, width: 560, height: 720,
      dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
        attachments: [{ id: 'freeze-att', name: 'FREEZE.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: content.length, content, ...(savedText !== undefined && { editedDocxContent: content, editedText: savedText }) }] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('dock');
  }, { content: source.buffer.toString('base64'), savedText: process.argv.includes('--measure') ? undefined : savedText });
  const card = page.locator('[data-document-card="freeze-att"]');
  await card.locator('[data-docx-preview]').waitFor();
  if (process.argv.includes('--measure')) {
    const timings = await page.evaluate(async () => {
      const { startDocxSession, updateDocxHostMode } = await import('/src/lib/docx-session.ts');
      const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const time = async work => {
        const start = performance.now();
        await work();
        await nextFrame();
        return Math.round(performance.now() - start);
      };
      const ready = async () => {
        const end = performance.now() + 45000;
        while (!document.querySelector('[data-superdoc-ready="true"] .superdoc-text-run')) {
          if (performance.now() > end) throw new Error('Native DOCX never became visible');
          await nextFrame();
        }
      };
      const first = await time(async () => {
        document.querySelector('[data-docx-preview] article').click();
        await ready();
      });
      const session = document.querySelector('[data-superdoc-scroll]').__docxSession;
      const keep = [], reopen = [];
      for (let i = 0; i < 3; i++) {
        keep.push(await time(async () => {
          updateDocxHostMode(session, session.owner, true);
          await nextFrame();
          updateDocxHostMode(session, session.owner, false);
        }));
        reopen.push(await time(async () => { await startDocxSession(session, true); await ready(); }));
      }
      return { first, keep, reopen };
    });
    await writeFile(output + '/native-timings.json', JSON.stringify({ chromium: browser.version(), ...timings }, null, 2));
    console.log('Milliseconds to visible native text; read-only round trips and destroy/reopen:', timings);
  } else {
    const preview = card.locator('[data-docx-preview]');
    await preview.getByRole('cell', { name: 'Merged heading' }).waitFor();
    assert.equal(await preview.getByRole('cell', { name: 'Merged heading' }).getAttribute('colspan'), '2');
    assert.equal(await preview.getByRole('cell', { name: 'Vertical merge' }).getAttribute('rowspan'), '2');
    assert.deepEqual(await preview.locator('tr').last().locator('td').allTextContents(), ['Total', 'Independent cell', '128']);
    assert.equal(await card.locator('.docx-engine, [data-docx-preview] img').count(), 0);
    await preview.screenshot({ path: output + '/saved-table-preview.png' });
    await page.evaluate(() => {
      document.querySelector('[data-docx-preview] article').click();
      window.__loadingFreeze = document.querySelector('[data-superdoc-scroll]').__docxSession;
      if (!window.__loadingFreeze.started) throw new Error('Cold native loading did not start');
      window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: true });
    });
    await page.waitForFunction(() => !window.__loadingFreeze.started && !window.__loadingFreeze.instance);
    await page.evaluate(() => window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: false }));
    await card.locator('[data-docx-preview] article').click();
    await card.locator('[data-superdoc-ready="true"] .superdoc-text-run').first().waitFor();
    const timings = await page.evaluate(async () => {
      const session = document.querySelector('[data-superdoc-scroll]').__docxSession;
      const firstInstance = session.instance;
      const toggle = value => window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: value });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const wait = async predicate => {
        const deadline = performance.now() + 5000;
        while (!predicate()) {
          if (performance.now() > deadline) throw new Error('Document lifecycle transition timed out');
          await frame();
        }
      };
      const rapid = [];
      for (let index = 0; index < 3; index++) {
        const start = performance.now();
        toggle(true);
        await wait(() => document.querySelector('[data-docx-frozen]') && !session.owner);
        await frame();
        toggle(false);
        await wait(() => session.owner?.isConnected && document.querySelector('[data-superdoc-ready="true"] .superdoc-text-run'));
        if (session.instance !== firstInstance) throw new Error('A rapid toggle rebuilt the warm editor.');
        rapid.push(Math.round(performance.now() - start));
      }
      const start = performance.now();
      toggle(true);
      await wait(() => !session.instance && !session.started);
      return { rapid, release: Math.round(performance.now() - start) };
    });
    await card.locator('[data-docx-frozen] article').click();
    assert.equal(await card.locator('[data-superdoc-scroll]').count(), 0);
    await page.evaluate(() => window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: false }));
    await card.locator('[data-docx-preview]').waitFor();
    assert.equal(await card.locator('[data-superdoc-scroll]').count(), 0, 'Thawing a cold canvas alone does not load the editor');
    await card.locator('[data-docx-preview] article').click();
    await card.locator('[data-superdoc-ready="true"] .superdoc-text-run').first().waitFor();
    await page.evaluate(() => {
      const session = document.querySelector('[data-superdoc-scroll]').__docxSession;
      window.__draftBeforeFreeze = session;
      session.instance.focus({ preventScroll: true });
    });
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('KEEP-DRAFT ');
    await page.waitForFunction(() => window.__draftBeforeFreeze.dirty);
    await page.evaluate(() => {
      const session = window.__draftBeforeFreeze;
      window.__originalExport = session.instance.export;
      session.instance.export = async () => { window.__failedExport = true; throw new Error('Injected DOCX export failure'); };
    });
    await card.locator('[data-document-freeze]').click();
    await page.getByRole('button', { name: '保存并冻结' }).click();
    await page.waitForFunction(() => window.__failedExport && !window.__draftBeforeFreeze.saving);
    assert.equal(await card.locator('[data-document-freeze]').getAttribute('aria-pressed'), 'false');
    assert.ok(await page.evaluate(() => {
      window.__draftBeforeFreeze.instance.export = window.__originalExport;
      return window.__draftBeforeFreeze.dirty;
    }), 'An export failure retains the editable draft and skips the frozen state commit');
    await page.evaluate(() => window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: true }));
    await card.locator('[data-docx-frozen]').waitFor();
    await page.waitForTimeout(650);
    assert.ok(await page.evaluate(() => window.__draftBeforeFreeze.dirty && window.__draftBeforeFreeze.instance), 'History changes preserve detached drafts');
    await page.evaluate(() => window.__store.getState().setAttachmentData('freeze-node', 'freeze-att', { documentFrozen: false }));
    await card.locator('[data-superdoc-ready="true"]').waitFor();
    assert.ok(await page.evaluate(() => window.__draftBeforeFreeze.element.innerText.includes('KEEP-DRAFT')));

    // A legacy byte-only file has neither a text projection nor native edited
    // text. Put the last line beyond the XML prefix and the first text chunk.
    const archive = await JSZip.loadAsync(source.buffer);
    const xml = await archive.file('word/document.xml').async('string');
    const tail = 'FINAL FULL TEXT &amp; COPY';
    const longBody = '<!--' + 'x'.repeat(65536) + '-->' +
      '<w:p><w:r><w:t>' + 'Additional material. '.repeat(190) + tail + '</w:t></w:r></w:p>';
    archive.file('word/document.xml', xml.replace('</w:body>', longBody + '</w:body>'));
    const legacyBytes = await archive.generateAsync({ type: 'base64' });
    await page.evaluate(content => {
      const store = window.__store.getState();
      const original = store.nodes[0];
      window.__store.setState({ nodes: [{ ...original, id: 'legacy-node', data: { ...original.data,
        attachments: [{ type: original.data.attachments[0].type, id: 'legacy-att', name: 'legacy.docx', content,
          size: content.length, documentFrozen: true, documentHighlights: [
            { id: 'legacy-end', text: 'FINAL FULL TEXT & COPY', color: 'yellow', fraction: .998 },
          ] }] } }] });
    }, legacyBytes);
    const legacy = page.locator('[data-docx-frozen="legacy-att"]');
    await legacy.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-docx-frozen="legacy-att"]')?.innerText.includes('FREEZE original'));
    // The replacement node occupies the former node's graph coordinates.
    // Place its last ruler tick on screen before testing pointer navigation.
    await page.evaluate(() => window.__rf.setViewport({ x: 40, y: 25, zoom: 1 }, { duration: 0 }));
    const ruler = page.locator('.react-flow__node[data-id="legacy-node"] [data-overview-ruler-mark]').first();
    await ruler.click();
    await page.waitForFunction(() => {
      const view = document.querySelector('[data-docx-frozen="legacy-att"] [data-docx-preview]');
      return view.scrollTop > 0 && Array.from(CSS.highlights.get('ruler-destination') ?? []).some(range => range.toString().includes('FINAL FULL TEXT'));
    });
    assert.equal(await page.locator('[data-reader-docked]').count(), 0, 'A visible frozen canvas handles its own mark');
    const selected = await legacy.locator('.docx-preview-plain').filter({ hasText: 'FINAL FULL TEXT' }).evaluate(body => {
      const text = body.firstChild;
      const range = document.createRange();
      range.setStart(text, text.data.indexOf('FINAL FULL TEXT'));
      range.setEnd(text, text.data.indexOf(' & COPY') + 7);
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    });
    assert.equal(selected, 'FINAL FULL TEXT & COPY');
    assert.equal(await legacy.locator('[data-superdoc-scroll], button').count(), 0);
    await page.evaluate(() => {
      const ui = window.__ui.getState();
      ui.setReaderWidth(420); ui.setReaderNodeId('legacy-node', { attachmentId: 'legacy-att' });
    });
    const reader = page.locator('[data-reader-docked]');
    await reader.locator('.docx-frozen-reading [data-docx-block]').first().waitFor();
    const typeSize = await reader.locator('.docx-frozen-reading').evaluate(body => parseFloat(getComputedStyle(body).fontSize));
    assert.ok(typeSize >= 14, 'Frozen text keeps normal reading size in a narrow reader');
    await reader.locator('[data-docx-preview]').evaluate(view => { view.scrollTop = 0; });
    await ruler.click();
    await page.waitForFunction(() => {
      const view = document.querySelector('[data-reader-docked] [data-docx-preview]');
      const ranges = Array.from(CSS.highlights.get('ruler-destination') ?? []);
      return view.scrollTop > 0 && ranges.some(range => view.contains(range.startContainer) && range.toString().includes('FINAL FULL TEXT'));
    });
    assert.equal(await reader.locator('[data-superdoc-scroll]').count(), 0);
    await reader.locator('[data-docx-preview]').evaluate(view => { view.scrollTop = .6 * (view.scrollHeight - view.clientHeight); });
    await page.waitForTimeout(100);
    await reader.locator('[data-document-freeze]').click();
    await reader.locator('[data-superdoc-ready="true"]').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-reader-docked] [data-superdoc-scroll]')?.__docxSession.viewport.readingProgress() > .3);
    const thawedProgress = await reader.locator('[data-superdoc-scroll]').evaluate(el => el.__docxSession.viewport.readingProgress());
    await reader.locator('[data-document-freeze]').click();
    await page.waitForFunction(() => document.querySelector('[data-reader-docked] [data-docx-preview]')?.scrollTop > 20);
    await page.screenshot({ path: output + '/narrow-frozen-reading.png' });
    Object.assign(timings, { narrowFontCssPx: typeSize, thawedProgress });
    await writeFile(output + '/freeze-timings.json', JSON.stringify({ chromium: browser.version(), ...timings }, null, 2));
    console.log('PASS rapid warm toggles, stable release, cold thaw, history draft, legacy full text selection', timings);
  }
  assert.deepEqual(errors, []);
} catch (error) {
  console.error('Browser errors:', errors, 'Rendered documents:', await page.locator('[data-document-card]').allInnerTexts());
  throw error;
} finally {
  await browser.close();
}
