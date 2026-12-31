// A real browser, ordinary files and the native run entry point. Only the
// agent process is substituted, so no credentials or model call are needed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { clickDocumentAction } from './fixtures/node-header-actions.mjs';
import { revealCanvasFile } from './fixtures/canvas-files.mjs';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';
import managed from '../runtime/managed-documents.cjs';
import JSZip from 'jszip';
import { createOfficeTestServer } from './fixtures/office-test-server.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'td-node-files-'));
const attachmentsOnly = process.argv.includes('--attachments-only');
const workspaceRoot = path.join(root, 'workspaces');
const folderLaunches = [];
const api = managed.createManagedDocuments(workspaceRoot, { openFolder: async dir => {
  folderLaunches.push(dir);
  return { ok: folderLaunches.length > 1 };
} });
const server = process.env.APP_URL ? null : await createOfficeTestServer({
  output: root, cacheDir: 'node_modules/.vite-office-node-files', native: !attachmentsOnly,
});
const url = process.env.APP_URL ?? server.origin;
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
const { context, close } = await documentBrowser(url, { executablePath, viewport: { width: 1440, height: 960 } });
async function verifyNodeFiles() {
  const source = (await createDocxFixture('FIRST')).buffer;
  const edited = (await createDocxFixture('SECOND')).buffer;
  const final = (await createDocxFixture('FINAL')).buffer;
  const original = path.join(root, 'report.docx');
  await writeFile(original, source);
  await context.route('**/__thoughtdag_storage', route => route.fulfill({ status: 404, body: '' }));
  await context.exposeFunction('managedTestFile', api);
  await context.exposeFunction('testCanvasWorkspace', (canvasId, namespace, name, purpose) =>
    managed.ensureCanvasWorkspace(workspaceRoot, namespace, canvasId, name, purpose));
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = {
      canvasWorkspace: (...args) => window.testCanvasWorkspace(...args),
      managedDocument: request => window.managedTestFile(request),
      models: async () => ({ installed: false, models: [] }),
      onEvent: fn => { window.agentEvent = fn; },
      run: async request => { window.agentRequest = request; return 'test-turn'; },
    };
  });
  const page = await context.newPage();
  page.on('pageerror', e => console.error(e.message));
  if (attachmentsOnly) {
    await page.route('**/*', route => {
      const request = new URL(route.request().url());
      if (request.origin !== new URL(url).origin) return route.abort();
      if (request.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [] } });
      return route.fallback();
    });
    page.setDefaultTimeout(90_000);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  } else await page.goto(url);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  const fixture = await page.evaluate(async base64 => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { readFileToAttachment } = await import('/src/lib/attachments.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    useUiStore.getState().setTutorialOpen(false);
    useUiStore.getState().setReleaseNotesOpen(false);
    const canvasId = useProjects.getState().activeId;
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const left = buildContentNode('file', { x: 10, y: 20 });
    Object.assign(left, { width: 740, height: 680, style: { width: 740, height: 680 } });
    const right = buildContentNode('file', { x: 810, y: 20 });
    for (const n of [left, right]) n.data.attachments = [await readFileToAttachment(new File([bytes], 'report.docx'))];
    const asker = buildContentNode('markdown', { x: 10, y: 750 });
    const graph = window.__store;
    graph.getState().setNodes([left, right, asker]);
    const live = graph.getState().nodes;
    const label = '#' + live[0].data.nodeNumber;
    const question = 'Edit ' + label;
    graph.setState({ nodes: live.map(n => n.id === asker.id ? { ...n, data: { ...n.data, question } } : n) });
    const one = await openNodeFile(canvasId, left.id, left.data.attachments[0]);
    const two = await openNodeFile(canvasId, right.id, right.data.attachments[0]);
    await window.__rf.setViewport({ x: 100, y: 80, zoom: 1 });
    const { agentCallStream } = await import('/src/lib/agents/agent-runtime.ts');
    window.finished = agentCallStream([{ role: 'user', content: question }], () => {}, undefined, [], {}, 'codex/test', { cwd: 'test-external-project' }, asker.id);
    return { path: one.path, previewPath: one.previewPath, revision: one.revision, other: two.path, node: left.id,
      owner: asker.id, label, otherLabel: '#' + live[1].data.nodeNumber, att: left.data.attachments[0].id };
  }, source.toString('base64'));
  assert.notEqual(fixture.path, fixture.other);
  await page.waitForFunction(() => window.agentRequest);
  const request = await page.evaluate(() => window.agentRequest);
  const expectedFolder = path.join(root, 'Canvas Files', 'My Canvas');
  const attachmentPath = 'Attachments/' + fixture.label + '/report.docx';
  const otherPath = 'Attachments/' + fixture.otherLabel + '/report.docx';
  assert.equal(fixture.path, path.join(expectedFolder, attachmentPath));
  assert.equal(fixture.other, path.join(expectedFolder, otherPath));
  assert.equal(request.cwd, path.join(expectedFolder, '.thoughtdag', 'work'));
  await writeFile(path.join(request.cwd, 'draft.md'), 'temporary working notes');
  assert.equal(request.nativePermissions, true);
  const note = request.codexHistory.items.at(-1).content[0].text;
  const relativeFile = '../../' + attachmentPath;
  assert.equal(path.resolve(request.cwd, relativeFile), fixture.path);
  assert.match(note, /canvas_read_office/);
  assert.match(note, /canvas_propose_office/);
  assert.ok(!note.includes(JSON.stringify(relativeFile)) && !note.includes(JSON.stringify('../../' + otherPath)));
  assert.match(note, /canvas_read_paragraphs/);
  assert.match(note, /canvas_edit_paragraph/);
  assert.ok(!note.includes(JSON.stringify(relativeFile)) && !note.includes(JSON.stringify('../../' + path.basename(fixture.other))));
  await page.evaluate(async () => {
    window.agentEvent({ runId: 'test-turn', event: { type: 'run_end', how: 'end', text: 'done' } });
    await window.finished;
  });
  const tree = page.locator('[data-canvas-files-panel]');
  const row = rel => tree.locator('[data-tree-path="' + rel + '"]');
  const reveal = rel => revealCanvasFile(tree, rel);
  if (attachmentsOnly) {
    await page.locator('[data-canvas-files-entry]:visible').click();
    await reveal(attachmentPath);
    await reveal(otherPath);
    assert.equal(await row('report.docx').count(), 0);
    assert.equal(await row('report (2).docx').count(), 0);
    await writeFile(fixture.path, edited);
    await page.waitForFunction(id => window.__store.getState().nodes.find(n => n.id === id)
      .data.attachments[0].editedText?.includes('SECOND original document'), fixture.node);
    assert.deepEqual(await readFile(fixture.other), source);
    assert.deepEqual(await readFile(original), source);
    console.log('PASS same-name uploads remain independent in their node folders in the real canvas and on disk');
    return;
  }
  // The file host can publish a transient preview. Office agent proposals have
  // their own approval flow and never receive a direct file or preview path.
  for (const replacement of ['逐步', '逐步修改完成']) {
    await writeFile(fixture.previewPath, JSON.stringify({
      baseRevision: fixture.revision, before: 'FIRST original document', after: replacement,
    }));
    await page.waitForFunction(text => document.querySelector('[data-file-edit-replacement]')?.textContent === text, replacement);
    assert.deepEqual(await readFile(fixture.path), source);
  }
  await rm(fixture.previewPath);
  await page.locator('[data-file-edit-replacement]').waitFor({ state: 'detached' });
  const waitForText = phrase => page.waitForFunction(({ id, phrase }) =>
    window.__store.getState().nodes.find(n => n.id === id)?.data.attachments[0].editedText?.includes(phrase),
  { id: fixture.node, phrase });
  for (const [bytes, value] of [[edited, 'SECOND'], [final, 'FINAL']]) {
    await writeFile(fixture.path + '.tmp', bytes);
    await rename(fixture.path + '.tmp', fixture.path);
    await waitForText(value + ' original document');
  }
  assert.deepEqual(await readFile(original), source);
  assert.deepEqual(await readFile(fixture.other), source);
  await page.evaluate(() => window.__store.getState().undo());
  await waitForText('SECOND original document');
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForFunction(id => !window.__store.getState().nodes.find(n => n.id === id)?.data.attachments[0].editedText, fixture.node);
  await page.waitForFunction(async ({ id, target }) => {
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const a = window.__store.getState().nodes.find(n => n.id === id).data.attachments[0];
    return (await openNodeFile(useProjects.getState().activeId, id, a)).revision === target;
  }, { id: fixture.node, target: createHash('sha256').update(source).digest('hex') });
  assert.deepEqual(await readFile(fixture.path), source);
  const card = page.locator(`.react-flow__node[data-id="${fixture.node}"]`);
  await card.locator('[data-office-open]').click();
  await card.locator('[data-office-ready="true"]').waitFor();
  const editor = page.locator(`[data-office-frame="${fixture.att}"] > iframe`);
  const frame = await editor.elementHandle();
  const typeInEditor = async text => {
    const box = await editor.boundingBox();
    await page.mouse.click(box.x + box.width * .46, box.y + box.height * .58);
    await page.keyboard.press('Control+End');
    await page.keyboard.type(text, { delay: 22 });
    await card.locator('[data-office-dirty="true"]').waitFor();
  };
  async function documentXml(bytes) {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    return zip.file('word/document.xml').async('string');
  }
  async function exportCopy(view, draft = true) {
    const item = draft ? '[data-office-export-draft]' : '[data-document-original]';
    const [download] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(view, item)]);
    return documentXml(await readFile(await download.path()));
  }
  await typeInEditor(' LOCAL SAVE');
  assert.match(await exportCopy(card), /LOCAL SAVE/);
  const geometry = () => page.evaluate(() => ({
    nodes: window.__store.getState().nodes.map(n => [n.id, n.position, n.width, n.height]),
    edges: window.__store.getState().edges.map(e => [e.id, e.source, e.target]),
  }));
  const beforeMove = await geometry();
  const projectBar = page.locator('[data-project-switcher]');
  const fileEntry = projectBar.locator('[data-canvas-toolbar-group="project"] [data-canvas-files-entry]');
  assert.ok(await fileEntry.locator('.canvas-toolbar-label').isVisible(), 'the full toolbar names the canvas files action');
  await projectBar.locator('.canvas-project-button').focus();
  await page.keyboard.press('Tab');
  assert.ok(await fileEntry.evaluate(button => button === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await projectBar.locator('[data-model-picker-trigger]').evaluate(button => button === document.activeElement));
  await fileEntry.click();
  const showRoot = tree.getByRole('button', { name: /打开画布文件夹|Open canvas folder/ });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  const address = tree.locator('.canvas-files-location');
  await address.getByText(expectedFolder, { exact: true }).waitFor();
  assert.equal(await tree.locator('[data-tree-path=".thoughtdag"], [data-tree-path="draft.md"]').count(), 0);
  const copyRoot = address.getByRole('button', { name: /复制文件夹路径|Copy folder path/ });
  await copyRoot.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expectedFolder);
  await showRoot.click();
  const launchError = tree.getByRole('alert').filter({ hasText: /未能打开画布文件夹|Could not open the canvas folder/ });
  await launchError.waitFor();
  assert.equal(await address.locator('[data-canvas-folder-path]').textContent(), expectedFolder);
  assert.ok(await copyRoot.isVisible() && await copyRoot.isEnabled());
  await copyRoot.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expectedFolder);
  await showRoot.click();
  await showRoot.and(tree.locator('[aria-busy="false"]')).waitFor();
  assert.equal(await launchError.count(), 0);
  assert.deepEqual(folderLaunches, [expectedFolder, expectedFolder]);
  console.log('PASS the file panel opens the active canvas directory through its file host and supports retry after a failed launch');
  await (await reveal(attachmentPath)).click({ button: 'right' });
  await page.locator('[data-canvas-file-menu] [data-command="delete"]').click();
  await tree.getByRole('alert').filter({ hasText: /未保存|unsaved changes/ }).waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  await card.locator('[data-office-dirty="true"]').waitFor();
  assert.deepEqual(await readFile(fixture.path), source);
  console.log('PASS deleting a document with unsaved edits preserves the editor, its draft and the saved file');
  await tree.getByRole('tree').press('Home');
  await tree.locator('[data-folder-command="newFolder"]').click();
  const folderInput = tree.locator('[data-folder-edit] input');
  await folderInput.fill('Working');
  await folderInput.press('Enter');
  await tree.locator('[data-tree-path="Working"]').waitFor();
  await tree.getByRole('button', { name: /^(关闭|Close)$/ }).click();
  await card.locator('.material-header').click({ button: 'right' });
  await page.locator('[data-move-file]').click();
  await tree.locator('[data-file-confirm]').waitFor();
  await tree.locator('[data-tree-path="Working"]').click();
  await tree.locator('[data-file-confirm]').click();
  const moved = path.join(expectedFolder, 'Working', path.basename(fixture.path));
  await tree.locator('[data-tree-path="Working/' + path.basename(fixture.path) + '"]').waitFor();
  await tree.getByRole('button', { name: /复制相对路径|Copy relative path/ }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Working/' + path.basename(fixture.path));
  assert.deepEqual(await readFile(moved), source);
  assert.equal(existsSync(fixture.path), false);
  assert.deepEqual(await geometry(), beforeMove);
  assert.ok(await editor.evaluate((el, prior) => el === prior, frame));
  await card.locator('[data-office-dirty="true"]').waitFor();
  await rename(path.dirname(moved), path.join(expectedFolder, 'Moved externally'));
  const relocated = path.join(expectedFolder, 'Moved externally', path.basename(fixture.path));
  await tree.locator('[data-tree-path="Moved externally"]').click();
  await tree.locator('[data-tree-path="Moved externally/' + path.basename(fixture.path) + '"]').waitFor();
  await tree.getByRole('button', { name: /^(关闭|Close)$/ }).click();
  assert.ok(await editor.evaluate((el, prior) => el === prior, frame));
  assert.match(await exportCopy(card), /LOCAL SAVE/);
  await card.locator('[data-office-save]').click();
  await card.locator('[data-office-dirty="false"][data-office-saving="false"]').waitFor();
  assert.match(await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.attachments[0].editedText, fixture.node), /LOCAL SAVE/);
  const saved = await readFile(relocated);
  assert.match(await documentXml(saved), /LOCAL SAVE/);
  assert.deepEqual(await readFile(original), source);
  await typeInEditor(' PRIVATE DRAFT');
  const siblingId = await page.evaluate(async filePath => {
    const { placeTreeFile } = await import('/src/lib/canvas-files.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const ids = new Set(window.__store.getState().nodes.map(n => n.id));
    await placeTreeFile(useProjects.getState().activeId, filePath, { x: 850, y: 20 });
    return window.__store.getState().nodes.find(n => !ids.has(n.id)).id;
  }, 'Moved externally/' + path.basename(fixture.path));
  const sibling = page.locator(`.react-flow__node[data-id="${siblingId}"]`);
  await sibling.locator('[data-office-claim]').click();
  await sibling.locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
  assert.ok(await editor.evaluate((el, prior) => el === prior, frame));
  assert.match(await exportCopy(sibling), /PRIVATE DRAFT/);
  assert.deepEqual(await readFile(relocated), saved);
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 80, zoom: 1 }, { duration: 0 }));
  await card.locator('[data-office-claim]').click();
  await card.locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
  assert.ok(await editor.evaluate((el, prior) => el === prior, frame));
  const winner = (await createDocxFixture('EXTERNAL EDIT')).buffer;
  await writeFile(relocated + '.tmp', winner);
  await rename(relocated + '.tmp', relocated);
  const reload = card.locator('[data-office-reopen]');
  await reload.waitFor();
  assert.ok(await card.locator('[data-office-save]').isDisabled());
  assert.match(await exportCopy(card), /PRIVATE DRAFT/);
  assert.deepEqual(await readFile(relocated), winner);
  await reload.click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Reopen saved file' }).click();
  await card.locator('[data-office-ready="true"][data-office-dirty="false"]').waitFor();
  assert.match(await exportCopy(card, false), /EXTERNAL EDIT/);
  const [retained] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(card, '[data-office-export-retained]')]);
  assert.match(await documentXml(await readFile(await retained.path())), /PRIVATE DRAFT/);
  assert.deepEqual(await readFile(relocated), winner);
  await clickDocumentAction(card, '[data-office-close]');
  await card.locator('[data-office-open]').waitFor();
  await page.evaluate(id => window.__store.getState().deleteNode(id), siblingId);
  console.log('PASS two references share a single editor and an external replacement keeps both the saved file and exportable draft');
  const plain = await page.evaluate(async () => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const node = buildContentNode('file', { x: 10, y: 600 });
    const att = { id: 'plain', type: 'text/markdown', name: 'notes.md', content: 'initial', size: 7 };
    node.data.attachments = [att];
    const state = window.__store.getState();
    state.setNodes([...state.nodes, node]);
    const file = await openNodeFile(useProjects.getState().activeId, node.id, att);
    return { nodeId: node.id, path: file.path, relativePath: file.relativePath };
  });
  const externalEdit = async value => {
    await writeFile(plain.path, value);
    await page.waitForFunction(({ id, value }) => window.__store.getState().nodes.find(n => n.id === id).data.attachments[0].content === value, { id: plain.nodeId, value });
  };
  const originalText = '# 范围\r\n\r\n第一批还在核对。\r\n\r\n第一批的附件保持原样。\r\n';
  await externalEdit(originalText);
  const propose = async (before, after) => {
    await page.evaluate(async ({ owner, id, before, after }) => {
      const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
      const { useProjects } = await import('/src/store/projects.ts');
      const nodeNumber = window.__store.getState().nodes.find(n => n.id === id).data.nodeNumber;
      const tools = createCanvasNodeTools(useProjects.getState().activeId, owner, '#' + nodeNumber, []);
      const { revision } = await tools.execute('canvas_read_paragraphs', { nodeNumber, paragraph: 2 });
      window.paragraphReceipt = tools.execute('canvas_edit_paragraph', {
        nodeNumber, paragraph: 2, revision, match: 'span', before, after,
      }).then(value => value.results[0].status, error => error.message);
    }, { owner: fixture.owner, id: plain.nodeId, before, after });
    await page.locator('[data-office-review]').waitFor({ timeout: 8000 });
  };
  await propose('第一批', '第二批');
  await page.locator('[data-office-apply]').click();
  assert.equal(await page.evaluate(() => window.paragraphReceipt), 'written-to-canvas');
  assert.equal(await readFile(plain.path, 'utf8'), originalText.replace('第一批', '第二批'));
  await propose('第二批', '第三批');
  await externalEdit('初稿已修改');
  await page.locator('[data-office-apply]').click();
  assert.match(await page.evaluate(() => window.paragraphReceipt), /changed|stale/i);
  assert.equal(await readFile(plain.path, 'utf8'), '初稿已修改');
  await externalEdit('');
  console.log('PASS Markdown paragraph changes preserve the other identical phrase and CRLF on disk, and reject an external edit during review');
  // A large branch stays on disk until expanded and only its viewport is mounted.
  const directory = expectedFolder, bulk = path.join(directory, 'Archive');
  await mkdir(bulk);
  for (let group = 0; group < 10; group++) {
    await Promise.all(Array.from({ length: 120 }, (_, i) => writeFile(path.join(bulk, 'record-' + (group * 120 + i) + '.txt'), '')));
  }
  await page.locator('[data-canvas-files-entry]').click();
  await tree.locator('[data-tree-path="Archive"]').click();
  await tree.locator('[data-tree-path="Archive/record-0.txt"]').waitFor();
  assert.ok(await tree.getByRole('treeitem').count() < 40);
  const scroller = tree.getByRole('tree');
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await tree.locator('[data-tree-path="Archive/record-1199.txt"]').waitFor();
  await scroller.press('End');
  assert.equal(await tree.getByRole('treeitem', { selected: true }).getAttribute('aria-level'), '2');
  await scroller.press('Home');
  assert.equal(await tree.getByRole('treeitem', { selected: true }).getAttribute('data-tree-path'), '');
  await tree.locator('[data-tree-path="Archive"]').click();
  const geom = await geometry();
  const sourceRow = await reveal(plain.relativePath);
  await sourceRow.dragTo(tree.locator('[data-tree-path="Archive"]'));
  await page.getByRole('button', { name: /^(撤销|Undo)$/ }).last().waitFor();
  assert.equal(await readFile(path.join(bulk, 'notes.md'), 'utf8'), '');
  await page.getByRole('button', { name: /^(撤销|Undo)$/ }).last().click();
  await sourceRow.waitFor();
  assert.equal(await readFile(plain.path, 'utf8'), '');
  assert.deepEqual(await geometry(), geom);
  // Work with a file placed in the folder by another application.
  const binaryPath = path.join(directory, 'data.bin'), binary = Buffer.from([0, 255, 111, 128]);
  await writeFile(binaryPath, binary);
  const archive = tree.locator('[data-tree-path="Archive"]');
  if (await archive.getAttribute('aria-expanded') === 'true') await archive.click();
  await tree.locator('[data-tree-path="data.bin"]').dblclick();
  await page.waitForFunction(() => window.__store.getState().nodes.some(n => n.data.attachments?.some(a => a.name === 'data.bin' && a.opaqueFile)));
  assert.deepEqual(await readFile(binaryPath), binary);
  assert.equal(existsSync(path.join(directory, 'data (2).bin')), false);
  await tree.locator('[data-tree-path="data.bin"]').click();
  await tree.getByRole('button', { name: /添加文件节点|Add file node/ }).click();
  await tree.locator('.canvas-files-links button').nth(1).waitFor();
  const binaryNodes = await page.evaluate(() => window.__store.getState().nodes
    .filter(n => n.data.attachments?.some(a => a.name === 'data.bin')).map(n => n.id));
  assert.equal(binaryNodes.length, 2);
  await page.evaluate(async () => {
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    const stop = useUiStore.subscribe(state => {
      if (state.arrivalFocusNodeId) { window.locatedFileNode = state.arrivalFocusNodeId; stop(); }
    });
  });
  await tree.locator('.canvas-files-links button').nth(1).click();
  assert.equal(await page.evaluate(() => window.locatedFileNode), binaryNodes[1]);
  assert.equal(existsSync(path.join(directory, 'data (2).bin')), false);
  const updatedBytes = Buffer.from([22, 255, 0, 11]);
  await writeFile(binaryPath, updatedBytes);
  await page.waitForFunction(({ ids, revision }) => {
    const nodes = window.__store.getState().nodes;
    return ids.every(id => nodes.find(n => n.id === id)?.data.attachments[0].nodeFileRevision === revision);
  }, { ids: binaryNodes, revision: createHash('sha256').update(updatedBytes).digest('hex') });
  const backup = await page.evaluate(async () => {
    const { buildCanvasBackup } = await import('/src/lib/export.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const state = useProjects.getState(), project = state.projects.find(p => p.id === state.activeId);
    return buildCanvasBackup(project, window.__store.getState());
  });
  assert.ok(backup.fileFolders.includes('Archive'));
  assert.equal(backup.nodes.find(n => n.id === fixture.node).data.attachments[0].treePath, 'Moved externally/' + path.basename(fixture.path));
  for (const id of binaryNodes) {
    const attachment = backup.nodes.find(n => n.id === id).data.attachments[0];
    assert.equal(attachment.treePath, 'data.bin');
    assert.equal(attachment.content, updatedBytes.toString('base64'));
  }
  await page.evaluate(id => window.__store.getState().deleteNode(id), binaryNodes[1]);
  await tree.locator('.canvas-files-links button').nth(1).waitFor({ state: 'detached' });
  assert.deepEqual(await readFile(binaryPath), updatedBytes);
  console.log('PASS two nodes share one ordinary file, follow its external edit, export matching bytes and delete a single view');
  await page.evaluate(async () => { (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh'); });
  if (process.env.CANVAS_FILES_SCREENSHOTS) {
    await mkdir(process.env.CANVAS_FILES_SCREENSHOTS, { recursive: true });
    await tree.screenshot({ path: path.join(process.env.CANVAS_FILES_SCREENSHOTS, 'wide.png') });
  }
  await page.setViewportSize({ width: 400, height: 720 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const bounds = await tree.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 400 && bounds.y + bounds.height <= 720);
  await tree.getByRole('button', { name: '关闭' }).click();
  const entry = page.locator('[data-canvas-files-entry]');
  if (await entry.isVisible()) await entry.click();
  else {
    await page.locator('[data-toolbar-more]').click();
    await page.getByRole('button', { name: '画布文件', exact: true }).filter({ visible: true }).click();
  }
  await tree.locator('[data-tree-path="Moved externally"]').click();
  if (process.env.CANVAS_FILES_SCREENSHOTS) await tree.screenshot({ path: path.join(process.env.CANVAS_FILES_SCREENSHOTS, 'narrow.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Filed on this canvas');
  const bytes = Buffer.from(await pdf.save());
  await page.route('**/api/pdf-extract', route => route.fulfill({ status: 503, body: '{}' }));
  await tree.locator('input[type=file]').setInputFiles({ name: 'paper.pdf', mimeType: 'application/pdf', buffer: bytes });
  const paper = tree.locator('[data-tree-path="Moved externally/paper.pdf"]');
  await paper.dblclick();
  await page.waitForFunction(() => window.__store.getState().nodes.some(n => n.data.attachments?.some(a =>
    a.name === 'paper.pdf' && a.numPages === 1 && !a.isExtracting)));
  const pdfGraph = await geometry();
  const pdfIdentity = await page.evaluate(() => {
    const node = window.__store.getState().nodes.find(n => n.data.attachments?.some(a => a.name === 'paper.pdf'));
    return { node:node.id, attachment:node.data.attachments.find(a => a.name === 'paper.pdf').id };
  });
  await paper.dragTo(tree.locator('[data-tree-path=""]'));
  await tree.locator('[data-tree-path="paper.pdf"]').waitFor();
  const filed = path.join(directory, 'paper.pdf');
  assert.deepEqual(await readFile(filed), bytes);
  await copyFile(filed, path.join(directory, 'recovered.pdf'));
  await rm(filed);
  await tree.getByRole('button', { name: /paper.pdf.*定位文件/ }).click();
  await tree.locator('[data-tree-path="recovered.pdf"]').click();
  await tree.locator('[data-file-confirm]').click();
  await page.waitForFunction(() => !document.querySelector('[data-file-confirm]'));
  // Relinking updates a filename-derived label. Follow the original node and
  // attachment, even if the file watcher has already applied the new name.
  const pdfFile = await page.evaluate(async identity => {
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const n = window.__store.getState().nodes.find(n => n.id === identity.node);
    return openNodeFile(useProjects.getState().activeId, n.id, n.data.attachments.find(a => a.id === identity.attachment));
  },pdfIdentity);
  assert.equal(pdfFile.relativePath, 'recovered.pdf');
  await page.waitForFunction(identity => window.__store.getState().nodes.find(n => n.id === identity.node)
    ?.data.attachments?.some(a => a.id === identity.attachment && a.name === 'recovered.pdf'),pdfIdentity);
  assert.deepEqual(await geometry(), pdfGraph);
  const originalId = await page.evaluate(() => window.__projects.getState().activeId);
  await tree.getByRole('button', { name: '生成画布 JSON 副本' }).click();
  const copyPath = path.join(directory, 'canvas.thoughtdag.json');
  const copyRow = tree.locator('[data-tree-path="canvas.thoughtdag.json"]');
  await copyRow.waitFor();
  const copy = JSON.parse(await readFile(copyPath, 'utf8'));
  const editedMarkdown = copy.nodes.find(n => n.data.stepKind === 'markdown');
  const originalQuestion = editedMarkdown.data.question;
  copy.name = '修订稿';
  editedMarkdown.data.question = '外部修改的 Markdown 节点';
  await writeFile(copyPath, JSON.stringify(copy));
  await copyRow.click();
  await tree.getByRole('button', { name: '作为新画布导入' }).click();
  await page.waitForFunction(({ id, nodeId }) => window.__projects.getState().activeId !== id
    && window.__store.getState().nodes.find(n => n.id === nodeId)?.data.question === '外部修改的 Markdown 节点', { id: originalId, nodeId: editedMarkdown.id });
  const imported = await page.evaluate(() => {
    const state = window.__projects.getState();
    return state.projects.find(p => p.id === state.activeId)?.name;
  });
  assert.equal(imported, '修订稿');
  await page.evaluate(async id => { await (await import('/src/store/projects.ts')).switchProject(id); }, originalId);
  assert.equal(await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.question, editedMarkdown.id), originalQuestion);
  console.log('PASS visible and copied workspace paths, edited JSON imported into a new canvas with original preserved');
  console.log('PASS native edits, dirty DOCX move and save after external rename, stable graph and editor, real drag and undo, 1200-file virtualization, binary backup, PDF import and relink, narrow and wide entry');
}
try {
  await verifyNodeFiles();
} finally {
  await close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
