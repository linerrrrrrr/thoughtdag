import assert from 'node:assert/strict';
import { componentExpectations } from './fixtures/component-expectations.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { checkSurfaceSpacing } from './fixtures/surface-spacing.mjs';
import { checkAnswerStates, checkBubbleInsets, checkReadingInsets } from './fixtures/conversation-spacing.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';
import { actionPaint, assertInlinePrimaryPaint, assertUnclippedLabel, assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

// A row can be centered in its own line box while sitting too low in its fill.
// Locate both color transitions in the empty left inset, then scan the ink of
// each label separately. A centered task title must not mask a displaced count.
async function checkSummaryBand(heading, label, fieldCount = 1) {
  const { clip, stripe, fields, meta, card, scale } = await heading.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const labels = [...el.querySelectorAll(':scope > span')].map(item => item.getBoundingClientRect());
    const x = Math.floor(rect.left), y = Math.floor(rect.top) - 5;
    const rgb = role => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = getComputedStyle(el).getPropertyValue('--color-' + role);
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    return { clip: { x, y, width: Math.ceil(rect.right) - x, height: Math.ceil(rect.bottom) - y + 5 },
      stripe: (rect.left + labels[0].left) / 2 - x,
      fields: labels.map(r => [r.left - x, r.right - x]),
      meta: rgb('reading-meta'), card: rgb('card'), scale: el.currentCSSZoom * window.__rf.getZoom() };
  });
  assert.equal(fields.length, fieldCount, label + ' visible title and progress fields');
  const screenshot = style => heading.page().screenshot({ clip, animations: 'disabled', style });
  const image = pngPixels(await screenshot());
  // Suppress only the labels. A fractional separator pixel is not a text stroke.
  const blank = pngPixels(await screenshot('.node-summary-heading > span { visibility: hidden !important; }'));
  const dpr = image.width / clip.width;
  const near = (pixel, color) => pixel.every((v, i) => Math.abs(v - color[i]) <= 5);
  const sample = y => image.color(Math.round(stripe * dpr), y);
  const rows = Array.from({ length: image.height }, (_, y) => y).filter(y => near(sample(y), meta));
  assert.ok(rows.length && rows[0] > 0 && near(sample(image.height - 1), card), label + ' needs a distinct title and reading surface');
  for (const [index, [left, right]] of fields.entries()) {
    const ink = rows.filter(y => {
      let count = 0;
      for (let x = Math.round(left * dpr); x < Math.round(right * dpr); x++) {
        const background = blank.color(x, y);
        if (image.color(x, y).some((v, i) => Math.abs(v - background[i]) >= 10) && ++count >= 2) return true;
      }
      return false;
    });
    assert.ok(ink.length, label + ' missing title ink');
    const above = (ink[0] - rows[0]) / (scale * dpr);
    const below = (rows.at(-1) - ink.at(-1)) / (scale * dpr);
    assert.ok(above > 0 && below > 0 && Math.abs(above - below) <= 2,
      `${label} field ${index} painted insets: ${above.toFixed(2)} above, ${below.toFixed(2)} below`);
  }
}

async function checkSummarySpacing(page, settle) {
  await page.mouse.move(1550, 930);
  for (const [lang, theme, zoom, width] of [['zh', 'light', .75, 504], ['en', 'dark', 1, 360], ['zh', 'dark', .4, 560]]) {
    await page.evaluate(async ({ lang, theme, width }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      const response = 'Walk from the bridge to the ferry.';
      const title = lang === 'zh' ? '傍晚的渡口' : 'Evening ferry';
      const items = [true, false, false, false].map((done, i) => ({ id: 't' + i, title: 'Task ' + i, done }));
      const nodes = ['chat', 'agent', 'todo'].map((id, i) => ({
        id, type: 'thought', width, position: { x: (width + 48) * i, y: 0 },
        data: { detailLevel: 'summary', displayName: id === 'chat' ? (title + ' ').repeat(9) : title,
          displaySummary: response, question: 'Where?', response, responses: [response], responseIndex: 0,
          generatedBy: [id === 'agent' ? 'codex/codex/model' : 'local/model'], highlights: [], attachments: [],
          ...(id === 'todo' && { stepKind: 'todo', todo: { groups: [{ id: 'g', title, items }], turns: [], revision: 1 } }) },
      }));
      window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null });
    }, { lang, theme, width });
    await page.waitForFunction(() => document.querySelectorAll('.node-summary-heading').length === 3);
    await page.evaluate(() => document.fonts.ready);
    await setInitialCamera(page, { x: 120, y: 180, zoom });
    await settle();
    const band = id => page.locator(`.react-flow__node[data-id="${id}"] .node-summary-heading`);
    assert.ok((await band('chat').boundingBox()).height > (await band('agent').boundingBox()).height,
      'The long chat title must wrap to exercise multi-line centering');
    for (const id of ['chat', 'agent', 'todo']) {
      await checkSummaryBand(band(id), [lang, zoom, id].join('/'), id === 'todo' ? 2 : 1);
    }
    if (zoom === .75) {
      // Preserve the height, move only the ink and require the painted check to catch it.
      const before = await band('agent').boundingBox();
      const offset = await page.addStyleTag({ content: '.node-summary-heading { padding-block: 14px 2px !important; }' });
      try {
        assert.deepEqual(await band('agent').boundingBox(), before);
        await assert.rejects(checkSummaryBand(band('agent'), 'Off-center'), /painted insets/);
      } finally { await offset.evaluate(el => el.remove()); }
    }
    console.log('PASS summary band and task progress', lang, theme, zoom);
  }
}

async function checkConversation(root, label, scale, compact) {
  const disclosures = await checkReadingInsets(root, label, scale, compact);
  const tiles = root.locator('[data-question-attachment]');
  const bubble = root.locator('[data-conversation-user-message]').first();
  const edit = root.locator('[data-edit-question]');
  const answer = root.locator('[data-highlight-turn="response"]');
  const heading = answer.locator('h3');
  const first = answer.locator('p').first();
  const last = answer.locator(':scope > :last-child');
  const answerEdit = root.locator('[data-edit-response]');
  // A change shared by the card and the panel must still fail both checks.
  const related = 8, control = 4, section = 12;
  const rows = await visualGap(tiles.nth(1), tiles.nth(2), { scale });
  const question = await visualGap(tiles.nth(2), bubble, { scale });
  assertVisualGap(label + ' wrapped attachment rows', rows, related, 1);
  assertVisualGap(label + ' last attachment to question', question, related, 1);

  const afterHeading = await visualGap(heading, first, { scale });
  const paragraphs = await visualGap(first, last, { scale });
  assert.equal(await heading.evaluate(el => getComputedStyle(el).marginTop), '0px', label + ' first block');
  assert.equal(await last.evaluate(el => getComputedStyle(el).marginBottom), '0px', label + ' last block');
  // One shared style change could make both surfaces equally cramped.
  assertVisualGap(label + ' heading to first paragraph', afterHeading, 20, 2);
  assertVisualGap(label + ' paragraph break', paragraphs, 24, 2);
  assert.ok(paragraphs.gap > afterHeading.gap, label + ' preserve the paragraph break');

  // Include the icon's transparent inset in the painted gap. Check the hit boxes
  // separately so that shrinking a button cannot hide a second paragraph margin.
  const pencil = await visualGap(bubble, edit.locator('svg'), { scale });
  const actions = await visualGap(last, answerEdit.locator('svg'), { scale });
  const row = root.locator('[data-node-response-footer], .focus-response-actions');
  const [q, editBox, p, footer, copy, revise] = await Promise.all(
    [bubble, edit, last, row, row.locator('button').nth(1), answerEdit].map(el => el.boundingBox()));
  const distance = (a, b) => (b.y - a.y - a.height) / scale;
  const footerGap = compact ? control : section;
  assertVisualGap(label + ' question to pencil ink', pencil, 12, 2);
  assertVisualGap(label + ' answer to edit icon', actions, compact ? 22 : 30, 2);
  // A fully fitted split includes one logical pixel of rounding space.
  assert.ok(Math.abs(distance(q, editBox) - control) <= 1.5, label + ' question action clearance');
  assert.ok(Math.abs(distance(p, footer) - footerGap) <= 1.5, label + ' single footer inset');
  assert.ok(Math.abs((revise.x - copy.x - copy.width) / scale - control) <= 1, label + ' answer button spacing');
  console.log(label, { rows: rows.gap, question: question.gap, pencil: pencil.gap,
    afterHeading: afterHeading.gap, paragraphs: paragraphs.gap, actions: actions.gap });
  return { pencil, afterHeading, paragraphs, actions, footerGap, disclosures };
}

async function checkMetadataActions(root, scale, surface) {
  const expected = componentExpectations(import.meta.url, await root.evaluate(el => el.ownerDocument.documentElement.dataset.theme));
  const group = expected.pixels('inline-action-group.groupGap');
  const related = expected.pixels('inline-action-group.relatedGap');
  const hovered = expected.pixels('inline-action-group.hoverGap');
  const clearance = expected.pixels('node-metadata-editor.footerClearance');
  assert.deepEqual([group, related, hovered, clearance], [12, 8, 4, 8], surface + ' approved metadata spacing');
  const wand = root.locator('[data-node-metadata-generate]');
  const cancel = root.locator('[data-node-metadata-cancel]');
  const save = root.locator('[data-node-metadata-save]');
  const field = root.locator('[data-node-title-input]');
  // Equal hit gaps leave the two form actions visibly closer to each other.
  const horizontal = { axis: 'x', scale };
  const left = await visualGap(wand, cancel, horizontal);
  const right = await visualGap(cancel, save, horizontal);
  assertVisualGap(surface + ' wand to Cancel', left, group, 1.5);
  assertVisualGap(surface + ' Cancel to Save', right, related, 1.5);
  assert.ok(left.gap > right.gap + 1, surface + ' Cancel and Save should form a pair');
  const summary = root.locator('[data-node-summary-input]');
  const inset = await actionPaint(save, summary, scale, cancel);
  assertInlinePrimaryPaint(surface, inset, scale);
  const above = await visualGap(summary, save, { scale });
  const below = await visualGap(save, root.locator('[data-node-highlights]'), { scale });
  assertVisualGap(surface + ' summary to Save', above, clearance, 1.5);
  assertVisualGap(surface + ' Save to divider', below, clearance, 1.5);
  assertVisualGap(surface + ' balanced Save', above, below.gap, 1.5);
  const hover = { ...horizontal, minChannelDelta: 5 };
  await wand.hover();
  assertVisualGap(surface + ' wand hover to Cancel label', await visualGap(wand, cancel, hover), related, 1.5);
  await cancel.hover();
  assertVisualGap(surface + ' Cancel hover to Save fill', await visualGap(cancel, save, hover), hovered, 1.5);
  expected.complete();
  await field.hover();
  console.log('PASS metadata action spacing', surface, [left.gap, right.gap, above.gap, below.gap], inset);
}

async function checkMetadataAnchor(root, scale, panel, settle) {
  const header = root.locator(panel ? '.focus-panel-tabs' : '.thought-node-header');
  const toggle = root.locator('[data-node-metadata-toggle]');
  const label = toggle.locator('span').first();
  const measure = async () => {
    const [row, chevron, text, ink] = await Promise.all([
      toggle.boundingBox(), toggle.locator('svg').boundingBox(), label.boundingBox(),
      visualGap(header, label, { scale, glyphOverhang: true }),
    ]);
    return { height: row.height, center: chevron.y + chevron.height / 2, left: text.x, ink };
  };
  await label.hover();
  const before = await measure();
  await assertUnclippedLabel(label, 'Closed disclosure heading');
  await label.click();
  await root.locator('[data-node-title-input]').waitFor();
  await settle();
  const after = await measure();
  const surface = panel ? 'Panel' : 'Canvas';
  await assertUnclippedLabel(label, surface + ' open disclosure heading');
  await checkMetadataActions(root, scale, surface);
  await root.locator('[data-node-title-input]').press('Escape');
  await settle();
  const closed = await measure();
  for (const [state, measurement] of [['open', after], ['close', closed]]) {
    assertVisualGap(surface + ' name disclosure ink on ' + state, measurement.ink, before.ink.gap, 1);
    for (const key of ['height', 'center', 'left']) {
      assert.ok(Math.abs(before[key] - measurement[key]) < .5, surface + ' disclosure moved on ' + state + ': ' + key);
    }
  }
  console.log('PASS disclosure ink above title', surface, [before, after, closed].map(item => item.ink.gap));
}

async function checkDisclosures(panel, scale) {
  const title = panel.locator('[data-node-metadata-toggle] > span').first();
  const highlights = panel.locator('[data-highlight-disclosure] > span').first();
  const divider = panel.locator('[data-node-highlights]');
  const section = 12;
  const ink = { scale, glyphOverhang: true };
  const top = await visualGap(panel.locator('.focus-panel-tabs'), title, ink);
  const middle = await visualGap(title, highlights, { ...ink, divider });
  const bottom = await visualGap(highlights, panel.locator('[data-question-attachment]').first(), ink);
  assertVisualGap('Name and summary above the divider', top, middle.beforeLine, 2);
  assertVisualGap('Highlights below the divider', bottom, middle.afterLine + section, 2);
  assert.ok(Math.abs(middle.beforeLine - middle.afterLine) <= 2, 'Balanced divider');
  const [pen, close] = await Promise.all(['[data-highlighter-toggle]', '[data-node-details-close]']
    .map(selector => panel.locator(selector).boundingBox()));
  assert.ok(Math.abs(pen.x + pen.width / 2 - close.x - close.width / 2) <= 1, 'No empty scrollbar gutter beside the pen');
}

async function checkDraftSpacing(page, settle, card) {
  await page.evaluate(() => {
    const source = window.__store.getState().nodes[0];
    const draft = { ...source, id: 'draft', height: 400, style: { width: source.width, height: 400 },
      data: { ...source.data, question: '', initialDraftText: 'First line', response: '', responses: [], responseIndex: -1,
        fitContentHeight: false, promptGuidance: [], attachments: source.data.attachments.slice(0, 2) } };
    window.__store.setState({ nodes: [draft] });
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  });
  const composer = card.locator('.node-question-composer');
  const input = composer.locator('textarea');
  await input.waitFor();
  const measure = async height => {
    await page.evaluate(height => window.__store.setState(({ nodes }) => ({
      nodes: nodes.map(n => ({ ...n, height, style: { ...n.style, height } })),
    })), height);
    await settle();
    return visualGap(composer.locator('[data-question-attachment]').last(), input, { scale: 1 });
  };
  // The thumbnail container crosses 310px inside a tall card. Only a short
  // card should change the space between the file border and the first glyph.
  const normal = await measure(550);
  assertVisualGap('Regular fixed-height draft', await measure(400), normal.gap, 1);
  assertVisualGap('Compact fixed-height draft', await measure(280), normal.gap - 4, 1);
}

async function checkGuidance(root, label, scale) {
  const next = root.locator('[data-prompt-guidance-turn]');
  const file = next.locator('[data-question-attachment]');
  const message = next.locator('[data-conversation-user-message]');
  await message.waitFor();
  const gap = 8;
  const original = root.locator('[data-conversation-user-message]').first();
  assertVisualGap(label + ' question to follow-up file', await visualGap(original, file, { scale }), gap, 1);
  assertVisualGap(label + ' follow-up file to message', await visualGap(file, message, { scale }), gap, 1);
}

// Pin visible intervals in logical pixels independently of the settings form.
async function checkToolRows(page, toolbar, scale) {
  const gap = async (panel, label, before, after, target) => {
    const result = await visualGap(panel.locator(before), panel.locator(after), { scale });
    assertVisualGap(label, result, target, 2);
  };
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('a'));
  const properties = page.locator('[data-selection-properties]');
  await properties.waitFor();
  await gap(properties, 'Properties title to selection count', 'header .text-title', '[data-selection-summary]', 11);
  const field = name => `[data-editor-frame]:has([data-node-format-field="${name}"])`;
  await gap(properties, 'Width and height fields', field('width'), field('height'), 12);
  await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
  await properties.waitFor({ state: 'hidden' });

  await toolbar.locator('[data-layout-entry]').click();
  const layout = page.locator('[data-canvas-layout-panel]');
  await layout.waitFor();
  const choices = '[data-layout-scope] [role="radiogroup"]';
  await gap(layout, 'Layout scope label to choices', '[data-layout-scope] legend', choices, 10);
  await gap(layout, 'Layout scope choices to method label', choices, '[data-layout-method] legend', 15);
  await page.keyboard.press('Escape');
  await layout.waitFor({ state: 'hidden' });
}

async function seedConversations(page, cards) {
  await page.evaluate(cards => {
    const response = '### Heading\n\nFirst paragraph.\n\nAnswer';
    const nodes = cards.map(({ id, x = 0, y = 0, width, height }) => ({
      id, type: 'thought', position: { x, y }, width, height,
      data: { detailLevel: 'full', displayName: id, question: 'Question', response, fitContentHeight: height === undefined,
        responses: [response], responseIndex: 0, isCollapsed: false, isEditing: false, isLoading: false,
        tokenCount: 2, highlights: [], attachments: [1, 2, 3].map(n => ({
          id: id + n, name: n + '.txt', type: 'text/plain', content: id, size: 1,
        })) },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null });
  }, cards);
}

async function setAppearance(page, lang, theme) {
  await page.evaluate(async ({ lang, theme }) => {
    window.__store.getState().setSelectedNodeId(null);
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
  }, { lang, theme });
}

await withInteractionApp((page, settle) => checkSurfaceSpacing(page, settle, setAppearance),
  undefined, { deviceScaleFactor: 2 });

// Device density and reading zoom are independent. A non-integer density
// can move the text inside a correctly sized fill on the same canvas.
for (const deviceScaleFactor of [1, 1.25]) await withInteractionApp(async (page, settle) => {
  for (const [lang, theme, width] of [['zh', 'light', 400], ['en', 'dark', 280]]) {
    await setAppearance(page, lang, theme);
    await seedConversations(page, [{ id: lang, width, height: 440 }]);
    const node = page.locator(`.react-flow__node[data-id="${lang}"] .conversation-node`);
    await node.locator('[data-node-metadata-toggle]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await setInitialCamera(page, { x: 120, y: 140, zoom: 1.5 });
    await settle();
    const scale = await node.locator('[data-node-metadata-toggle]').evaluate(el => el.currentCSSZoom * window.__rf.getZoom());
    assert.ok(Math.abs(scale - 1) < .01, 'Controls should stop growing at reading size');
    await checkMetadataAnchor(node, 1, false, settle);
  }
}, undefined, { deviceScaleFactor });

await withInteractionApp(async (page, settle) => {
  const toolbar = page.locator('.canvas-toolbar-main[data-top-toolbar]');
  const settings = toolbar.locator('[data-settings-entry]');
  const icon = settings.locator('svg'), label = settings.locator('.canvas-toolbar-label');
  const more = toolbar.locator('[data-toolbar-more]');
  const menu = toolbar.locator('[data-toolbar-more-panel]');
  const card = id => page.locator(`[data-id="${id}"] .conversation-node[data-type-surface="canvas-geometry"]`);
  // Opening details shifts the camera left by half the panel width.
  await seedConversations(page, [{ id: 'a', x: 350, y: 160, width: 550 }, { id: 'b', x: 940, y: 160, width: 380 }]);
  for (const [lang, theme, zoom, id] of [['zh', 'light', 1, 'a'], ['en', 'dark', .75, 'b']]) {
    await setAppearance(page, lang, theme);
    await settle();
    await label.waitFor();
    const scale = await toolbar.evaluate(el => el.currentCSSZoom);
    const gap = 4, size = 32, inset = 16;
    const [button, adjacent] = await Promise.all([settings.boundingBox(), more.boundingBox()]);
    assert.ok(Math.abs((adjacent.x - button.x - button.width) / scale - gap) < .5);
    assert.ok([button.height, adjacent.height, adjacent.width].every(n => Math.abs(n / scale - size) < .5));
    const iconGap = () => visualGap(icon, label, { axis: 'x', scale });
    const spacing = await iconGap();
    assertVisualGap('Toolbar icon to label', spacing, gap, 2);

    // Shrink only the drawing. The SVG viewport, button and flex gap stay unchanged.
    const box = await icon.boundingBox();
    const shrink = await page.addStyleTag({ content:
      '[data-settings-entry] svg > * { transform-origin: center; transform: scale(.35); }' });
    try {
      assert.deepEqual(await icon.boundingBox(), box);
      assert.deepEqual(await settings.boundingBox(), button);
      const broken = await iconGap();
      assert.throws(() => assertVisualGap('Shrunken icon', broken, gap, 2), /painted gap/);
    } finally {
      await shrink.evaluate(el => el.remove());
    }

    await checkToolRows(page, toolbar, scale);
    await more.click();
    await menu.waitFor();
    await page.mouse.move(0, 0);
    const docked = await visualGap(toolbar, menu, { scale });
    assertVisualGap('Toolbar to menu surfaces', docked, inset, 1);
    const menuRows = await visualGap(menu.locator('[data-menu-diagnose]'), menu.locator('[data-share-canvas]'), { scale });
    assertVisualGap('More menu rows', menuRows, 23, 2);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    // The initial canvas fit runs after the first node measurements.
    await card('b').waitFor();
    await page.evaluate(zoom => window.__rf.setViewport({ x: 0, y: 0, zoom }, { duration: 0 }), zoom);
    await page.waitForFunction(zoom => window.__rf.getZoom() === zoom, zoom);
    await settle();
    const left = await card('a').boundingBox(), right = await card('b').boundingBox();
    assert.ok(Math.abs((right.x - left.x - left.width) / zoom - 40) < .1, 'Logical node placement');
    const cards = await visualGap(card('a'), card('b'), { axis: 'x', scale: zoom });
    assertVisualGap('Canvas card edges', cards, 40, 1);

    await page.evaluate(id => {
      window.__ui.getState().setPanelWidth(window.__store.getState().nodes.find(n => n.id === id).width);
      window.__ui.getState().setPanelOpen(true, id);
    }, id);
    const panel = page.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
    await panel.locator('[data-edit-response]').waitFor();
    await settle();
    const panelScale = await panel.evaluate(el => el.currentCSSZoom);
    await checkDisclosures(panel, panelScale);
    const details = await checkConversation(panel, 'Panel', panelScale, false);
    const nodeBox = await card(id).boundingBox();
    assert.ok(nodeBox.x >= 0 && nodeBox.x + nodeBox.width <= (await panel.boundingBox()).x, 'Entire question and answer in view');
    const node = await checkConversation(card(id), 'Canvas', zoom, id === 'b');
    assertVisualGap('Disclosure text across surfaces', node.disclosures.ink,
      details.disclosures.ink.gap - details.disclosures.row + node.disclosures.row, 2);
    assertVisualGap('Question to pencil across surfaces', node.pencil, details.pencil.gap, 2);
    assertVisualGap('Heading to text across surfaces', node.afterHeading, details.afterHeading.gap, 2);
    assertVisualGap('Paragraphs across surfaces', node.paragraphs, details.paragraphs.gap, 2);
    assertVisualGap('Answer to pencil across surfaces', node.actions,
      details.actions.gap - details.footerGap + node.footerGap, 2);
    await checkMetadataAnchor(panel, panelScale, true, settle);
    await checkMetadataAnchor(card(id), zoom, false, settle);
    await page.evaluate(id => {
      const guide = { id: 'next', text: 'Follow-up', target: { versionKey: 'v1' }, receivedAt: '2020-01-01T00:00:00Z',
        attachments: [{ id: 'extra', name: 'extra.txt', type: 'text/plain', content: 'x', size: 1 }] };
      window.__store.setState(({ nodes }) => ({ nodes: nodes.map(n => n.id === id
        ? { ...n, data: { ...n.data, promptVersions: ['v1'], promptGuidance: [guide] } } : n) }));
    }, id);
    await settle();
    await checkGuidance(card(id), 'Canvas', zoom);
    await checkGuidance(panel, 'Panel', panelScale);
    await panel.locator('[data-focus-tab="materials"]').click();
    const file = panel.locator('.focus-panel-inspect [data-attachment-open]').first();
    await file.waitFor();
    const info = await visualGap(file.locator('.text-control'), file.locator('.text-meta'), { scale: panelScale });
    // The smaller size label shares the surrounding reading line's baseline.
    assertVisualGap('Local file name to size', info, 16, 2);
    await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
    console.log('PASS painted spacing', lang, theme, { scale, zoom, icon: spacing.gap, menu: docked.gap, cards: cards.gap });
  }
  await checkDraftSpacing(page, settle, card('draft'));
  await checkAnswerStates(page, settle, card('spacing'));
  await checkBubbleInsets(page, settle, card('spacing'));
  await checkSummarySpacing(page, settle);
}, undefined, { deviceScaleFactor: 2 });
