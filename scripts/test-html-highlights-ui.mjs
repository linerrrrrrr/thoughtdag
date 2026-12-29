// Original HTML pages have their own selection, focus, keyboard and paint trees.
import { openNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { expectPenCursor } from './fixtures/cursor.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

const article = `<!DOCTYPE html><html><head>
<style>
  body{font:18px/1.8 sans-serif;color:#19253b;background:white;padding:18px}
  h1{font-size:25px;margin:0}
  p,pre,table{margin:8px 0}
  pre{background:#f2f4f7;padding:10px;white-space:pre-wrap}
  #code, a {user-select:none}
  #compact{display:none}
  @media (max-width:420px){#short{display:none}#compact{display:block}}
  td{padding-right:12px}.hidden{display:none}
</style>
</head><body>
<h1>工程目录说明</h1>
<p id="intro">先阅读<strong>工程目录</strong>说明，再核对文件。</p>
<p>正文中的其他工程辅助文件</p>
<pre><code>├── 原始数据/
└── <span id="code">其他工程辅助文件</span></code></pre>
<table><tr><td>原始数据</td><td>逐日记录</td></tr></table>
<p><a href="https://example.test/link">参考链接</a>与<mark>原有标注</mark></p>
<p id="short">甲乙丙丁</p><p id="compact">甲乙丙丁</p>
<div data-reading-attachment="wrong" data-prompt-guidance-turn="wrong">跨行<span class="hidden">隐藏文字</span>内容<br>第二行</div>
<script>window.unsafe=true</script></body></html>`;
const extracted = '工程目录说明\n\n先阅读**工程目录**说明，再核对文件。\n\n正文中的其他工程辅助文件\n\n```\n├── 原始数据/\n└── 其他工程辅助文件\n```\n\n甲乙丙丁';
const deck = '<section class="slide"><h2>第一张</h2><p>图表说明</p></section><section class="slide"><h2>第二张</h2><p>次页重点</p></section>';

await withInteractionApp(async (page, settle) => {
  await page.evaluate(({ article, extracted, deck }) => {
    const base = { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, detailLevel: 'full',
      isCollapsed: false, isEditing: false, isLoading: false, isEditingResponse: false, highlights: [], attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], highlightMode: 'tag', tokenCount: 70 };
    const nodes = [
      { id: 'original', type: 'thought', width: 600, height: 750, position: { x: 110, y: 130 },
        data: { ...base, attachments: [{ id: 'sample', name: '目录说明.html', type: 'text/html', content: article, size: article.length, extractedText: extracted }] } },
      { id: 'snapshot', type: 'thought', width: 525, height: 580, position: { x: 770, y: 130 },
        data: { ...base, stepKind: 'link', linkTitle: '保存的网页', linkUrl: 'https://example.test', question: extracted,
          linkSnapshotHtml: article.replace('</body>', '<p>间隔段落</p>'.repeat(45) + '<p id="far">远处的批注</p>' + '<p>后续段落</p>'.repeat(20) + '</body>') } },
      { id: 'slides', type: 'thought', width: 525, height: 275, position: { x: 770, y: 735 },
        data: { ...base, attachments: [{ id: 'deck', name: '展示.htm', type: 'application/octet-stream', content: deck, size: deck.length }] } },
    ];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, { article, extracted, deck });
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const original = card('original'), snapshot = card('snapshot'), slides = card('slides');
  const reader = page.locator('[data-material-reader]');
  const excerpt = page.locator('[data-reader-clip-markdown]');
  const pen = surface => surface.locator('[data-highlighter-toggle]').first();
  const frame = surface => surface.locator('iframe[data-html-material]').first();
  const ink = surface => frame(surface).evaluate(el => Array.from(el.contentWindow.CSS.highlights.get('thoughtdag-ink') ?? [], r => r.toString()));
  const checked = async surface => (await pen(surface).getAttribute('aria-pressed')) === 'true';
  const marks = (id = 'original') => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.highlights, id);
  const history = async action => { await page.evaluate(action => window.__store.getState()[action](), action); await settle(); };
  const open = async (id, attachmentId) => {
    await page.evaluate(([id, attachmentId]) => {
      const ui = window.__ui.getState();
      ui.setReaderMode('full');
      ui.setReaderNodeId(id, attachmentId ? { attachmentId } : undefined);
    }, [id, attachmentId]);
    await settle();
  };

  // Native mouse events keep the drag inside scriptless frames. An injected
  // drag listener cannot run in a document with scripts disabled.
  const mouse = await page.context().newCDPSession(page);
  const drag = async (surface, css) => {
    const target = frame(surface);
    await target.contentFrame().locator(css).waitFor();
    const [x, y, right] = await target.evaluate((el, selector) => {
      const doc = el.contentDocument, range = doc.createRange();
      range.selectNodeContents(doc.querySelector(selector));
      const line = range.getBoundingClientRect(), box = el.getBoundingClientRect(), scale = box.width / el.offsetWidth;
      return [box.left + (line.left + 1) * scale, box.top + (line.top + line.height / 2) * scale, box.left + (line.right - 1) * scale];
    }, css);
    const send = (type, x, buttons) => mouse.send('Input.dispatchMouseEvent', {
      type, x, y, button: 'left', buttons, clickCount: 1,
    });
    await send('mouseMoved', x, 0);
    await send('mousePressed', x, 1);
    for (let i = 1; i <= 12; ++i) await send('mouseMoved', x + (right - x) * i / 12, 1);
    await send('mouseReleased', right, 0);
    await settle();
  };
  const select = async (target, css, end) => {
    await target.contentFrame().locator(css).waitFor();
    await target.evaluate((el, { css, end }) => {
      const doc = el.contentDocument, element = doc.querySelector(css);
      el.focus();
      const range = doc.createRange();
      range.selectNodeContents(element);
      if (end) range.setEnd(element.firstChild, end);
      const selection = doc.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      element.dispatchEvent(new el.contentWindow.MouseEvent('mouseup', { bubbles: true, button: 0 }));
    }, { css, end });
    await settle();
  };

  await pen(original).waitFor();
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 0, zoom: 0.92 }, { duration: 0 }));
  await waitForInitialCamera(page);
  const source = frame(original);
  assert.equal(await source.getAttribute('sandbox'), 'allow-same-origin');
  assert.equal(await source.contentFrame().locator('script').count(), 0);
  const code = source.contentFrame().locator('#code');
  const initialCursor = await code.evaluate(el => getComputedStyle(el).cursor);
  const documentBefore = await source.evaluateHandle(el => el.contentDocument);
  await drag(original, '#code');
  assert.equal(await source.evaluate(el => el.contentWindow.getSelection().toString()), '其他工程辅助文件');
  assert.equal((await marks()).length, 0);
  await pen(original).click();
  await settle();
  assert.equal(await checked(original), true);
  const tip = await expectPenCursor(code);
  assert.deepEqual((await marks()).map(m => [m.text, m.attachmentId, m.codeBlock]), [['其他工程辅助文件', 'sample', true]]);
  assert.deepEqual(await ink(original), ['其他工程辅助文件']);
  assert.deepEqual(await ink(snapshot), []);
  assert.equal(await source.evaluate((el, doc) => el.contentDocument === doc, documentBefore), true);
  await documentBefore.dispose();
  console.log('PASS select before click on a zoomed HTML node, isolated code and prose, no frame reload');

  // html-to-image alone cannot copy a CSS HighlightRegistry into a bitmap.
  const bitmap = await source.evaluate(async el => {
    const { clonePassiveElement } = await window.__importLive('/src/lib/canvas-html-surface.ts');
    const copy = await clonePassiveElement(el);
    const image = new Image();
    image.src = copy.src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const rect = el.contentDocument.querySelector('#code').getBoundingClientRect();
    const { data } = ctx.getImageData(rect.x, rect.y, rect.width, rect.height);
    let tinted = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > data[i + 2] + 18 && data[i + 3]) tinted++;
    return tinted * 4 / data.length;
  });
  assert.ok(bitmap > 0.5, 'The passive canvas preview must keep the selected code tint');
  await drag(original, '#intro');
  assert.equal((await marks())[1]?.text, '先阅读工程目录说明，再核对文件。');
  await select(source, 'table');
  assert.equal((await marks())[2]?.text, '原始数据 逐日记录');
  await select(source, 'div[data-reading-attachment]');
  const mixed = (await marks())[3];
  assert.deepEqual([mixed?.text, mixed?.attachmentId, mixed?.guidanceId], ['跨行内容 第二行', 'sample', undefined]);
  await drag(original, 'a');
  assert.ok((await ink(original)).includes('参考链接'));
  await select(source, '#short', 1);
  assert.equal((await marks()).at(-1).text, '甲');
  assert.equal((await ink(original)).length, 6);
  await select(source, '#code');
  assert.equal((await marks()).length, 5);
  assert.ok(!(await ink(original)).includes('其他工程辅助文件'));
  await page.keyboard.press('Control+z');
  await settle();
  assert.equal((await marks()).length, 6);
  await page.keyboard.press('Control+Shift+z');
  await settle();
  assert.equal((await marks()).length, 5);
  await history('undo');
  await source.evaluate(el => el.focus());
  await page.keyboard.press('Escape');
  await settle();
  assert.equal(await checked(original), false);
  assert.equal(await code.evaluate(el => getComputedStyle(el).cursor), initialCursor);
  assert.equal(await source.contentFrame().locator('a').evaluate(el => getComputedStyle(el).pointerEvents), 'auto');
  assert.equal(await source.contentFrame().locator('mark').textContent(), '原有标注');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].content), article);
  console.log('PASS continuous selection, inline, table, line break, link, single character, Escape, toggle and history');

  const visibleMarkOwner = el => [...el.contentWindow.CSS.highlights.get('thoughtdag-ink')]
    .find(range => range.toString() === '甲')?.startContainer.parentElement.id;
  assert.equal(await source.evaluate(visibleMarkOwner), 'short');
  await source.evaluate(el => { el.style.width = '380px'; });
  await source.contentFrame().locator('#compact').waitFor();
  await settle();
  assert.equal(await source.evaluate(visibleMarkOwner), 'compact');
  await source.evaluate(el => { el.style.removeProperty('width'); });
  await source.contentFrame().locator('#short').waitFor();
  await settle();
  assert.equal(await source.evaluate(visibleMarkOwner), 'short');

  await drag(original, 'a');
  assert.equal(await source.evaluate(el => el.contentWindow.getSelection().toString()), '参考链接');
  await pen(original).click();
  assert.equal((await marks()).length, 5);
  await history('undo');
  await pen(original).click();
  await select(source, '#intro');
  // The first press on another card clears the selection without operating its tools.
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'original');
  await pen(snapshot).click();
  await settle();
  assert.equal(await checked(snapshot), false);
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
  await pen(snapshot).click();
  assert.equal(await checked(snapshot), true);
  assert.equal((await marks('snapshot')).length, 0);
  assert.equal((await marks()).length, 6);
  await select(frame(snapshot), '#code');
  assert.deepEqual((await marks('snapshot')).map(m => [m.text, m.attachmentId]), [['其他工程辅助文件', undefined]]);
  await pen(snapshot).click();
  await open('original', 'sample');
  const body = frame(reader);
  await body.contentFrame().locator('#intro').waitFor();
  assert.equal((await ink(reader)).length, 6);
  await drag(reader, '#short');
  await excerpt.waitFor();
  await pen(reader).click();
  await settle();
  assert.equal((await marks()).at(-1).text, '甲乙丙丁');
  assert.equal(await excerpt.count(), 0);
  assert.equal(await checked(reader), true);
  assert.equal(await expectPenCursor(body.contentFrame().locator('#intro strong')), tip);
  assert.equal((await ink(original)).length, 7);
  await select(body, '#short');
  assert.equal(await excerpt.count(), 0);
  assert.equal((await marks()).length, 6);
  await page.keyboard.press('Escape');
  await settle();
  assert.equal(await checked(reader), false);
  assert.equal(await reader.count(), 1);
  await select(body, '#short');
  await excerpt.waitFor();
  await page.keyboard.press('Escape');
  await pen(reader).click();
  assert.equal((await marks()).length, 6, 'Dismissed selection cannot reappear');
  const clip = reader.locator('[data-reader-clip-toggle]');
  await clip.click();
  assert.equal(await checked(reader), false);
  assert.equal(await clip.getAttribute('aria-pressed'), 'true');
  await pen(reader).click();
  assert.equal(await clip.getAttribute('aria-pressed'), 'false');
  assert.equal(await checked(reader), true);
  console.log('PASS reader selection supports immediate highlighting and clipping and highlighting are exclusive');

  await reader.getByRole('button', { name: '提取文本', exact: true }).click();
  assert.equal(await checked(reader), false);
  const text = reader.locator('[data-reader-highlight-content]');
  assert.equal(await text.locator('pre mark.highlight-mark').textContent(), '其他工程辅助文件');
  assert.ok(!(await text.locator('p mark.highlight-mark').allTextContents()).includes('其他工程辅助文件'));
  const sentence = '正文中的其他工程辅助文件';
  await text.locator('p').filter({ hasText: sentence }).selectText();
  await pen(reader).click();
  await settle();
  assert.ok((await ink(original)).includes(sentence));
  await reader.getByRole('button', { name: '原版', exact: true }).click();
  await body.contentFrame().locator('#code').waitFor();
  assert.equal(await checked(reader), false);
  assert.ok((await ink(reader)).includes(sentence));
  await history('undo');
  assert.ok(!(await ink(reader)).includes(sentence));
  await reader.locator('[data-reader-highlight-menu-toggle]').first().click();
  await page.locator('[data-reader-highlight-menu] .node-highlight-item').filter({ hasText: '其他工程辅助文件' }).locator('button').click();
  await settle();
  assert.equal((await marks()).length, 5);
  assert.ok(!(await ink(original)).includes('其他工程辅助文件'));
  await history('undo');
  await page.keyboard.press('Escape');
  await open(null);
  await open('snapshot');
  await frame(reader).contentFrame().locator('#code').waitFor();
  assert.deepEqual(await ink(reader), ['其他工程辅助文件']);
  await open('slides', 'deck');
  const next = reader.locator('[data-page="2"] iframe');
  await select(next, 'p');
  await pen(reader).click();
  await settle();
  assert.equal(await expectPenCursor(next.contentFrame().locator('p').first()), tip);
  assert.deepEqual((await marks('slides')).map(m => [m.text, m.attachmentId]), [['次页重点', 'deck']]);
  assert.equal(await next.evaluate(el => el.contentWindow.CSS.highlights.get('thoughtdag-ink').size), 1);
  assert.deepEqual(await ink(reader), []);
  assert.equal(await reader.locator('[data-reader-highlight-menu-toggle]').count(), 1);
  assert.equal(await pen(slides).count(), 1);
  console.log('PASS bidirectional text view, removal, undo, snapshots and paginated .htm with no extracted text');

  await open(null);
  await page.evaluate(async () => {
    const { openAttachment, nodeAttachmentSource } = await window.__importLive('/src/lib/open-attachment.ts');
    openAttachment(nodeAttachmentSource('original'), window.__store.getState().nodes[0].data.attachments[0]);
  });
  const details = page.locator('[data-attachment-details="sample"]');
  await frame(details).contentFrame().locator('#code').waitFor();
  assert.deepEqual(await ink(details), await ink(original));
  assert.equal(await pen(details).count(), 0);
  await page.evaluate(() => window.__ui.setState({ attachmentTarget: null }));
  await select(frame(snapshot), '#far');
  await pen(snapshot).click();
  await settle();
  assert.equal((await marks('snapshot')).at(-1).text, '远处的批注');
  const distant = snapshot.locator('[data-overview-ruler-mark]').last();
  const centered = async host => frame(host).evaluate(el => {
    const viewport = el.closest('[data-reader-body], [data-content-body]').getBoundingClientRect();
    const box = el.getBoundingClientRect(), text = el.contentDocument.querySelector('#far').getBoundingClientRect();
    return Math.abs(box.top + (text.top + text.height / 2) * box.height / el.offsetHeight - viewport.top - viewport.height / 2);
  });
  assert.ok(await centered(snapshot) > 300);
  await distant.press('Enter');
  await settle();
  assert.ok(await centered(snapshot) < 5);
  await page.evaluate(async () => {
    const { overviewRulerMarks } = await window.__importLive('/src/lib/overview-ruler.ts');
    const node = window.__store.getState().nodes.find(n => n.id === 'snapshot');
    window.__ui.getState().setReaderNodeId(node.id, { rulerMark: overviewRulerMarks(node.data).at(-1) });
  });
  await page.waitForFunction(() => document.querySelector('[data-reader-body] iframe')?.contentWindow.CSS.highlights.has('ruler-destination'));
  assert.ok(await centered(reader) < 5);
  await open(null);
  console.log('PASS attachment preview, snapshot selection and long article navigation at canvas and reader scales');

  const tick = slides.locator('[data-overview-ruler-mark]');
  await tick.waitFor();
  assert.equal(await tick.count(), 1);
  await tick.press('Enter');
  await settle();
  assert.equal(await slides.locator('[data-page="2"] iframe').evaluate(el =>
    el.contentWindow.CSS.highlights.get('ruler-destination')?.values().next().value.toString()), '次页重点');
  await open('slides', 'deck');
  await reader.getByRole('button', { name: '提取文本', exact: true }).click();
  await page.evaluate(async () => {
    const { overviewRulerMarks } = await window.__importLive('/src/lib/overview-ruler.ts');
    const node = window.__store.getState().nodes.find(n => n.id === 'slides');
    window.__ui.getState().setReaderNodeId(node.id, { attachmentId: 'deck', rulerMark: overviewRulerMarks(node.data)[0] });
  });
  await page.waitForFunction(() => document.querySelector('[data-reader-body] [data-page="2"] iframe')
    ?.contentWindow.CSS.highlights.has('ruler-destination'));
  await open(null);
  const exported = await page.evaluate(async () => {
    const { renderNodeReadingHtml } = await window.__importLive('/src/lib/canvas-html-content.tsx');
    const { canvasHtmlAssets } = await window.__importLive('/src/lib/canvas-html-assets.ts');
    const node = window.__store.getState().nodes.find(n => n.id === 'original');
    const template = document.createElement('template');
    template.innerHTML = await renderNodeReadingHtml(node, canvasHtmlAssets(false));
    const file = template.content.querySelector('[data-reading-file="sample"]');
    return {
      active: file.querySelectorAll('iframe, script').length,
      code: file.querySelector('pre mark')?.textContent,
      prose: file.querySelectorAll('p')[1]?.querySelector('mark')?.textContent,
      destination: !!file.querySelector('pre [data-ruler-target]'),
    };
  });
  assert.deepEqual(exported, { active: 0, code: '其他工程辅助文件', prose: undefined, destination: true });
  console.log('PASS original-page navigation and passive offline code highlights');

  const search = await page.evaluate(async () => {
    const { indexHighlightedPassages } = await window.__importLive('/src/lib/highlight-navigation.ts');
    const { paintHtmlHighlights } = await window.__importLive('/src/lib/html-highlights.ts');
    const { isHtmlFile } = await window.__importLive('/src/lib/html-file.ts');
    const { questionAttachmentText } = await window.__importLive('/src/lib/question-attachment-edit.ts');
    const copy = new DOMParser().parseFromString('<p>甲乙丙丁 戊己庚辛</p><mark>原注</mark>', 'text/html');
    const undo = paintHtmlHighlights(copy, ['乙丙', '甲乙丙丁', '戊', '戊己', '己庚'].map(text => ({ text })));
    const passive = [...copy.querySelectorAll('mark.highlight-mark')].map(el => el.textContent);
    undo();
    const restored = copy.body.innerHTML;
    const host = document.createElement('div');
    const long = Array.from({ length: 5000 }, (_, index) => 'Paragraph ' + index + ' word 文字.').join('\n   ');
    host.textContent = long + '\t   \n\n   [A+B]     [A+B]';
    const find = indexHighlightedPassages([host]);
    const file = { type: 'application/xhtml+xml; charset=utf-8', name: 'legacy', content: '<b>raw</b>', extractedText: 'copy' };
    return {
      exact: [...find(long.replace(/\s+/g, ' '))][0]?.toString() === long,
      repeats: [...find('[A+B]')].map(r => r.toString()),
      passive, restored,
      fileTypes: [isHtmlFile(file), isHtmlFile({ ...file, opaqueFile: true }), questionAttachmentText(file)],
    };
  });
  assert.deepEqual(search, { exact: true, repeats: ['[A+B]', '[A+B]'], fileTypes: [true, false, 'copy'],
    passive: ['甲乙丙丁', '戊己庚'], restored: '<p>甲乙丙丁 戊己庚辛</p><mark>原注</mark>' });
  console.log('PASS whole-page selections, exact whitespace offsets, literal punctuation, and XHTML text ownership');

  const saved = await marks();
  await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await open('original', 'sample');
  await body.contentFrame().locator('#code').waitFor();
  assert.deepEqual(await marks(), saved);
  assert.equal((await ink(reader)).length, saved.length);
  await page.evaluate(async () => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await settle();
  assert.ok(await body.evaluate(el => el.contentDocument.documentElement.style.getPropertyValue('--tdag-ink').trim()
    === getComputedStyle(document.documentElement).getPropertyValue('--color-amber-100').trim()));
  await page.setViewportSize({ width: 790, height: 700 });
  await page.locator('[data-reader-docked]').waitFor();
  assert.equal(await reader.locator('[data-reader-expand]').count(), 0);
  await pen(reader).click();
  await select(body, '#compact');
  await reader.locator('[data-reader-highlight-menu-toggle]').first().click();
  const menu = page.locator('[data-reader-highlight-menu]');
  const bounds = await menu.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 790 && bounds.y + bounds.height <= 700);
  await page.keyboard.press('Escape');
  assert.equal(await checked(reader), true);
  await page.keyboard.press('Escape');
  assert.equal(await checked(reader), false);
  assert.equal(await reader.count(), 1);
  await select(body, '#intro');
  await excerpt.waitFor();
  await page.evaluate(() => window.__store.getState().setAttachmentData('original', 'sample', { content: '<p>更新后的原文</p>' }));
  await body.contentFrame().getByText('更新后的原文').waitFor();
  assert.equal(await excerpt.count(), 0);
  const before = await marks();
  await pen(reader).click();
  assert.deepEqual(await marks(), before);
  assert.deepEqual(await ink(reader), []);
  await page.evaluate(content => window.__store.getState().setAttachmentData('original', 'sample', { content }), article);
  await body.contentFrame().locator('#code').waitFor();
  assert.equal(await checked(reader), false);
  console.log('PASS persisted marks, narrow dark reader, layered Escape and invalidation after source replacement');

  const hash = await page.evaluate(async () => {
    const { buildViewerLink } = await window.__importLive('/src/lib/viewer.ts');
    return new URL(await buildViewerLink(window.__store.getState().nodes, [])).hash;
  });
  await page.setViewportSize({ width: 1650, height: 1020 });
  await page.evaluate(hash => window.history.replaceState(null, '', hash), hash);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await source.contentFrame().locator('#code').waitFor();
  assert.ok((await ink(original)).includes('其他工程辅助文件'));
  assert.equal(await pen(original).count(), 0);
  await (await openNodeAction(original, '[data-open-export-reader]', true)).press('Enter');
  await body.contentFrame().locator('#code').waitFor();
  assert.equal(await pen(reader).count(), 0);
  assert.deepEqual(await ink(reader), await ink(original));
  await select(body, '#intro');
  assert.equal(await excerpt.count(), 0);
  console.log('PASS local read-only viewer restores visible ink with no editing or excerpt controls');
});
