// Real reading-surface regressions, with isolated canvas and network fixtures.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce' });
page.setDefaultTimeout(12000);
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404 }));
await page.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

async function fixture(id, response, active = true) {
  await page.evaluate(({ id, response }) => {
    const data = { question: 'Question', response, responses: [response], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: 45, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [],
      includedAttachmentIds: [], roleMode: 'inherit', detailLevel: 'full' };
    const nodes = [{ id, type: 'thought', position: { x: 100, y: 100 }, width: 560, data }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, { id, response });
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const card = page.locator(`.react-flow__node[data-id="${id}"]`);
  const pen = card.locator('[data-highlighter-toggle]');
  await pen.waitFor({ state: 'visible' });
  if (await pen.getAttribute('aria-pressed') === 'true') await pen.click();
  if (active) await pen.click();
  const answer = card.locator('[data-conversation-answer]');
  await answer.waitFor({ state: 'visible' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await pen.getAttribute('aria-pressed'), String(active), `${id}: initial pen state`);
  return { card, answer };
}

async function selectText(surface, text) {
  await surface.evaluate((element, selectedText) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = []; let node;
    while ((node = walker.nextNode())) nodes.push(node);
    const whole = nodes.map(item => item.textContent).join('');
    const start = whole.indexOf(selectedText);
    if (start < 0) throw new Error(`Missing text: ${selectedText}; got ${whole}`);
    const locate = (offset, startPoint = false) => {
      for (const item of nodes) {
        if (offset < item.textContent.length || (!startPoint && offset === item.textContent.length)) return [item, offset];
        offset -= item.textContent.length;
      }
      throw new Error('Invalid selection');
    };
    const range = document.createRange();
    range.setStart(...locate(start, true)); range.setEnd(...locate(start + selectedText.length));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    range.endContainer.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
  }, text);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function selectBetween(surface, first, last) {
  const selected = await surface.evaluate((element, { first, last }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = []; let node;
    while ((node = walker.nextNode())) nodes.push(node);
    const start = nodes.find(item => item.textContent.includes(first));
    const end = nodes.find(item => item.textContent.includes(last));
    if (!start || !end) throw new Error('Missing range boundary');
    const range = document.createRange();
    range.setStart(start, start.textContent.indexOf(first));
    range.setEnd(end, end.textContent.indexOf(last) + last.length);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    end.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    return text;
  }, { first, last });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return selected;
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5173', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setCanvasDetail('full');
  });
  {
    const label = '其他工程辅助文件';
    const source = `说明里也有${label}。\n\n\`\`\`\nproject/\n├── tests/\n└── ${label}\n\`\`\`\n\n已同步调整。`;
    const { card, answer } = await fixture('directory', source, false);
    await page.evaluate(async () => {
      (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
      await window.__rf.setViewport({ x: 0, y: 0, zoom: 1.25 }, { duration: 0 });
      await document.fonts.ready;
    });
    await page.waitForTimeout(300);
    const pen = card.locator('[data-highlighter-toggle]');
    const block = answer.locator('pre');
    const code = await block.innerText();
    const drag = await block.locator('code').evaluate((element, text) => {
      const node = element.firstChild;
      const start = node.data.indexOf(text);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const rect = range.getBoundingClientRect();
      return { x1: rect.left + 1, x2: rect.right - 1, y: rect.top + rect.height / 2 };
    }, label);
    await page.mouse.move(drag.x1, drag.y);
    await page.mouse.down();
    await page.mouse.move(drag.x2, drag.y, { steps: 12 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => getSelection().toString()), label);
    assert.equal(await answer.locator('mark').count(), 0);
    await pen.click();
    assert.deepEqual(await block.locator('mark.highlight-mark').allTextContents(), [label]);
    assert.equal(await answer.locator('p mark').count(), 0, 'Code ink stays out of matching prose');
    assert.equal(await pen.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => getSelection().toString()), '');
    assert.equal(await block.innerText(), code, 'Copy code still reads the unmodified directory tree');
    const tick = card.locator('[data-ruler-kind="highlight"]');
    assert.equal(await tick.count(), 1);
    await mkdir('local-tests/highlighter', { recursive: true });
    await page.screenshot({ path: 'local-tests/highlighter/directory.png' });
    await tick.press('Enter');
    assert.equal(await page.evaluate(() => [...CSS.highlights.get('ruler-destination')].filter(
      range => range.startContainer.parentElement.closest('pre')).join('')), label);
    await selectText(answer.locator('p').first(), label);
    assert.equal(await tick.count(), 2);
    assert.equal(await answer.locator('p mark').count(), 1);
    await answer.evaluate(element => {
      const range = document.createRange();
      range.setStart(element.querySelector('pre mark').firstChild, 0);
      const end = element.querySelector('p:last-child');
      range.setEnd(end, 0);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      end.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    assert.equal(await block.locator('mark').count(), 0);
    assert.equal(await answer.locator('p mark').count(), 1, 'Removing the code mark leaves matching prose intact');
    await page.evaluate(() => window.__store.getState().undo());
    await block.locator('mark').waitFor();
    assert.equal(await tick.count(), 2);
    await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light'));
    console.log('PASS select the last line of a directory tree, click the pen once, locate, remove and undo');
  }
  {
    const { card, answer } = await fixture('long-line', '```\n' + 'prefix_'.repeat(60) + 'lastWord\n```');
    const pre = answer.locator('pre');
    await page.waitForTimeout(300);
    await pre.evaluate(pre => { pre.scrollLeft = pre.scrollWidth; });
    for (const expected of [1, 0]) {
      const scroll = await pre.evaluate(pre => pre.scrollLeft);
      assert.ok(scroll > 0);
      await selectText(pre, 'lastWord');
      assert.equal(await pre.locator('mark').count(), expected);
      assert.equal(await pre.evaluate(pre => pre.scrollLeft), scroll, 'Keep the marked column in view');
      if (expected) {
        await pre.evaluate(pre => { pre.scrollLeft = 0; });
        await card.locator('[data-ruler-kind="highlight"]').press('Enter');
        assert.equal(await pre.evaluate(pre => {
          const block = pre.getBoundingClientRect(), word = pre.querySelector('mark').getBoundingClientRect();
          return block.left <= word.left && word.right <= block.right;
        }), true, 'A ruler jump reveals the marked column');
      }
    }
    console.log('PASS adding and removing the only highlight preserves horizontal code scroll');
  }
  {
    const { card, answer } = await fixture('instruction', 'Follow-up text', false);
    await page.evaluate(() => window.__store.setState(({ nodes }) => ({ nodes: nodes.map(node => ({
      ...node, data: { ...node.data, promptVersions: ['v1'], promptGuidance: [{
        id: 'queued', target: { versionKey: 'v1' }, text: 'Question with **Follow-up** text', attachments: [], receivedAt: '2026-01-01',
      }] },
    })) })));
    const guide = card.locator('[data-prompt-guidance-turn="queued"]');
    await selectText(guide, 'Question');
    await card.locator('[data-highlighter-toggle]').click();
    assert.deepEqual(await guide.locator('mark').allTextContents(), ['Question']);
    assert.equal(await card.locator('[data-conversation-question] mark').count(), 0);
    assert.equal(await answer.locator('mark').count(), 0);
    await card.locator('[data-ruler-kind="highlight"]').press('Enter');
    assert.equal(await guide.evaluate(element => element.contains([...CSS.highlights.get('ruler-destination')][0].startContainer)), true);
    console.log('PASS a queued follow-up keeps its own mark and ruler destination');
  }
  const cases = [
    { id: 'plain', response: '普通文字能够正常划选。', text: '文字能够' },
    { id: 'bold', response: 'Before **important words** after.', text: 'important' },
    { id: 'cross-bold', response: 'Before **important words** after.', text: 'Before important words after' },
    { id: 'link', response: 'Before [linked phrase](https://example.com) after.', text: 'linked', link: true },
    { id: 'cross-link', response: 'Before [linked phrase](https://example.com) after.', text: 'Before linked phrase after', link: true },
    { id: 'entity', response: 'Before A &amp; B after.', text: 'A & B' },
    { id: 'named-entity', response: 'Before A &copy; B after.', text: 'A © B', fallback: true },
    { id: 'escaped-text', response: 'Before A \\* B after.', text: 'A * B', fallback: true },
    { id: 'raw-html', response: 'Before <em>raw text</em> after.', text: 'Before raw text after', fallback: true },
    { id: 'inline-code', response: 'Before `inline code` after.', text: 'inline' },
    { id: 'fenced-code', response: '```js\nconst answer = 42;\n  return answer;\n```', text: 'answer = 42;\n  return answer;' },
    { id: 'list', response: '- First item\n- Second item', text: 'First item\nSecond item' },
  ];
  for (const test of cases) {
    const { answer } = await fixture('shared', test.response);
    const before = await answer.textContent();
    await selectText(answer, test.text);
    const expectedText = test.text.replace(/\s+/g, ' ').trim();
    const result = await page.evaluate(async ({ id, source }) => {
      const node = window.__store.getState().nodes.find(item => item.id === id);
      const { highlightFoundIn, pruneHighlights } = await import('/src/lib/highlight-match.ts');
      const { referenceBlockContent } = await import('/src/store/context-builder.ts');
      return { highlights: node.data.highlights, found: highlightFoundIn(source, node.data.highlights[0]?.text ?? ''),
        retained: pruneHighlights(node.data.highlights, source).length,
        context: referenceBlockContent({ source: node, edge: { id: 'ref', source: id, target: 'target' } }) };
    }, { id: 'shared', source: test.response });
    assert.deepEqual(result.highlights.map(item => item.text), [expectedText], `${test.id}: selection saved`);
    const visible = (await answer.locator('mark.highlight-mark').allTextContents()).join('');
    if (test.id === 'fenced-code') assert.equal(visible, test.text, 'Code ink includes the original indentation');
    assert.equal(visible.replace(/\s+/g, ''), expectedText.replace(/\s+/g, ''), `${test.id}: selection visible`);
    assert.equal(await answer.textContent(), before, `${test.id}: original rendered text preserved`);
    assert.equal(result.found, true, `${test.id}: source match`);
    assert.equal(result.retained, 1, `${test.id}: retained after editing`);
    assert.match(result.context, /\[Important\].*\[\/Important\]/s, `${test.id}: tagged for downstream context`);
    if (test.fallback) assert.ok(result.context.includes(`[Important] ${expectedText} [/Important]`), `${test.id}: exact passage reaches context`);
    if (test.link) assert.equal(await answer.locator('a').getAttribute('href'), 'https://example.com');
    await selectText(answer, test.text);
    assert.equal(await answer.locator('mark.highlight-mark').count(), 0, `${test.id}: selecting the full passage again removes all its fragments`);
    assert.equal(await answer.textContent(), before);
  }
  console.log(`PASS ${cases.length} formatted text cases preserve rendering, saved marks and downstream tagging`);

  for (const test of [
    { id: 'table', response: '| First cell | Second cell |\n| --- | --- |\n| A | B |', first: 'First cell', last: 'Second cell', visible: 'FirstcellSecondcell' },
    { id: 'cross-code', response: 'Before text\n\n```js\nconst answer = 42;\n```\n\nAfter text', first: 'Before text', last: 'After text', visible: 'Beforetextconstanswer=42;Aftertext' },
    { id: 'only-code', response: '```js\nconst answer = 42;\n```', first: 'const', last: '42', visible: 'constanswer=42' },
  ]) {
    const { card, answer } = await fixture('shared', test.response);
    const before = await answer.textContent();
    const selected = await selectBetween(answer, test.first, test.last);
    await card.locator('[data-overview-ruler-mark]').first().press('Enter');
    const located = await page.evaluate(() => [...CSS.highlights.get('ruler-destination')].map(range => range.toString()).join(''));
    assert.equal(located.replace(/\s+/g, ''), test.visible, `${test.id}: ruler feedback matches the marked text`);
    const result = await page.evaluate(async ({ id, source }) => {
      const node = window.__store.getState().nodes.find(item => item.id === id);
      const { highlightFoundIn } = await import('/src/lib/highlight-match.ts');
      const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
      const html = await renderNodeReadingHtml(node, false, { embed: async () => {} });
      const exported = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-reading-answer]');
      return { saved: node.data.highlights.map(item => item.text), found: highlightFoundIn(source, node.data.highlights[0]?.text ?? ''),
        exportedInk: [...exported.querySelectorAll('mark')].map(mark => mark.textContent).join('').replace(/\s+/g, ''),
        exportedAnchor: !!exported.querySelector('[data-ruler-target]') };
    }, { id: 'shared', source: test.response });
    assert.deepEqual(result.saved, [selected]);
    assert.equal(result.found, true, `${test.id}: source match`);
    assert.equal(result.exportedAnchor, true, `${test.id}: offline ruler target`);
    assert.equal(result.exportedInk, test.visible, `${test.id}: exported ink matches the reading surface`);
    assert.equal((await answer.locator('mark.highlight-mark').allTextContents()).join('').replace(/\s+/g, ''), test.visible);
    if (test.id !== 'table') {
      assert.equal(await answer.locator('pre mark.highlight-mark').evaluateAll(marks =>
        marks.length > 1 && marks.every(mark => getComputedStyle(mark).paddingInline === '0px')), true);
    }
    assert.equal(await answer.textContent(), before, `${test.id}: original rendering preserved`);
    await selectBetween(answer, test.first, test.last);
    assert.equal(await answer.locator('mark.highlight-mark').count(), 0);
    assert.equal(await card.locator('[data-ruler-kind="highlight"]').count(), 0);
  }
  console.log('PASS cross-cell and cross-code selections preserve table and code rendering');

  const { card, answer } = await fixture('mouse-link', 'Before [linked phrase](https://example.com) after.');
  await page.waitForTimeout(300);
  assert.equal(await answer.locator('a').evaluate(element => getComputedStyle(element).pointerEvents), 'none');
  const drag = await answer.locator('a').evaluate(element => {
    const range = document.createRange(); range.setStart(element.firstChild, 0); range.setEnd(element.firstChild, 6);
    const rect = range.getBoundingClientRect(); return { x1: rect.left + 1, x2: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(drag.x1, drag.y); await page.mouse.down();
  await page.mouse.move(drag.x2, drag.y, { steps: 12 }); await page.mouse.up();
  await page.waitForFunction(() => window.__store.getState().nodes.find(node => node.id === 'mouse-link').data.highlights.length === 1);
  assert.equal(await answer.locator('a mark.highlight-mark').textContent(), 'linked');
  assert.equal(await card.locator('[data-highlighter-toggle]').getAttribute('aria-pressed'), 'true');
  await mkdir('local-tests/highlighter', { recursive: true });
  await page.screenshot({ path: 'local-tests/highlighter/markdown-link.png' });
  await card.locator('[data-highlighter-toggle]').click();
  assert.notEqual(await answer.locator('a').evaluate(element => getComputedStyle(element).pointerEvents), 'none');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log('PASS mouse drag starts inside a link and normal link interaction returns when the pen closes');
} finally {
  await browser.close();
}
