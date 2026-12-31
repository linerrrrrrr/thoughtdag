import { serveOfficeFixture } from './fixtures/office-ui-transport.mjs';
// Scroll long content in real canvas cards and keep its controls on screen.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';

const url = process.env.APP_URL ?? 'http://127.0.0.1:5193';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.abort());
await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], items: [] } }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const card = page.locator('.react-flow__node[data-id="scroll-test"]');
const prose = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n');
const pdf = await PDFDocument.create();
for (const line of ['First page', 'Last page']) pdf.addPage().drawText(line);
const docx = await createDocxFixture('SCROLL');
await serveOfficeFixture(page, { pages: ['First page', 'Last page'] });

async function seed(stepKind, data, { height = 260 } = {}) {
  await page.evaluate(async ({ stepKind, data, height }) => {
    // Use the same storage form as a newly imported document. Migrating inline
    // bytes mid-measurement can detach the page viewport under the scroll test.
    if (stepKind === 'file') {
      const { internAttachment } = await import('/src/lib/attachment-vault.ts');
      data.attachments = await Promise.all(data.attachments.map(internAttachment));
    }
    const nodes = [{ id: 'scroll-test', type: 'thought', position: { x: 200, y: 160 }, width: 500, ...(height == null ? {} : { height }),
      dragHandle: '.drag-handle', data: { stepKind, detailLevel: 'full', displayName: 'Scroll fixture',
        response: '', responses: [], question: '', responseIndex: 0, tokenCount: 20,
        highlights: [], highlightMode: 'off', attachments: [], ...data } }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, { stepKind, data, height });
  await card.locator(`.material-${stepKind}`).waitFor();
}

async function checkScroll(label, content, fixed) {
  await content.waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settle();
  // Walk from the actual content. A second overflowing ancestor would put
  // part of the card chrome behind another, competing scrollbar.
  const scroller = await content.evaluateHandle(start => {
    const owners = [];
    const dimensions = [];
    for (let el = start; el && !el.classList.contains('react-flow__node'); el = el.parentElement) {
      dimensions.push([el.tagName, el.className, el.clientHeight, el.scrollHeight, getComputedStyle(el).overflowY]);
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 2) owners.push(el);
    }
    if (owners.length !== 1) throw new Error(`Expected one vertical scroll owner: ${JSON.stringify(dimensions)}`);
    return owners[0];
  });
  await scroller.evaluate(el => { el.scrollTop = 0; });
  const chrome = await Promise.all(fixed.map(async locator => {
    const rect = await locator.boundingBox();
    assert.ok(rect && rect.height > 0, `${label}: missing fixed element`);
    assert.equal(await locator.evaluate((el, owner) => owner.contains(el), scroller), false, `${label}: fixed element inside scrollbar`);
    const bounds = await card.boundingBox();
    assert.ok(rect.y >= bounds.y - 1 && rect.y + rect.height <= bounds.y + bounds.height + 1,
      `${label}: fixed element outside card ${JSON.stringify({ rect, bounds })}`);
    return rect;
  }));
  const area = await scroller.boundingBox();
  assert.ok(area && area.height > 5, `${label}: reading area collapsed`);
  const bounds = await card.boundingBox();
  assert.ok(area.y >= bounds.y - 1 && area.y + area.height <= bounds.y + bounds.height + 1, `${label}: reading area outside card`);
  for (const [index, rect] of chrome.entries()) {
    if (await fixed[index].evaluate(el => !!el.closest('.pdf-navigation'))) {
      assert.ok(rect.y >= area.y - 1 && rect.y + rect.height <= area.y + 36 &&
        rect.x >= area.x && rect.x + rect.width <= area.x + area.width,
      `${label}: floating annotation tools stay inside the top of the page viewport`);
      continue;
    }
    assert.ok(rect.y + rect.height <= area.y + 1 || area.y + area.height <= rect.y + 1,
      `${label}: fixed element overlaps the reading area`);
  }
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(el => el.scrollTop > 0, scroller);
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await settle();
  const remaining = await scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  assert.ok(remaining < 2, `${label}: failed to reach the end (${remaining})`);
  for (const [i, locator] of fixed.entries()) {
    const rect = await locator.boundingBox();
    assert.ok(rect && Math.abs(rect.y - chrome[i].y) < 1 && Math.abs(rect.height - chrome[i].height) < 1,
      `${label}: fixed element moved from ${chrome[i].y} to ${rect?.y}`);
  }
  await scroller.dispose();
  console.log('PASS', label);
}

const material = () => [card.locator('.material-header'), card.locator('[data-node-name]')];
const file = () => [...material(), card.locator('[data-file-header]')];
const attachment = (name, type, content) => ({ id: name, name, type, content, size: content.length });

async function checkPaper(label, scope) {
  const sheet = scope.locator('[data-pdf-page]').first();
  await sheet.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const stats = await sheet.evaluate(el => {
    const port = el.closest('.pdf-document-compact') ? el.closest('.pdf-page-viewport') : el.closest('[data-reader-body]');
    const rect = port.getBoundingClientRect(), paper = el.getBoundingClientRect();
    return { left: paper.left - rect.left, right: rect.right - paper.right, overflow: port.scrollWidth - port.clientWidth,
      scale: rect.width / port.offsetWidth };
  });
  assert.ok(Math.abs(stats.left - stats.right) < 1, label + ' keeps the sheet centered: ' + JSON.stringify(stats));
  assert.ok(Math.abs(stats.left - 16 * stats.scale) < 1, label + ' uses the full paper width');
  assert.ok(stats.overflow <= 1, label + ' fits at 100% without horizontal scrolling');
}

// At 100% the native thumb starts just below the header. Sample inside its
// shortest possible length, away from both the cap and the card border.
async function checkScrollbar(label, gutter) {
  const body = card.locator('[data-content-body]').first();
  await body.evaluate(el => { el.scrollTop = 0; });
  const area = await body.boundingBox();
  const outside = (await card.boundingBox()).x - 40; // Clear the reading inset and resize band.
  const x = Math.round(area.x + area.width) - gutter;
  const y = Math.round(area.y) + 18;
  const geometry = () => body.evaluate(el => [el.clientWidth, el.clientHeight, el.scrollHeight]);
  const initial = await geometry();
  assert.equal(Math.round(area.width) - initial[0], gutter, label + ' reserves the drag target');
  const sample = async (offset = 0) => {
    const image = pngPixels(await page.screenshot({ clip: { x, y: y + offset, width: gutter, height: 3 } }));
    const background = image.color(0, 1);
    return Array.from({ length: gutter }, (_, i) => image.color(i, 1)).filter(pixel =>
      pixel.some((v, k) => Math.abs(v - background[k]) > 45)).length;
  };
  await page.mouse.move(outside, y);
  assert.equal(await sample(), 0, label + ' is hidden outside the card');
  await card.locator('.material-header').hover();
  const fill = await body.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundImage);
  assert.equal(fill, 'none', label + ' uses a solid thumb without a gradient');
  assert.equal(await sample(), 4, label + ' wakes over the header');
  await page.mouse.move(area.x + area.width / 2, y);
  assert.equal(await sample(), 4, label + ' stays visible over the reading area');
  await page.mouse.move(x + gutter / 2, y);
  assert.equal(await sample(), 8, label + ' expands over the thumb');
  assert.deepEqual(await geometry(), initial, label + ' keeps the reading column fixed');
  await page.mouse.down();
  await page.mouse.move(x + gutter / 2, y + 50, { steps: 8 });
  assert.equal(await sample(50), 8, label + ' stays expanded while dragging');
  await page.mouse.up();
  const position = await body.evaluate(el => el.scrollTop);
  assert.ok(position > 0, label + ' scrolls the content');
  await page.mouse.move(outside, y);
  assert.equal(await sample(50), 0, label + ' hides on exit');
  assert.deepEqual(await geometry(), initial);
  assert.equal(await body.evaluate(el => el.scrollTop), position);
  assert.deepEqual(await body.boundingBox(), area, label + ' drag leaves the node and camera in place');
  console.log('PASS', label, 'node scrollbar');
}

async function checkIndependentScrollbars() {
  await page.evaluate(text => {
    const data = { question: text, response: text, responses: [text], responseIndex: 0,
      detailLevel: 'full', highlights: [], attachments: [], sideChatWidth: 320 };
    const node = { id: 'scroll-test', type: 'thought', position: { x: 480, y: 110 },
      width: 560, height: 620, dragHandle: '.drag-handle', data };
    const nodes = [node, { ...node, id: 'side', hidden: true, data: { ...data, sideChatMember: true } }];
    const edges = [{ id: 'thread', source: node.id, target: 'side', hidden: true, data: { sideDock: 'root', sidePlain: true } }];
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges }], historyIndex: 0 });
  }, prose);
  await card.locator('[data-flow-resume]').click();
  const panes = ['.branch-log', '.conversation-split-question', '.conversation-split-answer'].map(selector => card.locator(selector));
  await panes[0].waitFor();
  const visible = () => Promise.all(panes.map(pane => pane.evaluate(el =>
    getComputedStyle(el).getPropertyValue('--node-scroll-thumb').trim() !== 'transparent')));
  for (const zoom of [1, .7]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 0, y: 0, zoom }), zoom);
    await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
    for (const pane of panes) assert.ok(await pane.evaluate(el => el.scrollHeight > el.clientHeight));
    const [log, question, answer] = panes;
    for (const target of [question, log, answer, card.locator('.side-chat-head'), card.locator('.thought-node-header')]) {
      const inChat = await target.evaluate(el => !!el.closest('.side-chat-window'));
      await target.hover();
      assert.deepEqual(await visible(), [inChat, !inChat, !inChat], `Only the hovered window reveals scrollbars at zoom ${zoom}`);
    }
    const dock = await card.locator('.side-chat-window').boundingBox();
    const node = await card.boundingBox();
    await page.mouse.move((dock.x + dock.width + node.x) / 2, node.y + node.height / 2);
    assert.deepEqual(await visible(), [false, false, false], 'The gap belongs to neither window');
  }
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }));
  console.log('PASS node and side chat reveal their own scrollbars at both zoom levels');
}

async function checkNaturalHeight(cap) {
  const dimensions = await card.evaluate(root => ({
    content: root.querySelector('.material-content').offsetHeight,
    card: root.offsetHeight,
    header: root.querySelector('.material-header').offsetHeight,
    savedHeight: window.__store.getState().nodes[0].height,
  }));
  assert.equal(dimensions.savedHeight, undefined);
  assert.ok(Math.abs(dimensions.content - cap) <= 1 && Math.abs(dimensions.card - dimensions.header - cap) <= 2,
    `Natural card must stay within its ${cap}px reading budget: ${JSON.stringify(dimensions)}`);
}
async function checkReaderHandoff(action) {
  // Resolve the second file first. The reader should neither open an empty
  // slot nor pick whichever file happens to finish reading first.
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === 'First.txt') {
        await new Promise(resolve => { window.releaseRead = resolve; });
        File.prototype.text = text;
      }
      return text.call(this);
    };
  });
  await page.locator('[data-landing-document] + input').setInputFiles(['First', 'Second'].map(name => ({
    name: name + '.txt', mimeType: 'text/plain', buffer: Buffer.from(name + ' document'),
  })));
  await page.waitForFunction(() => window.releaseRead && window.__store.getState().nodes[1]?.data.attachments?.length);
  const [first, second] = await page.evaluate(() => window.__store.getState().nodes.map(node => node.id));
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), null);
  const pan = { x: 630, y: -185, zoom: .7 };
  if (action === 'pan') {
    await page.evaluate(view => window.__rf.setViewport(view), pan);
  } else if (action === 'switch' || action === 'close') {
    await page.evaluate(id => window.__ui.getState().setReaderNodeId(id), second);
    await page.locator('[data-material-reader-close]').waitFor();
    if (action === 'close') await page.locator('[data-material-reader-close]').click();
  } else if (action === 'select') {
    await page.evaluate(id => window.__store.getState().setSelectedNodeId(id), second);
  }
  await page.evaluate(() => window.releaseRead());
  await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.attachments?.length);
  const expected = action === 'open' ? first : action === 'switch' ? second : null;
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), expected, action);
  if (expected) await page.locator('[data-material-reader-close]').click();
  await page.locator('[data-material-reader]').waitFor({ state: 'hidden' });
  if (action === 'pan') {
    await waitForInitialCamera(page);
    assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), pan, 'A delayed file must not recenter after a new pan');
  }
  await page.evaluate(() => {
    delete window.releaseRead;
    window.__store.setState({ nodes: [], edges: [], selectedNodeId: null, selectedNodeIds: [] });
  });
  console.log('PASS delayed import respects file order and newer actions:', action);
}

try {
  await page.goto(url, { timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false);
  });
  for (const action of ['open', 'switch', 'close', 'select', 'pan']) await checkReaderHandoff(action);
  const original = `<!doctype html><html><head><style>
    body { padding: 12px; background: #faf9f5 } h1 { color: #376951 } table { width: 560px }
    </style></head><body><h1>两条路线的停留点</h1><table><thead><tr><th>路线</th><th>观察点</th><th>遮蔽物</th></tr></thead>
    <tbody><tr><td>河岸</td><td>桥下长椅</td><td>行道树</td></tr></tbody></table>
    <div style="height: 640px"></div><p>下次回访</p></body></html>`;
  await page.locator('[data-landing-document] + input').setInputFiles({
    name: 'Routes.htm', mimeType: 'application/octet-stream', buffer: Buffer.from(original),
  });
  await page.locator('.material-file').frameLocator('iframe').getByRole('columnheader', { name: '观察点' }).waitFor();
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), null);
  await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.attachments[0]?.extractedText?.includes('桥下长椅'));
  const imported = await page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0]);
  await seed('markdown', { question: prose, recallSource: { runner: 'local', kind: 'memory', title: 'Source', file: 'source.md', turn: 1 } });
  // The first mounted node triggers the application's initial animated fit.
  await page.waitForFunction(() => window.__store.getState().nodes[0]?.measured?.height);
  await page.waitForTimeout(600);
  await page.evaluate(() => document.fonts.ready);
  await checkScroll('Note and citation source', card.locator('.markdown-body p').first(), [...material(), card.locator('[data-recall-source]')]);
  await seed('markdown', { question: prose }, { height: 120 });
  await card.locator('[data-content-body]').dblclick();
  const markdownEditor = card.locator('[data-markdown-editor]');
  await checkScroll('Note editor at minimum height', markdownEditor.locator('textarea'),
    [...material(), markdownEditor.getByRole('button', { name: '保存' }), markdownEditor.getByRole('button', { name: '取消' })]);
  await markdownEditor.getByRole('button', { name: '取消' }).click();

  await seed('link', { question: prose, linkTitle: 'Snapshot title', linkUrl: 'https://example.org', linkFetchedAt: '2026-11-01' });
  await checkScroll('Link title and capture date', card.locator('[data-content-body]'),
    [...material(), card.getByText('Snapshot title', { exact: true }), card.getByText(/2026-11-01/)]);

  await seed('file', { attachments: [attachment('Fixture.txt', 'text/plain', prose)] });
  await checkScroll('Plain text', card.locator('[data-file-text-preview]'), file());

  await seed('file', { attachments: [imported] });
  const frame = card.locator('[data-content-body] iframe');
  const originalPage = frame.contentFrame();
  const heading = originalPage.getByRole('heading', { name: '两条路线的停留点' });
  await heading.waitFor();
  assert.equal(await heading.evaluate(el => getComputedStyle(el).color), 'rgb(55, 105, 81)');
  assert.deepEqual(await originalPage.getByRole('columnheader').allTextContents(), ['路线', '观察点', '遮蔽物']);
  assert.ok(await originalPage.getByRole('table').evaluate(el => el.getBoundingClientRect().right <= el.ownerDocument.documentElement.clientWidth + 1));
  await checkScroll('Imported HTML layout and file header', frame, file());
  await card.locator('[data-content-body]').evaluate(el => { el.scrollTop = 0; });
  await heading.dblclick();
  await page.locator('[data-reader-body]').frameLocator('iframe').getByRole('cell', { name: '桥下长椅' }).waitFor();
  await page.locator('[data-material-reader-close]').click();
  await page.evaluate(() => {
    const { id, data } = window.__store.getState().nodes[0];
    window.__store.getState().setAttachmentData(id, data.attachments[0].id, { content: '<h1>Updated source</h1>' });
  });
  await originalPage.getByRole('heading', { name: 'Updated source' }).waitFor();
  await seed('link', { question: 'Saved extraction', linkTitle: 'Routes', linkSnapshotHtml: original, linkUrl: 'https://example.org/routes' });
  await heading.waitFor();
  await checkScroll('Saved HTML snapshot', frame, [...material(), card.getByText('Routes', { exact: true })]);

  const pair = ['First.txt', 'Second.txt'].map(name => attachment(name, 'text/plain', prose));
  await seed('file', { attachments: pair }, { height: 180 });
  for (const item of pair) {
    await checkScroll(`Multiple attachments: ${item.name}`, card.locator(`[data-file-text-preview="${item.id}"]`),
      [...material(), ...pair.map(header => card.locator(`[data-file-header="${header.id}"]`))]);
  }

  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 200; canvas.height = 800;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await seed('file', { attachments: [{ ...attachment('Fixture.png', 'image/png', image), extractedText: prose }] });
  await checkScroll('Image and extraction action', card.locator('img'), [...file(), card.locator('[data-extract-toggle]')]);
  await card.locator('[data-extract-toggle]').click();
  const extraction = card.locator('[data-extraction-editor]');
  await checkScroll('Extraction editor actions', extraction.locator('textarea'), [...file(), extraction.getByRole('button', { name: '保存' })]);
  await extraction.getByRole('button', { name: '取消' }).click();

  const pdfFile = attachment('Fixture.pdf', 'application/pdf', Buffer.from(await pdf.save()).toString('base64'));
  // The fixed save action is only shown when there is a pending annotation.
  await seed('file', { attachments: [{ ...pdfFile, pdfAnnotations: [
    { id: 'pending', page: 1, kind: 'highlight', rects: [[.2, .3, .3, .04]], color: '#ffdf00' },
  ] }] }, { height: 120 });
  await checkScroll('PDF pages, modes and save action', card.locator('[data-pdf-page]').first(),
    [...file(), card.locator('.pdf-document-toolbar'), card.locator('[data-pdf-save]')]);

  await seed('file', { attachments: [attachment('Fixture.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx.buffer.toString('base64'))] },
    { height: 420 });
  await checkScroll('DOCX reading pages', card.locator('[data-office-preview] [data-pdf-page]').first(), file());
  await checkPaper('DOCX card', card);

  await seed('markdown', { question: prose }, { height: null });
  await checkScroll('Automatic note height', card.locator('.markdown-body p').first(), material());
  await checkNaturalHeight(400);
  await checkScrollbar('Markdown', 10);
  await checkIndependentScrollbars();
  await seed('file', { attachments: [pdfFile] }, { height: null });
  await checkScroll('Automatic PDF height', card.locator('[data-pdf-page]').first(), [...file(), card.locator('.pdf-document-toolbar')]);
  await checkNaturalHeight(520);
  await checkPaper('PDF card', card);
  await checkScrollbar('PDF', 12);
  await checkPaper('PDF card after drag', card);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setReaderMode('dock');
    ui.setReaderWidth(500);
    ui.setReaderNodeId('scroll-test', { attachmentId: 'Fixture.pdf' });
  });
  await checkPaper('Docked PDF', page.locator('[data-reader-body]'));
  console.log('PASS paper and native scrollbars share the same right inset');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
