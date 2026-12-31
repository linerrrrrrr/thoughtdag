// Cross-surface Markdown node edits, draft boundaries, responsive actions and read-only exports.
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { checkProseEditor, readingColumn } from './fixtures/editor-presentation.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1500, height: 760 } });
const page = await context.newPage();
const errors = [];
const writes = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', route => {
  if (route.request().method() !== 'POST') return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  writes.push(route.request().url());
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const fixture = (id, stepKind, question, extra = {}) => ({
  id, type: 'thought', position: { x: 0, y: 0 }, selected: true,
  data: { stepKind, question, response: '', responses: [], responseIndex: 0, isCollapsed: false, isEditing: false,
    isEditingResponse: false, isLoading: false, tokenCount: 0, highlights: [], highlightMode: 'tag',
    attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], ...extra },
});
const install = async (nodes, edges = []) => {
  await page.evaluate(({ nodes, edges }) => {
    window.__store.getState().setNodes(nodes);
    window.__store.getState().setEdges(edges);
    window.__store.getState().setSelectedNodeId('note-test');
    window.__ui.getState().setPanelOpen(false);
    window.__rf.setViewport({ x: 120, y: 120, zoom: 1 }, { duration: 0 });
  }, { nodes, edges });
};
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const current = id => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
const outside = () => page.mouse.click(700, 710);
const check = name => console.log(`PASS ${name}`);

try {
  const output = 'local-tests/reader-markdown-edit';
  await mkdir(output, { recursive: true });
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5189', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(() => { window.__ui.getState().setTutorialOpen(false); window.__ui.getState().setReleaseNotesOpen(false); window.__ui.getState().setCanvasDetail('full'); });

  const child = fixture('child', undefined, 'Next question');
  child.position = { x: 650, y: 0 };
  const card = node('note-test');
  const canvasSurface = card.locator('[data-markdown-edit-surface]');
  const canvasInput = card.locator('[data-markdown-editor] textarea');
  const sizedMarkdown = (question, width = 500, height = 320) => ({ ...fixture('note-test', 'markdown', question),
    width, height, style: { width, height } });
  const blankPoint = () => canvasSurface.evaluate(surface => {
    const body = surface.querySelector('.material-content');
    const rect = body.getBoundingClientRect();
    const x = rect.left + rect.width * .7, y = rect.bottom - 24;
    const markdown = body.querySelector('.markdown-body');
    const hit = document.elementFromPoint(x, y);
    if (!markdown || y <= markdown.getBoundingClientRect().bottom || !body.contains(hit)) throw new Error('Expected visible blank paper below the note');
    const frame = surface.getBoundingClientRect();
    return { x: x - frame.left, y: y - frame.top };
  });
  await install([sizedMarkdown('', 280, 200)]);
  await canvasInput.press('Escape');
  // Initial selection can finish a camera animation after the empty editor
  // closes. Wait for stable node geometry before using a screen coordinate.
  await waitForInitialCamera(page);
  const blank = await blankPoint();
  await canvasSurface.click({ position: blank });
  assert.equal(await canvasInput.count(), 0, 'One click selects the canvas Markdown node');
  await canvasSurface.dblclick({ position: blank });
  assert.equal(await canvasInput.inputValue(), '');
  assert.equal(await canvasInput.evaluate(el => el === document.activeElement), true);
  const canvasFooter = card.locator('[data-markdown-editor] .editor-actions');
  const draftStatus = canvasFooter.getByRole('status');
  assert.equal(await draftStatus.textContent(), '');
  const cleanHeight = (await canvasFooter.boundingBox()).height;
  await canvasInput.fill('Empty note draft');
  assert.equal(await draftStatus.innerText(), '未保存');
  assert.equal((await canvasFooter.boundingBox()).height, cleanHeight, 'A draft keeps the narrow footer on one row');
  await draftStatus.getByText('未保存').hover();
  const hint = page.getByRole('tooltip');
  await hint.waitFor();
  assert.match(await hint.innerText(), /保留草稿.*Esc.*放弃/);
  await canvasInput.fill('');
  assert.equal(await draftStatus.textContent(), '', 'Returning to the original text clears the indicator');
  await canvasInput.fill('Empty note draft');
  await outside();
  await canvasSurface.press('Enter');
  assert.equal(await canvasInput.inputValue(), 'Empty note draft');
  assert.equal(await draftStatus.innerText(), '未保存');
  const language = lang => page.evaluate(async lang => (await import('/src/i18n/index.ts')).useI18n.getState().setLang(lang), lang);
  await language('en');
  await install([sizedMarkdown('', 160, 120)]);
  const cancel = canvasFooter.getByRole('button', { name: 'Cancel' });
  const saveAction = canvasFooter.getByRole('button', { name: 'Save' });
  assert.equal(await draftStatus.textContent(), 'Unsaved');
  assert.equal((await cancel.boundingBox()).y, (await saveAction.boundingBox()).y);
  assert.ok(await canvasInput.evaluate(el => el.clientHeight >= parseFloat(getComputedStyle(el).lineHeight)));
  await canvasInput.press('Tab');
  assert.equal(await cancel.evaluate(el => el === document.activeElement), true);
  await hint.waitFor();
  assert.match(await hint.innerText(), /Esc/);
  await page.keyboard.press('Escape');
  await language('zh');
  assert.equal(await canvasSurface.getAttribute('aria-label'), '编辑 Markdown 节点');
  check('a blank, resized canvas Markdown node opens from empty paper and resumes a draft from the keyboard');
  check('the draft indicator leaves room for both actions and a line of text at 160 × 120');

  const markdownEditor = node('note-test').locator('[data-markdown-editor]');
  await page.evaluate(() => { window.__testRerunCount = 0; window.__store.setState({ rerunNode: async () => { window.__testRerunCount++; } }); });
  const source = '# **Reading** and [recall](https://example.org)\n\nSaved paragraph.\n\n| ID | Item |\n| --- | --- |\n| B1 | Example |';
  const nextText = '# *Reading* revisited\n\nA new paragraph.';
  const markedNote = sizedMarkdown(source);
  markedNote.data.highlights = [{ id: 'retained', text: 'paragraph' }, { id: 'removed', text: 'Saved' }];
  await install([child,
    { ...fixture('named-note', 'markdown', '# First line', { displayName: 'My **own** title' }), position: { x: 0, y: 850 } },
    markedNote],
    [{ id: 'note-edge', source: 'note-test', target: 'child' }]);
  const canvasColumn = await readingColumn(card.locator('.material-preview .markdown-body'));
  await card.locator('td').first().dblclick();
  assert.equal(await canvasInput.inputValue(), source);
  const canvasPresentation = await checkProseEditor(canvasInput, canvasColumn);
  const cancelBox = await markdownEditor.locator('[data-editor-action="cancel"]').boundingBox();
  const saveBox = await markdownEditor.locator('[data-editor-action="save"]').boundingBox();
  assert.ok(Math.abs(cancelBox.y - saveBox.y) <= 1, 'Cancel and Save stay on the same row');
  await card.screenshot({ path: `${output}/canvas-markdown.png` });
  await canvasInput.press('Escape');
  await canvasSurface.dblclick({ position: await blankPoint() });
  await page.keyboard.insertText(' Appended');
  assert.equal(await canvasInput.inputValue(), source + ' Appended');
  await canvasInput.press('Escape');
  assert.equal(await card.locator('[data-markdown-edit]').count(), 0);
  await page.evaluate(() => window.__ui.getState().setReaderMode('dock'));
  await card.locator('.material-header .material-label').dblclick();
  await page.locator('[data-reader-docked]').waitFor();
  assert.equal(await canvasInput.count(), 0, 'The header opens the reader while double-clicking the body edits in place');
  await page.locator('[data-material-reader-close]').click();
  await page.locator('[data-material-reader]').waitFor({ state: 'detached' });
  await clickNodeAction(card, '[data-open-export-reader]');
  assert.equal(await canvasInput.count(), 0);
  const reader = page.locator('[data-material-reader]');
  const markdownSurface = reader.locator('[data-reader-body][data-markdown-edit-surface]');
  const readerEditor = reader.locator('[data-reader-markdown-editor]');
  const markdownInput = readerEditor.getByRole('textbox');
  const title = reader.locator('.reader-heading-name');
  assert.equal(await title.innerText(), 'Reading and recall');
  assert.equal(await reader.locator('[data-reader-markdown-edit]').count(), 0);
  await markdownSurface.locator('td').first().waitFor();
  const line = await markdownSurface.locator('p').first().evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(line.left, line.y);
  await page.mouse.down();
  await page.mouse.move(line.right, line.y, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-reader-clip-markdown]').waitFor();
  assert.match(await page.evaluate(() => window.getSelection().toString()), /Saved paragraph\./);
  assert.equal(await markdownInput.count(), 0);
  await page.keyboard.press('Escape');
  const readerBox = await markdownSurface.boundingBox();
  const tableBox = await markdownSurface.locator('table').boundingBox();
  const blankY = readerBox.y + readerBox.height - 30;
  assert.ok(blankY > tableBox.y + tableBox.height);
  const readerColumn = await readingColumn(markdownSurface.locator('[data-reader-highlight-content]').first());
  await page.mouse.click(readerBox.x + readerBox.width * .75, blankY);
  assert.deepEqual(await checkProseEditor(markdownInput, readerColumn), canvasPresentation);
  await reader.screenshot({ path: `${output}/reader-markdown.png` });
  check('Markdown node editors keep the reading column and share one focus treatment across the canvas and reader');
  await page.keyboard.insertText(' Appended');
  assert.equal(await markdownInput.inputValue(), source + ' Appended');
  await markdownInput.fill(nextText);
  await markdownInput.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await markdownInput.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.equal(await markdownInput.inputValue(), nextText);
  assert.equal(await title.innerText(), 'Reading and recall');
  await markdownInput.press('Escape');
  await page.waitForFunction(() => document.activeElement?.matches('[data-reader-body][data-markdown-edit-surface]'));
  assert.equal((await current('note-test')).question, source);
  await markdownSurface.press('Enter');
  assert.equal(await markdownInput.inputValue(), nextText);
  await markdownInput.fill('');
  await reader.locator('.reader-heading-art').click();
  await reader.locator('[data-material-reader-close]').click();
  await page.evaluate(() => window.__rf.setViewport({ x: 120, y: 120, zoom: 1 }, {duration: 0}));
  await canvasSurface.dblclick();
  assert.equal(await markdownEditor.locator('textarea').inputValue(), '');
  assert.equal(await draftStatus.innerText(), '未保存', 'An empty draft still differs from a saved note');
  await markdownEditor.locator('textarea').fill('Draft from the canvas');
  await outside();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('note-test'));
  await markdownSurface.locator('td').first().click();
  assert.equal(await markdownInput.inputValue(), 'Draft from the canvas');
  await reader.locator('[data-reader-markdown-footer]').getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await markdownSurface.getAttribute('aria-label'), '编辑 Markdown 节点');
  assert.equal((await current('note-test')).question, source);
  assert.equal(await page.evaluate(() => window.__testRerunCount), 0);
  assert.deepEqual((await current('note-test')).highlights.map(mark => mark.id), ['retained', 'removed']);
  await markdownSurface.click();
  await markdownInput.fill(nextText);
  await reader.locator('[data-reader-markdown-footer]').getByRole('button', { name: '保存', exact: true }).click();
  assert.equal((await current('note-test')).question, nextText);
  assert.deepEqual((await current('note-test')).highlights.map(mark => mark.id), ['retained']);
  assert.equal(await title.innerText(), 'Reading revisited');
  assert.equal(await page.evaluate(() => window.__testRerunCount), 0);
  await title.click();
  const menu = reader.locator('[data-reader-material-menu]');
  assert.equal(await menu.locator('[aria-current=true]').innerText(), 'Reading revisited');
  await menu.getByRole('button', { name: 'My own title', exact: true }).click();
  assert.equal(await title.innerText(), 'My own title');
  await markdownSurface.click();
  await markdownInput.fill('# Replaced heading');
  await markdownInput.press('Control+Enter');
  assert.equal((await current('named-note')).question, '# Replaced heading');
  assert.equal(await title.innerText(), 'My own title');
  check('reader Markdown node drafts survive Escape, empty edits, closing and switching surfaces; save preserves names without sending downstream questions');

  await page.evaluate(() => window.__ui.getState().setReaderWidth(380));
  const save = reader.locator('[data-reader-markdown-footer]').getByRole('button', { name: '保存', exact: true });
  for (const viewport of [{ width: 1500, height: 650 }, { width: 390, height: 570 }]) {
    await page.setViewportSize(viewport);
    await markdownSurface.click();
    await markdownInput.fill('UNSAVED-DRAFT-ONLY\n' + 'Long editable paragraph.\n'.repeat(120));
    await markdownInput.evaluate(textarea => { textarea.scrollTop = textarea.scrollHeight; });
    assert.equal(await reader.locator('[data-reader-follow-up-bar]').count(), 0);
    const box = await save.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
    await markdownInput.press('Tab');
    assert.equal(await reader.locator('[data-reader-markdown-footer]').evaluate(el => el.contains(document.activeElement)), true);
    await page.keyboard.press('Escape');
    assert.equal(await markdownSurface.getAttribute('aria-label'), '继续编辑');
    assert.equal((await current('named-note')).question, '# Replaced heading');
  }
  check('long Markdown nodes keep their edit actions in view in a narrow dock and a mobile reader; Tab includes the footer');
  await title.click();
  await menu.getByRole('button', { name: 'Reading revisited', exact: true }).click();
  assert.equal(await markdownSurface.getAttribute('aria-label'), '编辑 Markdown 节点');
  await title.click();
  await menu.getByRole('button', { name: 'My own title', exact: true }).click();
  await markdownSurface.click();
  assert.ok((await markdownInput.inputValue()).startsWith('UNSAVED-DRAFT-ONLY'));

  const exportCanvas = () => page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    const state = window.__store.getState();
    return buildCanvasHtml('Note review', state.nodes, state.edges);
  });
  const offline = await context.newPage();
  const offlineReader = offline.locator('[data-material-reader]');
  for (const expected of ['Replaced heading', '这里还没有可读内容。']) {
    if (expected !== 'Replaced heading') {
      await markdownInput.fill('');
      await save.click();
      await page.setViewportSize({ width: 1500, height: 650 });
      await markdownSurface.click();
      await markdownInput.fill('UNSAVED-DRAFT-ONLY');
    }
    const exportHTML = await exportCanvas();
    assert.ok(!exportHTML.includes('UNSAVED-DRAFT-ONLY'));
    await offline.setContent(exportHTML);
    await offlineReader.locator('[data-reader-body]').waitFor();
    assert.ok((await offlineReader.innerText()).includes(expected));
    assert.equal(await offlineReader.locator('.reader-heading-detail').innerText(), 'Markdown 节点');
    assert.equal(await offline.locator('[data-markdown-edit-surface], [data-reader-markdown-editor], [data-reader-markdown-footer]').count(), 0);
  }
  await offline.close();
  check('exporting during an edit includes only the saved Markdown node and read-only reader controls');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await page.setViewportSize({ width: 1500, height: 760 });
  const longSource = Array.from({ length: 48 }, (_, i) =>
    '**Passage ' + (i + 1) + '** — ' + 'Reading material with wrapping. '.repeat(3) + '[Reference](https://example.org/' + 'long-path/'.repeat(i < 23 ? 24 : 1) + ')').join('\n\n');
  await install([sizedMarkdown(longSource)]);
  const marker = 'Passage 24';
  const cardMark = card.getByText(marker, { exact: true });
  const markInset = el => {
    const port = el.closest('[data-reader-body], .material-preview').getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(el);
    const line = range.getBoundingClientRect();
    return { y: (line.top + line.height / 2 - port.top) / port.height, height: port.height };
  };
  await cardMark.evaluate(el => {
    const port = el.closest('.material-preview');
    port.scrollTop += el.getBoundingClientRect().top - port.getBoundingClientRect().top - 6;
  });
  const cardLine = await cardMark.evaluate(markInset);
  await cardMark.dblclick();
  const offset = await canvasInput.evaluate(el => el.selectionStart);
  assert.ok(offset >= longSource.indexOf(marker) && offset <= longSource.indexOf(marker) + marker.length, 'Canvas double-click maps to the source word');
  await canvasInput.press('Escape');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('note-test'));
  const readerMark = markdownSurface.getByText(marker, { exact: true });
  await readerMark.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const dockLine = await readerMark.evaluate(markInset);
  assert.ok(Math.abs(cardLine.y - dockLine.y) * dockLine.height < 24, 'Dock opens at the same passage and inset: ' + JSON.stringify({cardLine, dockLine}));
  await page.evaluate(() => window.__ui.getState().setReaderWidth(640));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  const resizedLine = await readerMark.evaluate(markInset);
  assert.ok(Math.abs(dockLine.y - resizedLine.y) * resizedLine.height < 18, 'Changing the reader width preserves the same passage: ' + JSON.stringify({dockLine, resizedLine}));
  await readerMark.click();
  const readerOffset = await markdownInput.evaluate(el => el.selectionStart);
  assert.ok(readerOffset >= longSource.indexOf(marker) && readerOffset <= longSource.indexOf(marker) + marker.length);
  await markdownInput.evaluate((el, at) => el.setSelectionRange(at, at), longSource.indexOf('**' + marker));
  await page.keyboard.insertText('新增文字 ');
  await markdownInput.press('Control+Enter');
  assert.ok((await current('note-test')).question.includes('新增文字 **' + marker + '**'));
  // Let focus return to the port and its own scrollend fire before closing.
  // Saving must not recapture a wrapped link above the edited paragraph.
  await page.waitForFunction(() => document.activeElement?.matches('[data-reader-body]'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const readBack = await readerMark.evaluate(markInset);
  assert.ok(Math.abs(readBack.y - dockLine.y) * readBack.height < 18, 'Saving the reader source restores the original line');
  await reader.locator('[data-material-reader-close]').click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const back = await cardMark.evaluate(markInset);
  assert.ok(Math.abs(cardLine.y - back.y) * back.height < 20, 'Closing the resized reader restores the edited passage: ' + JSON.stringify({cardLine, readBack, back}));
  check('a named source passage and its reading inset survive editing and moving between the canvas and dock');

  const original = '原文第一段\n\n原文第二段\n\n原文第三段';
  const multiline = '第一轮\n先看正文。\n\n第二轮\n\n\n**第三轮**  \n补充示例。';
  const longDraft = multiline + '\n\n第四轮\n' + '这段文字会在当前行宽下自动换行。'.repeat(12) + '\n第五轮';
  const bottom = card.locator('[data-resize-edge="bottom"]');
  const toggleFit = async () => {
    // Stay away from the connection port at the midpoint of the edge.
    const box = await bottom.boundingBox();
    await page.mouse.dblclick(box.x + box.width * .3, box.y + box.height / 2);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const size = () => canvasInput.evaluate(input => {
    const shell = input.closest('.content-card');
    const { x, y, width } = shell.getBoundingClientRect();
    return { anchor: [x, y, width], height: shell.offsetHeight, overflow: input.scrollHeight - input.clientHeight,
      focused: document.activeElement === input, caret: input.selectionStart };
  });
  for (const fixed of [true, false]) {
    const note = fixed ? sizedMarkdown(original, 420, 180) : { ...fixture('note-test', 'markdown', original), width: 800 };
    await install([note]);
    await page.evaluate(() => window.__rf.setViewport({ x: 120, y: 80, zoom: .75 }, { duration: 0 }));
    await waitForInitialCamera(page);
    await canvasSurface.dblclick();
    await canvasInput.fill(longDraft);
    await canvasInput.press('Control+End');
    const before = await size();
    assert.ok(before.overflow > 0);
    await toggleFit();
    const fit = await size();
    assert.ok(fit.height > before.height && fit.overflow <= 1, JSON.stringify({ before, fit }));
    assert.deepEqual(fit.anchor, before.anchor);
    assert.ok(fit.focused && fit.caret === longDraft.length);
    await page.keyboard.press('Enter');
    assert.ok((await size()).height > fit.height, 'The final empty line fits without scrolling');
    await canvasInput.fill('简短草稿');
    assert.ok((await size()).height < fit.height, 'Fit also shrinks the editor');
    await canvasInput.fill(longDraft);
    await toggleFit();
    const restored = await size();
    assert.ok(Math.abs(restored.height - before.height) <= 1 && restored.overflow > 0);
    assert.equal(await canvasInput.inputValue(), longDraft);
    assert.equal((await current('note-test')).question, original, 'Resizing does not save a draft');
    if (fixed) await canvasInput.press('Escape');
  }
  check('double-clicking the bottom edge fits the current Markdown draft and restores fixed and automatic heights');

  await toggleFit();
  await canvasInput.fill(multiline);
  await canvasFooter.locator('[data-editor-action="save"]').click();
  assert.equal((await current('note-test')).question, multiline);
  const checkLines = async surface => {
    const lines = await surface.locator('p').evaluateAll(paragraphs => {
      const [first, middle, last] = paragraphs.map(p => p.getBoundingClientRect());
      return [first.height, middle.top - first.bottom, last.top - middle.bottom, last.height]
        .map(height => Math.round(height / middle.height * 100) / 100);
    });
    assert.deepEqual(lines, [2, 1, 2, 2], 'Single returns, blank lines and explicit Markdown breaks retain their line counts');
  };
  await checkLines(card.locator('.material-preview .markdown-body'));
  await clickNodeAction(card, '[data-open-export-reader]');
  await markdownSurface.waitFor();
  await checkLines(markdownSurface.locator('[data-reader-highlight-content]'));
  await markdownSurface.press('Enter');
  assert.equal(await markdownInput.inputValue(), multiline);
  check('saved Markdown lines agree on the canvas, in the reader and when reopened for editing');

  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  if (errors.length) console.error('Browser errors:', errors);
  console.error(await page.evaluate(() => ({
    nodes: window.__store.getState().nodes.map(n => n.id),
    viewport: window.__rf?.getViewport(),
    drafts: Object.keys(window.__ui.getState().drafts),
    note: document.querySelector('.react-flow__node[data-id="note-test"]')?.innerText,
    reader: document.querySelector('[data-material-reader]')?.innerText,
  })));
  throw error;
} finally {
  await browser.close();
}
