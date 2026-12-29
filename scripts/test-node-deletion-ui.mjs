// Exercise real canvas commands in a fresh browser context without host storage.
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';
import { installRunnableRunnerFixture } from './fixtures/runnable-workspace.mjs';

const output = 'local-tests/node-deletion';
await mkdir(output, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.THOUGHTDAG_HOME = resolve(output, 'home');
const server = await createServer({ mode: 'test', logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
let browser, page;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 940 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ json: {} }));
  await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  page = await newIsolatedCanvasPage(context);
  const runner = await installRunnableRunnerFixture(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.lighting', 'dark');
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui && window.__projects?.getState().activeId);
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const header = id => node(id).locator('.drag-handle').first();
  const dialog = page.getByRole('alertdialog');
  const menu = page.locator('[data-node-context-menu]');
  const graph = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return [nodes.map(n => n.id).sort().join(''), edges.map(e => e.source + e.target).sort().join(' ')];
  });
  const position = async () => {
    await page.evaluate(() => window.__rf.setViewport({ x: 25, y: 65, zoom: innerWidth < 1000 ? .45 : .78 }, { duration: 0 }));
    await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
  };
  // A -> B -> C, with an imported Markdown compaction note M -> B.
  const original = ['ABCM', 'AB BC MB'];
  const fixture = async (variant = '') => {
    await page.evaluate(async variant => {
      const { buildGraphFromTurns } = await import('/src/lib/adapters/codex-session.ts');
      const turns = ['A', 'B', 'C'].map(id => ({ question: id, response: 'Answer ' + id, itemIds: [id], tools: [],
        ...(id === 'B' && { compactionBefore: '[Compaction] Context summarized here.' }) }));
      const imported = buildGraphFromTurns(turns, 'test-session');
      const labels = new Map(imported.nodes.map(n => [n.id, n.data.stepKind === 'markdown' ? 'M' : n.data.question]));
      const positions = { A: [100, 460], M: [720, 140], B: [720, 460], C: [1340, 460] };
      const nodes = imported.nodes.map(n => {
        const id = labels.get(n.id), [x, y] = positions[id];
        return { ...n, id, width: variant === 'narrow' && id === 'B' ? 180 : 510, height: id === 'M' ? 170 : 300, position: { x, y },
          data: { ...n.data, isCollapsed: false, detailLevel: 'full', ...(variant === 'code' && id === 'C' && { stepKind: 'python' }) } };
      });
      const edges = imported.edges.map(e => ({ ...e, source: labels.get(e.source), target: labels.get(e.target) }));
      if (variant === 'fork') {
        nodes.push({ ...nodes[0], id: 'D', position: { x: 100, y: 120 }, data: { ...nodes[0].data, question: 'D' } });
        edges.push({ id: 'AD', source: 'A', target: 'D', type: 'smoothstep' });
      }
      window.__canvasEditing.getState().reset();
      window.__ui.setState({ panelOpen: false, panelNodeId: null, tutorialOpen: false, releaseNotesOpen: false });
      window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
    }, variant);
    await page.waitForFunction(() => window.__store.getState().nodes.every(n => n.measured?.width));
    await page.waitForTimeout(600);
    await position();
  };
  const openMenu = async id => {
    await header(id).click({ button: 'right', position: { x: 90, y: 14 } });
    await menu.waitFor();
  };
  const branch = async id => {
    await openMenu(id);
    await menu.locator('[data-delete-branch]').click();
  };
  const confirm = async () => {
    await dialog.waitFor();
    assert.ok(await dialog.getByRole('button').last().evaluate(button => button === document.activeElement));
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
  };
  const undo = async (expected = original) => {
    await page.mouse.click(80, 90);
    await page.keyboard.press('ControlOrMeta+z');
    assert.deepEqual(await graph(), expected);
    await page.waitForTimeout(550);
    await position();
  };

  await fixture();
  assert.deepEqual(await graph(), original);
  const trash = node('M').locator('[data-node-header-delete]');
  await trash.click();
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /其他节点会保留/);
  await page.keyboard.press('Escape');
  assert.deepEqual(await graph(), original);
  await trash.click();
  await confirm();
  assert.deepEqual(await graph(), ['ABC', 'AB BC']);
  await undo();
  console.log('PASS Markdown header confirms, Escape cancels and undo restores the original double input');

  const corner = node('B').locator('[data-node-resize="top-right"]');
  await corner.click();
  assert.ok(await corner.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Backspace');
  assert.match(await dialog.innerText(), /删除「B」及其连线/);
  assert.deepEqual(await graph(), original);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await graph(), original);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['B']);
  await node('B').locator('[data-node-resize="width"]').click();
  await page.keyboard.press('Delete');
  await confirm();
  assert.deepEqual(await graph(), ['ACM', '']);
  await undo();
  console.log('PASS a corner and a side request the same node deletion, with cancellation and undo');

  for (const command of ['Delete', 'Backspace', 'inspector', 'context', 'overflow', 'details']) {
    if (command === 'context') {
      await openMenu('B');
      await menu.locator('[data-delete-node]').click();
    } else if (command === 'overflow') {
      await fixture('narrow');
      await node('B').locator('[data-node-header-menu]').click();
      await menu.locator('[data-delete-node]').click();
    } else if (command === 'details') {
      await fixture();
      await clickNodeAction(node('B'), '[data-node-details]');
      await page.locator('.focus-panel-header-actions [aria-label="更多操作"]').click();
      await page.locator('[data-focus-more-menu]').getByRole('button', { name: '删除', exact: true }).click();
    } else {
      await header('B').click({ position: { x: 100, y: 16 } });
      await page.locator('[data-selection-delete-nodes]').waitFor();
      if (command === 'inspector') await page.locator('[data-selection-delete-nodes]').click();
      else await page.keyboard.press(command);
    }
    await confirm();
    assert.deepEqual(await graph(), ['ACM', ''], command + ' keeps the child and never invents a shortcut edge');
    await undo();
  }
  await page.evaluate(() => window.__store.getState().deleteNode('B'));
  assert.deepEqual(await graph(), ['ACM', '']);
  await undo();
  console.log('PASS keyboard, inspector, context menu, overflow, details and store all preserve downstream nodes');

  await page.evaluate(() => {
    window.__store.getState().setSelectedNodeIds(['A', 'M']);
    window.__canvasEditing.getState().requestProperties();
  });
  await page.locator('[data-selection-delete-nodes]').click();
  assert.match(await dialog.innerText(), /选中的 2 个节点/);
  await confirm();
  assert.deepEqual(await graph(), ['BC', 'BC']);
  await undo();
  console.log('PASS deleting all upstream nodes together keeps even a newly disconnected conversation');

  await branch('M');
  assert.match(await dialog.innerText(), /1 个节点[\s\S]*2 个下游节点/);
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(await graph(), original);
  await openMenu('C');
  assert.equal(await menu.locator('[data-delete-branch]').count(), 0);
  await page.keyboard.press('Escape');
  await fixture('fork');
  const fork = await graph();
  await openMenu('A');
  await page.screenshot({ path: output + '/menu-zh-dark.png' });
  await menu.locator('[data-delete-branch]').click();
  assert.match(await dialog.innerText(), /共 2 个节点[\s\S]*2 个下游节点/);
  await page.screenshot({ path: output + '/branch-zh-dark.png' });
  await confirm();
  assert.deepEqual(await graph(), ['BCM', 'BC MB']);
  await undo(fork);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  assert.deepEqual(await graph(), ['BCM', 'BC MB']);
  await undo(fork);
  console.log('PASS one branch command removes only exclusive nodes, preserves shared paths and supports undo/redo');

  await branch('A');
  await dialog.waitFor();
  await page.evaluate(() => {
    const s = window.__store.getState();
    s.setEdges(s.edges.filter(e => e.source !== 'M'));
  });
  await confirm();
  await page.getByText('删除范围已变化，请重新确认。', { exact: true }).waitFor();
  assert.deepEqual(await graph(), ['ABCDM', 'AB AD BC']);
  console.log('PASS changing another input during confirmation cannot expand the deletion');

  await fixture('code');
  await branch('B');
  await dialog.waitFor();
  runner.failNextRecovery();
  await confirm();
  const unavailable = page.getByText('暂时无法确认运行状态，请稍后重试删除。', { exact: true });
  await unavailable.waitFor();
  assert.deepEqual(await graph(), original, 'Run status is checked again after confirmation');
  // The host has already answered the capability probe. Fail its fresh run listing.
  runner.failNextRecovery();
  await branch('B');
  await unavailable.nth(1).waitFor();
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(await graph(), original);
  const reviews = runner.requests.filter(req => req.op === 'runs').length;
  await node('B').locator('[data-node-header-delete]').click();
  await confirm();
  assert.deepEqual(await graph(), ['ACM', '']);
  assert.equal(runner.requests.filter(req => req.op === 'runs').length, reviews);
  assert.equal(runner.executions().length, 0);
  console.log('PASS failed execution checks block branch removal but a retained child never blocks its parent');

  await page.setViewportSize({ width: 860, height: 650 });
  await page.evaluate(async () => {
    window.__ui.setState({ toasts: [] });
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await fixture('fork');
  await openMenu('A');
  await menu.getByRole('button', { name: 'Delete branch', exact: true }).click();
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /2 nodes in total/);
  await page.screenshot({ path: output + '/branch-en-light.png' });
  await page.keyboard.press('Escape');
  assert.deepEqual(await graph(), fork);
  assert.deepEqual(errors, []);
  console.log('PASS narrow English branch confirmation opens and cancels safely');
} catch (error) {
  await page?.screenshot({ path: output + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
