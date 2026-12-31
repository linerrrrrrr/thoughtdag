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
  const fold = rail.locator('[data-flow-fold]');
  const reading = rail.locator('[data-rail-reading]');
  const add = rail.locator('[data-rail-new]');
  const dock = node.locator('.side-chat-window[data-side-placement="left"]');
  const activity = node.locator('[data-reading-slot] [data-history-card]');
  const heat = node.locator('[data-reading-paper][data-heat]');
  const controls = activity.locator('[data-review-controls]');
  const opacity = controls.getByRole('slider');
  const mapButton = controls.locator('[data-switch-map]');
  const visits = n => activity.locator('.rc-bin[data-visits="' + n + '"]').waitFor();
  const overview = node.locator('[data-heat-map]');
  const marks = heat.locator('[data-heat-layer] i').first();
  const branches = () => page.evaluate(() => window.__store.getState().edges.filter(e => e.data?.sideDock === 'root').length);
  const width = () => dock.evaluate(el => el.offsetWidth);
  const snapshot = async name => {
    if (process.env.PDF_READING_QA) await page.screenshot({ path: process.env.PDF_READING_QA + '/dock-' + name + '.png' });
  };
  async function resizePdf(width, height = 730) {
    await page.evaluate(size => window.__store.setState(s => ({
      nodes: s.nodes.map(n => n.id === 'observations' ? { ...n, ...size } : n),
    })), { width, height });
    await page.waitForFunction(({ width, height }) => {
      const el = document.querySelector('.react-flow__node[data-id="observations"]');
      return el.offsetWidth === width && el.offsetHeight === height;
    }, { width, height });
  }
  async function checkToolbar() {
    await page.mouse.move(0, 0);
    await settle();
    assert.equal(await heat.locator('[data-reading-return],[data-stats-toggle]').count(), 0);
    assert.equal(await heat.locator('.pdf-document-toolbar [data-heat-toggle],.pdf-document-toolbar [data-switch-map]').count(), 0);
    assert.equal(await node.locator('[data-heat-toggle]').count(), 0);
    assert.equal(await node.locator('[data-switch-map]').count(), 1);
    assert.equal(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    const order = await activity.evaluate(card => {
      const sections = ['[data-review-controls]', '[role=tablist]'];
      if (card.clientHeight >= 650) sections.push('.rc-heading', '[data-chart-plot]', '.rc-calendar', '[data-breakdown]');
      const boxes = sections.map(selector => card.querySelector(selector).getBoundingClientRect());
      return boxes.every((box, i) => box.height > 0 && (!i || box.top >= boxes[i - 1].bottom - 1));
    });
    assert.ok(order, 'Heat controls, tabs, chart, calendar and detail rows must stay in order');
    const issues = await heat.locator('.pdf-document-toolbar').evaluate(bar => {
      const problems = [];
      const bounds = bar.getBoundingClientRect();
      if (bar.querySelector('[data-reading-tools],[data-wave-tools]')) problems.push('aids in document toolbar');
      if (bar.scrollWidth > bar.clientWidth + 1 || bar.scrollHeight > bar.clientHeight + 1) problems.push('overflow');
      for (const button of bar.querySelectorAll('button')) {
        const r = button.getBoundingClientRect();
        if (!r.width && button.closest('[data-wave-tools]')) continue;
        if (!r.width || !r.height || r.left < bounds.left - 1 || r.right > bounds.right + 1
            || r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1
            || !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
          problems.push(button.ariaLabel || button.dataset.action || 'clipped control');
      }
      return problems;
    });
    assert.deepEqual(issues, [], 'PDF toolbar at ' + await node.evaluate(el => el.offsetWidth + 'x' + el.offsetHeight));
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
    assert.equal(await activity.locator('.hist-head > svg').count(), 0);
    assert.equal(await activity.locator('.hist-head [data-reading-tools]').count(), 0);
    assert.equal(await activity.locator('.rc-body [data-reading-tools]').count(), 1);
    assert.ok(await activity.locator('.hist-head').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await activity.locator('.rc-body [data-action=guide]').isVisible());
    assert.ok(await activity.locator('.rc-body [data-action=wave]').isVisible());
    assert.equal(await activity.locator('[data-hide-stats],[data-tracking-state=enabled]').count(), 0);
    assert.doesNotMatch(await activity.locator('.hist-head').innerText(), /记录中|Tracking/);
    assert.equal(await controls.getByRole('checkbox').count(), 0);
    await mapButton.waitFor();
    await controls.locator('.spectrum').waitFor();
    await opacity.waitFor();
    assert.equal(await activity.locator('[data-palette-settings],[data-total-days],[data-total-count]').count(), 0);
    assert.equal(await reading.getAttribute('aria-pressed'), 'true');
    assert.equal(await dock.count(), 1);
    assert.equal(await page.locator('[data-history-card]').count(), 1);
  }
  async function checkCollapsed() {
    await dock.waitFor({ state: 'detached' });
    await heat.waitFor({ state: 'detached' });
    assert.equal(await node.locator('[data-review-controls],[data-heat-layer],[data-heat-map],[data-history-card],[data-reading-tools],[data-wave-tools]').count(), 0);
    assert.equal(await reading.getAttribute('aria-pressed'), 'false');
    assert.equal(await node.locator('[data-reading-overview]').count(), 0);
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
    assert.equal(await guide.count(), 0);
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
    for (const control of [fold, resume]) {
      assert.equal(await control.getAttribute('aria-label'), '收起侧边卡片');
      assert.equal(await control.getAttribute('data-tooltip'), '收起侧边卡片');
    }
    await activity.locator('.rc-quiet').waitFor();
    // Dock geometry must not cascade through the PDF's pages on each pan.
    const traversal = await sheet.evaluate(async paper => {
      const rf = window.__rf, start = rf.getViewport();
      const owner = paper.closest('.react-flow__node');
      const panel = owner.querySelector('[data-reading-slot]'), rail = owner.querySelector('.side-chat-rail');
      const viewport = paper.closest('.pdf-page-viewport');
      const originalScroll = viewport.scrollTop;
      const samples = [];
      for (const y of [-150, -245, -800, -190, start.y]) {
        await rf.setViewport({ ...start, y });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = panel.getBoundingClientRect(), style = getComputedStyle(paper);
        samples.push({
          y, top: box.top, height: box.height, rail: rail.getBoundingClientRect().top,
          visible: panel.checkVisibility({ visibilityProperty: true }),
          inherited: ['--side-top', '--side-height'].filter(key => style.getPropertyValue(key)),
          samePage: paper.isConnected && viewport.scrollTop === originalScroll,
        });
      }
      return samples;
    });
    for (const sample of traversal) {
      assert.deepEqual(sample.inherited, [], 'Panning must not restyle every page with the dock coordinates');
      assert.ok(sample.samePage, 'Panning keeps the original PDF and scroll position');
      assert.equal(sample.visible, sample.y > -730);
      if (!sample.visible) continue;
      assert.ok(Math.abs(sample.top - Math.max(sample.y, 0)) < 1 && Math.abs(sample.rail - sample.top) < 1);
      assert.ok(Math.abs(sample.height - (730 + Math.min(sample.y, 0))) < 1);
    }
    assert.equal(await activity.locator('[data-reading-log][open],button[data-breakdown]').count(), 0);
    assert.equal(await activity.locator('[data-breakdown] [data-time-source]').count(), 5);
    assert.ok(await activity.locator('[data-inferred-switch]').isVisible());
    assert.ok(await activity.locator('[data-chart-plot]').isVisible());
    assert.doesNotMatch(await activity.innerText(), /划读次数|阅读天数/);
    const overviewTab = activity.getByRole('tab', { name: '阅读概览' });
    const countsTab = activity.getByRole('tab', { name: '划读与停留次数' });
    assert.equal(await overviewTab.getAttribute('aria-selected'), 'true');
    assert.equal(await activity.getByRole('tab').count(), 2);
    assert.equal(await activity.locator('.rc-dates,.date-switch,[data-total-seconds],[data-reading-log]').count(), 0);
    assert.doesNotMatch(await activity.innerText(), /停留时长|最近记录|记录中|退出热图/);
    const plot = activity.locator('[data-chart-plot]');
    const bars = plot.locator('.rc-bin');
    const calendar = activity.locator('.rc-calendar');
    const cells = calendar.locator('[data-linked-day]');
    const readout = activity.locator('[data-readout]');
    assert.equal(await plot.locator('[data-grip],[data-timeline],[role=slider]').count(), 0);
    assert.equal(await bars.count(), 30);
    assert.equal(await calendar.locator('thead').count(), 1);
    assert.equal(await calendar.locator('[scope=col]').count(), 7);
    assert.equal(await cells.count() % 7, 0);
    const today = await bars.last().getAttribute('data-date');
    const yesterday = await bars.nth(28).getAttribute('data-date');
    const dayCell = day => calendar.locator('[data-linked-day="' + day + '"]');
    await bars.nth(28).hover();
    await calendar.locator('[data-hovered]').waitFor();
    assert.equal(await readout.getAttribute('data-readout'), yesterday);
    assert.equal(await dayCell(yesterday).getAttribute('data-hovered'), 'true');
    await dayCell(today).hover();
    assert.equal(await bars.last().getAttribute('data-hovered'), 'true');
    await dayCell(today).click();
    await page.mouse.move(0, 0);
    await bars.nth(28).hover();
    assert.equal(await readout.getAttribute('data-readout'), yesterday);
    await page.mouse.move(0, 0);
    assert.equal(await readout.getAttribute('data-readout'), today);
    await activity.locator('.rc-heading').getByRole('button', { name: '次数' }).click();
    assert.equal(await readout.getAttribute('data-readout'), today);
    await page.keyboard.press('Escape');
    await activity.locator('[data-readout]').waitFor({ state: 'hidden' });
    await checkStats();
    await bars.last().press('Home');
    assert.ok(await bars.first().evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    const earliest = await bars.first().getAttribute('data-date');
    assert.equal(await dayCell(earliest).getAttribute('aria-pressed'), 'true');
    await page.mouse.move(0, 0);
    const rows = ['tip', 'advance', 'wave-rest', 'frame', 'inferred'];
    for (const [height, lines, hasChart, hasCalendar] of [
      [795, 5, true, true], [682, 5, true, true], [520, 5, true, false], [400, 4, false, false],
      [340, 3, false, false], [310, 2, false, false], [280, 1, false, false], [795, 5, true, true],
    ]) {
      await resizePdf(760, height);
      await settle();
      const state = await activity.evaluate(el => {
        const visible = q => [...el.querySelectorAll(q)].filter(e => getComputedStyle(e).visibility === 'visible' && !e.closest('[inert]'));
        const size = q => el.querySelector(q).clientHeight;
        return {
          lines: visible('[data-time-source]').map(e => e.dataset.timeSource),
          chart: visible('.rc-trend').length > 0, calendar: !!el.querySelector('.rc-calendar table'),
          diff: Math.abs(size('.rc-calendar') - size('.rc-trend')),
          fixed: [...el.querySelectorAll('.rc-calendar time')].every(t => t.offsetWidth === 30 && t.offsetHeight === 24 && t.closest('tr').offsetHeight === 28),
          overflow: el.querySelector('.rc-body').scrollWidth - el.querySelector('.rc-body').clientWidth,
        };
      });
      assert.deepEqual(state.lines, rows.slice(0, lines), 'Details at height ' + height);
      assert.equal(state.chart, hasChart, 'Chart at height ' + height);
      assert.equal(state.calendar, hasCalendar, 'Calendar at height ' + height);
      assert.ok(state.fixed && state.overflow <= 1, 'Fixed calendar cells and no overflow at ' + height);
      if (hasCalendar) assert.ok(state.diff <= 1, 'Chart and calendar share the available height');
      assert.equal(await bars.first().getAttribute('aria-pressed'), 'true');
    }
    // Check the same visible content on both sides of former layout breakpoints.
    for (const h of [516, 654, 789]) {
      const positions = [];
      for (const height of [h, h + 1, h]) {
        await resizePdf(760, height);
        await settle();
        positions.push(await activity.evaluate(el => {
          const top = selector => el.querySelector(selector).getBoundingClientRect().top;
          return [top('.rc-tabs'), top('.rc-trend'), top('.rc-calendar'), top('.hist-breakdown')];
        }));
      }
      assert.deepEqual(positions[0], positions[2]);
      assert.ok(positions[0].every((y, i) => Math.abs(y - positions[1][i]) <= 1), 'No layout jump at height ' + h);
    }
    await resizePdf(760, 795);
    await settle();
    await activity.locator('[data-unpin]').click();
    await resizePdf(760, 1000);
    await settle();
    const past = await cells.first().getAttribute('data-linked-day');
    assert.ok(past < earliest);
    await cells.first().click();
    assert.equal(await bars.first().getAttribute('data-date'), past);
    await cells.first().click();
    assert.equal(await bars.last().getAttribute('data-date'), today);
    await resizePdf(760);
    await settle();
    await dayCell(today).press('ArrowUp');
    assert.equal(await readout.getAttribute('data-readout'), await bars.nth(22).getAttribute('data-date'));
    await overviewTab.focus();
    await overviewTab.press('ArrowRight');
    assert.equal(await countsTab.getAttribute('aria-selected'), 'true');
    assert.equal(await activity.locator('[data-count-kind]').count(), 2);
    await countsTab.press('ArrowLeft');
    assert.equal(await overviewTab.getAttribute('aria-selected'), 'true');
    console.log('PASS linked dates, fixed weekly grid, pinning, keyboard and progressive resizing');
    await activity.locator('.rc-switch').getByRole('button', { name: '次数' }).click();
    await activity.locator('[data-plot-metric=count]').waitFor();
    await activity.locator('.rc-switch').getByRole('button', { name: '时长' }).click();
    await activity.locator('[data-plot-metric=time]').waitFor();
    const palette = controls.locator('.legend');
    await palette.click();
    await page.locator('.colors-pop').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.colors-pop').waitFor({ state: 'detached' });
    await checkStats();
    assert.equal(await opacity.inputValue(), '0');
    assert.equal(await heat.count(), 0);
    await overview.waitFor();
    await opacity.fill('32');
    const originalOpacity = Number(await opacity.inputValue());
    await opacity.press('ArrowRight');
    assert.equal(Number(await opacity.inputValue()), originalOpacity + 1);
    await opacity.press('ArrowLeft');
    const grip = dock.locator('[data-side-width]');
    const original = await width();
    for (let w = original; w > 256; w -= 10) {
      await grip.press('Shift+ArrowRight');
      await settle();
    }
    assert.equal(await width(), 256);
    for (const tab of [countsTab, overviewTab]) {
      await tab.click();
      assert.ok(await activity.evaluate(el =>
        [...el.querySelectorAll('[role=tab], [role=tabpanel]:not([hidden]), .rc-body, [data-review-controls]')]
          .every(box => box.scrollWidth <= box.clientWidth + 1)), 'Both views must fit the minimum side width');
    }
    await grip.press('Home');
    await settle();
    assert.equal(await width(), original);
    await grip.press('Shift+ArrowLeft');
    await settle();
    const saved = await width();
    assert.equal(saved, original + 10);
    await countsTab.click();
    await activity.getByRole('searchbox').waitFor();
    assert.equal(await activity.locator('.hist-breakdown').count(), 0);
    await checkStats();
    await page.keyboard.press('Escape');
    await checkCollapsed();
    await page.keyboard.press('Escape');
    await checkClosed();
    assert.equal(await branches(), 0, 'The rail and activity panel are independent of the chat graph');

    // The overview changes the page width. Recompute the drag in page coordinates on every pass.
    async function selectLine() {
      await settle();
      const box = await sheet.boundingBox();
      const x = box.x + 40 * box.width / 500, y = box.y + 95 * box.height / 560;
      await page.mouse.move(x + 1, y);
      await page.mouse.down();
      await page.mouse.move(x + lines[0].length * 8.4 * box.width / 500 - 1, y, { steps: 20 });
      await page.mouse.up();
      await settle();
      assert.ok((await page.evaluate(() => getSelection().toString())).includes('first visit'));
    }
    assert.equal(await guide.count(), 0);
    assert.equal(await node.locator('[data-wave-tools],[data-reading-lens]').count(), 0);
    await selectLine();
    await node.locator('[data-document-more]').click();
    await page.locator('[data-document-actions-menu] [data-review-entry]').click();
    await checkStats();
    await visits(1);
    await activity.locator('.rc-switch').getByRole('button', { name: '次数' }).click();
    await marks.waitFor();
    await overview.waitFor();
    await bars.first().click();
    await marks.waitFor();
    await visits(1);
    await bars.first().click();
    await countsTab.click();
    await activity.locator('[data-kind=drag][data-count="1"]').waitFor();
    await snapshot('counts');
    await overviewTab.click();
    await mapButton.click();
    await overview.waitFor({ state: 'detached' });
    await marks.waitFor();
    await mapButton.click();
    await overview.waitFor();
    await checkToolbar();
    assert.equal(await opacity.getAttribute('min'), '0');
    assert.equal(Number(await opacity.inputValue()), originalOpacity);
    const lens = activity.locator('[data-action="wave"]');
    assert.match(await guide.getAttribute('aria-label'), /聚焦框/);
    assert.match(await lens.getAttribute('aria-label'), /逐字镜/);
    if (await guide.getAttribute('aria-pressed') === 'true') await guide.click();

    // A heat mark must let the underlying text receive the next drag.
    await countsTab.click();
    await selectLine();
    await activity.locator('[data-kind=drag][data-count="2"]').waitFor();
    assert.equal(await activity.locator('[data-count-kind=selections] .rc-count-total').getAttribute('data-count'), '2');
    await overviewTab.click();
    await visits(2);
    const viewport = node.locator('.pdf-page-viewport');
    const originalWidth = await viewport.evaluate(el => el.offsetWidth);
    const originalScroll = await viewport.evaluate(el => el.scrollTop);
    await opacity.press('Home');
    assert.equal(await opacity.inputValue(), '0');
    assert.equal(await heat.count(), 0);
    assert.equal(await viewport.evaluate(el => el.offsetWidth), originalWidth);
    assert.equal(await viewport.evaluate(el => el.scrollTop), originalScroll);
    assert.equal(await mapButton.isEnabled(), true);
    assert.equal(await mapButton.getAttribute('aria-pressed'), 'true');
    assert.equal(await node.locator('[data-heat-layer]').count(), 0);
    await overview.locator('[data-overview]').waitFor();
    await snapshot('plain-overview');
    await mapButton.click();
    await overview.waitFor({ state: 'detached' });
    assert.ok(await viewport.evaluate(el => el.offsetWidth) > originalWidth);
    assert.equal(await mapButton.getAttribute('aria-pressed'), 'false');
    await opacity.press('ArrowRight');
    await marks.waitFor();
    assert.equal(await overview.count(), 0, 'Raising opacity must respect a hidden overview');
    await opacity.press('Home');
    await mapButton.click();
    await overview.locator('[data-overview]').waitFor();
    assert.equal(await viewport.evaluate(el => el.offsetWidth), originalWidth);
    assert.equal(await node.locator('[data-heat-layer]').count(), 0);
    await checkStats();
    await selectLine();
    await visits(3);
    assert.equal(await marks.isVisible(), false);
    await fold.click();
    await checkCollapsed();
    assert.equal(await fold.getAttribute('aria-label'), '收起工具栏');
    await selectLine();
    await reading.click();
    await checkStats();
    await visits(4);
    assert.equal(await opacity.inputValue(), '0');
    assert.equal(await node.locator('[data-heat-layer]').count(), 0);
    await overview.locator('[data-overview]').waitFor();
    assert.equal(await mapButton.getAttribute('aria-pressed'), 'true');
    await opacity.press('ArrowRight');
    assert.equal(await opacity.inputValue(), '1');
    await overview.waitFor();
    await heat.locator('[data-heat-layer="1"] [data-value="4"]').first().waitFor();
    await checkStats();
    console.log('PASS independent heat and overview, continuous tracking with the dock open and collapsed');
    await resume.click();
    await checkCollapsed();
    await reading.click();
    await checkStats();
    assert.equal(await opacity.inputValue(), '1');
    await opacity.press('End');
    await overview.waitFor();
    await marks.waitFor();
    assert.equal(await width(), saved);
    await snapshot('activity');
    console.log('PASS reading rail, layered Escape and heat restored only on reopening statistics');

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
    assertVisualGap('Reading to chat', await visualGap(reading, switches.first(), spacing), 12, 1);
    assertVisualGap('Chat to new chat', await visualGap(switches.last(), add, spacing), 12, 1);
    const targets = await rail.locator('.side-chat-switches button').evaluateAll(items =>
      items.map(el => [el.offsetWidth, el.offsetHeight]));
    assert.deepEqual(targets, [[44, 40], [44, 40], [44, 40], [44, 40]], 'Reading, chats and New share the same hit area');
    await snapshot('shared');
    await rail.locator('[data-open-side="' + second + '"]').click();
    await checkChat(second, secondDraft);
    for (const zoom of [1, .8, 1.25]) {
      await setInitialCamera(page, { x: 650, y: zoom > 1 ? -70 : 110, zoom });
      const chat = await measureDock(zoom);
      await snapshot('chat-' + zoom);
      assert.equal(await dock.locator('[data-chat-hide]').count(), 0);
      await rail.locator('[data-flow-fold]').click();
      await dock.waitFor({ state: 'detached' });
      const collapsed = await rail.boundingBox();
      await reading.click();
      await checkStats();
      assert.deepEqual(await measureDock(zoom), chat, 'Opening reading activity must preserve the chat layout');
      await snapshot('reading-' + zoom);
      await fold.click();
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
    assert.equal(await rail.locator('[data-flow-fold]').getAttribute('aria-label'), '收起侧聊');
    await rail.locator('[data-flow-fold]').click();
    await checkCollapsed();
    assert.equal(await rail.locator('[data-flow-fold]').getAttribute('aria-label'), '收起工具栏');
    await rail.locator('[data-flow-fold]').click();
    await checkClosed();
    await resume.click();
    await checkChat(second, secondDraft);
    await resume.click();
    await checkCollapsed();
    await resume.click();
    await checkClosed();
    console.log('PASS one dock, shared width and two independent chat drafts');

    await page.evaluate(async () => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    });
    for (const width of [480, 340, 240]) {
      await resizePdf(width);
      assert.equal(await resume.getAttribute('aria-label'), 'Reading activity and side chats');
      await resume.click();
      await checkChat(second, secondDraft);
      await reading.click();
      await checkStats();
      await checkToolbar();
      await snapshot(String(width));
      if (width <= 340) {
        await resizePdf(width, 120);
        await checkToolbar();
        await snapshot(width + '-short');
        await activity.getByRole('tab', { name: 'Reads & pauses' }).click();
        const search = activity.getByRole('searchbox');
        await search.click();
        assert.ok(await search.evaluate(el => el === document.activeElement));
        await activity.getByRole('tab', { name: 'Overview' }).click();
        await resizePdf(width);
      }
      assert.equal(await fold.getAttribute('aria-label'), 'Collapse side panel');
      await fold.click();
      await checkCollapsed();
      await fold.click();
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
    // Keep both the left dock and the PDF header clear of the object format panel.
    await setInitialCamera(page, { x: 520, y: 110, zoom: 1 });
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
    assert.equal(await rail.locator('[data-rail-reading]').count(), 0);
    assert.equal(await add.count(), 1, 'The regular rail keeps its New side chat action');
    assert.equal(await branches(), 2);
    console.log('PASS freezing a PDF restores the regular side chat rail and keeps drafts');
  } catch (error) {
    await snapshot('failure');
    throw error;
  }
});
