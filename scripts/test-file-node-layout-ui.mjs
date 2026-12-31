import { clickDocumentAction, clickNodeAction, openDocumentMenu } from './fixtures/node-header-actions.mjs';
import { serveOfficeFixture, editOfficeFixture } from './fixtures/office-ui-transport.mjs';
// Isolated browser checks for file identity, internal files and document actions.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { createDocxFixture, inspectDocx } from './fixtures/docx-fixture.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5190';
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1500, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce', acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(60000);
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh'); localStorage.setItem('thoughtdag.lighting', 'dark');
});
const source = await createDocxFixture('FILE LAYOUT');
await serveOfficeFixture(page, { saved: (await createDocxFixture('FILE CHANGE')).buffer });
const attachment = { id: 'doc', name: '文件材料布局验证与原始文件名显示效果回归检查'.repeat(2) + '.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: source.buffer.length, content: source.buffer.toString('base64'), extractedText: 'FILE LAYOUT original', sourcePath: 'D:\\资料\\原始文档.docx' };
const makeNode = (id, att, x, width = 660, height = 780) => ({ id, type: 'thought', dragHandle: '.drag-handle', position: { x, y: 90 }, width, height,
  data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: -1, tokenCount: 0, highlights: [],
    highlightMode: 'off', detailLevel: 'full', attachments: [att] } });
const node = () => page.locator('.react-flow__node[data-id="document"]');
const path = () => node().locator('[data-file-path]');

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui && window.__rf, null, { timeout: 90000 });
  await page.evaluate(node => {
    const nodes = [node];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState(); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderNodeId(null);
    window.__rf.setViewport({ x: 60, y: 0, zoom: 1 }, { duration: 0 });
  }, makeNode('document', attachment, 80));
  await node().locator('[data-office-preview]').waitFor();
  assert.equal(await path().count(), 0);
  assert.equal(await node().locator('[data-file-header="doc"] input, [data-file-header="doc"] textarea').count(), 0);
  assert.equal(await node().locator('.material-header [data-office-save]').count(), 0);
  const header = node().locator('.material-header');
  assert.equal(await header.locator('[data-document-reader-open], [data-open-export-reader]').count(), 0);
  assert.equal(await header.locator('[data-office-settings-entry], [data-office-export], [data-document-freeze]').count(), 0);
  assert.equal(await node().locator('[data-node-reader="document"]').count(), 1);
  assert.equal(await node().locator('[data-attachment-remove], [data-document-open]').count(), 0);
  assert.equal(await node().locator('[data-node-header-delete]').count(), 1);
  const alignment = await node().locator('[data-file-header="doc"]').evaluate(row => {
    const center = element => { const r = element.getBoundingClientRect(); return r.top + r.height / 2; };
    return { icon: center(row.querySelector('.file-identity')), text: center(row.querySelector('.material-file-name')), more: center(row.querySelector('[data-document-more]')) };
  });
  assert.ok(Math.abs(alignment.icon - alignment.text) < 1 && Math.abs(alignment.more - alignment.text) < 1, 'icon, text group and more action share a vertical center');
  const menu = page.locator('[data-document-actions-menu]');
  const more = node().getByRole('button', { name: '节点操作' });
  await more.click();
  await menu.locator('[data-office-export]').waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), [
    '查看详情', '概览标尺', '划读与停留统计', '新建侧聊', '冻结文档', '下载文件', '办公文档设置', '从节点移除文件',
  ]);
  assert.equal(await menu.locator('[data-office-close], [data-document-original]').count(), 0);
  await menu.locator('[data-document-open="doc"]').hover();
  const hint = page.getByRole('tooltip').filter({ hasText: /双击顶栏/ });
  await hint.waitFor();
  const [hintBox, menuBox] = await Promise.all([hint.boundingBox(), menu.boundingBox()]);
  assert.ok(hintBox.x + hintBox.width <= menuBox.x || hintBox.x >= menuBox.x + menuBox.width,
    'The reader hint leaves the ruler and file commands unobscured');
  await page.keyboard.press('ArrowDown');
  assert.equal(await menu.locator(':focus').innerText(), '概览标尺');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await more.evaluate(button => document.activeElement === button));
  await page.keyboard.press('Enter');
  await menu.waitFor();
  await page.keyboard.press('ArrowDown');
  assert.ok(await menu.locator('[data-ruler]').evaluate(button => document.activeElement === button));
  await page.keyboard.press('ArrowRight');
  const manager = page.locator('[data-structure-manager] .st-dialog');
  await manager.waitFor();
  assert.equal(await menu.count(), 0, 'The ruler replaces its menu, including for keyboard activation');
  await page.keyboard.press('Escape');
  await manager.waitFor({ state: 'hidden' });
  assert.ok(await more.evaluate(button => document.activeElement === button), 'Closing the ruler focuses the persistent trigger');
  assert.equal(await menu.count(), 0, 'Returning focus must not reopen the menu');
  await setInitialCamera(page, { x: 60, y: 0, zoom: 1 });
  for (const width of [475, 320, 240, 660]) {
    await page.evaluate(width => {
      window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, width })) }));
    }, width);
    await page.waitForFunction(width => document.querySelector('.react-flow__node[data-id="document"]').offsetWidth === width, width);
    await assertControlLayout(header, 'File commands at width ' + width, {
      required: ['[data-node-header-menu]'], singleRow: 'button, .material-file-name',
    });
    const headerWidth = await header.evaluate(el => el.clientWidth);
    assert.equal(await header.locator('[data-office-status]').isVisible(), headerWidth > 500, 'Hide routine reading status before shortening the title');
    assert.equal(await header.locator('[data-node-header-delete]').isVisible(), headerWidth > 256, `Delete visibility at ${width} (header ${headerWidth})`);
    if (width === 240) {
      await clickDocumentAction(node(), '[data-document-delete-node]');
      await page.getByRole('alertdialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      assert.equal(await node().count(), 1);
    }
  }
  await more.click();
  await menu.locator('[data-ruler]').click();
  await manager.waitFor();
  assert.equal(await menu.count(), 0, 'A physical click opens the ruler before the menu unmounts');
  await page.keyboard.press('Escape');
  await manager.waitFor({ state: 'hidden' });
  assert.ok(await more.evaluate(button => document.activeElement === button));
  await node().locator('[data-node-header-delete]').click();
  await page.getByRole('alertdialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'detached' });
  assert.equal(await node().locator('[data-node-reader="document"]').count(), 1);
  await mkdir('local-tests/file-node-layout', { recursive: true });
  await page.screenshot({ path: 'local-tests/file-node-layout/docx-dark-zh.png' });
  console.log('PASS detached source, aligned file identity and document header actions');

  const name = node().locator('.material-header .material-file-name');
  assert.equal(await name.textContent(), attachment.name);
  assert.ok(await name.evaluate(el => el.firstElementChild.scrollWidth > el.firstElementChild.clientWidth
    && el.scrollWidth <= el.clientWidth + 1), 'Only the filename stem is clipped');
  await page.evaluate(async () => {
    const { openAttachment, nodeAttachmentSource } = await import('/src/lib/open-attachment.ts');
    const node = window.__store.getState().nodes.find(n => n.id === 'document');
    openAttachment(nodeAttachmentSource(node.id), node.data.attachments[0]);
  });
  const details = page.locator('[data-attachment-details="doc"]');
  await details.locator('header [data-office-open]').waitFor();
  await assertControlLayout(details.locator('header'), 'Read-only attachment header', {
    required: ['[data-attachment-back]', '[data-office-open]', '[data-office-export]'], singleRow: 'button',
  });
  assert.equal(await details.locator('[data-office-save], .office-document-chrome').count(), 0);
  assert.equal(await details.locator('header .question-attachment-icon').count(), 1);
  assert.equal(await details.locator('[data-attachment-back]').getAttribute('aria-label'), '关闭');
  await details.locator('[data-attachment-back]').click();
  await details.waitFor({ state: 'detached' });
  await page.evaluate(() => window.__ui.getState().setReaderMode('full'));
  await clickNodeAction(node(), '[data-document-open="doc"]');
  const heading = page.locator('[data-reader-heading]');
  const readerEdit = page.locator('[data-reader-body] [data-office-open]');
  await readerEdit.waitFor();
  const insets = await readerEdit.evaluate(button => {
    const box = button.getBoundingClientRect();
    const body = button.closest('.office-document-body').getBoundingClientRect();
    const scale = button.currentCSSZoom || 1;
    return { right: (body.right - box.right) / scale, bottom: (body.bottom - box.bottom) / scale,
      clickable: button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
  });
  assert.ok(Math.abs(insets.right - 8) <= 1 && Math.abs(insets.bottom - 8) <= 1 && insets.clickable,
    'The edit action stays clickable in the lower-right corner of the document');
  assert.equal(await page.locator('[data-reader-docked]').count(), 1, 'DOCX opens beside the canvas even after another material was expanded');
  assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0);
  assert.equal(await page.evaluate(() => window.__ui.getState().readerMode), 'full');
  await page.evaluate(() => window.__ui.getState().setReaderMode('dock'));
  await assertControlLayout(heading, 'Long DOCX name and reader controls', {
    required: ['[data-document-more]', '[data-reader-locate-source]', '[data-material-reader-close]'],
    singleRow: 'button, .reader-heading-identity',
  });
  assert.equal(await heading.locator('[data-office-open], [data-office-export], [data-document-original], [data-reading-entry]').count(), 0);
  await clickDocumentAction(heading, '[data-reading-entry="document"]');
  const history = page.locator('[data-reading-menu]');
  await history.waitFor();
  assert.ok(await history.evaluate(panel => panel.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await history.waitFor({ state: 'detached' });
  assert.ok(await heading.locator('[data-document-more]').evaluate(button => document.activeElement === button
    && button.getAttribute('aria-expanded') === 'false'), 'Closing reading history restores focus without reopening the file menu');
  const readerMenu = await openDocumentMenu(heading);
  await readerMenu.locator('[data-office-export]').waitFor();
  assert.equal(await readerMenu.locator('[data-document-original], [data-office-export-draft], [data-office-export-previous]').count(),
    0, 'A clean file has just one download action');
  const [readerFile] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(heading, '[data-office-export]')]);
  assert.deepEqual(await readFile(await readerFile.path()), source.buffer, 'The reader downloads the original file with one menu selection');
  await heading.locator('[data-material-reader-close]').click();
  await heading.waitFor({ state: 'detached' });
  console.log('PASS long file names retain the suffix and attachment previews share their controls with the header');

  const viewerPath = await page.evaluate(async () => {
    const { buildViewerLink, decodeViewerHash } = await import('/src/lib/viewer.ts');
    const s = window.__store.getState();
    return (await decodeViewerHash(new URL(await buildViewerLink(s.nodes, s.edges)).hash)).nodes[0].data.attachments[0].sourcePath;
  });
  assert.equal(viewerPath, undefined, 'local paths do not travel in read-only share links');
  await page.waitForTimeout(1000);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__store.getState().nodes.some(n => n.id === 'document'), null, { timeout: 90000 });
  assert.equal(await path().count(), 0);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].sourcePath), undefined);
  console.log('PASS old source links are detached on reload and omitted from shares');

  await editOfficeFixture(page, node(), 'FILE CHANGE');
  assert.ok(await header.locator('[data-office-status][data-warning]').isVisible());
  assert.ok(await node().locator('[data-office-save]').isEnabled());
  await assertControlLayout(header, 'Editing a document with an unsaved change', {
    required: ['[data-office-read]', '[data-office-save]', '[data-node-header-menu]'], singleRow: 'button, .material-file-name',
  });
  assert.equal(await header.locator('[data-node-header-delete]').isVisible(), false, 'Keep deletion away from save');
  await clickDocumentAction(node(), '[data-new-chat]');
  const sideChat = node().locator('[data-side-placement="left"]');
  await sideChat.locator('textarea').fill('侧聊草稿');
  const draftMenu = await openDocumentMenu(node());
  assert.ok(await draftMenu.locator('[data-document-delete-node]').isVisible());
  assert.ok(await draftMenu.getByRole('menuitem', { name: '查看详情', exact: true }).isVisible());
  assert.ok(await draftMenu.locator('[data-new-chat]').isVisible());
  assert.equal(await draftMenu.locator('[data-show-side], [data-office-show-highlights], [data-office-read]').count(), 0);
  await draftMenu.locator('[data-office-export-draft]').waitFor();
  assert.equal(await draftMenu.locator('[data-office-export]').count(), 0);
  assert.equal(await draftMenu.locator('[data-office-close]').count(), 1);
  assert.equal(await draftMenu.locator('[data-document-original]').count(), 1);
  await page.screenshot({ path: 'local-tests/file-node-layout/editing-side-chat-zh.png' });
  await page.keyboard.press('Escape');
  await draftMenu.waitFor({ state: 'detached' });
  assert.equal(await sideChat.locator('textarea').inputValue(), '侧聊草稿');
  const fold = node().locator('[data-flow-fold]');
  await fold.click();
  await sideChat.waitFor({ state: 'detached' });
  await fold.click();
  await fold.waitFor({ state: 'detached' });
  await clickDocumentAction(node(), '[data-show-side]');
  assert.equal(await sideChat.locator('textarea').inputValue(), '侧聊草稿');
  assert.ok(await node().locator('[data-office-save]').isEnabled());
  const originalPath = `local-tests/file-node-layout/${attachment.name}`;
  await writeFile(originalPath, source.buffer);
  await page.evaluate(() => { window.showOpenFilePicker = () => { throw new Error('Unexpected external file request'); }; });
  await page.locator('[data-office-save]').click();
  await page.waitForFunction(() => !!window.__store.getState().nodes.find(n => n.id === 'document')?.data.attachments[0].editedDocxRevision);
  const [download] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(node(), '[data-office-export]')]);
  assert.match(download.suggestedFilename(), /\.docx$/i);
  console.log('PASS document status, explicit save and export');

  assert.deepEqual(await readFile(originalPath), source.buffer);
  const latest = await page.evaluate(async () => {
    const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
    return loadDocumentContent(window.__store.getState().nodes[0].data.attachments[0]);
  });
  assert.match((await inspectDocx(Buffer.from(latest, 'base64'))).document, /FILE CHANGE/);

  // Editing conflicts and retained drafts use the real Office session tests.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240"><rect width="600" height="240" fill="#b8cedc"/><text x="30" y="120" font-size="40">Image preview</text></svg>';
  const image = { id: 'image', name: 'image.svg', type: 'image/svg+xml', size: svg.length, content: Buffer.from(svg).toString('base64') };
  const text = { id: 'text', name: 'notes.txt', type: 'text/plain', size: 25, content: 'First line\nSecond line', sourcePath: '/home/user/notes.txt' };
  await page.evaluate(nodes => {
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 30, y: 0, zoom: 1 }, { duration: 0 });
  }, [makeNode('image-node', image, 20, 480, 550), makeNode('text-node', text, 550, 480, 550)]);
  assert.equal(await page.locator('[data-file-path]').count(), 0);
  assert.equal(await page.locator('.react-flow__node[data-id="image-node"] img[alt="image.svg"]').count(), 1);
  assert.match(await page.locator('[data-file-text-preview="text"]').innerText(), /First line/);
  const textNode = page.locator('.react-flow__node[data-id="text-node"]');
  const imageNode = page.locator('.react-flow__node[data-id="image-node"]');
  assert.equal(await imageNode.locator('[data-attachment-remove]').count(), 0);
  await imageNode.locator('[data-document-more]').click();
  await menu.locator('[data-document-original="image"]').waitFor();
  await page.mouse.click(1280, 800);
  await menu.waitFor({ state: 'detached' });
  assert.equal(await imageNode.locator('img[alt="image.svg"]').count(), 1);
  await clickNodeAction(imageNode, '[data-open-export-reader]');
  await heading.locator('[data-reader-expand]').click();
  await heading.locator('[data-reader-dock]').waitFor();
  await heading.locator('[data-material-reader-close]').click();
  await heading.waitFor({ state: 'detached' });
  await clickNodeAction(textNode, '[data-open-export-reader]');
  await page.locator('[data-reader-docked] [data-document-more]').waitFor();
  assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0, 'Text stays docked after expanding an image');
  assert.equal(await page.evaluate(() => window.__ui.getState().readerMode), 'full');
  await heading.locator('[data-document-more]').click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['复制正文', '下载已保存的文件']);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await heading.isVisible(), 'Escape closes only the document menu');
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.__copiedBody = text; } });
  });
  await heading.locator('[data-document-more]').click();
  await menu.locator('[data-reader-copy-body]').click();
  await menu.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__copiedBody), text.content);
  await heading.locator('[data-document-more]').click();
  const [textCopy] = await Promise.all([page.waitForEvent('download'), menu.locator('[data-document-original="text"]').click()]);
  assert.equal(textCopy.suggestedFilename(), 'notes.txt');
  assert.equal(await readFile(await textCopy.path(), 'utf8'), text.content);
  await menu.waitFor({ state: 'detached' });
  await heading.locator('[data-material-reader-close]').click();
  await page.screenshot({ path: 'local-tests/file-node-layout/other-files-dark-zh.png' });
  await page.evaluate(async () => {
    const liveModule = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    (await liveModule('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await liveModule('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await page.screenshot({ path: 'local-tests/file-node-layout/other-files-light-en.png' });
  assert.equal(await page.locator('[data-file-path]').count(), 0);
  await page.evaluate(() => window.__ui.getState().setReaderMode('dock'));
  await clickNodeAction(textNode, '[data-open-export-reader]');
  await heading.locator('[data-document-more]').waitFor();
  await textNode.getByRole('button', { name: 'Node actions' }).click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['View details', 'Overview ruler', 'New side chat', 'Download saved file', 'Remove file from node']);
  await menu.locator('[data-attachment-remove]').click();
  await textNode.locator('.material-upload').waitFor();
  await heading.waitFor({ state: 'detached' });
  assert.equal(await textNode.locator('[data-open-export-reader], [data-document-more]').count(), 0);
  await textNode.locator('.material-header').dblclick();
  assert.equal(await heading.count(), 0);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2, 'Removing a file keeps the node');
  console.log('PASS document action menus, download contents, one-layer Escape, deletion cancellation and empty state');
  console.log('PASS image and text previews, missing paths, themes and languages');

  const acquired = await page.evaluate(async () => {
    const { ingestFiles, buildContentNode } = await import('/src/lib/content.ts');
    const previous = window.desktop;
    const desktopNode = { ...buildContentNode('file', { x: 0, y: 0 }), id: 'desktop-path' };
    const browserNode = { ...buildContentNode('file', { x: 500, y: 0 }), id: 'browser-path' };
    window.__store.setState({ nodes: [desktopNode, browserNode], edges: [] });
    window.desktop = { getPathForFile: () => 'C:\\fixtures\\chosen.txt' };
    await ingestFiles('desktop-path', [new File(['example'], 'chosen.txt', { type: 'text/plain' })]);
    window.desktop = undefined;
    await ingestFiles('browser-path', [new File(['example'], 'chosen.txt', { type: 'text/plain' })]);
    window.desktop = previous;
    const nodes = window.__store.getState().nodes;
    return { desktop: nodes.find(node => node.id === 'desktop-path').data.attachments[0].sourcePath,
      browser: nodes.find(node => node.id === 'browser-path').data.attachments[0].sourcePath };
  });
  assert.deepEqual(acquired, { desktop: undefined, browser: undefined });
  console.log('PASS desktop and browser import detached files');

  // Compare the rendered headers together, independent of the CSS tokens.
  await page.evaluate(file => {
    const { data, ...card } = file;
    const chat = { ...data, stepKind: undefined, question: 'Which report?', response: 'Quarterly results.',
      responses: ['Quarterly results.'], responseIndex: 0, generatedBy: ['test/chat'], attachments: [] };
    const todo = { ...data, stepKind: 'todo', displayName: 'Review results', attachments: [], todo: { groups: [], turns: [], revision: 0 } };
    window.__store.setState({ nodes: [file, { ...card, id: 'chat', position: { x: 510, y: 90 }, data: chat },
      { ...card, id: 'todo', position: { x: 980, y: 90 }, data: todo }], edges: [], selectedNodeId: null, selectedNodeIds: [] });
  }, makeNode('report', { ...attachment, id: 'report-file' }, 40, 445, 580));
  await setInitialCamera(page, { x: 0, y: 0, zoom: 1 });
  await page.locator('[data-todo-node="todo"] [data-node-header-menu]').waitFor();
  await page.locator('[data-id="report"] [data-office-preview]').waitFor();
  const headers = await page.evaluate(() => ['chat', 'todo', 'report'].map(id => {
    const root = document.querySelector(`.react-flow__node[data-id="${id}"]`);
    const head = root.querySelector('.thought-node-header, .material-header').getBoundingClientRect();
    const menu = root.querySelector('[data-node-header-menu]').getBoundingClientRect();
    return { height: head.height, center: menu.y + menu.height / 2 - head.y, width: menu.width, hitHeight: menu.height };
  }));
  for (const metric of Object.keys(headers[0])) {
    const values = headers.map(header => header[metric]);
    assert.ok(Math.max(...values) - Math.min(...values) <= 1, `Header ${metric} differs for Chat, To-Do List and DOCX: ${values}`);
  }
  await page.screenshot({ path: 'local-tests/file-node-layout/headers-light-en.png' });
  console.log('PASS single-row Chat, To-Do List and document header geometry at the same zoom');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  console.error('File node diagnostics', await page.evaluate(() => ({
    nodes: window.__store?.getState().nodes.map(n => ({ id: n.id, attachments: n.data.attachments?.map(a => [a.id, !!a.editedDocxRevision]) })),
    editors: [...document.querySelectorAll('[data-office-document]')].map(el => [el.dataset.officeDocument, el.dataset.officeReady, el.dataset.officeDirty]),
    status: [...document.querySelectorAll('[role=status]')].map(el => el.innerText),
    toasts: window.__ui?.getState().toasts.map(t => t.message),
  })));
  throw error;
} finally {
  await close();
}
