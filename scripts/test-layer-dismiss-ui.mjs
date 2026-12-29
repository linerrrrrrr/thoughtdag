// Isolated UI checks: no production profile, no API writes or model calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { assertSettingsModal } from './fixtures/canvas-model-picker.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 1100 }, locale: 'zh-CN' });
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const check = name => console.log('PASS', name);
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5189', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  const trigger = page.locator('[data-toolbar-more]');
  await trigger.click();
  await page.locator('[data-toolbar-more-panel]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-toolbar-more-panel]').waitFor({ state: 'detached' });
  assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
  check('menu Escape restores its trigger even when the trigger is inside its boundary');

  await trigger.click();
  await page.locator('[data-toolbar-more-panel]').waitFor();
  await page.locator('[data-project-switcher] button').first().focus();
  await page.locator('[data-toolbar-more-panel]').waitFor({ state: 'detached' });
  check('focus leaving a menu closes it without stealing the new focus');

  await trigger.focus();
  await page.evaluate(() => window.__ui.getState().setTutorialOpen(true));
  const tutorial = page.getByRole('dialog');
  await tutorial.waitFor();
  assert.ok(await tutorial.evaluate(el => el.contains(document.activeElement)));
  await page.evaluate(() => window.__ui.setState({ confirmRequest: {
    title: 'Nested confirmation', message: 'Only the top layer closes', danger: true,
    resolve: result => { window.__confirmResult = result; },
  } }));
  await page.getByRole('alertdialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__ui.getState().tutorialOpen), true);
  assert.equal(await page.evaluate(() => window.__confirmResult), false);
  await page.keyboard.press('Escape');
  await tutorial.waitFor({ state: 'detached' });
  assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
  check('nested Escape closes one layer, restores parent focus, then returns to the invoker');

  await page.locator('[data-settings-entry]').click();
  const dialog = await assertSettingsModal(page);
  await dialog.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  assert.equal(await page.evaluate(() => window.__ui.getState().apiKeyModalOpen), true);
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
  // The settings page includes a focusable document and links after the last button.
  const tabStops = dialog.locator(':is(button:enabled, select:enabled, a[href], input:enabled, textarea:enabled, [tabindex="0"]):visible:not([tabindex="-1"])');
  await tabStops.last().focus();
  await page.keyboard.press('Tab');
  assert.ok(await tabStops.first().evaluate(el => document.activeElement === el), 'Tab wraps to the first control');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await tabStops.last().evaluate(el => document.activeElement === el), 'Shift+Tab wraps to the last control');
  await trigger.evaluate(el => el.focus());
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)), 'The background toolbar cannot take focus');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await page.locator('[data-settings-entry]').evaluate(el => document.activeElement === el));
  check('Settings open centered, contain both directions of keyboard navigation, ignore IME Escape and restore focus');

  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText('Reader annotation fixture', { x: 42, y: 700 });
  const bytes = await pdf.save();
  await page.evaluate(({ content, size }) => {
    window.__store.getState().setNodes([{ id: 'layer-reader', type: 'thought', position: { x: 0, y: 0 }, data: {
      question: 'Reader fixture', response: '', responses: [], responseIndex: 0, stepKind: 'file', isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 0, highlights: [],
      attachments: [{ id: 'pdf-fixture', name: 'Fixture.pdf', type: 'application/pdf', content, size, numPages: 1,
        pdfAnnotations: [{ id: 'layer-comment', page: 1, text: 'Reader annotation', rects: [[0.07, 0.09, 0.25, 0.04]], kind: 'highlight',
          color: '#f4cc48', comment: 'Original comment', createdAt: '2026-01-01T00:00:00Z' }] }],
    } }]);
    window.__store.getState().setEdges([]);
    window.__ui.getState().setReaderMode('full');
    window.__ui.getState().setReaderNodeId('layer-reader', { attachmentId: 'pdf-fixture' });
  }, { content: Buffer.from(bytes).toString('base64'), size: bytes.length });
  const readerPdf = page.locator('[data-reader-body] [data-pdf-document="pdf-fixture"]');
  const mark = readerPdf.locator('[data-pdf-annotation="layer-comment"]');
  const comment = page.locator('[data-pdf-comment-editor="layer-comment"]');
  const preview = page.locator('[data-pdf-comment-preview="layer-comment"]');
  const editor = comment.locator('textarea');
  const savedComment = () => page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'layer-reader').data.attachments[0].pdfAnnotations[0].comment);
  await readerPdf.locator('[data-pdf-mode="comment"]').click();
  await mark.click();
  assert.equal(await preview.locator('p').innerText(), 'Original comment');
  await preview.locator('[data-pdf-edit-comment]').click();
  await editor.fill('Suspended comment draft');
  // Click the reading gutter outside the editor without annotating the page.
  await readerPdf.locator('.pdf-document-pages').click({ position: { x: 5, y: 30 } });
  await editor.waitFor({ state: 'detached' });
  assert.equal(await savedComment(), 'Original comment');
  await mark.click();
  assert.equal(await editor.inputValue(), 'Suspended comment draft');
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'layer-reader');
  await mark.click();
  await preview.locator('[data-pdf-edit-comment]').click();
  assert.equal(await editor.inputValue(), 'Original comment');
  await editor.fill('Explicitly saved comment');
  await comment.getByRole('button', { name: /^(Save|保存)$/i }).click();
  await editor.waitFor({ state: 'detached' });
  assert.equal(await savedComment(), 'Explicitly saved comment');
  await page.keyboard.press('Escape');
  check('PDF comment drafts survive outside dismissal, Escape cancels only the edit, and Save commits the annotation');

  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log('6 layer checks passed; no API writes or page errors.');
} catch (error) {
  await mkdir('local-tests/layer-dismiss', { recursive: true });
  await page.screenshot({ path: 'local-tests/layer-dismiss/failure.png' });
  throw error;
} finally { await browser.close(); }

