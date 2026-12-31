// Exercise the product tree against real files. Only OS app selection and
// recycling are redirected so this test cannot change the user's desktop.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import managed from '../runtime/managed-documents.cjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const temp = await mkdtemp(path.join(tmpdir(), 'td-file-menu-'));
const root = path.join(temp, 'workspaces'), namespace = randomUUID();
const opened = [], trashed = [], requests = [];
let fullLists = 0;
let delayedInfo;
const host = managed.createManagedDocuments(root, {
  openFile: async (file, app) => { opened.push([file, app]); return true; },
  trashItem: async (file, folder) => {
    assert.ok(file.startsWith(temp + path.sep));
    const recycled = path.join(temp, 'recycled-' + trashed.length);
    await rename(file, recycled);
    trashed.push({ file, folder, recycled });
    return true;
  },
});
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({
  cacheDir: 'node_modules/.vite-canvas-file-menu', logLevel: 'error', server: { hmr: false, watch: null, open: false },
});
try {
  if (server) {
    await server.listen();
    process.env.APP_URL = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  await withInteractionApp(async (page, settle) => {
    page.on('pageerror', error => console.error(error.message));
    const canvasId = await page.evaluate(() => window.__projects.getState().activeId);
    const dir = await managed.ensureCanvasWorkspace(root, namespace, canvasId, '文件操作测试');
    const file = name => path.join(dir, name);
    const doc = '未命名文档.docx';
    await mkdir(file('资料'));
    await writeFile(file(doc), 'document');
    await writeFile(file('待办.txt'), 'Collect examples');
    await writeFile(file('只读.js'), 'test');
    await page.exposeFunction('testMenuHost', async request => {
      requests.push(request.op);
      if (request.op === 'treeList' && !request.version) fullLists++;
      if (request.op === 'treeInfo' && delayedInfo) await delayedInfo.promise;
      return host({ ...request, namespace });
    });
    await page.evaluate(async () => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      window.desktopAgents = { managedDocument: request => window.testMenuHost(request) };
      const node = buildContentNode('markdown', { x: 840, y: 360 });
      window.__store.setState({ nodes: [node], edges: [], selectedNodeId: node.id, selectedNodeIds: [node.id] });
      document.documentElement.dataset.theme = 'dark';
    });
    const panel = page.locator('[data-canvas-files-panel]');
    const tree = panel.getByRole('tree');
    const item = name => tree.locator('[data-tree-path="' + name + '"]');
    const menu = page.locator('[data-canvas-file-menu]');
    const apps = page.locator('[data-canvas-file-apps]');
    const option = (id, root = menu) => root.locator('[data-command="' + id + '"]');
    const dialog = page.getByRole('alertdialog');
    const props = page.locator('[data-canvas-file-properties]');
    const field = tree.getByRole('textbox');
    const focusIs = locator => locator.evaluate(el => document.activeElement === el);
    const shot = async name => {
      if (!process.env.CANVAS_FILES_SCREENSHOTS) return;
      await settle();
      const clip = name === 'menu' || name === 'open-with' ? { x: 0, y: 0, width: 520, height: 480 } : undefined;
      await page.screenshot({ path: path.join(process.env.CANVAS_FILES_SCREENSHOTS, name + '.png'), clip });
    };
    const right = async name => {
      await item(name).click({ button: 'right', position: { x: 110, y: 12 } });
      await menu.waitFor();
      assert.equal(await item(name).getAttribute('aria-selected'), 'true');
    };
    const choose = async (name, action) => {
      await right(name);
      await option(action).click();
      await menu.waitFor({ state: 'hidden' });
    };
    const escape = async locator => {
      await page.keyboard.press('Escape');
      await locator.waitFor({ state: 'hidden' });
      await settle();
    };
    const inside = async locator => {
      const box = await locator.boundingBox(), view = page.viewportSize();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height,
        JSON.stringify({ box, view }));
    };
    await page.locator('[data-canvas-files-entry]').click();
    await item(doc).waitFor().catch(async error => {
      console.error(requests, (await page.locator('body').innerText()).slice(0, 900));
      throw error;
    });
    await expectCursor(item(''), 'action');
    await expectCursor(item(doc), 'draggable');
    await right(doc);
    assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(rows => rows.map(row => row.dataset.command)),
      ['open', 'openWith', 'cut', 'copy', 'rename', 'delete', 'properties']);
    await inside(menu);
    await shot('menu');
    await option('openWith').hover();
    await apps.waitFor();
    await inside(apps);
    await shot('open-with');
    const entry = await option('default', apps).boundingBox();
    await page.mouse.move(entry.x + entry.width / 2, entry.y + entry.height / 2, { steps: 9 });
    assert.ok(await apps.isVisible());
    await option('default', apps).click();
    await page.waitForFunction(() => !document.querySelector('[data-canvas-file-menu]'));
    await settle();
    assert.deepEqual(opened, [[file(doc), 'default']]);
    await tree.press('Shift+F10');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    assert.ok(await focusIs(option('openWith')));
    await page.keyboard.press('ArrowRight');
    await apps.waitFor();
    assert.ok(await focusIs(option('open', apps)));
    await escape(apps);
    assert.ok(await focusIs(option('openWith')));
    await escape(menu);
    assert.ok(await focusIs(tree));
    if (process.platform === 'win32') {
      await right(doc);
      await option('openWith').click();
      await option('choose', apps).click();
      await settle();
      assert.deepEqual(opened.at(-1), [file(doc), 'choose']);
    }
    const launches = opened.length;
    await right('只读.js');
    await option('openWith').click();
    await apps.waitFor();
    assert.equal(await option('default', apps).count(), 0);
    await panel.locator('h2').click();
    await menu.waitFor({ state: 'hidden' });
    assert.equal(opened.length, launches);
    await choose(doc, 'properties');
    await props.waitFor();
    assert.match(await props.innerText(), /DOCX 文件/);
    assert.match(await props.innerText(), /8 B/);
    assert.ok((await props.textContent()).includes(file(doc)));
    await shot('properties');
    await escape(props);
    assert.ok(await focusIs(tree));
    await right('');
    for (const id of ['cut', 'rename', 'delete', 'copy']) assert.equal(await option(id).count(), 0);
    assert.ok(await option('paste').isDisabled());
    await escape(menu);
    await item('').click();
    // Hit the actual blank part of the managed tree, never a linked folder below it.
    await settle();
    const blank = await tree.evaluate(root => {
      const box = root.getBoundingClientRect();
      const bottom = root.querySelector('[data-tree-path=""]').getBoundingClientRect().bottom;
      const x = box.left + box.width / 2, y = (bottom + box.bottom) / 2;
      if (document.elementFromPoint(x, y) !== root) throw new Error('No empty area below the collapsed root');
      return { x, y };
    });
    await page.mouse.click(blank.x, blank.y, { button: 'right' });
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(rows => rows.map(row => row.dataset.command)),
      ['newFolder', 'paste', 'properties']);
    await option('newFolder').click();
    await panel.getByRole('textbox').fill('新目录');
    await panel.getByRole('textbox').press('Enter');
    await item('新目录').waitFor();
    console.log('PASS file, folder and script menu contents, system handoff, keyboard submenu and properties');

    await item(doc).click();
    await settle();
    const beforeCut = fullLists;
    await tree.press('Control+x');
    await tree.locator('[data-cut]').waitFor();
    const cutHint = page.locator('[data-toaster]').getByText(/已剪切/);
    assert.ok(await cutHint.isVisible());
    await page.keyboard.press('Escape');
    await tree.locator('[data-cut]').waitFor({ state: 'hidden' });
    assert.ok(await tree.isVisible());
    assert.ok(await focusIs(tree), 'Cancelling cut should keep keyboard focus on the tree');
    assert.ok(!await cutHint.isVisible(), 'The cut hint must disappear when the cut is cancelled');
    await choose(doc, 'properties');
    await props.waitFor();
    await escape(props);
    await tree.press('F2');
    await field.waitFor();
    await escape(field);
    assert.equal(fullLists, beforeCut, 'Inspecting a single item should not reload the full tree');
    console.log('PASS cut cancellation clears the hint, and cut, properties and cancelled rename take no full tree reads');
    delayedInfo = Promise.withResolvers();
    await right('只读.js');
    await page.keyboard.press('Control+c');
    await menu.waitFor({ state: 'hidden' });
    await choose('新目录', 'paste');
    assert.ok(!requests.includes('treeCopy'), 'Paste must wait for verification of the source');
    delayedInfo.resolve();
    delayedInfo = undefined;
    await item('新目录/只读.js').waitFor();
    console.log('PASS immediate paste is accepted while the source check is still pending');
    delayedInfo = Promise.withResolvers();
    await choose('新目录/只读.js', 'cut');
    await choose('资料', 'paste');
    assert.equal(await panel.getAttribute('aria-busy'), 'true');
    await page.keyboard.press('Escape');
    await tree.locator('[data-cut]').waitFor({ state: 'hidden' });
    delayedInfo.resolve();
    delayedInfo = undefined;
    await page.locator('[data-canvas-files-panel][aria-busy="false"]').waitFor();
    assert.ok(!requests.includes('treeMove'), 'Cancelling cut during verification must prevent the queued move');
    await choose('新目录/只读.js', 'cut');
    await tree.locator('[data-cut]').waitFor();
    await choose('资料', 'paste');
    await item('资料/只读.js').waitFor();
    await page.getByRole('button', { name: '撤销', exact: true }).last().click();
    await item('新目录/只读.js').waitFor();
    assert.equal(await item('资料').getAttribute('aria-expanded'), 'false');
    assert.equal(await readFile(file('新目录/只读.js'), 'utf8'), 'test');
    await choose('新目录', 'delete');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /所有内容/);
    assert.ok(await focusIs(dialog.getByRole('button', { name: '删除', exact: true })));
    await page.mouse.click(4, 4);
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(trashed.length, 0);
    assert.equal(await readFile(file('新目录/只读.js'), 'utf8'), 'test');
    await item('新目录').click();
    console.log('PASS background folder creation, cut cancellation, menu shortcuts, move undo and outside delete dismissal');

    await choose(doc, 'copy');
    await right('资料');
    assert.equal(await item('资料').getAttribute('aria-expanded'), 'false');
    await option('paste').click();
    await item('资料/' + doc).waitFor();
    assert.equal(await readFile(file('资料/' + doc), 'utf8'), 'document');
    await tree.press('Control+v');
    await item('资料/未命名文档 (2).docx').waitFor();
    await choose('资料/未命名文档 (2).docx', 'cut');
    await tree.locator('[data-cut]').waitFor();
    await choose('', 'paste');
    const duplicate = '未命名文档 (2).docx';
    await item(duplicate).waitFor();
    assert.equal(await tree.locator('[data-cut]').count(), 0);
    await assert.rejects(readFile(file('资料/' + duplicate)), { code: 'ENOENT' });
    assert.equal(await readFile(file(duplicate), 'utf8'), 'document');
    await item(duplicate).click();
    await tree.press('F2');
    await field.waitFor();
    assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '未命名文档 (2)');
    await field.fill('保留原名.docx');
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    assert.ok(await field.isVisible());
    await escape(field);
    assert.equal(requests.filter(op => op === 'treeRename').length, 0);
    await choose(duplicate, 'rename');
    await field.fill(doc);
    await field.press('Enter');
    await panel.getByRole('alert').waitFor();
    assert.equal(await field.inputValue(), doc);
    assert.ok(await focusIs(field), 'A name conflict should let the user keep typing');
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('报告.docx');
    await panel.locator('h2').click();
    await item('报告.docx').waitFor();
    assert.equal(requests.filter(op => op === 'treeRename').length, 2);
    assert.equal(await readFile(file('报告.docx'), 'utf8'), 'document');
    console.log('PASS real copy, unique name, deferred cut and paste, IME, rename cancellation and conflict retry');

    await choose('报告.docx', 'delete');
    await dialog.waitFor();
    assert.ok(await focusIs(dialog.getByRole('button', { name: '删除', exact: true })));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focusIs(dialog.getByRole('button', { name: '取消' })));
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(trashed.length, 0);
    await item('报告.docx').click();
    await tree.press('Delete');
    await dialog.waitFor();
    await escape(dialog);
    assert.equal(trashed.length, 0);
    await choose('报告.docx', 'delete');
    await dialog.waitFor();
    await page.keyboard.press('Enter');
    await item('报告.docx').waitFor({ state: 'hidden' });
    assert.equal(trashed.length, 1);
    assert.equal(await readFile(trashed[0].recycled, 'utf8'), 'document');
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 1);
    await choose('待办.txt', 'open');
    await item('待办.txt').locator('.canvas-file-count').waitFor();
    await choose('待办.txt', 'rename');
    await field.fill('计划.txt');
    await field.press('Enter');
    await item('计划.txt').locator('.canvas-file-count').waitFor();
    await page.waitForFunction(() => window.__store.getState().nodes.some(node =>
      node.data.attachments?.some(a => a.name === '计划.txt' && a.treePath === '计划.txt')));
    await right('计划.txt');
    await option('openWith').click();
    await option('reader', apps).click();
    await page.locator('[data-material-reader]').waitFor();
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2);
    await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
    await choose('计划.txt', 'delete');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /保留 1 个关联节点/);
    await shot('linked-delete');
    await dialog.getByRole('button', { name: '删除' }).click();
    await panel.locator('.canvas-files-missing').waitFor();
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2);
    console.log('PASS explicit delete, cancel, Escape, linked-node preservation and missing-file recovery entry');

    await page.setViewportSize({ width: 378, height: 384 });
    await page.evaluate(async () => {
      document.documentElement.dataset.theme = 'light';
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    });
    await right(doc);
    await inside(menu);
    await option('openWith').click();
    await inside(apps);
    const a = await menu.boundingBox(), b = await apps.boundingBox();
    assert.ok(b.x + b.width <= a.x + 1 || a.x + a.width <= b.x + 1);
    await shot('narrow');
    await escape(apps);
    await option('properties').click();
    await props.waitFor();
    await inside(props);
    assert.ok((await props.innerText()).includes('Properties'));
    await escape(props);
    console.log('PASS narrow light English UI keeps file menu, submenu and dialog in view');
  });
} finally {
  await server?.close();
  assert.equal(path.dirname(temp), tmpdir());
  assert.ok(path.basename(temp).startsWith('td-file-menu-'));
  await rm(temp, { recursive: true, force: true });
}
