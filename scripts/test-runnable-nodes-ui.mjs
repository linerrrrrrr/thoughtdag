// Exercise real Python and shell processes in a disposable canvas workspace.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { EOL, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { startNotebookServer } from '../runtime/managed-notebook.cjs';
import { pythonCommand } from '../runtime/node-runner.cjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { isRunnableExecution, readRunnableDraft, replaceRunnableSource, runnableNodeId } from './fixtures/runnable-workspace.mjs';

const home = await mkdtemp(join(tmpdir(), 'thoughtdag-runnable-ui-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
let server, browser, notebook;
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
  page.setDefaultNavigationTimeout(60000);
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
    await card.locator(`[data-runnable-status="${status}"]`).waitFor({ timeout: 60000 });
    assert.match(await card.locator('[data-runnable-output]').textContent(), expected);
  };

  const script = await create('python');
  // Close the first document and create another card without pausing for
  // automatic fitting. The minimap must not own the new action's hit area.
  await waitForInitialCamera(page);
  assert.ok(await page.evaluate(() => window.__rf.getZoom() <= 1), 'Opening a small file never magnifies the next insertion');
  // A fresh single-line editor adopts the platform line ending on first multiline input.
  const source = ['from pathlib import Path', "Path('目录示例.txt').write_text('canvas', encoding='utf-8')", 'print(2 + 3)'].join(EOL);
  await edit(script, source);
  await script.locator('[data-runnable-save]').click();
  assert.equal(requests.length, 0);
  const hits = await script.locator('[data-runnable-run]').evaluate(button => {
    const r = button.getBoundingClientRect();
    return [.2, .5, .8].map(t => button.contains(document.elementFromPoint(r.left + r.width * t, r.top + r.height / 2)));
  });
  assert.deepEqual(hits, [true, true, true], 'The minimap and other tools must not intercept Run after Save');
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
  assert.match(await firstCell.locator('[data-runnable-environment]').innerText(), /本机托管/);
  const cellSource = 'assert get_ipython().kernel is not None\ncount = 20\ncount + 1';
  await edit(firstCell, cellSource);
  await run(firstCell, /^21\s*$/);
  const nextCell = await create('notebook-cell');
  await edit(nextCell, 'count * 2');
  await run(nextCell, /^40\s*$/);
  await nextCell.screenshot({ path: 'local-tests/runnable-nodes/managed-notebook.png' });
  await edit(nextCell, "raise ValueError('cell error')");
  await run(nextCell, /ValueError: cell error/, 'error');
  await edit(nextCell, 'count + 2');
  await run(nextCell, /^22\s*$/);

  const viewport = await page.evaluate(async () => {
    await (await import('/src/lib/persistence.ts')).flushPendingWrites();
    return window.__rf.getViewport();
  });
  await page.reload();
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__store.getState().nodes.length === 5);
  const saved = await page.evaluate(() => window.__store.getState().nodes
    .filter(({ data }) => data.stepKind !== 'file')
    .map(({ data }) => [data.stepKind, data.runResult.source, data.response.trim()]));
  assert.deepEqual(saved, [['python', source, '5'], ['cli', 'echo shell-ok', 'shell-ok'],
    ['notebook-cell', cellSource, '21'], ['notebook-cell', 'count + 2', '22']]);
  assert.equal(requests.length, 7);
  await waitForInitialCamera(page);
  await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), viewport);
  await edit(nextCell, 'count + 3');
  await run(nextCell, /^23\s*$/);
  assert.equal(requests.length, 8, 'A manual run after reload should reuse the previous kernel');

  await page.evaluate(() => window.__rf.fitView({
    nodes: window.__store.getState().nodes.filter(node => node.data.stepKind === 'notebook-cell'),
    padding: 0.14, maxZoom: 1, duration: 0,
  }));
  await run(firstCell, /^21\s*$/);
  await run(nextCell, /^23\s*$/);
  assert.equal(requests.length, 10, 'One click on each consecutive cell should execute each exactly once');
  await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), viewport);
  const beforeServer = requests.length;

  // A separate, disposable loopback server exercises the external path
  // through the product HTTP host without using anyone's saved connection.
  const python = await pythonCommand();
  notebook = startNotebookServer(python.command, python.args, home);
  const { port, token } = await notebook.ready;
  const environment = nextCell.locator('[data-runnable-environment]');
  const panel = nextCell.locator('[data-runnable-environment-panel]');
  const session = panel.locator('[data-runnable-kernel]');
  const save = panel.locator('[data-runnable-environment-save]');
  const connect = async () => {
    await panel.locator('[data-runnable-jupyter-token]').fill(token);
    await panel.locator('[data-runnable-connect]').click();
    await session.waitFor();
  };
  const selected = () => nextCell.evaluate(element => window.__store.getState().nodes.find(node =>
    node.id === element.closest('.react-flow__node').dataset.id).data.runnableEnvironment);
  await environment.click();
  await panel.locator('select').first().selectOption('jupyter');
  await panel.locator('[data-runnable-jupyter-url]').fill('http://127.0.0.1:' + port + '/lab');
  await connect();
  assert.equal(await session.inputValue(), '');
  assert.ok(await save.isDisabled(), 'Connecting to an empty server must not select creation');
  await panel.locator('[data-runnable-new-session]').click();
  await save.click();
  await panel.waitFor({ state: 'detached', timeout: 45000 });
  const first = await selected();
  assert.equal(first.type, 'jupyter');
  assert.equal(requests.length, beforeServer);
  await edit(nextCell, ['import os', 'count = 37', 'print(os.getpid())'].join(EOL));
  await run(nextCell, /^\d+\s*$/);
  const pid = (await nextCell.locator('[data-runnable-output]').textContent()).trim();
  await environment.click();
  await panel.locator('[data-runnable-disconnect]').click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  await connect();
  assert.equal(await session.inputValue(), 'existing:' + first.kernelId);
  assert.equal(await session.locator('option').count(), 2, 'The original single kernel was retained');
  await save.click();
  await panel.waitFor({ state: 'detached' });
  const second = await selected();
  assert.notEqual(first.connectionId, second.connectionId);
  assert.equal(first.kernelId, second.kernelId);
  await environment.click();
  await panel.locator('[data-runnable-reconnect]').click();
  await panel.waitFor({ state: 'detached' });
  assert.equal(requests.length, beforeServer + 1, 'Neither disconnect, attach nor reconnect executes code');
  await edit(nextCell, 'print(os.getpid(), count + 5)');
  await run(nextCell, new RegExp('^' + pid + ' 42\\s*$'));
  assert.ok(!await page.evaluate(value => JSON.stringify(window.__store.getState().nodes).includes(value), token));
  console.log('PASS · dedicated server, explicit creation, disconnect and reattach to the same live Python process');
  assert.deepEqual(errors, []);
  console.log('PASS · create, edit, save, run real Python and CLI, share notebook variables, recover from errors and reload without executing');
} finally {
  await browser?.close();
  await Promise.all([server?.close(), notebook?.stop()]);
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
