// The isolated fixture blocks the disk backend, websockets and model requests.
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

if (process.env.PDF_READING_URL) process.env.APP_URL = process.env.PDF_READING_URL;
const lines = ['A first visit to the lake.', 'A second visit to the lake.'];
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Courier);
for (const line of lines) {
  pdf.addPage([500, 560]).drawText(line, { x: 40, y: 460, font, size: 14 });
}
const bytes = Buffer.from(await pdf.save());
const file = { id: 'paper', name: 'Observations.pdf', type: 'application/pdf', numPages: 2,
  size: bytes.length, content: bytes.toString('base64'), extractedText: lines.join('\n\n'), pdfHighlightsIndexed: true };

await withInteractionApp(async (page, settle) => {
  const node = page.locator('.react-flow__node[data-id="observations"]');
  const resume = node.locator('[data-reading-panels] [data-flow-resume]');
  const rail = node.locator('.side-chat-rail');
  const reading = rail.locator('[data-rail-reading]');
  const add = rail.locator('[data-rail-new]');
  const dock = node.locator('.side-chat-window[data-side-placement="left"]');
  const activity = node.locator('[data-reading-slot] [data-history-card]');
  const heat = node.locator('[data-reading-paper][data-heat]');
  const marks = heat.locator('[data-heat-layer] i').first();
  const branches = () => page.evaluate(() => window.__store.getState().edges.filter(e => e.data?.sideDock === 'root').length);
  const width = () => dock.evaluate(el => el.offsetWidth);
  const snapshot = async name => {
    if (process.env.PDF_READING_QA) await page.screenshot({ path: process.env.PDF_READING_QA + '/dock-' + name + '.png' });
  };
  async function resizePdf(width) {
    await page.evaluate(width => window.__store.setState(s => ({
      nodes: s.nodes.map(n => n.id === 'observations' ? { ...n, width } : n),
    })), width);
    await page.waitForFunction(width => document.querySelector('.react-flow__node[data-id="observations"]').offsetWidth === width, width);
  }
  async function measureDock(zoom, expectedGap = 8) {
    await page.mouse.move(0, 0);
    await settle();
    const card = node.locator('.content-card.material-file');
    assert.equal(await page.evaluate(() => window.__rf.getViewport().zoom), zoom);
    // These are sibling surfaces. The React Flow wrapper contains both of them.
    const painted = await visualGap(dock, card, { axis: 'x', scale: zoom, minChannelDelta: 5 });
    assertVisualGap('Dock to PDF at ' + zoom, painted, expectedGap, 1 / zoom);
    return { gap: painted.gap, card: await card.boundingBox(), panel: await dock.boundingBox(), rail: await rail.boundingBox() };
  }
  async function checkStats() {
    await activity.waitFor();
    await heat.locator('[data-review-controls]').waitFor();
    assert.equal(await reading.getAttribute('aria-pressed'), 'true');
    assert.equal(await dock.count(), 1);
    assert.equal(await page.locator('[data-history-card]').count(), 1);
  }
  async function checkCollapsed() {
    await dock.waitFor({ state: 'detached' });
    await heat.locator('[data-review-controls]').waitFor();
    assert.equal(await reading.getAttribute('aria-pressed'), 'false');
    assert.equal(await add.isVisible(), true);
  }
  async function checkClosed() {
    await rail.waitFor({ state: 'detached' });
    await heat.waitFor({ state: 'detached' });
    assert.equal(await dock.count(), 0);
    assert.equal(await resume.getAttribute('aria-expanded'), 'false');
  }
  async function checkChat(id, value) {
    const field = node.locator('[data-side-placement="left"][data-branch="' + id + '"] textarea');
    await field.waitFor();
    await heat.waitFor({ state: 'detached' });
    assert.equal(await node.locator('[data-heat-layer],[data-history-card]').count(), 0);
    assert.equal(await dock.count(), 1);
    assert.equal(await rail.locator('[data-open-side="' + id + '"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await field.inputValue(), value);
  }
  async function newChat(value) {
    const previous = await dock.getAttribute('data-branch');
    await add.click();
    const current = node.locator('[data-side-placement="left"][data-branch]' + (previous ? ':not([data-branch="' + previous + '"])' : ''));
    await current.locator('textarea').waitFor();
    const id = await current.getAttribute('data-branch');
    await checkChat(id, '');
    await current.locator('textarea').fill(value);
    return id;
  }

  try {
    await page.evaluate(async file => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const { internAttachment } = await window.__importLive('/src/lib/attachment-vault.ts');
      const owner = buildContentNode('file', { x: 0, y: 0 });
      Object.assign(owner, { id: 'observations', width: 760, height: 730 });
      owner.data.attachments = [await internAttachment(file)];
      const nodes = [owner], edges = [];
      window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    }, file);
    const sheet = node.locator('[data-pdf-page][data-page="1"]');
    await sheet.locator('.tdag-textlayer span').first().waitFor({ timeout: 30000 });
    const guide = node.locator('[data-reading-tools] [data-action="guide"]');
    await guide.waitFor();
    await setInitialCamera(page, { x: 650, y: 110, zoom: 1 });
    assert.equal(await resume.getAttribute('aria-label'), '阅读记录与侧聊');
    await resume.click();
    await reading.waitFor();
    await add.waitFor();
    assert.equal(await branches(), 0);
    assert.equal(await dock.count(), 0);
    await add.press('ArrowUp');
    assert.ok(await reading.evaluate(button => document.activeElement === button));
    await page.keyboard.press('Enter');
    await checkStats();
    await activity.locator('[data-total-count="0"]').waitFor();
    const grip = dock.locator('[data-side-width]');
    const original = await width();
    await grip.press('Shift+ArrowLeft');
    await settle();
    const saved = await width();
    assert.equal(saved, original + 10);
    await activity.locator('[data-breakdown]').click();
    await activity.locator('.hist-breakdown').waitFor();
    await page.keyboard.press('Escape');
    await activity.locator('.hist-breakdown').waitFor({ state: 'detached' });
    await checkStats();
    await page.keyboard.press('Escape');
    await checkCollapsed();
    await page.keyboard.press('Escape');
    await checkClosed();
    assert.equal(await branches(), 0, 'The rail and activity panel are independent of the chat graph');

    // Select a known line from the generated document without manufacturing a journal.
    if (await guide.getAttribute('aria-pressed') === 'true') await guide.click();
    await settle();
    const box = await sheet.boundingBox();
    const x = box.x + 40 * box.width / 500, y = box.y + 95 * box.height / 560;
    await page.mouse.move(x + 1, y);
    await page.mouse.down();
    await page.mouse.move(x + lines[0].length * 8.4 * box.width / 500 - 1, y, { steps: 20 });
    await page.mouse.up();
    await settle();
    assert.ok((await page.evaluate(() => getSelection().toString())).includes('first visit'));
    await node.locator('[data-document-more]').click();
    await page.locator('[data-document-actions-menu] [data-review-entry]').click();
    await checkStats();
    await activity.locator('[data-total-count="1"]').waitFor();
    await activity.locator('[aria-label="划读次数"]').click();
    await marks.waitFor();
    await activity.locator('[data-hide-stats]').click();
    await checkCollapsed();
    await marks.waitFor();
    await reading.click();
    await checkStats();
    await marks.waitFor();
    assert.equal(await width(), saved);
    await snapshot('activity');
    console.log('PASS reading rail, layered Escape, PDF selection and heat after collapse');

    const firstDraft = '第一条未发送的问题', secondDraft = '第二条未发送的问题';
    const first = await newChat(firstDraft);
    assert.equal(await width(), saved);
    const second = await newChat(secondDraft);
    assert.notEqual(first, second);
    assert.equal(await branches(), 2);
    await rail.locator('[data-open-side="' + first + '"]').click();
    await checkChat(first, firstDraft);
    await grip.press('Shift+ArrowLeft');
    await settle();
    assert.equal(await width(), saved + 10);
    await reading.click();
    await checkStats();
    await marks.waitFor();
    assert.equal(await width(), saved + 10);
    const switches = rail.locator('[data-open-side]');
    assert.equal(await switches.count(), 2);
    await page.mouse.move(0, 0);
    const spacing = { scale: 1, minChannelDelta: 5 };
    assertVisualGap('Reading to chat', await visualGap(reading, switches.first(), spacing), 5, 1);
    assertVisualGap('Chat to new chat', await visualGap(switches.last(), add, spacing), 5, 1);
    await snapshot('shared');
    await rail.locator('[data-open-side="' + second + '"]').click();
    await checkChat(second, secondDraft);
    for (const zoom of [1, .8, 1.25]) {
      await setInitialCamera(page, { x: 650, y: zoom > 1 ? -70 : 110, zoom });
      const chat = await measureDock(zoom);
      await snapshot('chat-' + zoom);
      await dock.locator('[data-chat-hide]').click();
      await dock.waitFor({ state: 'detached' });
      const collapsed = await rail.boundingBox();
      await reading.click();
      await checkStats();
      assert.deepEqual(await measureDock(zoom), chat, 'Opening reading activity must preserve the chat layout');
      await snapshot('reading-' + zoom);
      await activity.locator('[data-hide-stats]').click();
      await checkCollapsed();
      assert.deepEqual(await rail.boundingBox(), collapsed, 'Both collapsed panels must leave the same rail');
      await reading.click();
      await checkStats();
      await rail.locator('[data-open-side="' + second + '"]').click();
      await checkChat(second, secondDraft);
      assert.deepEqual(await measureDock(zoom), chat, 'Switching back must preserve the chat layout');
      console.log('PASS matching painted gaps at ' + zoom * 100 + '%: ' + chat.gap * zoom + 'px');
    }
    await setInitialCamera(page, { x: 650, y: 110, zoom: 1 });
    await rail.locator('[data-flow-fold]').click();
    await checkClosed();
    await resume.click();
    await checkChat(second, secondDraft);
    await rail.locator('[data-flow-fold]').click();
    await checkClosed();
    console.log('PASS one dock, shared width and two independent chat drafts');

    await page.evaluate(async () => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    });
    for (const width of [340, 240]) {
      await resizePdf(width);
      assert.equal(await resume.getAttribute('aria-label'), 'Reading activity and side chats');
      await resume.click();
      await checkChat(second, secondDraft);
      await reading.click();
      await checkStats();
      await snapshot(String(width));
      await rail.locator('[data-flow-fold]').click();
      await checkClosed();
    }
    assert.equal(await branches(), 2);
    console.log('PASS narrow PDF panel controls, dark theme, English and no extra branches');

    // The same left port must also reserve the same space for both panels.
    await resizePdf(760);
    await page.evaluate(async () => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const source = buildContentNode('markdown', { x: -820, y: 0 });
      Object.assign(source, { id: 'source', width: 340, height: 280 });
      const edge = { id: 'link', source: source.id, target: 'observations', sourceHandle: 'out-right', targetHandle: 'in-left' };
      window.__store.setState(s => ({ nodes: [...s.nodes, source], edges: [...s.edges, edge] }));
    });
    await node.locator('.tdag-port-used[data-connection-side="left"]').first().waitFor({ state: 'attached' });
    await setInitialCamera(page, { x: 840, y: 110, zoom: 1 });
    await resume.click();
    await checkChat(second, secondDraft);
    const linkedChat = await measureDock(1, 14);
    await snapshot('chat-linked');
    await reading.click();
    await checkStats();
    assert.deepEqual(await measureDock(1, 14), linkedChat);
    await snapshot('reading-linked');
    console.log('PASS shared 14px clearance for an active left port');

    // Changing eligibility while reviewing must not leave an orphaned dock.
    await node.locator('[data-document-more]').click();
    await page.locator('[data-document-actions-menu] [data-document-freeze]').click();
    await resume.waitFor({ state: 'detached' });
    await rail.waitFor({ state: 'detached' });
    await heat.waitFor({ state: 'detached' });
    await node.locator('[data-flow-resume]').click();
    await checkChat(second, secondDraft);
    assert.equal(await rail.locator('[data-rail-reading],[data-rail-new]').count(), 0);
    assert.equal(await branches(), 2);
    console.log('PASS freezing a PDF restores the regular side chat rail and keeps drafts');
  } catch (error) {
    await snapshot('failure');
    throw error;
  }
});
