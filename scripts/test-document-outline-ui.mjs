// Verify explicit chapter drafts and mocked AI without touching saved canvases or an AI service.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const storage = await fetch(new URL('/__thoughtdag_storage', appUrl), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.ok) {
  const service = await storage.json().catch(() => null);
  assert.notEqual(service?.service, 'thoughtdag-local-storage', 'Run the test server with THOUGHTDAG_DISK_STORAGE=0.');
}
const executablePath = process.env.CHROME_PATH ?? [
  '/usr/bin/chromium', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = 'local-tests/document-outline';
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl, {
  executablePath, viewport: { width: 1500, height: 1020 }, locale: 'zh-CN', reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.setDefaultNavigationTimeout(60000);
const errors = [], requests = [];
let mock = 'valid';
let held = [];
let onHeld;
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', async route => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/models') return route.fulfill({ json: {
    models: [{ id: 'chapter-ui-fixture', name: 'Fixture model', provider: 'fixture', vision: false }], default: 'chapter-ui-fixture',
  } });
  if (url.pathname === '/api/claude') {
    const payload = route.request().postDataJSON();
    assert.match(payload.messages[0].content, /Identify actual chapter/);
    const body = JSON.parse(payload.messages.at(-1).content);
    requests.push(body);
    const chapters = body.blocks.flatMap(block => {
      if (block.text === 'Chapter One' || block.text === 'Chapter Two') return [{ startBlockId: block.id, title: block.text, depth: 1, confidence: .96 }];
      if (block.text === '1.1 Evidence') return [{ startBlockId: block.id, title: block.text, depth: 2, confidence: .91 }];
      return [];
    });
    if (mock === 'hold') await new Promise(resolve => { held.push(resolve); onHeld?.(); });
    const text = mock === 'invalid' ? '{"complete":true,"chapters":[{"startBlockId":"invented","title":"Invented","depth":1,"confidence":1}]}'
      : JSON.stringify({ complete: true, chapters });
    return route.fulfill({ json: { text, model: 'chapter-ui-fixture' } }).catch(() => {});
  }
  return route.fulfill({ json: { providers: [], models: [], topics: [], sessions: [] } });
});
await context.route('https://api.github.com/**', route => route.fulfill({ json: {} }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
page.on('pageerror', error => errors.push(error.message));

const pdf = await PDFDocument.create();
const sheet = pdf.addPage([420, 560]);
const lines = ['Chapter One', 'A document without native bookmarks.', '1.1 Evidence', 'Evidence belongs to chapter one.', 'Chapter Two', 'This paragraph belongs to chapter two.'];
lines.forEach((text, index) => sheet.drawText(text, { x: 25, y: 510 - index * 48, size: 13 }));
const content = Buffer.from(await pdf.save()).toString('base64');
const card = () => page.locator('.react-flow__node[data-id="outline-file"]');
const trigger = () => card().locator('[data-document-chapters]');
const manager = () => page.locator('[data-document-chapter-manager]');
const rows = () => manager().locator('[data-document-chapter-row]');
const title = () => manager().locator('[data-document-chapter-title]');
const saved = () => page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'outline-file').data.attachments[0].documentOutline);
const open = async () => { await trigger().click(); await manager().getByRole('dialog').waitFor(); };
const settled = () => manager().locator('[data-document-chapter-read]').waitFor({ state: 'visible' }).then(() => page.waitForFunction(() =>
  !document.querySelector('[data-document-chapter-read]')?.disabled));

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(async () => { await (await import('/src/store/projects.ts')).bootProjects(); });
  await page.evaluate(({ content }) => {
    const nodes = [{ id: 'outline-file', type: 'thought', position: { x: 110, y: 130 }, width: 620, height: 600, dragHandle: '.drag-handle',
      data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', stepKind: 'file',
        attachments: [{ id: 'outline-pdf', type: 'application/pdf', name: '章节范围核对示例.pdf', size: content.length,
          content, numPages: 1, extractedText: '', documentFrozen: true }] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
    window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 });
  }, { content });
  await trigger().waitFor();
  await page.waitForFunction(() => window.__store.getState().nodes.find(node => node.id === 'outline-file')?.data.attachments[0].documentOutline?.blocks.length === 6);
  const alignment = await card().evaluate(node => {
    const freeze = node.querySelector('[data-document-freeze]').getBoundingClientRect();
    const chapters = node.querySelector('[data-document-chapters]').getBoundingClientRect();
    return { dy: Math.abs(freeze.y - chapters.y), gap: chapters.x - freeze.right };
  });
  assert.ok(alignment.dy < 1 && alignment.gap >= -1,
    'Chapter management is beside the freeze control: ' + JSON.stringify(alignment));
  assert.equal(await card().locator('[data-overview-ruler-mark]').count(), 0, 'No marks exist without highlights or recognized chapters');
  await open();
  await manager().locator('[data-document-chapter-read]').click();
  await settled();
  assert.equal(await rows().count(), 0, 'A text PDF with no bookmarks starts with an empty chapter list');
  assert.equal(requests.length, 0, 'Opening and reading native structure do not call AI');
  assert.equal(await manager().locator('[data-document-chapter-add]').isDisabled(), false, await manager().innerText());
  await manager().locator('[data-document-chapter-add]').click();
  await title().fill('草稿第一章');
  await manager().locator('[data-document-chapter-depth]').selectOption('9');
  await page.keyboard.press('Escape');
  await manager().waitFor({ state: 'detached' });
  await open();
  assert.equal(await title().inputValue(), '草稿第一章');
  assert.equal(await manager().locator('[data-document-chapter-depth]').inputValue(), '9');
  assert.equal((await saved())?.managed, undefined, 'Draft changes are not applied by Escape');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  assert.equal(await rows().count(), 0, 'Discard restores the saved outline');
  console.log('PASS frozen PDF entry, no-highlight empty state, native-only reads, level 9 and Escape/discard draft semantics');

  await manager().locator('[data-document-chapter-ai]').click();
  await settled();
  assert.equal(requests.length, 1);
  assert.equal(await rows().count(), 3);
  assert.equal((await saved())?.chapters.length ?? 0, 0, 'AI proposals remain drafts until Apply');
  assert.match(await manager().locator('[data-document-chapter-excerpt]').textContent(), /Evidence belongs to chapter one/);
  assert.doesNotMatch(await manager().locator('[data-document-chapter-excerpt]').textContent(), /This paragraph belongs to chapter two/);
  await page.evaluate(() => {
    const apply = document.querySelector('[data-document-chapter-apply]');
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'outline-file'
      ? { ...node, data: { ...node.data, isLoading: true } } : node) }));
    // Exercise a click before React has necessarily rendered the loading state.
    apply.click();
  });
  await page.waitForFunction(() => document.querySelector('[data-document-chapter-apply]')?.disabled);
  assert.match(await manager().locator('[data-document-chapter-apply-hint]').textContent(), /生成结束后即可应用/);
  assert.equal((await saved())?.chapters.length ?? 0, 0, 'A live generation cannot commit a chapter draft');
  assert.equal(await manager().locator('[data-document-chapter-read]').isDisabled(), false);
  assert.equal(await manager().locator('[data-document-chapter-ai]').isDisabled(), false);
  assert.equal(await manager().locator('[data-document-ruler-visible]').isDisabled(), false);
  await page.keyboard.press('Escape');
  await manager().waitFor({ state: 'detached' });
  await open();
  assert.equal(await rows().count(), 3, 'The chapter draft survives closing while its node generates');
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true);
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'outline-file'
    ? { ...node, data: { ...node.data, isLoading: false } } : node) })));
  await page.waitForFunction(() => !document.querySelector('[data-document-chapter-apply]')?.disabled);
  console.log('PASS generation blocks Apply without losing drafts; reading, AI and visibility stay available');
  await manager().locator('[data-document-chapter-apply]').click();
  await manager().waitFor({ state: 'detached' });
  assert.equal((await saved()).managed, true);
  assert.equal((await saved()).chapters.length, 3);
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 3);
  const cardBounds = await card().boundingBox();
  await page.screenshot({ path: `${output}/chapters-pdf-card-zh-light.png`, clip: {
    x: Math.max(0, cardBounds.x - 24), y: Math.max(0, cardBounds.y - 24),
    width: Math.min(1500 - Math.max(0, cardBounds.x - 24), cardBounds.width + 88),
    height: Math.min(1020 - Math.max(0, cardBounds.y - 24), cardBounds.height + 48),
  } });
  console.log('PASS mocked AI proposal, exact chapter preview, explicit apply and chapter-only ruler');

  await page.evaluate(async () => {
    const store = window.__store.getState();
    const source = store.nodes.find(node => node.id === 'outline-file');
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const handle = overviewRulerMarks(source.data).find(mark => mark.chapter).id;
    const make = (id, x, y) => ({ id, type: 'thought', position: { x, y }, width: 300, height: 190, dragHandle: '.drag-handle',
      data: { question: 'Fixture question', response: 'Fixture response', responses: ['Fixture response'], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [], displayName: id } });
    const nodes = [source, make('chapter-only-child', 850, 260), make('shared-child', 1120, 570), make('other-parent', 1090, 60)];
    const edge = (id, target) => ({ id, source: source.id, target, type: 'smoothstep', sourceHandle: handle, targetHandle: 'top',
      data: { isCrossLink: true, chapterHandle: handle } });
    const edges = [edge('outline-only', 'chapter-only-child'), edge('outline-shared', 'shared-child'),
      { id: 'ordinary-shared', source: 'other-parent', target: 'shared-child', type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' }];
    window.__store.setState({ nodes, edges });
    store.setAttachmentData('outline-file', 'outline-pdf', { pdfAnnotations: [{ id: 'fixture-highlight', kind: 'highlight', page: 1,
      rects: [[.05, .35, .8, .025]], text: 'Evidence belongs to chapter one.', color: '#ffff00', createdAt: new Date().toISOString() }] });
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4);
  await open();
  await manager().locator('[data-document-chapters-visible]').uncheck();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 1
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal(await page.locator('.react-flow__node[data-id="shared-child"]').count(), 1, 'A shared target with another visible parent remains visible');
  assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]), [4, 3]);
  await manager().locator('[data-document-highlights-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await manager().locator('[data-document-chapters-visible]').check();
  await manager().locator('[data-document-highlights-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4
    && !!document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  await manager().locator('[data-document-ruler-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]')
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal(await page.locator('.react-flow__node[data-id="shared-child"]').count(), 1);
  await manager().locator('[data-document-ruler-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4);
  const provenance = (await saved()).chapters[0].source;
  await manager().locator('[data-document-chapter-visible]').uncheck();
  await manager().locator('[data-document-chapter-apply]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 3
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal((await saved()).chapters[0].source, provenance, 'Hiding a tick does not change chapter provenance');
  assert.equal((await saved()).chapters.length, 3);
  await open();
  await manager().locator('[data-document-chapter-visible]').check();
  await manager().locator('[data-document-chapter-apply]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4
    && !!document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  await page.evaluate(() => window.__store.getState().setAttachmentData('outline-file', 'outline-pdf', { pdfAnnotations: [] }));
  assert.equal(requests.length, 1, 'Visibility does not call AI');
  console.log('PASS ruler/kind/chapter visibility preserves data and restores exclusive branches while retaining shared targets');

  await open();
  await title().fill('已核对的手工标题');
  mock = 'hold';
  const heldRequest = new Promise(resolve => { onHeld = resolve; });
  await manager().locator('[data-document-chapter-ai]').click();
  await heldRequest;
  onHeld = undefined;
  await manager().locator('[data-document-chapter-stop]').click();
  const titleBeforeLateResult = await title().inputValue();
  held.splice(0).forEach(resolve => resolve());
  mock = 'valid';
  await settled();
  assert.equal(await title().inputValue(), titleBeforeLateResult, 'A cancelled result cannot overwrite the manual draft');
  assert.equal((await saved()).chapters[0].title, 'Chapter One');
  mock = 'invalid';
  await manager().locator('[data-document-chapter-ai]').click();
  await settled();
  await manager().getByRole('alert').waitFor();
  assert.equal(await title().inputValue(), titleBeforeLateResult, 'An invalid AI response preserves edits');
  mock = 'valid';
  await manager().locator('[data-document-chapter-remove]').click();
  assert.equal(await rows().count(), 2);
  await page.keyboard.press('Escape');
  await open();
  assert.equal(await rows().count(), 2, 'Removed draft chapters remain removed after reopening');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  assert.equal(await rows().count(), 3);
  console.log('PASS cancellation and invalid AI results preserve drafts; removal is reversible before applying');

  await page.screenshot({ path: `${output}/chapters-zh-light.png` });
  await page.setViewportSize({ width: 480, height: 820 });
  await page.evaluate(async () => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    const { useI18n } = await import('/src/i18n/index.ts');
    useAppearance.getState().setLighting('dark');
    useI18n.getState().setLang('en');
  });
  await manager().getByRole('heading', { name: 'Chapter ruler', exact: true }).waitFor();
  const geometry = await manager().evaluate(root => {
    const dialog = root.querySelector('[role="dialog"]');
    const box = dialog.getBoundingClientRect();
    const footer = dialog.querySelector('.document-chapter-footer').getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, viewport: innerWidth,
      overflow: dialog.scrollWidth > dialog.clientWidth + 1, footerBottom: footer.bottom, height: innerHeight,
      columns: getComputedStyle(dialog.querySelector('.document-chapter-workspace')).gridTemplateColumns.split(' ').length };
  });
  assert.ok(geometry.left >= 0 && geometry.right <= geometry.viewport && !geometry.overflow, 'The narrow manager stays within the viewport horizontally');
  assert.ok(geometry.top >= 0 && geometry.footerBottom <= geometry.height, 'Close and Apply remain reachable on a short narrow viewport');
  assert.equal(geometry.columns, 1, 'The narrow chapter workspace uses one column at the current interface scale');
  await page.screenshot({ path: `${output}/chapters-en-dark-narrow.png` });
  await manager().getByRole('button', { name: 'Close chapter management', exact: true }).click();
  await manager().waitFor({ state: 'detached' });
  console.log('PASS Chinese/light and narrow English/dark layouts');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(async () => {
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting('light');
    const common = { response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off',
      detailLevel: 'full', attachments: [] };
    const source = { id: 'markdown-outline', type: 'thought', position: { x: 120, y: 100 }, width: 520, height: 420,
      dragHandle: '.drag-handle', data: { ...common, stepKind: 'markdown', question: '# First section\n\nFirst body.\n\n# Second section\n\nSecond body.' } };
    const handle = overviewRulerMarks(source.data)[0].id;
    const child = { id: 'markdown-child', type: 'thought', position: { x: 750, y: 330 }, width: 300, height: 210,
      dragHandle: '.drag-handle', data: { ...common, question: 'A derived note', response: 'Keep this branch and its reference.' } };
    const nodes = [source, child];
    const edges = [{ id: 'markdown-chapter-edge', source: source.id, target: child.id, type: 'smoothstep', sourceHandle: handle,
      targetHandle: 'top', data: { isCrossLink: true, chapterHandle: handle } }];
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeIds: [], selectedNodeId: null });
    window.__rf.setViewport({ x: 20, y: 20, zoom: 1 }, { duration: 0 });
    window.getSelection()?.removeAllRanges();
  });
  const markdown = page.locator('.react-flow__node[data-id="markdown-outline"]');
  const menu = page.locator('[data-node-context-menu]');
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2);
  const openNodeMenu = async () => { await markdown.locator('.material-header').click({ button: 'right', position: { x: 180, y: 20 } }); await menu.waitFor(); };
  await openNodeMenu();
  assert.equal(await menu.locator('[data-node-ruler-visible]').isChecked(), true);
  await menu.locator('[data-node-ruler-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]')
    && !document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]), [2, 1]);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await openNodeMenu();
  assert.equal(await menu.locator('[data-node-ruler-visible]').isChecked(), false, 'The context menu can restore a hidden ruler without any attachment');
  await menu.locator('[data-node-ruler-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2
    && !!document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  await menu.locator('[data-node-chapters-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.keyboard.press('Escape');
  await openNodeMenu();
  await menu.locator('[data-node-chapters-visible]').check();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.evaluate(() => window.__store.getState().redo());
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2
    && !!document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  await openNodeMenu();
  await page.screenshot({ path: `${output}/markdown-ruler-context-menu-en-light.png` });
  await page.keyboard.press('Escape');
  console.log('PASS attachment-free Markdown context menu hides, restores and undoes ruler/branch visibility without data loss');

  await page.evaluate(() => {
    const state = window.__store.getState();
    const source = state.nodes.find(node => node.id === 'markdown-outline');
    const response = '# Answer section\n\nA response with a chapter.';
    const node = { ...source, id: 'conversation-outline', width: 240, height: 380,
      data: { ...source.data, stepKind: undefined, question: 'Explain this section', response, responses: [response], overviewRulerHidden: false, overviewChaptersHidden: false } };
    window.__store.setState({ nodes: [node], edges: [], selectedNodeIds: [], selectedNodeId: null });
  });
  const conversation = page.locator('.react-flow__node[data-id="conversation-outline"]');
  await conversation.locator('[data-node-header-menu]').click();
  await menu.locator('[data-node-ruler-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.keyboard.press('Escape');
  await conversation.locator('[data-node-header-menu]').click();
  await menu.locator('[data-node-ruler-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 1);
  await page.keyboard.press('Escape');
  console.log('PASS conversation header overflow exposes the same ruler visibility controls');
  assert.deepEqual(errors, []);
  console.log('PASS no browser exceptions');
} catch (error) {
  console.error('Browser exceptions:', errors);
  console.error('Visible chapter manager:', await manager().innerText().catch(() => 'not mounted'));
  console.error('Fixture state:', await page.evaluate(async () => {
    const { useProjects } = await import('/src/store/projects.ts');
    const { documentOutlineSourceKey, extractDocumentOutline } = { ...await import('/src/lib/document-outline.ts'), ...await import('/src/lib/document-outline-source.ts') };
    const state = useProjects.getState();
    const file = window.__store.getState().nodes.find(node => node.id === 'outline-file')?.data.attachments[0];
    let extracted;
    try { const result = file && await extractDocumentOutline(file); extracted = result && { sourceKey: result.sourceKey, blocks: result.blocks.length }; }
    catch (failure) { extracted = { message: failure.message, stack: failure.stack }; }
    return { project: state.activeId, switching: state.switching, file: file && { id: file.id, source: documentOutlineSourceKey(file), outline: file.documentOutline && { sourceKey: file.documentOutline.sourceKey, blocks: file.documentOutline.blocks.length } }, extracted };
  }).catch(failure => failure.message));
  await page.screenshot({ path: `${output}/failed.png`, fullPage: true }).catch(() => {});
  throw error;
} finally {
  held.splice(0).forEach(resolve => resolve());
  await close();
}
