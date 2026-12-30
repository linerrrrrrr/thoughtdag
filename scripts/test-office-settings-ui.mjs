// Isolated browser test of the product settings, canvas editor and actual
// mode/session controller. The document engine and deployment calls are doubles.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { createOfficeRuntime } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { clickDocumentAction } from './fixtures/node-header-actions.mjs';
import { createOfficeDocumentFixture, seedOfficeDocument, alignOfficeCanvas } from './fixtures/office-document-fixture.mjs';
import { visualGap, assertVisualGap } from './fixtures/visual-spacing.mjs';
import { assertSettingsModal, openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const { roles, measurement } = JSON.parse(await readFile(new URL('../src/design-system/settings-spacing.json', import.meta.url), 'utf8'));
const output = path.resolve('local-tests/office-settings-ui');
await mkdir(output, { recursive: true });
const dataRoot = await mkdtemp(path.join(output, 'settings-'));
const report = { checks: [], layouts: [], spacing: [], errors: [], modeRequests: [], deploymentRequests: [], unexpected: [] };
const check = name => { report.checks.push(name); console.log('PASS', name); };
const pdf = await PDFDocument.create();
pdf.addPage([595, 842]).drawText('Settings');
const projection = Buffer.from(await pdf.save());
const service = 'https://document-service.test';
let healthy = true, missing = false;
let editRequests = 0;
const host = createOfficeRuntime({
  dataRoot, defaultMode: 'server', nativeOrigin: 'http://127.0.0.1:33351',
  nativeConvert: async ({ action }) => {
    assert.equal(action, 'pdf');
    return { content: projection.toString('base64') };
  },
  env: { ONLYOFFICE_URL: service, ONLYOFFICE_JWT_SECRET: 'fixture-only-never-use-in-production',
    ONLYOFFICE_CALLBACK_BASE_URL: 'http://127.0.0.1:33350', ONLYOFFICE_CALLBACK_PORT: '0' },
  fetchImpl: async url => {
    assert.equal(url.origin, service);
    if (url.pathname === '/healthcheck') return new Response(String(healthy));
    if (url.pathname === '/converter') return Response.json({ endConvert: true, fileType: 'pdf', fileUrl: service + '/view.pdf' });
    if (url.pathname === '/view.pdf') return new Response(projection);
    throw new Error('Unexpected test transport');
  },
});
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-office-settings',
  server: { hmr: false, watch: null, open: false }, plugins: [{
    name: 'office-settings-test', enforce: 'pre', configureServer(server) {
      server.middlewares.use((req, res, next) => req.url.startsWith('/api/office/') ? host.handle(req, res, next) : next());
    },
  }] });
let page, browser;
const deployment = { engine: 'ready', state: 'absent', healthy: false, offline: true, version: 'test', external: false };
const one = selector => page.locator(selector);
const current = mode => one(`[data-office-current="${mode}"]`);
const target = mode => one(`[data-office-mode="${mode}"]`);
const deploy = action => one(`[data-office-deploy="${action}"]`);
const confirm = () => page.getByRole('alertdialog');

async function layout(width, height, lang, theme, state) {
  const key = [state, width, lang, theme].join('-');
  await page.setViewportSize({ width, height });
  await page.evaluate(async ({ lang, theme }) => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { lang, theme });
  const panel = await assertSettingsModal(page);
  const scroll = panel.locator('.settings-page-scroll');
  await scroll.evaluate(element => { element.scrollTop = 0; });
  await panel.screenshot({ path: path.join(output, key + '.png'), animations: 'disabled' });
  if (state === 'editing' && width >= 1400) {
    const scale = await panel.evaluate(element => element.currentCSSZoom);
    const modes = one('.office-modes');
    const row = modes.locator('.office-settings-row').first();
    const first = await visualGap(row.locator('.settings-field-title'), row.locator('.settings-field-hint'), { scale, scroll });
    const scope = await visualGap(one('[data-office-settings] > div:first-child .settings-field-hint'), modes, { scale, scroll });
    const divider = await visualGap(modes, one('[data-office-files] h4'), { scale, scroll, divider: one('[data-office-files]') });
    report.spacing.push({ key, scale, first, scope, divider });
    assertVisualGap('Mode name to explanation', first, roles['text-hint'].px, measurement.tolerancePx);
    assertVisualGap('Canvas scope to mode list', scope, 20, measurement.tolerancePx);
    assertVisualGap('Mode list to open files', divider, roles.section.px, measurement.tolerancePx);
  }
  const dimensions = await scroll.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const buttons = [...element.querySelectorAll('button')].map(button => {
      const box = button.getBoundingClientRect();
      return { label: button.innerText, height: box.height, clipped: box.left < bounds.left - 1 || box.right > bounds.right + 1
        || button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1 };
    });
    return { width: element.clientWidth, contentWidth: element.scrollWidth, buttons };
  });
  report.layouts.push({ key, ...dimensions });
  assert.ok(dimensions.contentWidth <= dimensions.width + 1, key + ' has no horizontal overflow');
  assert.deepEqual(dimensions.buttons.filter(item => item.clipped || item.height < 10), [], key);
  assert.equal(await panel.getByText(lang === 'zh' ? '文档服务' : 'Document service', { exact: true }).count(), 1);
}

try {
  await host.start();
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  page = await browser.newPage({ viewport: { width: 1480, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === service && url.pathname === '/web-apps/apps/api/documents/api.js') {
      return route.fulfill({ contentType: 'application/javascript', body: `
        window.DocsAPI = { DocEditor: function(id, config) {
          const frame = document.createElement('iframe');
          frame.dataset.testDocument = 'true';
          frame.srcdoc = '<p>Test document</p>';
          frame.onload = () => { config.events.onAppReady?.(); config.events.onDocumentReady?.(); };
          document.getElementById(id).replaceWith(frame);
          return { destroyEditor() { frame.remove(); }, requestClose() {} };
        } };` });
    }
    if (url.origin === origin) {
      if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404, body: '' });
      if (url.pathname === '/api/office/sessions' && request.method() === 'POST' && request.postDataJSON().mode === 'edit') {
        editRequests++;
        if (missing) return route.fulfill({ status: 503, json: { error: 'document_service_not_configured' } });
      }
      if (missing && url.pathname === '/api/office/runtime' && request.method() === 'GET') {
        return route.fulfill({ json: { mode: 'server', server: { configured: false, available: false },
          local: { configured: true, available: true }, editors: [] } });
      }
      if (url.pathname === '/api/office/deployment') {
        const body = request.method() === 'POST' ? request.postDataJSON() : null;
        report.deploymentRequests.push(body);
        if (!body) return route.fulfill({ json: deployment });
        assert.equal(body.confirm, true);
        Object.assign(deployment, body.action === 'remove' ? { state: 'absent', healthy: false } : { state: 'running', healthy: true });
        return route.fulfill({ status: 202, json: { action: body.action } });
      }
      if (url.pathname === '/api/office/runtime' && request.method() === 'POST') report.modeRequests.push(request.postDataJSON().mode);
      if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/office/')) return route.continue();
      if (request.method() === 'GET') return route.fulfill({ json: { providers: [], models: [], sessions: [] } });
    }
    if (url.origin !== 'https://api.github.com') report.unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await seedOfficeDocument(page, await createOfficeDocumentFixture());
  await alignOfficeCanvas(page);
  assert.equal(await one('[data-office-save]').count(), 0);
  await clickDocumentAction(one('[data-file-header="office-file"]'), '[data-office-settings-entry]');
  await current('server').waitFor();
  await one('[data-office-return]').waitFor();
  await layout(1440, 1000, 'zh', 'light', 'from-document');
  await one('[data-office-settings] [data-tooltip-toggle]').click();
  await one('[data-office-settings] [aria-expanded="true"]').waitFor();
  await page.keyboard.press('Escape');
  await one('[data-office-settings] [aria-expanded="true"]').waitFor({ state: 'hidden' });
  await one('[data-office-return]').click();
  await one('[data-settings-panel]').waitFor({ state: 'hidden' });
  assert.equal(await one('[data-test-document]').count(), 0);
  assert.equal(report.deploymentRequests.length, 0);
  check('Help dismisses first and Back to document returns to the same card without entering edit mode');
  await one('[data-office-open]').click();
  await one('[data-office-ready="true"]').waitFor();
  await openSettingsSection(page, 'office');
  await current('server').waitFor();
  assert.equal(await one('[data-office-return]').count(), 0);
  assert.equal(await target('local').isDisabled(), true);
  assert.equal(await one('[data-settings-panel]').getByText('Equations.docx').count(), 1);
  assert.equal(report.deploymentRequests.length, 0);
  await layout(1440, 1000, 'zh', 'light', 'editing');
  await layout(320, 700, 'en', 'dark', 'editing');
  await layout(480, 800, 'zh', 'dark', 'editing');
  await layout(1440, 1000, 'en', 'light', 'editing');
  assert.deepEqual(report.modeRequests, []);
  check('Real canvas edit blocks switching and lists the file, with no automatic deployment request');
  await one('[data-settings-panel]').getByRole('button', { name: 'Close file', exact: true }).click();
  await one('[data-office-mode="local"]:enabled').waitFor();
  assert.equal(await one('[data-test-document]').count(), 0);
  await target('local').click();
  await current('local').waitFor();
  const persisted = async () => JSON.parse(await readFile(path.join(dataRoot, 'office-mode.json'), 'utf8')).mode;
  assert.equal(await persisted(), 'local');
  healthy = false;
  await target('server').click();
  await one('[data-office-settings] [role="alert"]').waitFor();
  assert.equal(await current('local').isVisible(), true);
  assert.equal(await persisted(), 'local');
  assert.ok(await target('server').isDisabled(), 'A failed switch refreshes target availability');
  await layout(320, 700, 'en', 'light', 'unavailable');
  healthy = true;
  await one('[data-office-refresh]').click();
  await one('[data-office-mode="server"]:enabled').waitFor();
  await target('server').click();
  await current('server').waitFor();
  assert.equal(await persisted(), 'server');
  await target('local').click();
  await current('local').waitFor();
  assert.deepEqual(report.modeRequests, ['local', 'server', 'server', 'local']);
  check('Explicit close enables switching, failed health check preserves persisted selection, retry succeeds');

  await one('[data-office-manage]').click();
  await one('[data-office-instructions]').click();
  await one('#office-instructions').waitFor();
  assert.deepEqual(report.deploymentRequests, []);
  await one('[data-office-inspect]').click();
  await deploy('offline').waitFor();
  await layout(320, 700, 'zh', 'dark', 'deployment');
  await deploy('install').click();
  await confirm().waitFor();
  assert.ok(await confirm().locator('button').first().evaluate(button => button === document.activeElement));
  await page.keyboard.press('Escape');
  await confirm().waitFor({ state: 'hidden' });
  assert.ok(await one('[data-office-settings]').isVisible());
  assert.deepEqual(report.deploymentRequests, [null]);
  await deploy('offline').click();
  await confirm().waitFor();
  await confirm().locator('button').last().click();
  await deploy('remove').waitFor();
  await layout(320, 700, 'en', 'dark', 'installed');
  await deploy('remove').click();
  await confirm().waitFor();
  await page.screenshot({ path: path.join(output, 'removal-320-en-dark.png'), animations: 'disabled' });
  assert.ok(await confirm().evaluate(element => element.getBoundingClientRect().left >= 0
    && element.getBoundingClientRect().right <= innerWidth && element.scrollWidth <= element.clientWidth + 1));
  assert.ok(await confirm().locator('button').first().evaluate(button => button === document.activeElement));
  await page.keyboard.press('Enter');
  await confirm().waitFor({ state: 'hidden' });
  assert.deepEqual(report.deploymentRequests.filter(Boolean), [{ action: 'offline', confirm: true }]);
  await deploy('remove').click();
  await confirm().locator('button').last().click();
  await deploy('install').waitFor();
  assert.deepEqual(report.deploymentRequests.filter(Boolean), [{ action: 'offline', confirm: true }, { action: 'remove', confirm: true }]);
  check('Only confirmed deployment and removal submit, Escape and default Enter cancel in the child dialog');
  await openSettingsSection(page, 'general');
  await openSettingsSection(page, 'office');
  await current('local').waitFor();
  await page.keyboard.press('Escape');
  await one('[data-settings-panel]').waitFor({ state: 'hidden' });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.unexpected, []);
  check('Narrow mobile selector navigates back, Escape closes settings, no model or container contacted');
  await page.setViewportSize({ width: 1480, height: 1000 });
  await openSettingsSection(page, 'office');
  await target('server').click();
  await current('server').waitFor();
  assert.equal(await persisted(), 'server');
  await page.keyboard.press('Escape');
  await one('[data-settings-panel]').waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    window.__ui.getState().setReaderNodeId('office-node', { attachmentId: 'office-file' });
  });
  const heading = one('[data-reader-heading]');
  const reader = one('[data-reader-body] [data-office-document]');
  await reader.locator('.tdag-textlayer').first().waitFor();
  assert.equal(editRequests, 1);
  const probes = report.deploymentRequests.length;
  missing = true;
  await reader.locator('[data-office-open]').click();
  await reader.locator('[data-office-retry]').waitFor();
  await reader.locator('.tdag-textlayer').first().waitFor();
  assert.equal(await heading.locator('[data-office-settings-entry], [data-office-save]').count(), 0);
  await one('[data-reader-docked]').screenshot({ path: path.join(output, 'connection-failure.png') });
  await reader.locator('[data-office-read]').click();
  assert.equal(await reader.locator('[data-office-retry]').count(), 0);
  await one('[data-reader-docked] [data-office-open]').click();
  await reader.locator('[data-office-settings-entry]').click();
  await current('server').waitFor();
  await layout(1440, 1000, 'zh', 'light', 'unconfigured');
  assert.equal(await target('local').isDisabled(), true);
  assert.equal(await one('[data-office-manage]').count(), 1);
  await one('[data-office-manage]').click();
  await one('[data-office-inspect]').waitFor();
  await one('[data-office-manage]').click();
  assert.equal(report.deploymentRequests.length, probes);
  await one('[data-office-close-file]').click();
  await one('[data-office-mode="local"]:enabled').waitFor();
  missing = false;
  await target('local').click();
  await current('local').waitFor();
  await one('[data-office-return]').click();
  await reader.locator('.tdag-textlayer').first().waitFor();
  assert.equal(await reader.locator('[data-office-open]').isVisible(), true);
  assert.equal(await persisted(), 'local');
  assert.equal(editRequests, 3, 'Switching must not start the original document automatically');
  assert.equal(report.deploymentRequests.length, probes);
  check('A failed editor keeps the reading page and returns to the same reader after explicit close and mode selection');
  report.passed = true;
} finally {
  await page?.screenshot({ path: path.join(output, 'end.png') }).catch(() => {});
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server.close();
  await host.close();
  assert.equal(path.dirname(dataRoot), output);
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 });
}
