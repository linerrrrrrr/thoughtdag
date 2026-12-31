import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbenchCanvasFiles } from '../.storybook/canvas-files-host.ts';
import managed from '../runtime/managed-documents.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { revealCanvasFile } from './fixtures/canvas-files.mjs';

// Derive the expected folder from the sample node, independently of the file tree.
async function samplePath(panel, nodeId, name) {
  const number = await panel.evaluate((_, id) =>
    window.__store.getState().nodes.find(node => node.id === id)?.data.nodeNumber, nodeId);
  assert.ok(Number.isSafeInteger(number) && number > 0, nodeId);
  return 'Attachments/#' + number + '/' + name;
}

export async function checkWorkbenchCanvasFiles(browser, base) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 960 } });
  const fixture = await mkdtemp(path.join(tmpdir(), 'td-workbench-files-'));
  const workspace = path.join(fixture, 'local-data', 'storybook', 'workspaces');
  const canvasId = 'wb-scenario-canvas';
  const scopes = { 'wb:scenario:': randomUUID(), 'wb:files-example:': randomUUID() };
  const opened = [];
  let server;
  // The OS handoff stays headless. Discovery uses the installed Storybook plugin,
  // while writes use an instance of that plugin rooted in this test's directory.
  const host = managed.createManagedDocuments(workspace, { openFolder: async dir => {
    opened.push(dir);
    return { ok: opened.length > 1 };
  } });
  async function samplePaths(panel, namespace) {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const { bindings } = await host({ namespace, canvasId, op: 'treeList', folders: [] });
      const file = id => bindings.find(b => b.attachmentId === id && !b.missing)?.path;
      const pdf = file('survey-pdf'), docx = file('survey-docx');
      if (pdf && docx) {
        assert.equal(pdf, await samplePath(panel, 'file-pdf', '路线采样.pdf'));
        assert.equal(docx, await samplePath(panel, 'file-docx', '街区观察记录.docx'));
        return { pdf, docx };
      }
      await delay(100);
    }
    assert.fail('The sample PDF and document should be bound to their nodes');
  }
  try {
    server = await createTestServer({
      root: fixture, configFile: false, publicDir: false, logLevel: 'error', plugins: [workbenchCanvasFiles()],
      optimizeDeps: { noDiscovery: true }, server: { hmr: false, watch: null },
    });
    await server.listen();
    const endpoint = new URL('/workbench-files', server.resolvedUrls.local[0]);
    await context.addInitScript(scopes => {
      if (!['http:', 'https:'].includes(location.protocol)) return;
      for (const [prefix, id] of Object.entries(scopes))
        sessionStorage.setItem(prefix + 'preferences:thoughtdag:managed-document-namespace', id);
    }, scopes);
    await context.route('**/workbench-files', async route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      if (req.postDataJSON().op === 'treeOpenRoot') return route.fulfill({ json: await host(req.postDataJSON()) });
      return route.fulfill({ response: await route.fetch({ url: endpoint.href,
        headers: { ...req.headers(), host: endpoint.host, origin: endpoint.origin } }) });
    });
    const page = await context.newPage();
    const outer = page.frameLocator('#storybook-preview-iframe');
    await page.goto(new URL('?path=/story/page-inspector--inspect', base).href);
    const canvas = outer.frameLocator('.pi-stage > iframe');
    await canvas.locator('[data-inspector-product="canvas"] .react-flow').waitFor({ timeout: 90000 });
    const entry = canvas.locator('[data-canvas-files-entry]');
    if (await entry.isVisible()) await entry.click();
    else {
      await canvas.locator('[data-toolbar-more]').click();
      await canvas.getByRole('button', { name: '画布文件', exact: true }).filter({ visible: true }).click();
    }
    const tree = canvas.locator('[data-canvas-files-panel]');
    await tree.locator('[data-folder-explorer]').waitFor();
    assert.equal(await canvas.locator('[data-folder-window]').count(), 0);
    const pdf = '路线采样.pdf';
    const paths = await samplePaths(tree, scopes['wb:scenario:']);
    const root = await managed.ensureCanvasWorkspace(workspace, scopes['wb:scenario:'], canvasId);
    assert.equal(await tree.locator('[data-canvas-folder-path]').textContent(), root);
    const bytes = await readFile(path.join(root, paths.pdf));
    assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
    // Create the destination while the canvas root is still selected.
    await tree.locator('[data-folder-command="newFolder"]').click();
    const name = tree.locator('[data-folder-edit] input');
    await name.fill('现场记录');
    await name.press('Enter');
    await tree.locator('[data-tree-path="现场记录"]').waitFor();
    await revealCanvasFile(tree, paths.docx);
    const file = await revealCanvasFile(tree, paths.pdf);
    await file.click();
    await tree.locator('[data-folder-path="' + paths.pdf + '"][aria-selected="true"]').waitFor();
    await tree.getByRole('button', { name: '移至…', exact: true }).click();
    await tree.locator('[data-tree-path="现场记录"]').click();
    await tree.locator('[data-file-confirm]').click();
    await tree.locator('[data-tree-path="现场记录/' + pdf + '"]').waitFor();
    assert.deepEqual(await readFile(path.join(root, '现场记录', pdf)), bytes);
    await assert.rejects(readFile(path.join(root, paths.pdf)), { code: 'ENOENT' });

    const show = tree.getByRole('button', { name: '打开画布文件夹' });
    await show.click();
    await tree.getByRole('alert').filter({ hasText: '未能打开画布文件夹' }).waitFor();
    assert.equal(await tree.locator('[data-canvas-folder-path]').textContent(), path.join(root, '现场记录'));
    await show.click();
    await show.and(tree.locator('[aria-busy="false"]')).waitFor();
    assert.equal(await tree.getByRole('alert').count(), 0);

    await page.goto(new URL('?path=/story/parts-canvas--canvas-files-panel', base).href);
    const card = outer.locator('[data-workbench-card="CanvasFilesPanel"]');
    await card.getByRole('heading', { name: '画布文件', exact: true }).waitFor();
    const example = card.frameLocator('.wb-product-frame').locator('[data-canvas-files-panel]');
    await example.locator('[data-folder-explorer]').waitFor();
    const sampleRoot = await managed.ensureCanvasWorkspace(workspace, scopes['wb:files-example:'], canvasId);
    assert.notEqual(sampleRoot, root);
    assert.equal(await example.locator('[data-canvas-folder-path]').textContent(), sampleRoot);
    const sample = await samplePaths(example, scopes['wb:files-example:']);
    await revealCanvasFile(example, sample.pdf);
    assert.deepEqual(await readFile(path.join(sampleRoot, sample.pdf)), bytes);
    const address = example.locator('[data-canvas-folder-path]');
    assert.equal(await address.textContent(), path.dirname(path.join(sampleRoot, sample.pdf)));
    await assert.rejects(readFile(path.join(sampleRoot, '现场记录', pdf)), { code: 'ENOENT' });
    await example.locator('[data-folder-root="canvas"]').click();
    assert.equal(await address.textContent(), sampleRoot);
    const openExample = example.getByRole('button', { name: '打开画布文件夹' });
    await openExample.click();
    await openExample.and(example.locator('[aria-busy="false"]')).waitFor();
    assert.deepEqual(opened, [root, root, sampleRoot]);
    console.log('PASS · Storybook canvas and component card share the product file panel, move real sample documents, isolate their workspaces and open the active folder');
  } finally {
    // Finish intercepted filesystem refreshes before disposing Playwright's
    // request context or shutting down the local fixture server.
    await context.unrouteAll({ behavior: 'wait' });
    await context.close();
    await server?.close();
    assert.equal(path.dirname(fixture), tmpdir());
    assert.ok(path.basename(fixture).startsWith('td-workbench-files-'));
    await rm(fixture, { recursive: true, force: true });
  }
}
