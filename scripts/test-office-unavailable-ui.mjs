// Use the shipped UI only. Production builds do not expose development stores.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';
import { dropFixtureFiles } from './fixtures/original-file-browser.mjs';
import { clickDocumentAction } from './fixtures/node-header-actions.mjs';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';

const app = new URL(process.env.APP_URL ?? 'http://127.0.0.1:4173');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1560, height: 1060 }, serviceWorkers: 'block' });
  const errors = [], attempts = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/office/')) {
      const headers = { 'Access-Control-Allow-Origin': app.origin, 'Access-Control-Allow-Headers': 'content-type,x-thoughtdag-office',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname === '/api/office/sessions' && request.postDataJSON().mode === 'edit') attempts.push(request.postDataJSON());
      const missing = attempts.length > 0;
      return route.fulfill({ status: 503, headers, json: { error: missing ? 'document_service_not_configured' : 'document_service_unavailable' } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === app.origin && request.method() === 'GET' ? route.continue() : route.abort();
  });
  await page.goto(app.href);
  await page.locator('[data-creation-trigger="document"]').click();
  await page.locator('[data-create-office="docx"]').click();
  const workspace = page.locator('[data-office-document]').first();
  await workspace.locator('[data-office-preview-retry]').waitFor();
  assert.equal(attempts.length, 0);
  await workspace.locator('[data-office-open]').click();
  const retry = workspace.locator('[data-office-retry]');
  await retry.waitFor();
  assert.equal(attempts.length, 1);
  assert.ok(await workspace.locator('[data-office-preview-retry]').isVisible());
  assert.ok(await workspace.locator('[data-office-settings-entry]').isVisible());
  await retry.click();
  await retry.waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1].scope, attempts[0].scope);
  assert.equal(attempts[1].content, attempts[0].content);
  assert.ok((await JSZip.loadAsync(attempts[0].content, { base64: true })).file('word/document.xml'));
  assert.equal(await workspace.getAttribute('data-office-dirty'), 'false');
  assert.equal(await page.locator('[data-superdoc-editor], [data-docx-toolbar], [data-office-frame] iframe').count(), 0);
  const [copy] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(page.locator('.material-file-header').first(), '[data-office-export]')]);
  assert.deepEqual(await readFile(await copy.path()), Buffer.from(attempts[0].content, 'base64'));

  // A real imported package can still be read from its saved text when the
  // page converter is unavailable. Reading must not create an edit session.
  const sample = (await createDocxFixture('UNAVAILABLE')).buffer;
  const output = path.resolve('local-tests/office-unavailable');
  await mkdir(output, { recursive: true });
  const file = path.join(output, 'read-only.docx');
  await writeFile(file, sample);
  await dropFixtureFiles(page, [file], 88, 240);
  const savedText = page.locator('[data-office-text-preview]').filter({ hasText: 'UNAVAILABLE original document' });
  await savedText.waitFor();
  const textCard = savedText.locator('xpath=ancestor::*[@data-office-document]');
  await textCard.locator('[data-office-settings-entry]').waitFor();
  assert.equal(await textCard.locator('[data-office-open]').count(), 0, 'An unconfigured service offers setup without an edit probe');
  await textCard.locator('[data-office-preview-retry]').click();
  await savedText.waitFor();
  assert.equal(await savedText.evaluate(el => el.isContentEditable), false);
  assert.equal(attempts.length, 2);
  assert.deepEqual(errors, []);
  console.log('PASS unconfigured production DOCX keeps the same bytes on retry and export, shows saved text and never opens another editor');
} finally {
  await browser.close();
}
