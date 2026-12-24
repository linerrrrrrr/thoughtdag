// Exercise real Python and shell processes in a disposable canvas workspace.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { EOL, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { isRunnableExecution, readRunnableDraft, replaceRunnableSource, runnableNodeId } from './fixtures/runnable-workspace.mjs';

const home = await mkdtemp(join(tmpdir(), 'thoughtdag-runnable-ui-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
let server, browser;
try {
  server = await createServer({ mode: 'test', logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  ].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  const requests = [], errors = [];
  page.on('request', req => { if (isRunnableExecution(req)) requests.push(req); });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  await page.goto(origin);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
  });
  const landing = page.locator('[data-landing-page]');
  await landing.waitFor();
  assert.equal(await page.locator('[data-create-runnable]').count(), 0, 'Runnable choices stay inside the code menu.');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    landing.locator('[data-landing-document]').click(),
  ]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Canvas notes') });
  await page.locator('[data-material-reader-close]').click();

  const create = async kind => {
    // Leave the previous selection before targeting controls on another node.
    await page.locator('.react-flow__pane').click({ position: { x: 100, y: 120 } });
    await page.locator('[data-creation-trigger="code"]').click();
    await page.locator(`[data-content-palette] [data-create-runnable="${kind}"]`).click();
    const id = await page.evaluate(() => window.__store.getState().nodes.at(-1).id);
    const card = page.locator(`.react-flow__node[data-id="${id}"] [data-runnable-node="${kind}"]`);
    await card.waitFor();
    return card;
  };
  const edit = async (card, source) => {
    await card.locator('[data-runnable-edit]').click();
    await replaceRunnableSource(page, card, source);
  };
  const run = async (card, expected, status = 'success') => {
    const [sent] = await Promise.all([
      page.waitForResponse(res => isRunnableExecution(res.request())),
      card.locator('[data-runnable-run]').click(),
    ]);
    assert.ok([200, 202].includes(sent.status()), `Execution request was accepted (${sent.status()}).`);
    await card.locator(`[data-runnable-status="${status}"]`).waitFor();
    assert.match(await card.locator('[data-runnable-output]').textContent(), expected);
  };

  const script = await create('python');
  // A fresh single-line editor adopts the platform line ending on first multiline input.
  const source = ['from pathlib import Path', "Path('目录示例.txt').write_text('canvas', encoding='utf-8')", 'print(2 + 3)'].join(EOL);
  await edit(script, source);
  await script.locator('[data-runnable-save]').click();
  assert.equal(requests.length, 0);
  await run(script, /^5\s*$/);

  const cli = await create('cli');
  await run(cli, /目录示例\.txt/);
  await mkdir('local-tests/runnable-nodes', { recursive: true });
  await cli.screenshot({ path: 'local-tests/runnable-nodes/tree.png' });
  await edit(cli, '');
  await page.mouse.click(20, 120);
  await cli.locator('[data-runnable-source]').waitFor({ state: 'detached' });
  await cli.locator('[data-runnable-edit]').click();
  const cliId = await runnableNodeId(cli);
  assert.equal(await readRunnableDraft(page, cliId), '');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id)?.data.question, cliId), 'tree');
  await edit(cli, 'echo shell-ok');
  await run(cli, /shell-ok/);

  const firstCell = await create('notebook-cell');
  const cellSource = 'count = 20\ncount + 1';
  await edit(firstCell, cellSource);
  await run(firstCell, /^21\s*$/);
  const nextCell = await create('notebook-cell');
  await edit(nextCell, 'count * 2');
  await run(nextCell, /^40\s*$/);
  await edit(nextCell, "raise ValueError('cell error')");
  await run(nextCell, /ValueError: cell error/, 'error');
  await edit(nextCell, 'count + 2');
  await run(nextCell, /^22\s*$/);

  await page.evaluate(async () => { await (await import('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload();
  await page.waitForFunction(() => window.__store?.getState().nodes.length === 5);
  const saved = await page.evaluate(() => window.__store.getState().nodes
    .filter(({ data }) => data.stepKind !== 'file')
    .map(({ data }) => [data.stepKind, data.runResult.source, data.response.trim()]));
  assert.deepEqual(saved, [['python', source, '5'], ['cli', 'echo shell-ok', 'shell-ok'],
    ['notebook-cell', cellSource, '21'], ['notebook-cell', 'count + 2', '22']]);
  assert.equal(requests.length, 7);
  assert.deepEqual(errors, []);
  console.log('PASS · create, edit, save, run real Python and CLI, share notebook variables, recover from errors and reload without executing');
} finally {
  await browser?.close();
  await server?.close();
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
