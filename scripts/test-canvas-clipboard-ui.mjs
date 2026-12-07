import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import storage from '../runtime/browser-storage.cjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const source = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Original document')] }] }));
const revision = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Saved document revision')] }] }));
const name = 'report.docx';
const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const dataRoot = await mkdtemp(path.join(tmpdir(), 'td-node-clipboard-'));
process.env.THOUGHTDAG_DISK_STORAGE = '0'; // The test server attaches its own SQLite host.
process.env.THOUGHTDAG_HOME = dataRoot;
let server;
let closeBrowser;
try {
  server = await createTestServer({
    define: { __THOUGHTDAG_DISK_STORAGE_REQUIRED__: 'true' },
    logLevel: 'error',
    server: { hmr: false, watch: null },
    plugins: [{
      name: 'clipboard-test-storage',
      configureServer(vite) {
        vite.middlewares.use(storage.createBrowserStorage({ dataRoot, database: true }));
      },
    }],
  });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const { context, close } = await documentBrowser(url, { executablePath, viewport: { width: 1580, height: 960 } });
  closeBrowser = close;
  await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [] } }));
  let failOp;
  await context.route('**/__thoughtdag_storage', route => {
    const request = route.request();
    const body = failOp && request.method() === 'POST' ? request.postDataJSON() : null;
    if (body?.op === failOp && body?.key?.startsWith('att-content:test-')) {
      return route.fulfill({ status: 503, json: { error: 'Test storage outage' } });
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'en');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const ready = () => page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching);
  await page.goto(url);
  await ready();
  await page.locator('.landing-document + input[type=file]').setInputFiles({ name, mimeType, buffer: source });
  await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.attachments[0]?.nodeFileRevision);
  const sourceId = await page.evaluate(() => window.__store.getState().nodes[0].id);

  const selectionClone = await page.evaluate(async id => {
    const { loadAttachmentContent } = await import('/src/lib/attachment-vault.ts');
    const store = window.__store.getState();
    store.duplicateSelection([id]);
    const copy = window.__store.getState().nodes.at(-1);
    const payload = await loadAttachmentContent(copy.data.attachments[0]);
    store.undo();
    return payload;
  }, sourceId);
  assert.ok(selectionClone === source.toString('base64'), 'Selection duplication preserves the original vault address');

  await page.evaluate(async ({ id, edited, mimeType, name }) => {
    const { saveDocumentRevision, decodeBytes } = await import('/src/lib/attachment-vault.ts');
    const { saveNodeFile } = await import('/src/lib/node-files.ts');
    const store = window.__store.getState();
    const att = store.nodes[0].data.attachments[0];
    const patch = await saveDocumentRevision(att, new Blob([decodeBytes(edited)], { type: mimeType }));
    await saveNodeFile(window.__projects.getState().activeId, id, att, edited, () => {}, nodeFileRevision =>
      store.setAttachmentData(id, att.id, { ...patch, editedText: 'Saved document revision', nodeFileRevision, treePath: name }));
    store.setSelectedNodeId(id);
  }, { id: sourceId, edited: revision.toString('base64'), mimeType, name });
  await page.waitForTimeout(600); // Let the initial document import finish positioning the camera.
  await page.evaluate(() => window.__rf.setViewport({ x: 140, y: 110, zoom: 0.85 }));

  // Keyboard focus is on the canvas after a click, but the browser may
  // still send clipboard events to the last text caret in the toolbar.
  const projectLabel = page.locator('.canvas-project-button .truncate').first();
  const selectLabel = collapse => projectLabel.evaluate((label, collapse) => {
    document.activeElement?.blur();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(label);
    if (collapse) range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  }, collapse);
  await selectLabel(true);
  await page.keyboard.press(`${modifier}+c`);
  await page.mouse.move(930, 180);
  const cursor = { x: 930, y: 180 };
  const pointerPosition = await page.evaluate(point => window.__rf.screenToFlowPosition(point, { snapToGrid: false }), cursor);
  const sourceViewport = await page.evaluate(() => window.__rf.getViewport());
  await page.keyboard.press(`${modifier}+v`);
  await page.keyboard.press(`${modifier}+v`);
  const graph = () => page.evaluate(() => window.__store.getState().nodes.map(node => ({
    id: node.id, position: node.position, width: node.width, height: node.height, attachment: node.data.attachments[0],
  })));
  const copies = await graph();
  assert.equal(copies.length, 3);
  assert.ok(Math.abs(copies[1].position.x - pointerPosition.x) < 1e-6);
  assert.ok(Math.abs(copies[1].position.y - pointerPosition.y) < 1e-6);
  assert.equal(new Set(copies.map(n => n.attachment.id)).size, 3);
  assert.equal(new Set(copies.map(n => JSON.stringify(n.position))).size, 3);
  assert.ok(copies.every(node => node.width === copies[0].width && node.height === copies[0].height));
  await page.waitForTimeout(550); // Catch the canvas's deferred auto-centering.
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), sourceViewport);
  await page.keyboard.press(`${modifier}+z`);
  assert.equal((await graph()).length, 2);
  await page.keyboard.press(`${modifier}+Shift+z`);
  assert.deepEqual((await graph()).map(n => n.id), copies.map(n => n.id));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  const selectedText = await selectLabel(false);
  assert.ok(selectedText);
  await page.keyboard.press(`${modifier}+c`);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selectedText);

  const openFiles = () => page.evaluate(async () => {
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const { loadAttachmentContent, loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
    const canvasId = window.__projects.getState().activeId;
    return Promise.all(window.__store.getState().nodes.map(async node => {
      const [att] = node.data.attachments;
      return {
        path: (await openNodeFile(canvasId, node.id, att)).path,
        original: await loadAttachmentContent(att),
        saved: await loadDocumentContent(att),
      };
    }));
  });
  const files = await openFiles();
  assert.equal(new Set(files.map(file => file.path)).size, 3);
  for (const file of files) {
    assert.equal(file.original, source.toString('base64'));
    assert.equal(file.saved, revision.toString('base64'));
    assert.deepEqual(await readFile(file.path), revision);
  }
  await writeFile(files[1].path + '.tmp', source);
  await rename(files[1].path + '.tmp', files[1].path);
  await page.waitForFunction(({ id, revision }) =>
    window.__store.getState().nodes.find(n => n.id === id).data.attachments[0].editedDocxRevision !== revision,
  { id: copies[1].id, revision: copies[1].attachment.editedDocxRevision });
  const flush = () => page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushLocalSaves());
  await flush();
  await page.reload();
  await ready();
  const reopened = await openFiles();
  assert.deepEqual(reopened.map(file => file.path), files.map(file => file.path));
  assert.deepEqual(reopened.map(file => file.saved), [revision, source, revision].map(bytes => bytes.toString('base64')));
  console.log('PASS repeated DOCX node paste, undo/redo, independent files and reopen from SQLite');

  await page.mouse.move(1100, 200);
  await page.locator('.react-flow__pane').evaluate((pane, { base64, name, mimeType }) => {
    for (let index = 0; index < 2; index++) {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, { type: mimeType }));
      clipboardData.setData('text/plain', name);
      pane.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }
  }, { base64: source.toString('base64'), name, mimeType });
  await page.waitForFunction(() => window.__store.getState().nodes.length === 5
    && window.__store.getState().nodes.every(node => node.data.attachments[0]?.nodeFileRevision));
  const imported = (await graph()).slice(3);
  assert.notDeepEqual(imported[0].position, imported[1].position);
  assert.ok(imported.every(node => node.attachment.name === name));
  console.log('PASS repeated file paste keeps the DOCX rather than its accompanying text');

  const saveWarning = page.locator('[data-toaster]').getByText(/Local data could not be saved/);
  const runStorageOps = op => page.evaluate(async op => {
    const disk = await import('/src/lib/disk-storage.ts');
    const outcomes = await Promise.allSettled([1, 2, 3].map(index => op === 'get'
      ? disk.get(`att-content:test-${index}`) : disk.set(`att-content:test-${index}`, 'synthetic')));
    return outcomes.every(result => result.status === 'rejected');
  }, op);
  failOp = 'get';
  assert.equal(await runStorageOps('get'), true);
  assert.equal(await saveWarning.count(), 0, 'Failed reads do not claim an unsaved canvas');
  failOp = 'set';
  assert.equal(await runStorageOps('set'), true);
  await saveWarning.first().waitFor();
  assert.equal(await saveWarning.count(), 1, 'Concurrent write errors share one visible warning');
  failOp = undefined;
  await flush();
  assert.deepEqual(errors, []);
  console.log('PASS read failures stay out of save warnings and concurrent write errors show once');

  const fixture = await page.evaluate(async id => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const store = window.__store.getState();
    const original = store.nodes.find(node => node.id === id);
    const doc = { ...original, position: { x: 60, y: 120 } };
    const note = buildContentNode('markdown', { x: 760, y: 205 }, { question: 'Copied question', displayName: 'Linked question' });
    Object.assign(note.data, {
      stepKind: undefined,
      response: 'Revised answer',
      responses: ['Initial answer', 'Revised answer'],
      responseIndex: 1,
      highlights: [{ id: 'answer-mark', text: 'Revised answer' }],
    });
    const outside = buildContentNode('markdown', { x: 760, y: 620 }, { question: 'Outside the selection' });
    store.setNodes([doc, note, outside]);
    store.setEdges([
      { id: 'inside', source: doc.id, target: note.id, type: 'smoothstep', data: { label: 'Internal link', isAssociation: true } },
      { id: 'outside', source: note.id, target: outside.id, type: 'smoothstep', data: { isAssociation: true } },
    ]);
    store.setSelectedNodeIds([]);
    await window.__rf.setViewport({ x: 55, y: 90, zoom: 0.85 });
    return { ids: [doc.id, note.id], attachmentId: doc.data.attachments[0].id, canvas: window.__projects.getState().activeId };
  }, sourceId);
  const header = id => page.locator(`.react-flow__node[data-id="${id}"] .drag-handle`).first();
  await header(fixture.ids[0]).click({ position: { x: 24, y: 12 } });
  await header(fixture.ids[1]).click({ position: { x: 24, y: 12 }, modifiers: ['Shift'] });
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), fixture.ids);
  await page.keyboard.press(`${modifier}+c`);

  // Use the visible switcher. The empty canvas must accept a paste before any click on it.
  await page.locator('.canvas-project-button').click();
  await page.getByRole('button', { name: 'New canvas', exact: true }).click();
  await page.waitForFunction(id => window.__projects.getState().activeId !== id
    && !window.__projects.getState().switching && document.querySelector('[data-landing-page]'), fixture.canvas);
  const destination = { x: 321, y: 258 };
  const destinationPosition = await page.evaluate(point => window.__rf.screenToFlowPosition(point, { snapToGrid: false }), destination);
  const destinationViewport = await page.evaluate(() => window.__rf.getViewport());
  await page.mouse.move(destination.x, destination.y);
  await page.keyboard.press(`${modifier}+v`);
  const pasted = await page.evaluate(() => {
    const { nodes, edges, selectedNodeIds } = window.__store.getState();
    return { nodes, edges, selectedNodeIds };
  });
  assert.equal(pasted.nodes.length, 2);
  const [doc, note] = pasted.nodes;
  assert.ok(Math.abs(doc.position.x - destinationPosition.x) < 1e-6);
  assert.ok(Math.abs(doc.position.y - destinationPosition.y) < 1e-6);
  assert.ok(Math.abs(note.position.x - doc.position.x - 700) < 1e-6);
  assert.ok(Math.abs(note.position.y - doc.position.y - 85) < 1e-6);
  assert.equal(note.data.question, 'Copied question');
  assert.equal(note.data.displayName, 'Linked question');
  assert.equal(note.data.response, 'Revised answer');
  assert.deepEqual(note.data.responses, ['Initial answer', 'Revised answer']);
  assert.equal(note.data.highlights[0].text, 'Revised answer');
  assert.notEqual(note.data.highlights[0].id, 'answer-mark');
  assert.deepEqual(pasted.selectedNodeIds, [doc.id, note.id]);
  assert.ok(pasted.selectedNodeIds.every(id => !fixture.ids.includes(id)));
  assert.notEqual(doc.data.attachments[0].id, fixture.attachmentId);
  assert.equal(pasted.edges.length, 1);
  assert.notEqual(pasted.edges[0].id, 'inside');
  assert.equal(pasted.edges[0].source, doc.id);
  assert.equal(pasted.edges[0].target, note.id);
  assert.equal(pasted.edges[0].data.label, 'Internal link');
  assert.equal(pasted.edges[0].data.isAssociation, true);
  assert.equal(await page.evaluate(async () => {
    const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
    return loadDocumentContent(window.__store.getState().nodes[0].data.attachments[0]);
  }), revision.toString('base64'));
  await page.waitForTimeout(550);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), destinationViewport);

  await page.keyboard.press(`${modifier}+z`);
  await page.locator('[data-landing-page]').waitFor();
  assert.equal((await graph()).length, 0);
  assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 0);
  const composer = page.locator('[data-landing-page] textarea');
  await composer.click();
  await page.keyboard.press(`${modifier}+v`);
  assert.equal((await graph()).length, 0, 'An explicitly focused composer owns paste');
  await page.evaluate(() => navigator.clipboard.writeText('Native text paste'));
  await page.keyboard.press(`${modifier}+v`);
  assert.equal(await composer.inputValue(), 'Native text paste');
  assert.deepEqual(errors, []);
  console.log('PASS cross-canvas multi-node paste at the pointer preserves geometry, connection, DOCX revision and native text editing');
} finally {
  await closeBrowser?.();
  await server?.close();
  assert.equal(path.dirname(dataRoot), path.resolve(tmpdir()));
  assert.match(path.basename(dataRoot), /^td-node-clipboard-/);
  await rm(dataRoot, { recursive: true, force: true });
}
