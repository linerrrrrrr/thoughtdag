// Reproduce the overview edit, 174px restore and two blank cards on the product canvas.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { assertActionGroup, assertControlLayout, assertVisibleFocus } from './fixtures/control-layout.mjs';
import { actionPaint, assertInlinePrimaryPaint, assertUnclippedLabel, assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

const output = 'local-tests/node-disclosure';
await mkdir(output, { recursive: true });
await withInteractionApp(async (page, settle) => {
  const card = page.locator('.react-flow__node .conversation-node').first();
  const meta = card.locator('[data-node-metadata-toggle]');
  const summary = card.locator('[data-node-summary-input]');
  const highlight = card.locator('[data-highlight-disclosure]');
  const fit = page.locator('[data-node-format-fit-content]');
  const bottom = card.locator('[data-node-resize="height"]');
  const pressTab = async () => { await page.keyboard.press('Tab'); await settle(); };
  let counter = 0;
  const seed = async ({ mode, width = 520, height = 320, detail = 'full', blank, zoom = 1, dark, lang = 'zh', marks = 0, adjacent = false }) => {
    await page.evaluate(async ({ mode, width, height, detail, blank, zoom, dark, lang, marks, adjacent, id }) => {
      document.activeElement?.blur();
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const response = blank ? '' : '## 位置的变化\n\n给停靠的车留出空间。\n\n'.repeat(width === 1120 ? 3 : 9);
      const nodes = [{ id, type: 'thought', dragHandle: '.drag-handle', selected: true, width,
        height: mode === 'fixed' ? height : undefined, position: { x: 0, y: 0 }, data: {
          question: blank ? '' : '如何让同行的人顺路停下？', response, responses: blank ? [] : [response],
          responseIndex: blank ? -1 : 0, reasonings: ['推理内容。'.repeat(160)],
          displayName: '座位旁的空地', displaySummary: '给同行者留一个位置。', detailLevel: detail,
          isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
          highlights: Array.from({ length: marks }, (_, i) => ({ id: 'mark-' + i, text: 'Selection ' + (i + 1) })),
          highlightMode: 'tag', tokenCount: 0, attachments: [], includedAttachmentIds: [], excludedAttachmentIds: [],
          ...(mode === 'fit' && { fitContentHeight: true, heightBeforeFit: { height, lockAspectRatio: true } }),
        } }];
      // Load both rows at once. Adding a new object later would start
      // the camera transition for node creation during the disclosure.
      if (adjacent) nodes.push({ ...nodes[0], id: 'lower', selected: false, position: { x: 0, y: 400 } });
      window.__store.setState({ nodes, edges: [], selectedNodeIds: [id], selectedNodeId: id,
        history: [{ nodes, edges: [] }], historyIndex: 0 });
      await window.__rf.setViewport({ x: 120, y: 140, zoom }, { duration: 0 });
    }, { mode, width, height, detail, blank, zoom, dark, lang, marks, adjacent, id: 'card-' + ++counter });
    await fit.waitFor();
    await page.waitForFunction(() => window.__rf.getNodes()[0]?.measured?.height);
    await setInitialCamera(page, { x: 120, y: 140, zoom });
    await settle();
  };
  const read = async () => {
    await settle();
    return card.evaluate(root => {
      const { nodes: [node], historyIndex } = window.__store.getState();
      const camera = window.__rf.getViewport();
      const { x, y, height } = root.getBoundingClientRect();
      const wrapper = root.closest('.react-flow__node').getBoundingClientRect();
      return { x, y, height: height / camera.zoom, wrapper: wrapper.height / camera.zoom,
        state: { camera, position: node.position, width: node.width, height: node.height, fit: node.data.fitContentHeight,
          restore: node.data.heightBeforeFit, locked: node.data.lockAspectRatio, historyIndex, detail: node.data.detailLevel },
        body: !!root.querySelector('[data-thought-body]'), hidden: root.querySelector('[data-thought-body]')?.inert,
        temporary: root.hasAttribute('data-metadata-only'), resized: root.hasAttribute('data-thought-resized') };
    });
  };
  const near = (a, b) => assert.ok(Math.abs(a - b) <= 1.2, a + ' vs ' + b);
  const unchanged = (before, after) => {
    assert.deepEqual(after.state, before.state);
    near(after.x, before.x); near(after.y, before.y); near(after.height, after.wrapper);
  };
  const reachable = async selector => {
    const hit = await card.locator(selector).evaluate(control => {
      const r = control.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !control.closest('[inert]')
        && control.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    assert.ok(hit, 'Reachable without scrolling: ' + selector);
  };
  const actions = async () => {
    await reachable('[data-node-title-input]');
    await reachable('[data-node-metadata-cancel]');
    await reachable('[data-node-metadata-save]');
  };
  const shot = async name => {
    const { x, y, width, height } = await card.boundingBox();
    await page.screenshot({ path: output + '/' + name + '.png',
      clip: { x: x - 36, y: y - 36, width: width + 72, height: height + 72 } });
  };

  for (const mode of ['auto', 'fixed', 'fit']) {
    await seed({ mode, width: 1120, height: 174, detail: 'summary', zoom: 1.16 });
    const original = await read();
    if (mode === 'fit') await shot('summary');
    await card.locator('[data-node-preview]').click({ position: { x: 40, y: 8 } });
    const editing = await read();
    unchanged(original, editing);
    assert.ok(editing.temporary && !editing.body && editing.height < 240);
    assert.equal(await bottom.count(), 0);
    await actions();
    await reachable('[data-node-summary-input]');
    if (mode === 'fit') await shot('summary-editor');
    await summary.fill('');
    await page.mouse.click(78, 420);
    const closed = await read();
    unchanged(original, closed); near(closed.height, original.height);
    await meta.click();
    assert.equal(await summary.inputValue(), '');
    await page.keyboard.press('Escape');
    unchanged(original, await read());
    assert.equal(await card.locator('[data-node-preview]').innerText(), '给同行者留一个位置。');
  }
  console.log('PASS summary edit stays local in all three height modes and preserves empty drafts');

  // The disclosure keeps its anchor. All widths share the footer and tab order.
  for (const [width, height, mode, zoom, lang, rowHeight, blank] of [
    [400, 270, 'fit', 1, 'zh', 32],
    [400, 270, 'fixed', 1, 'zh', 40, true],
    [448, 300, 'auto', 1, 'en', 40],
    // At 100% zoom these pairs straddle the 430px card and 324px editor thresholds.
    [433, 270, 'fixed', 1, 'zh', 40],
    [432, 270, 'fixed', 1, 'zh', 32],
    [350, 270, 'fixed', 1, 'en', 32],
    [349, 270, 'fixed', 1, 'en', 32],
    [360, 240, 'fixed', .75, 'en', 32],
    [320, 240, 'fixed', 1, 'en', 32],
    [320, 240, 'fixed', 1.5, 'zh', 32],
    [520, 410, 'fixed', 1.25, 'zh', 40],
    [448, 440, 'auto', 1.5, 'en', 40],
    [450, 300, 'fixed', 1.75, 'en', 40],
    [450, 300, 'fixed', 1.75, 'zh', 40],
    [400, 320, 'fixed', 2, 'zh', 32],
    [1120, 174, 'fixed', .85, 'zh', 32],
  ]) {
    await seed({ mode, width, height, zoom, lang, blank, dark: lang === 'en' });
    // The card still grows above 100%. Its controls stop scaling with it.
    const controlScale = Math.min(1, zoom);
    const anchor = () => meta.evaluate(button => {
      const box = button.getBoundingClientRect();
      const title = button.querySelector('span').getBoundingClientRect();
      const arrow = button.querySelector('svg').getBoundingClientRect();
      return { left: title.left, text: title.top + title.height / 2, arrow: arrow.top + arrow.height / 2,
        height: box.height, center: box.top + box.height / 2 };
    });
    const before = await anchor();
    near(before.height / controlScale, rowHeight);
    await meta.click();
    await settle();
    assert.deepEqual(await anchor(), before, 'Opening moved the title at width ' + width);
    const buttons = await card.locator('.node-metadata-actions button').evaluateAll(elements => elements.map(el => {
      const rect = el.getBoundingClientRect();
      return { center: rect.top + rect.height / 2, height: rect.height, left: rect.left, right: rect.right,
        font: parseFloat(getComputedStyle(el).fontSize) };
    }));
    assert.equal(buttons.length, 3);
    assert.deepEqual(buttons.slice(1).map(button => button.font), [12, 12]);
    const icon = await card.locator('[data-node-metadata-generate] svg').boundingBox();
    near(icon.width / controlScale, 14);
    const fields = await card.locator('.node-metadata-fields').boundingBox();
    const narrowInset = fields.width / controlScale < 324 && rowHeight === 32 ? 4 : 0;
    assert.ok(Math.abs((fields.y - before.center - before.height / 2) / controlScale - 4 - narrowInset) < .1,
      'Keep the 4px title clearance separate from the narrow field inset at width ' + width);
    if (width === 400 && !blank) {
      const gap = await visualGap(meta.locator('span').first(), card.locator('[data-node-title-input]'),
        { scale: controlScale, glyphOverhang: true });
      assertVisualGap('Title ink to first field on a compact Chinese card', gap, 13, 1.5);
    }
    for (const button of buttons) {
      near(button.height / controlScale, 32);
      near(button.center, buttons[0].center);
      near((button.center - button.height / 2 - fields.y - fields.height) / controlScale, 2);
    }
    for (const [i, button] of buttons.slice(1).entries()) {
      assert.ok(Math.abs((button.left - buttons[i].right) / controlScale - 2) < .1, 'Separate footer targets by 2px');
    }
    for (const button of buttons) assert.ok((button.right - button.left) / controlScale >= 31.5);
    if (lang === 'zh') {
      for (const [i, button] of buttons.entries()) near((button.right - button.left) / controlScale, [32, 32, 52][i]);
    }
    if (!blank) {
      const hits = await card.locator('.node-metadata-actions button').evaluateAll(elements => elements.map(el => {
        const b = el.getBoundingClientRect();
        return [b.left + 1, b.right - 1].every(x => el.contains(document.elementFromPoint(x, b.top + b.height / 2)));
      }));
      assert.deepEqual(hits, [true, true, true], 'Both edges must hit their own action at width ' + width);
      await reachable('[data-connection-role="source"][data-connection-side="right"]');
    }
    const name = await card.locator('[data-node-title-input]').boundingBox();
    near((buttons[2].right - name.x - name.width) / controlScale, 2);
    if (zoom > 1) {
      const ink = await actionPaint(card.locator('[data-node-metadata-save]'), summary, controlScale,
        card.locator('[data-node-metadata-cancel]'));
      assertInlinePrimaryPaint('Canvas ' + lang + ' ' + width + ' at ' + zoom + '×', ink, controlScale);
    }
    if (height === 174 || width === 320) {
      await summary.focus();
      await settle();
      await reachable('[data-node-summary-input]');
      await reachable('[data-node-metadata-save]');
      const action = await card.locator('[data-node-metadata-save]').boundingBox();
      near(action.y + action.height / 2, buttons[2].center);
      const gap = await visualGap(summary, card.locator('[data-node-metadata-save]'), { scale: controlScale });
      assertVisualGap('Summary to Save on a short card', gap, 8, 1.5);
    }
    await meta.click();
    await settle();
    assert.deepEqual(await anchor(), before, 'Closing moved the title at width ' + width);
  }
  console.log('PASS stable metadata title, arrow, scrollable fields and bottom-right actions');

  // Legacy cards can be shorter than the geometry allowed by a new resize.
  // A click can also select the node and mount its inspector during this edit.
  for (const [height, zoom, lang, selected] of [
    [120, 1, 'zh', false], [120, .85, 'en', true], [174, 1, 'zh', true], [174, .85, 'en', false],
  ]) {
    await seed({ mode: 'fixed', width: 320, height, zoom, lang, dark: lang === 'en', marks: 3 });
    if (!selected) {
      await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
      await fit.waitFor({ state: 'hidden' });
    }
    const column = card.locator('.conversation-node-content');
    const position = () => column.evaluate(el => {
      const area = el.getBoundingClientRect();
      const title = el.querySelector('[data-node-metadata-toggle] [data-disclosure-label]').getBoundingClientRect();
      return { y: (title.top - area.top) * el.offsetHeight / area.height + el.scrollTop, scroll: el.scrollTop };
    });
    const before = await read();
    const origin = await position();
    await meta.click();
    await fit.waitFor();
    await settle();
    const opened = await position();
    unchanged(before, await read());
    near(opened.y, origin.y);
    assert.equal(opened.scroll > 0, height === 120, 'Only move the column when the focused form does not fit');
    const fullyExposed = async () => {
      const hits = await card.locator('[data-node-metadata-editor]').evaluate(form => {
        const targets = new Set([...form.querySelectorAll('[data-action-group] button'), document.activeElement]);
        return [...targets].map(el => {
          const rect = el.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          const points = [[x, rect.top + 1], [x, rect.bottom - 1], [rect.left + 1, y], [rect.right - 1, y]];
          return form.contains(el) && rect.height > 0 && !el.closest('[inert]')
            && points.every(([px, py]) => el.contains(document.elementFromPoint(px, py)));
        });
      });
      assert.ok(hits.length >= 3 && hits.every(Boolean), 'Expose the whole field and action row at height ' + height);
    };
    await fullyExposed();
    assert.ok(await bottom.evaluate(edge => {
      const r = edge.getBoundingClientRect();
      return edge.contains(document.elementFromPoint(r.left + r.width * .62, r.top + r.height / 2));
    }), 'The surrounding resize band remains usable');
    await pressTab();
    assert.ok(await summary.evaluate(el => document.activeElement === el));
    await fullyExposed();
    for (const action of ['generate', 'cancel', 'save']) {
      await pressTab();
      const control = card.locator(`[data-node-metadata-${action}]`);
      await assertVisibleFocus(control, 'Legacy card ' + height + ' ' + action, { paintedOutline: true });
      await fullyExposed();
    }
    await page.keyboard.press('Escape');
    await settle();
    assert.equal(await meta.getAttribute('aria-expanded'), 'false', 'One Escape returns to the disclosure');
    assert.ok(await meta.evaluate(el => el === document.activeElement));
    assert.ok(await fit.isVisible(), 'The automatic selection inspector must not consume the editor Escape');
    const restored = await position();
    near(restored.scroll, origin.scroll);
    near(restored.y, origin.y);
    const after = await read();
    unchanged(before, after);
    near(after.height, height);
    if (height === 120 && !selected) {
      await meta.click();
      await settle();
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText('贴近下缘保存');
      const save = await card.locator('[data-node-metadata-save]').boundingBox();
      // A locator click would pick the center and could auto-scroll the editor.
      await page.mouse.click(save.x + save.width / 2, save.y + save.height - 1.5);
      await settle();
      assert.equal(await meta.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.displayName), '贴近下缘保存');
      near((await read()).height, height);
    }
  }
  console.log('PASS selected and newly selected legacy cards, local scrolling, full hit areas, focus and Escape');

  for (const [lang, width, dark, zoom = 1] of [
    ['zh', 280, false], ['en', 319, true], ['en', 320, true], ['en', 347, false], ['en', 348, true],
    ['zh', 520, true], ['en', 520, false], ['en', 320, false, 1.25], ['zh', 400, false, .85],
  ]) {
    await seed({ mode: 'fixed', width, height: 510, lang, dark, zoom, marks: 10 });
    const row = card.locator('[data-disclosure-row]').first();
    const title = highlight.locator('[data-disclosure-label]');
    const count = highlight.locator('[data-disclosure-meta]');
    const prompt = row.locator('[data-highlight-prompt-settings]');
    const body = card.locator('[data-highlight-list]');
    const modes = body.locator('[data-action-group]');
    const scenario = lang + ' highlights ' + width + ' at ' + zoom;
    const before = await title.boundingBox();
    const anchor = await read();
    assert.equal(await body.isVisible(), false);
    assert.equal(await highlight.getAttribute('aria-controls'), await body.getAttribute('id'));
    await highlight.press('Enter');
    await settle();
    assert.equal(await highlight.getAttribute('aria-expanded'), 'true');
    assert.equal(await body.isVisible(), true);
    assert.deepEqual(await title.boundingBox(), before, scenario + ' heading must stay put');
    await assertUnclippedLabel(title, scenario);
    await assertUnclippedLabel(count, scenario + ' count');
    // Compare in the container's layout space, before canvas projection.
    const compact = await row.evaluate(el => {
      const style = getComputedStyle(el);
      return parseFloat(style.width) < 23 * parseFloat(style.fontSize);
    });
    assert.equal(await prompt.locator('[data-button-label]').isVisible(), !compact, scenario);
    assert.equal((await prompt.getAttribute('aria-label')).trim(), (await prompt.textContent()).trim());
    await assertControlLayout(row, scenario, { selector: 'button', singleRow: 'button',
      required: ['[data-highlight-disclosure]', '[data-highlight-prompt-settings]', '[data-highlighter-toggle]'] });
    await pressTab();
    await assertVisibleFocus(prompt, scenario + ' settings');
    await pressTab();
    await assertVisibleFocus(row.locator('[data-highlighter-toggle]'), scenario + ' pen');
    const list = body.locator('.node-highlight-list');
    const modesBefore = await modes.boundingBox();
    assert.equal(await list.locator('.node-highlight-number').last().textContent(), '10');
    assert.ok(await list.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1;
    }), scenario + ' the list scrolls independently without a horizontal scrollbar');
    await settle();
    assert.deepEqual(await modes.boundingBox(), modesBefore, scenario + ' modes stay in place when the list scrolls');
    assert.equal(await card.locator('[data-thought-body]').isVisible(), true, scenario + ' the reading surface stays visible');
    await assertActionGroup(modes, scenario + ' modes', { alignEnd: false, count: 3 });
    const selected = modes.getByRole('button').last();
    await selected.click();
    await page.mouse.move(10, 10);
    await settle();
    const paint = () => selected.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor];
    });
    const activePaint = await paint();
    assert.equal(await modes.locator('[aria-pressed=true]').count(), 1);
    assert.equal(await selected.getAttribute('aria-pressed'), 'true');
    assert.notEqual(activePaint[1], 'rgba(0, 0, 0, 0)');
    await selected.hover();
    await settle();
    assert.deepEqual(await paint(), activePaint, scenario + ' hover must preserve selection');
    await highlight.click();
    await settle();
    assert.equal(await body.isVisible(), false);
    assert.deepEqual(await title.boundingBox(), before);
    const closed = await read();
    near(closed.height, anchor.height);
    assert.deepEqual(closed.state.camera, anchor.state.camera);
  }
  console.log('PASS bilingual disclosure labels, counts, auxiliary collapse, Tab order and persistent selection');

  await seed({ mode: 'fit', width: 400 });
  await meta.click();
  await summary.focus();
  for (const action of ['generate', 'cancel', 'save']) {
    await page.keyboard.press('Tab');
    const control = card.locator(`[data-node-metadata-${action}]`);
    await assertVisibleFocus(control, 'Canvas action ' + action, { paintedOutline: true });
    assert.ok(await control.evaluate(el => {
      const ring = getComputedStyle(el, '::before'), face = getComputedStyle(el, '::after');
      return document.activeElement === el && el.matches(':focus-visible')
        && ring.content !== 'none' && ring.clipPath === 'none' && ring.outlineStyle !== 'none'
        && parseFloat(ring.outlineWidth) > 0 && ring.pointerEvents === 'none'
        && ring.top === face.top && ring.height === face.height && ring.translate === face.translate
        && face.clipPath !== 'none';
    }), 'Expected visible keyboard focus on ' + action);
  }
  await page.keyboard.press('Escape');
  await settle();
  assert.equal(await meta.getAttribute('aria-expanded'), 'false');

  for (const mode of ['auto', 'fixed', 'fit']) {
    for (const blank of [true, false]) {
      await seed({ mode, blank, dark: !blank, zoom: blank ? 1 : .75 });
      const original = await read();
      await card.locator('.node-header-main').click();
      assert.equal((await read()).resized, mode === 'fixed', 'Selection alone never freezes a reading height');
      for (const control of blank ? [meta] : [meta, highlight, card.locator('[data-reasoning-toggle]')]) {
        await control.click();
        const open = await read();
        unchanged(original, open);
        if (mode === 'fit') assert.ok(open.height > original.height + 16);
        else near(open.height, original.height);
        if (control === meta) await actions();
        await control.click();
        const closed = await read();
        unchanged(original, closed);
        near(original.height, closed.height);
        assert.equal(closed.resized, mode === 'fixed');
      }
    }
  }
  console.log('PASS empty and answered cards, three sizing modes, small and large zoom, light and dark');

  for (const mode of ['fixed', 'auto', 'fit']) {
    await seed({ mode, width: 320, height: 240 });
    const initial = await read();
    for (const first of [meta, highlight]) {
      const other = first === meta ? highlight : meta;
      await first.click();
      if (first === meta) await summary.fill('同卡草稿');
      await other.click();
      const both = await read();
      unchanged(initial, both);
      assert.equal(await summary.inputValue(), '同卡草稿');
      assert.equal(await highlight.getAttribute('aria-expanded'), 'true');
      await reachable('[data-node-metadata-save]');
      if (mode === 'fit') assert.ok(both.height > initial.height);
      else near(both.height, initial.height);
      await first.click();
      assert.equal(await other.getAttribute('aria-expanded'), 'true');
      await other.click();
      near((await read()).height, initial.height);
    }
    for (const toggle of [highlight, card.locator('[data-reasoning-toggle]')]) {
      await toggle.evaluate(button => { button.click(); button.click(); });
      await settle();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      unchanged(initial, await read());
    }
  }
  console.log('PASS adjacent disclosures in both orders, retained draft and rapid local reversal');

  await seed({ mode: 'fixed' });
  await meta.click();
  await summary.fill('暂存摘要');
  await highlight.click();
  await page.keyboard.press('Tab');
  await settle();
  assert.ok(await card.locator('[data-highlight-prompt-settings]').evaluate(button => button === document.activeElement));
  assert.equal(await meta.getAttribute('aria-expanded'), 'false');
  await meta.click();
  assert.equal(await summary.inputValue(), '暂存摘要');
  await page.keyboard.press('Escape');
  assert.equal(await highlight.getAttribute('aria-expanded'), 'true');
  console.log('PASS tabbing beyond the adjacent toggle suspends the form and keeps its draft');

  await seed({ mode: 'fixed', height: 174 });
  const short = await read();
  await highlight.click();
  const pending = async open => page.evaluate(open => {
    const store = window.__store;
    const request = { id: 'prompt', name: 'Question', toolName: 'question', kind: 'input', query: '输入文字',
      askedAt: '2026-12-21T16:33:00+08:00' };
    store.setState({ nodes: store.getState().nodes.map((n, index) => index ? n : ({ ...n, data: { ...n.data,
      isLoading: open, pendingApprovals: open ? [request] : [] } })) });
  }, open);
  await pending(true);
  const request = card.locator('[data-approval-card] textarea');
  await request.waitFor();
  await settle();
  await reachable('[data-approval-card] textarea');
  assert.ok(await card.locator('[data-node-header-fold]').isDisabled());
  await request.fill('仅草稿');
  const waiting = await read();
  assert.ok(!waiting.hidden && waiting.height > short.height);
  unchanged(short, waiting);
  await pending(false);
  const resolved = await read();
  unchanged(short, resolved);
  near(resolved.height, short.height);
  console.log('PASS pending approval stays reachable on a short card with highlights and releases its height');

  // A fixed card above its neighbor must reveal the live question inside
  // the reading area. A control behind the next card is not reachable.
  await seed({ mode: 'fixed', width: 365, height: 365, adjacent: true });
  const neighbor = page.locator('.react-flow__node[data-id="lower"]');
  await neighbor.waitFor();
  const nextPosition = await neighbor.boundingBox();
  const fixed = await read();
  await pending(true);
  await request.waitFor();
  const active = await read();
  unchanged(fixed, active);
  near(active.height, fixed.height);
  await reachable('[data-approval-card] textarea');
  await request.fill('未提交的答复');
  await pressTab();
  await assertVisibleFocus(card.locator('[data-question-submit]'), 'Decision above an adjacent node');
  assert.equal(await request.inputValue(), '未提交的答复');
  assert.deepEqual(await neighbor.boundingBox(), nextPosition);
  await pending(false);
  const finished = await read();
  unchanged(fixed, finished);
  near(finished.height, fixed.height);
  assert.equal(await card.locator('[data-conversation-split]').evaluate(split => split.scrollTop), 0);
  console.log('PASS fixed card keeps the decision, action and keyboard focus above the adjacent node');

  await seed({ mode: 'auto' });
  const start = await read();
  await fit.click();
  await highlight.click();
  await fit.click();
  const restored = await read();
  near(restored.height, start.height);
  assert.equal(restored.state.historyIndex, 2);
  assert.equal(await highlight.getAttribute('aria-expanded'), 'true');
  await highlight.click();
  assert.equal((await read()).resized, false);
  near((await read()).height, start.height);
  console.log('PASS first action from the inspector retains the automatic preview on restore');

  await seed({ mode: 'fit', width: 1120, height: 174, zoom: .85 });
  await meta.click();
  await settle();
  await shot('fitted-editor');
  await bottom.dblclick({ position: { x: 42, y: 4 } });
  const restoredShort = await read();
  near(restoredShort.height, 174);
  assert.equal(restoredShort.state.locked, true);
  assert.equal(restoredShort.state.historyIndex, 1);
  assert.ok(restoredShort.hidden);
  await actions();
  await shot('restore-short');
  await meta.click();
  const column = card.locator('[data-continuous-reading]');
  await column.hover();
  assert.ok(await column.evaluate(view => {
    const p = view.querySelector('[data-conversation-user-message] p').getBoundingClientRect();
    const box = view.getBoundingClientRect();
    return p.top >= box.top - 1 && p.bottom <= box.bottom + 1;
  }), 'The first question line is fully visible after restoring the 174px height');
  await reachable('[data-node-response-footer]');
  await shot('short-reading');
  await page.mouse.wheel(0, 180);
  await page.waitForFunction(() => document.querySelector('[data-continuous-reading]')?.scrollTop > 0);
  await page.mouse.wheel(0, 1800);
  await page.waitForFunction(() => {
    const view = document.querySelector('[data-continuous-reading]');
    const box = view.getBoundingClientRect();
    const last = view.querySelector('[data-conversation-answer] p:last-child').getBoundingClientRect();
    return last.top >= box.top - 1 && last.bottom <= box.bottom + 1;
  });
  assert.deepEqual((await read()).state.camera, restoredShort.state.camera);
  await fit.click();
  await settle();
  assert.equal(await column.count(), 0);
  assert.equal((await read()).state.restore.height, 174);
  console.log('PASS double-click restore, continuous reading on a legacy card and re-fit by button');

  await seed({ mode: 'fixed', width: 400, height: 270 });
  const paragraph = column.locator('[data-conversation-answer] p').nth(3);
  await paragraph.evaluate(p => {
    const view = p.closest('[data-continuous-reading]');
    view.scrollTop += p.getBoundingClientRect().top - view.getBoundingClientRect().top - 4;
  });
  await settle();
  const relativeLine = () => paragraph.evaluate(p => {
    const view = p.closest('[data-continuous-reading]').getBoundingClientRect();
    const line = p.getBoundingClientRect();
    return { y: (line.top + line.height / 2 - view.top) / view.height, height: view.height };
  });
  const middle = await relativeLine();
  assert.ok(middle.y > 0 && middle.y < 1);
  for (const height of [240, 270]) {
    await page.evaluate(height => {
      const store = window.__store.getState();
      store.setSelectionGeometry([store.nodes[0].id], { height });
    }, height);
    near((await read()).height, height);
    await settle();
    const line = await relativeLine();
    assert.ok(Math.abs(line.y - middle.y) * line.height < 2, 'Keep the same paragraph at the same relative height');
  }
  console.log('PASS reflow preserves the paragraph in the middle of a shared reading column');

  await seed({ mode: 'fixed', detail: 'summary' });
  const overview = await read();
  await bottom.press('Shift+ArrowDown');
  const taller = await read();
  assert.ok(taller.height > overview.height);
  assert.equal(taller.state.height, overview.state.height);
  await bottom.press('Space');
  const reset = await read();
  near(reset.height, overview.height);
  assert.equal(reset.state.detail, 'summary');
  assert.equal(reset.state.fit, undefined);
  assert.equal(reset.state.historyIndex, 2);
  await bottom.press('Enter');
  unchanged(reset, await read());
  await fit.click();
  near((await read()).height, overview.height);
  const header = card.locator('[data-node-header-fold]');
  await header.click();
  assert.equal(await header.locator('svg').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  assert.ok((await read()).state.fit);
  await bottom.press('Enter');
  const full = await read();
  near(full.height, overview.state.height);
  assert.equal(full.state.detail, 'full');
  assert.equal(full.state.fit, undefined);
  console.log('PASS keyboard bottom edge, isolated overview height, fit while folded and reduced motion');

  await seed({ mode: 'fixed', width: 320, height: 240, lang: 'en', dark: true });
  assert.equal(await fit.innerText(), 'Fit');
  await meta.click();
  await actions();
  await summary.focus();
  await summary.fill('narrow card');
  await reachable('[data-node-summary-input]');
  await reachable('[data-node-metadata-save]');
  await shot('narrow');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const fold = card.locator('[data-node-header-fold]');
  const initial = await read();
  await fold.evaluate(button => { button.click(); button.click(); button.click(); button.click(); });
  await page.waitForTimeout(180);
  const final = await read();
  near(final.height, initial.height);
  assert.equal(final.state.historyIndex, initial.state.historyIndex + 4);
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  assert.equal(await fold.locator('svg').evaluate(el => getComputedStyle(el).transform), 'matrix(0, 1, -1, 0, 0, 0)');
  console.log('PASS narrow English editor and rapid reversal with motion enabled');
}, undefined, { viewport: { width: 1918, height: 1100 } });
