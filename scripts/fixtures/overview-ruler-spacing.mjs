import assert from 'node:assert/strict';
import { assertVisualGap, visualGap } from './visual-spacing.mjs';

// Reproduce a long horizontal conversation. Measure against the painted card
// and the neighboring gesture surface, independently of the projection code.
export async function checkRulerSpacing(page, output) {
  await page.evaluate(async () => {
    const { setRulerAppearance } = await import('/src/lib/overview-ruler-style.ts');
    setRulerAppearance({ style: 'number-line', trackWidth: 6 });
    const names = ['整理观察记录', '提取天气信息', '分析观测时段', '核对物种记录', '比较两条路线', '筛选样本', '复核数据', '汇总观察结果'];
    const nodes = names.map((question, i) => {
      const response = Array.from({ length: [5, 5, 7, 4, 6, 3, 5, 4][i] }, (_, j) =>
        '## 样点 ' + (j + 1) + '\n\n记录岸边样点的时间、潮位与能见度，核对现场笔记。').join('\n\n');
      return { id: 'obs-' + i, type: 'thought', position: { x: 780 * i, y: 0 }, width: 700, height: 680,
        measured: { width: 700, height: 680 }, dragHandle: '.drag-handle',
        data: { detailLevel: i ? 'compact' : 'full', question, displayName: question, response,
          responses: [response], responseIndex: 0, tokenCount: 0, highlights: [], attachments: [],
          summaries: ['按时间整理各样点的观察记录。'], isCollapsed: false } };
    });
    const edges = nodes.slice(1).map((n, i) => ({ id: 'link-' + i, type: 'thought', source: nodes[i].id, target: n.id }));
    window.__ui.getState().setPanelOpen(false);
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges }], historyIndex: 0 });
    await window.__rf.setViewport({ x: 80, y: 180, zoom: .25 }, { duration: 0 });
  });
  const settle = () => page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
  const owner = page.locator('.react-flow__node[data-id="obs-1"]');
  const first = owner.locator('[data-overview-ruler-mark]').first();
  await first.waitFor();
  await settle();
  const layout = await page.evaluate(async () => {
    const state = window.__store.getState();
    return state.applyCanvasLayout({ direction: 'horizontal', density: 'standard', method: 'chains', route: 'auto' });
  });
  assert.ok(layout.ok, JSON.stringify(layout));
  const positions = () => page.evaluate(() => window.__store.getState().nodes.map(n => n.position));
  const stable = await positions();
  assert.deepEqual(stable, Array.from({ length: 8 }, (_, i) => ({ x: i * 804, y: 0 })));
  const sample = async zoom => {
    await page.evaluate(z => window.__rf.setViewport({ x: 285 - 804 * z, y: 180, zoom: z }, { duration: 0 }), zoom);
    await settle();
    return owner.evaluate(el => {
      const a = el.querySelector('[data-node-detail-level]').getBoundingClientRect();
      const next = document.querySelector('.react-flow__node[data-id="obs-2"]');
      const b = next.querySelector('[data-node-detail-level]').getBoundingClientRect();
      const resize = next.querySelector('[data-resize-edge="left"]').getBoundingClientRect();
      const ruler = el.querySelector('[data-overview-ruler]');
      const marks = [...ruler.querySelectorAll('[data-overview-ruler-mark]')];
      const digit = marks[0].querySelector('.ruler-number') ?? marks[0];
      const gap = digit.getBoundingClientRect().left - a.right;
      const far = b.left - ruler.getBoundingClientRect().right;
      const first = marks[0].getBoundingClientRect();
      const y = first.y + first.height / 2;
      const owns = mark => {
        const box = mark.getBoundingClientRect();
        return mark.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      };
      const hit = getComputedStyle(marks[0], '::after');
      const end = first.left + (parseFloat(hit.left) + parseFloat(hit.width)) * window.__rf.getZoom();
      const targets = marks.map(mark => {
        const box = mark.getBoundingClientRect();
        const radius = parseFloat(getComputedStyle(mark, '::after').height) * window.__rf.getZoom() / 2;
        const center = box.y + box.height / 2;
        return { top: center - radius, bottom: center + radius };
      });
      const separated = targets.every((target, i) => !i || target.top >= targets[i - 1].bottom - .1);
      return { label: ruler.dataset.rulerLabel, gap, far, hits: marks.map(owns), port: marks[0].dataset.handleid,
        separated, overrun: end - resize.left, x: first.x + first.width / 2, y, top: a.top, height: a.height };
    });
  };
  const handle = await first.getAttribute('data-handleid');
  for (const lighting of ['light', 'dark']) {
    await page.evaluate(async value => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(value), lighting);
    for (const zoom of [.16, .22, .25, .32, .4, .6, 1]) {
      const result = await sample(zoom);
      const message = lighting + ' ' + zoom + ' ' + JSON.stringify(result);
      assert.equal(result.label, zoom <= .22 ? 'ticks' : zoom <= .32 ? 'number' : 'dash', message);
      assert.equal(result.port, handle);
      assert.ok(result.gap >= 0 && result.far > result.gap, message);
      assert.ok(result.overrun < .3, message);
      assert.ok(result.separated, message);
      assert.equal(result.hits.length, 5, message);
      assert.ok(result.hits.every(Boolean), message);
      assert.deepEqual(await positions(), stable);
      if (zoom === .25) {
        // Measure the rasterized digit and rail against the visible card
        // edges in screen CSS pixels, independently of the handle boxes.
        const screen = { axis: 'x', scale: 1 };
        const next = page.locator('.react-flow__node[data-id="obs-2"] > [data-node-detail-level]');
        const near = await visualGap(owner.locator(':scope > [data-node-detail-level]'), first.locator('.ruler-number'), screen);
        const far = await visualGap(owner.locator('[data-overview-ruler]'), next, screen);
        assertVisualGap('Card to first chapter', near, 3, 1);
        assertVisualGap('Ruler to next card', far, 12, 1.5);
        console.log('Ruler at 25%', lighting, { ...result, painted: [near.gap, far.gap] });
        await page.screenshot({ path: output + '/layout-' + lighting + '.png',
          clip: { x: 270, y: result.top - 22, width: 610, height: result.height + 44 } });
      }
    }
  }
  const moveNext = x => page.evaluate(left => {
    const state = window.__store.getState();
    state.setNodes(state.nodes.map(n => n.id === 'obs-2' ? { ...n, position: { ...n.position, x: left } } : n));
  }, x);
  await moveNext(stable[1].x + 700 + 48);
  const narrow = await sample(.25);
  assert.equal(narrow.label, 'ticks');
  assert.equal(narrow.port, handle);
  assert.ok(narrow.gap > 0 && narrow.gap < narrow.far && narrow.overrun < .3, JSON.stringify(narrow));
  assert.ok(narrow.separated && narrow.hits.every(Boolean), JSON.stringify(narrow));
  assert.deepEqual((await positions())[1], stable[1]);
  await moveNext(stable[2].x);
  const point = await sample(.25);
  assert.equal(point.label, 'number');
  assert.equal(point.port, handle);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(() => document.querySelector('[data-id="obs-1"] [data-overview-ruler-mark][aria-current="true"]'));
  assert.equal(await page.locator('[data-id="obs-2"] [data-overview-ruler-mark][aria-current="true"]').count(), 0);
  assert.deepEqual(await positions(), stable);
  console.log('PASS horizontal automatic layout, zoom, resize clearance and chapter ownership at 16% to 100%');
}
