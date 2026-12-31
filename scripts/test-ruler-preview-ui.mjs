import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const output = 'local-tests/ruler-preview';
await mkdir(output, { recursive: true });
await withInteractionApp(async (page, settle) => {
  const shot = name => page.screenshot({ path: output + '/' + name + '.png' });
  const settings = page.locator('[data-settings-panel]');
  const card = page.locator('[data-visual-card][data-preview-section="nodes"]');
  const frame = page.frameLocator('[data-visual-frame]');
  const node = frame.locator('.react-flow__node[data-id="chat"]');
  const ruler = node.locator('[data-overview-ruler]');
  const band = ruler.locator('[data-reading-band]');
  const presets = ['number-line', 'number', 'dual-track', 'single-gradient', 'minimap', 'marginalia'];
  const presetList = '[data-ruler-appearance] [role="group"] [data-ruler-sample]';
  const strip = card.locator('[data-ruler-appearance] [role="group"][data-ruler-strip]');
  const custom = strip.locator('button[data-ruler-load]');
  const assertFades = async (left, right) => {
    await settle();
    assert.deepEqual(await strip.evaluate(el => [
      el.hasAttribute('data-fade-left'), el.hasAttribute('data-fade-right'),
      getComputedStyle(el).maskImage !== 'none',
    ]), [left, right, left || right], 'Only scrollable edges fade');
  };
  const assertPresets = async container => {
    const listed = await container.locator(presetList).evaluateAll(samples => samples.map(el => el.dataset.rulerSample));
    assert.deepEqual(listed, presets, 'Each preset is offered exactly once and in order');
    const gradient = container.locator('[data-ruler-appearance] button:has([data-ruler-sample="single-gradient"])');
    assert.match(await gradient.innerText(), /单轨渐变/);
  };
  const section = key => card.locator(`[data-ruler-view="${key}"]`);
  const assertSection = async key => {
    const pages = card.locator('[data-ruler-page]:visible');
    assert.deepEqual(await pages.evaluateAll(els => els.map(el => el.dataset.rulerPage)), [key]);
    const tab = section(key);
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
    assert.equal(await tab.getAttribute('aria-controls'), await pages.getAttribute('id'));
  };
  // Presets stay above the tabs. Enter a tab only for its own controls.
  const reveal = async selector => {
    const control = card.locator(selector);
    await control.waitFor({ state: 'attached' });
    const key = await control.evaluate(el => el.closest('[data-ruler-page]')?.dataset.rulerPage);
    if (!key) {
      assert.ok(await control.isVisible());
      return control;
    }
    if (!await control.isVisible()) await section(key).click();
    await assertSection(key);
    return control;
  };
  const click = async selector => (await reveal(selector)).click();
  const choose = async style => {
    await strip.locator(`button[data-ruler-preset]:has([data-ruler-sample="${style}"])`).click();
    await node.locator(`[data-overview-ruler][data-ruler-style="${style}"]:not([data-ruler-composed])`).waitFor();
    await settle();
  };
  const customizeGradient = async () => {
    await choose('single-gradient');
    assert.ok(await card.locator('[data-ruler-range="content"]').isChecked());
    await click('[data-ruler-mark="number"] + span');
    await click('[data-ruler-layer="solid"]');
    await assertSection('fine');
    await ruler.locator('[data-ruler-solid]').waitFor();
    await ruler.locator('[data-ruler-lines]').waitFor();
    await ruler.locator('[data-ruler-number]').first().waitFor();
    await band.waitFor();
  };
  const saved = () => page.evaluate(async () => (await window.__importLive('/src/lib/overview-ruler-style.ts')).getRulerAppearance());
  const original = await saved();
  assert.equal(original.style, 'number-line');
  assert.equal(original.design, undefined, 'New installations use numbered marks without overrides');
  const selectedPreset = container => container.locator('[data-ruler-appearance] [aria-pressed="true"] [data-ruler-sample]');
  const params = card.locator('[data-visual-tab="parameters"]');
  const canvas = card.locator('[data-visual-tab="canvasTools"]');
  const focusRuler = async () => {
    await canvas.click();
    await click('[data-focus-ruler]');
    await params.click();
  };
  const view = () => node.evaluate(() => window.__rf.getViewport());
  const open = async selector => {
    await settings.locator(selector).click();
    await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 45000 });
    await ruler.waitFor();
    await settle();
  };
  const close = async apply => {
    await card.locator(apply ? '[data-visual-apply]' : '.visual-bar button:last-child').click();
    await settings.waitFor();
    await settle();
  };
  const reopenFromDisk = async () => {
    // A hash change alone reuses the previous in-memory settings store.
    const url = new URL(page.url());
    url.searchParams.set('reload', String(Number(url.searchParams.get('reload')) + 1));
    url.hash = 'settings/nodes/ruler';
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 45000 });
    await ruler.waitFor();
    await settle();
  };
  // Keep both highlights clear of adjacent headings so their individual
  // dimensions, colors and pointer targets can be measured at every preset.
  await page.evaluate(async () => {
    const { makeWetlands } = await window.__importLive('/src/lib/visual-scene.ts');
    const { set } = await window.__importLive('/src/lib/disk-storage.ts');
    const { nodes } = await makeWetlands({ pdf: '' });
    const chat = nodes.find(n => n.id === 'chat');
    chat.width = 340;
    chat.height = 420;
    // Avoid zooming a single card to fill the window after a reload.
    const center = { x: chat.position.x + chat.width / 2, y: chat.position.y + chat.height / 2, zoom: 1 };
    await set('thoughtdag:visual-scene:v1', { graph: { nodes: [chat], edges: [] }, center });
  });
  await openSettingsSection(page, 'nodes');
  await settings.locator('[data-ruler-appearance]').waitFor();
  await assertPresets(settings);
  assert.equal(await selectedPreset(settings).getAttribute('data-ruler-sample'), 'number-line');
  await shot('settings');
  await open('[data-preview-settings="nodes"]');
  await assertPresets(card);
  assert.equal(await selectedPreset(card).getAttribute('data-ruler-sample'), 'number-line');
  await node.locator('[data-ruler-style="number-line"]:not([data-ruler-fill]):not([data-ruler-composed])').waitFor();
  assert.ok(await card.locator('[data-ruler-range="content"]').isChecked());
  assert.equal(await band.count(), 0, 'The default reading position is shown by the node scrollbar alone');
  assert.equal(await strip.locator('button[data-ruler-preset]').count(), presets.length);
  await assertFades(false, await strip.evaluate(el => el.scrollWidth > el.clientWidth + 1));
  const drawings = await card.locator(presetList).evaluateAll(samples => samples.map(svg => ({
    top: svg.closest('button').getBoundingClientRect().top,
    card: !!svg.querySelector('rect[x="1"][y="1"]'),
  })));
  assert.ok(drawings.every(item => item.card && item.top === drawings[0].top), 'One row of node and ruler drawings');
  await assertSection('ticks');
  assert.equal(await card.locator('[data-ruler-summary], [data-ruler-previous], [data-ruler-scale]').count(), 0);
  const tickPage = card.locator('[data-ruler-page="ticks"]');
  for (const control of ['range', 'mark', 'section']) {
    assert.ok(await tickPage.locator('[data-ruler-' + control + ']').count() > 0);
  }
  const pointSwitch = card.locator('[data-ruler-point]');
  assert.equal(await pointSwitch.count(), 0);
  const sections = ['ticks', 'sizes', 'window', 'fine'];
  const sectionTabs = card.locator('[data-visual-pane="parameters"] [data-ruler-view]');
  const order = await sectionTabs.evaluateAll(tabs => tabs.map(el => el.dataset.rulerView));
  assert.deepEqual(order, sections);
  assert.equal(await card.locator('[data-ruler-page="saved"], [data-ruler-combine]').count(), 0);
  for (const [from, key, to] of [
    [order[0], 'ArrowDown', order[1]], [order[1], 'ArrowUp', order[0]],
    [order[0], 'End', order.at(-1)], [order.at(-1), 'Home', order[0]],
  ]) {
    await section(from).press(key);
    await assertSection(to);
    assert.equal(await card.locator(presetList + ':visible').count(), presets.length);
    assert.ok(await section(to).evaluate(el => el === document.activeElement));
  }
  await focusRuler();
  await page.waitForTimeout(370);
  const initialView = await view();
  const viewport = node.locator('[data-conversation-split][data-continuous-reading], [data-conversation-split]:not([data-continuous-reading]) [data-conversation-split-answer]');
  const scroll = async fraction => viewport.evaluate(async (pane, fraction) => {
    if (!pane.clientHeight || pane.scrollHeight <= pane.clientHeight || !/auto|scroll/.test(getComputedStyle(pane).overflowY)) {
      throw Error('Expected a scrollable demo conversation');
    }
    if (fraction !== undefined) pane.scrollTop = fraction * (pane.scrollHeight - pane.clientHeight);
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return pane.scrollTop;
  }, fraction);
  const checkRange = async (fill = false, trackContent = false) => {
    const result = await viewport.evaluate((pane, fill) => {
      const ruler = pane.closest('.react-flow__node').querySelector('.overview-ruler');
      const bounds = pane.getBoundingClientRect();
      const shell = ruler.parentElement.getBoundingClientRect();
      const inset = 8 * window.__rf.getZoom();
      const full = [shell.top + inset, shell.bottom - inset];
      // The reading pane has its own text zoom inside the canvas transform.
      const zoom = bounds.height / pane.offsetHeight;
      const start = bounds.top + pane.clientTop * zoom;
      const content = [start, start + pane.clientHeight * zoom];
      const edges = el => {
        const rect = el.getBoundingClientRect();
        return [rect.top, rect.bottom];
      };
      const center = el => {
        const rect = el.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      // Zoom can leave fractional scrollTop just beyond the integer layout range.
      const fraction = Math.min(1, Math.max(0, pane.scrollTop / (pane.scrollHeight - pane.clientHeight)));
      const [top, bottom] = fill ? full : content;
      // Filled marks retain half of their 14-unit hit target at either end.
      const pad = fill ? 7 * window.__rf.getZoom() : 0;
      const map = ruler.querySelector('[data-ruler-lines]');
      const cue = ruler.querySelector('[data-reading-band]');
      return { full, content, axis: edges(ruler), map: edges(map),
        lanes: [...ruler.querySelectorAll('[data-ruler-lane]')].map(edges),
        ticks: [...ruler.querySelectorAll('[data-overview-ruler-mark]')].map(center),
        cue: center(cue), expectedCue: top + pad + fraction * (bottom - top - 2 * pad) };
    }, fill);
    const { full, content, axis, map, lanes, ticks, cue, expectedCue } = result;
    const matches = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);
    const range = fill ? full : content;
    const [top, bottom] = range;
    assert.ok(!matches(full, content), 'The fixture must distinguish the two ranges');
    assert.ok(matches(axis, range) && matches(map, range), 'Content range ' + JSON.stringify(result));
    assert.ok(lanes.length && lanes.every(lane => matches(lane, trackContent ? content : full)),
      'Independent track range ' + JSON.stringify(result));
    assert.ok(ticks.length && ticks.every(y => y >= top - 1 && y <= bottom + 1));
    assert.ok(Math.abs(cue - expectedCue) <= 1, 'Reading cue follows the content range ' + JSON.stringify(result));
    return { axis, map, lanes, ticks };
  };
  const trackSwitch = '[data-ruler-page="fine"] [data-ruler-layer="trackContent"]';
  const toggleTrack = async (fill, enabled) => {
    const control = await reveal(trackSwitch);
    assert.equal(await control.getAttribute('aria-checked'), String(!enabled));
    const projection = () => ruler.evaluate(el => {
      const box = part => {
        const { x, y, width, height } = part.getBoundingClientRect();
        return [x, y, width, height];
      };
      return { marks: [...el.querySelectorAll('[data-overview-ruler-mark]')].map(box),
        cue: box(el.querySelector('[data-reading-band]')), map: box(el.querySelector('[data-ruler-lines]')),
        path: el.querySelector('[data-ruler-lines] path').getAttribute('d') };
    });
    const before = await projection();
    await control.click();
    await settle();
    assert.equal(await control.getAttribute('aria-checked'), String(enabled));
    await checkRange(fill, enabled);
    assert.deepEqual(await projection(), before, 'Track length alone preserves marks, map samples and reading cue');
  };
  const tops = () => ruler.locator('[data-overview-ruler-mark]').evaluateAll(marks => marks.map(el => el.style.top));
  const offset = () => band.evaluate(el => new DOMMatrix(el.style.transform).m42);
  const geometry = () => ruler.evaluate(el => {
    const marks = [...el.querySelectorAll('[data-overview-ruler-mark]')];
    const sources = window.__rf.getInternalNode('chat').internals.handleBounds.source;
    const box = part => {
      const { left, top, right, bottom } = part.getBoundingClientRect();
      return [left, top, right, bottom];
    };
    return {
      tracks: [...el.querySelectorAll('[data-ruler-lane]')].map(box),
      ports: marks.map(mark => {
        const { id, x, y, width, height } = sources.find(port => port.id === mark.dataset.overviewRulerMark);
        const rect = mark.getBoundingClientRect();
        return [id, x + width, y + height / 2, rect.right, rect.top + rect.height / 2];
      }),
    };
  });
  const scrollY = await scroll(.48);
  assert.ok(scrollY > 0);
  const handles = () => ruler.locator('[data-overview-ruler-mark]').evaluateAll(marks =>
    marks.map(el => el.dataset.overviewRulerMark).sort());
  const originalHandles = await handles();
  const defaults = {
    nodeGap: 10, numberSize: 8, chapterLength: 45, chapterWeight: 35, sectionLength: 60,
    sectionWeight: 60, highlightLength: 100, highlightWeight: 60, mapWidth: 65, mapWeight: 50,
  };
  const sizeControl = key => `[data-ruler-page="sizes"] input[type="range"][data-ruler-size="${key}"]`;
  const steps = card.locator('[data-ruler-page="sizes"] [data-ruler-step]');
  const assertSteps = async enabled => {
    assert.deepEqual(await steps.evaluateAll(inputs => inputs.map(input => +input.value)), enabled ? [2, 3, 4, 6] : []);
    assert.equal(await card.locator('[data-ruler-step]').count(), enabled ? 4 : 0, 'Only Sizes offers line spacing');
  };
  const assertNumberSize = async size => {
    const sizes = await ruler.locator('.ruler-number').evaluateAll(labels =>
      labels.map(el => parseFloat(getComputedStyle(el).fontSize)));
    assert.deepEqual(sizes, [size, size, size], 'Canvas chapter number font size in px');
  };
  const customize = card.locator('[data-ruler-appearance] button[data-ruler-new]');
  for (const style of presets) {
    await choose(style);
    assert.equal(await selectedPreset(card).getAttribute('data-ruler-sample'), style);
    assert.ok(await customize.locator('svg').isVisible(), 'The custom action stays visible for ' + style);
    assert.equal((await customize.innerText()).trim(), '自定义');
    assert.deepEqual(await view(), initialView);
    assert.equal(await scroll(), scrollY, 'Changing a preset keeps the content in view');
    assert.deepEqual(await handles(), originalHandles, 'Every source remains addressable with ' + style);
    const margin = style === 'marginalia', gradient = style === 'single-gradient';
    const hasMap = style === 'minimap' || gradient;
    assert.equal(await ruler.locator('[data-ruler-lane]').count(), style === 'dual-track' || margin ? 2 : 1);
    assert.equal(await ruler.locator('[data-ruler-lines]').count(), hasMap ? 1 : 0);
    await assertSteps(hasMap);
    const numbered = style.startsWith('number') || margin || gradient;
    assert.equal(await ruler.locator('[data-ruler-number]').count(), numbered ? 3 : 0);
    if (numbered) await assertNumberSize(defaults.numberSize);
    const controls = await card.locator('[data-ruler-page="sizes"] input[data-ruler-size]').evaluateAll(inputs =>
      Object.fromEntries(inputs.map(input => [input.dataset.rulerSize, input.valueAsNumber])));
    const expected = { ...defaults };
    if (!numbered) delete expected.numberSize;
    if (style === 'number' || margin) {
      delete expected.chapterLength;
      delete expected.chapterWeight;
    }
    if (!hasMap) {
      delete expected.mapWidth;
      delete expected.mapWeight;
    }
    assert.deepEqual(controls, expected, style + ' size controls');
    assert.equal(await ruler.locator('[data-ruler-span]').count(), margin ? 3 : 0);
    assert.equal(await ruler.locator('[data-ruler-summary-bin], [data-reading-previous], [data-ruler-kind="highlight"][data-pdf-count]').count(), 0);
    assert.equal(await band.isVisible(), gradient || margin);
    assert.equal(await pointSwitch.count(), 0);
    assert.equal(await node.locator('[data-overview-ruler][data-ruler-dot]').count(), style === 'number' ? 1 : 0);
    if (gradient) {
      assert.ok(await card.locator('[data-ruler-mark="dash"]').isChecked());
      assert.ok(await card.locator('[data-ruler-step="3"]').isChecked());
      assert.equal(await card.locator(trackSwitch).getAttribute('aria-checked'), 'false');
      assert.equal(await card.locator('[data-ruler-layer="solid"]').getAttribute('aria-checked'), 'false');
      assert.equal(await ruler.locator('[data-ruler-solid]').count(), 0);
      assert.ok(await band.evaluate(el => getComputedStyle(el).backgroundImage.includes('linear-gradient')));
      assert.ok(await card.locator('[data-ruler-range="content"]').isChecked());
      await checkRange(false, false);
    }
    if (margin || gradient) await shot(style);
    const gap = await reveal(sizeControl('nodeGap'));
    await gap.press('ArrowRight');
    assert.equal(await gap.inputValue(), '11', style + ' can be adjusted');
    await node.locator('[data-overview-ruler][data-ruler-composed]').waitFor();
    assert.equal(await selectedPreset(card).count(), 0);
    await choose(style);
    assert.equal(await gap.inputValue(), '10', style + ' remains an unmodified starting point');
    await section('ticks').click();
    assert.deepEqual(await saved(), original);
  }
  const adjustSize = async key => {
    const input = await reveal(sizeControl(key));
    const [min, max, step] = { nodeGap: [0, 32, 1], numberSize: [5, 16, 1], mapWidth: [10, 120, 5] }[key] ?? [10, 130, 5];
    assert.deepEqual(await input.evaluate(el => [+el.min, +el.max, +el.step]), [min, max, step], key + ' range');
    const start = defaults[key];
    assert.equal(Number(await input.inputValue()), start, key + ' default');
    const direction = key === 'numberSize' ? 1 : -1;
    for (let i = 1; i <= 2; i++) {
      await input.press(direction > 0 ? 'ArrowRight' : 'ArrowLeft');
      assert.equal(Number(await input.inputValue()), start + direction * step * i, key + ' step ' + i);
    }
    await settle();
    return direction;
  };
  const horizontalOffsets = () => node.evaluate(el => {
    const shell = el.querySelector('.conversation-node').getBoundingClientRect();
    const edge = el.querySelector('[data-ruler-span]') ?? el.querySelector('[data-ruler-lane]');
    const zoom = window.__rf.getZoom();
    return {
      gap: (edge.getBoundingClientRect().left - shell.right) / zoom,
      tips: [...el.querySelectorAll('[data-overview-ruler-mark]')].map(m =>
        (m.getBoundingClientRect().right - shell.right) / zoom),
    };
  });
  const dimensions = () => ruler.evaluate(el => {
    const box = selector => el.querySelector(selector).getBoundingClientRect();
    const chapter = box('[data-ruler-kind="chapter"]');
    const section = box('[data-ruler-kind="section"]');
    const highlight = box('[data-ruler-kind="highlight"]');
    const path = el.querySelector('[data-ruler-lines] path');
    return {
      numberSize: box('.ruler-number').height,
      chapterLength: chapter.width, chapterWeight: chapter.height,
      sectionLength: section.width, sectionWeight: section.height,
      highlightLength: highlight.width, highlightWeight: highlight.height,
      mapWidth: path.getBoundingClientRect().width, mapWeight: parseFloat(getComputedStyle(path).strokeWidth),
    };
  });
  await choose('number-line');
  await click('[data-ruler-layer="lines"]');
  await ruler.locator('[data-ruler-lines] path').waitFor({ state: 'attached' });
  await section('sizes').click();
  await assertSection('sizes');
  const originalTops = await tops();
  await assertSteps(true);
  const mapPath = ruler.locator('[data-ruler-lines] path');
  assert.ok(await card.locator('[data-ruler-step="4"]').isChecked());
  for (const step of [2, 3, 6, 4]) {
    const before = await mapPath.getAttribute('d');
    const selector = `[data-ruler-page="sizes"] [data-ruler-step="${step}"]`;
    await card.locator(selector + ' + span').click();
    await settle();
    assert.ok(await card.locator(selector).isChecked());
    assert.notEqual(await mapPath.getAttribute('d'), before, 'Line spacing updates the miniature');
    assert.deepEqual(await tops(), originalTops, 'Line spacing keeps vertical anchors fixed');
  }
  const gapSlider = card.locator(sizeControl('nodeGap'));
  const beforeGap = await horizontalOffsets();
  assert.ok(Math.abs(beforeGap.gap - defaults.nodeGap) < .1);
  await adjustSize('nodeGap');
  const afterGap = await horizontalOffsets();
  assert.ok(Math.abs(afterGap.gap - 8) < .1);
  assert.equal(afterGap.tips.length, beforeGap.tips.length);
  afterGap.tips.forEach((tip, i) => assert.ok(Math.abs(tip - beforeGap.tips[i] + 2) < .1,
    'Each outgoing tip travels with the ruler'));
  // Measure each slider separately. Number and chapter widths also affect the map.
  let prior = await dimensions();
  for (const key of Object.keys(prior)) {
    const direction = await adjustSize(key);
    const next = await dimensions();
    assert.ok(next[key] > 0 && (next[key] - prior[key]) * direction > 0,
      `${key} should ${direction > 0 ? 'grow' : 'shrink'} on canvas (${prior[key]} to ${next[key]})`);
    if (key === 'numberSize') await assertNumberSize(10);
    prior = next;
  }
  assert.deepEqual(await view(), initialView);
  assert.equal(await scroll(), scrollY);
  assert.deepEqual(await handles(), originalHandles);
  assert.deepEqual(await tops(), originalTops, 'Sizing keeps vertical anchors fixed');
  assert.deepEqual(await saved(), original, 'Sizing stays in the preview until applied');
  await shot('sizes');
  await choose('single-gradient');
  await click('[data-ruler-step="2"] + span');
  for (const key of Object.keys(defaults)) {
    const slider = card.locator(sizeControl(key));
    await slider.press('Home');
    assert.equal(await slider.inputValue(), key === 'nodeGap' ? '0' : key === 'numberSize' ? '5' : '10', key);
  }
  await settle();
  await assertNumberSize(5);
  const minimum = await dimensions();
  assert.ok(Object.values(minimum).every(n => n > 0), 'Every size remains positive at the lower limits');
  assert.ok(Math.abs((await horizontalOffsets()).gap) < .1);
  assert.deepEqual(await handles(), originalHandles);
  assert.deepEqual(await tops(), originalTops);
  assert.equal(await scroll(), scrollY);
  assert.deepEqual(await saved(), original);
  await shot('sizes-minimum');
  await choose('marginalia');
  await section('ticks').click();
  const clearance = await node.evaluate(el => {
    const shell = el.querySelector('.conversation-node');
    const outer = shell.getBoundingClientRect().right;
    const body = el.querySelector('[data-thought-body]');
    const pane = [...el.querySelectorAll('.conversation-split-answer, .conversation-split, [data-thought-body]')]
      .find(area => area.clientHeight && area.scrollHeight > area.clientHeight && /auto|scroll/.test(getComputedStyle(area).overflowY));
    return {
      gap: (el.querySelector('[data-ruler-span]').getBoundingClientRect().left - outer) / window.__rf.getZoom(),
      inset: body.getBoundingClientRect().right - pane.getBoundingClientRect().right,
    };
  });
  assert.ok(Math.abs(clearance.gap - defaults.nodeGap) < .1, 'The chapter span keeps the outside gutter');
  assert.ok(Math.abs(clearance.inset) < .1, 'The scrollbar goes to the inside edge');
  const chapterTicks = await tops();
  await scroll(.16);
  const before = await offset();
  await scroll(.88);
  assert.ok(await offset() > before);
  assert.equal(await ruler.locator('[data-reading-previous]').count(), 0);
  assert.deepEqual(await tops(), chapterTicks, 'Scrolling moves only the reading cue');
  assert.deepEqual(await handles(), originalHandles);
  await customizeGradient();
  const originalTicks = await tops();
  await scroll(0);
  const fixedRange = await checkRange();
  const start = await offset();
  await scroll(.5);
  assert.deepEqual(await checkRange(), fixedRange, 'Scrolling keeps lanes and tick centers stationary');
  const middle = await offset();
  await page.mouse.move(112, 72);
  await shot('combined');
  await card.screenshot({ path: output + '/parameters-card.png' });
  await params.press('ArrowRight');
  await assertSection('navigate');
  assert.equal(await card.locator('[data-visual-play]').isVisible(), false);
  await section('replay').click();
  await assertSection('replay');
  await card.locator('[data-visual-play]').waitFor();
  assert.equal(await card.locator('[data-ruler-designer]').isVisible(), false);
  assert.equal(await card.locator('[data-visual-apply]').isVisible(), false);
  await canvas.evaluate(el => el.blur());
  await settle();
  await shot('canvas');
  await card.screenshot({ path: output + '/canvas-card.png' });
  await canvas.press('Home');
  await assertSection('fine');
  await canvas.click();
  await assertSection('replay');
  await params.click();
  await assertSection('fine');
  assert.equal(await card.locator('[data-visual-play]').isVisible(), false);
  assert.equal(await offset(), middle);
  assert.deepEqual(await view(), initialView);
  assert.equal(await card.locator('[data-ruler-layer="lines"]').getAttribute('aria-checked'), 'true');
  await scroll(1);
  assert.deepEqual(await checkRange(), fixedRange);
  assert.ok(start < middle && middle < await offset(), 'The band follows the scroll position');
  assert.deepEqual(await tops(), originalTicks);
  await toggleTrack(false, true);
  await click('[data-ruler-range="fill"] + span');
  await node.locator('[data-ruler-fill]').waitFor();
  await settle();
  await checkRange(true, true);
  await toggleTrack(true, false);
  assert.notDeepEqual(await tops(), originalTicks);
  const beforeMapToggle = await tops();
  await click('[data-ruler-layer="lines"]');
  await ruler.locator('[data-ruler-lines]').waitFor({ state: 'detached' });
  await assertSteps(false);
  assert.deepEqual(await tops(), beforeMapToggle, 'Sampling body lines cannot move chapter anchors');
  await click('[data-ruler-method="slant"] + span');
  await node.locator('[data-ruler-reading="slant"]').waitFor();
  await close(false);
  assert.deepEqual(await saved(), original, 'Closing discards the draft');
  await open('[data-ruler-customize]');
  await focusRuler();
  await customizeGradient();
  assert.equal(await card.locator('[data-ruler-lanes]').count(), 2);
  await click('[data-ruler-lanes="separate"] + span');
  await ruler.locator('[data-ruler-lane="1"]').waitFor();
  assert.equal(await ruler.locator('[data-ruler-lane]').count(), 2);
  await checkRange();
  await toggleTrack(false, true);
  assert.equal(await ruler.locator('[data-ruler-lane]').count(), 2);
  await card.locator('.visual-footer button:first-child').click();
  await node.locator('[data-ruler-style="number-line"]:not([data-ruler-reading]):not([data-ruler-composed])').waitFor();
  assert.equal(await band.count(), 0, 'Reset restores the unpainted reading track');
  await customizeGradient();
  await click('[data-ruler-spans]');
  await click('[data-ruler-section="long"] + span');
  assert.equal(await pointSwitch.count(), 0);
  await ruler.locator('[data-ruler-span]').first().waitFor();
  await ruler.locator('[data-ruler-lines]').waitFor();
  await node.locator('[data-overview-ruler]:not([data-ruler-dot])').waitFor();
  await shot('custom');
  await adjustSize('numberSize');
  await adjustSize('nodeGap');
  await section('window').click();
  await assertSection('window');
  const reading = card.locator('[data-ruler-page="window"]');
  const curves = reading.locator('[data-ruler-curves]');
  await curves.waitFor();
  await curves.scrollIntoViewIfNeeded();
  assert.ok(await reading.locator('[data-ruler-method="luminance"]').isChecked());
  assert.equal(await reading.locator('[data-ruler-tone]').count(), 3);
  assert.deepEqual(await reading.locator('.ruler-slider input[type="range"]').evaluateAll(els => els.map(el => el.valueAsNumber)), [96, 30, 80]);
  assert.ok(await reading.locator('[data-ruler-tone="0"]').isChecked());
  assert.deepEqual(await curves.locator('[data-curve-handle]').evaluateAll(els => els.map(el => Number(el.getAttribute('aria-valuenow')))), [32, 72, 29, 58]);
  const path = kind => curves.locator(`path[data-ruler-function="${kind}"]`);
  const handle = key => curves.locator(`[role="slider"][data-curve-handle="${key}"]`);
  const value = async key => Number(await handle(key).getAttribute('aria-valuenow'));
  const strokes = [];
  for (const kind of ['band', 'ink']) {
    await path(kind).waitFor();
    const stroke = await path(kind).evaluate(el => getComputedStyle(el).stroke);
    assert.notEqual(stroke, 'none');
    strokes.push(stroke);
  }
  assert.notEqual(strokes[0], strokes[1], 'Band and ink have distinct colors');
  const bandPaint = () => band.evaluate(el => {
    const style = getComputedStyle(el);
    return style.backgroundImage + ' ' + style.maskImage;
  });
  const marks = ruler.locator('[data-ruler-main]');
  const inkPaint = () => marks.evaluateAll(els => els.map(el => {
    const number = el.querySelector('.ruler-number');
    return number ? getComputedStyle(number).backgroundImage : getComputedStyle(el).backgroundColor;
  }));
  const position = async () => ({ view: await view(), scroll: await scroll(), offset: await offset(), ruler: await geometry() });
  const drag = async (kind, key, initial, paint) => {
    const slider = handle(key);
    await slider.scrollIntoViewIfNeeded();
    assert.equal(await value(key), initial);
    const before = await position();
    const previous = await paint();
    const d = await path(kind).getAttribute('d');
    const { x, y, width, height } = await slider.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 24, y + height / 2, { steps: 6 });
    await page.mouse.up();
    await settle();
    const changed = await value(key);
    assert.notEqual(changed, initial, key + ' responds to dragging');
    assert.notEqual(await path(kind).getAttribute('d'), d, kind + ' curve updates');
    assert.notDeepEqual(await paint(), previous, kind + ' changes on the canvas');
    assert.deepEqual(await position(), before, key + ' keeps the camera, scroll, band and ports in place');
    await slider.press('ArrowLeft');
    assert.notEqual(await value(key), changed, key + ' responds to the keyboard');
    await slider.press('ArrowRight');
    assert.equal(await value(key), changed);
    await settle();
    return changed;
  };
  await scroll(.48);
  const bandTop = await drag('band', 'bandTop', 32, bandPaint);
  // A mark on the plateau keeps its full contrast. Sample a shoulder to test the transition.
  const onShoulder = () => marks.evaluateAll(els => els.some(el =>
    ['--reading-ink', '--reading-digits'].some(name => el.style.getPropertyValue(name).includes('color-mix'))));
  for (let i = 1; i < 80 && !await onShoulder(); i++) await scroll(i / 80);
  assert.ok(await onShoulder(), 'A painted mark crosses the ink transition');
  const inkStart = await drag('ink', 'inkStart', 29, inkPaint);
  await shot('reading-curves');
  const assertCurves = async () => {
    assert.equal(await value('bandTop'), bandTop);
    assert.equal(await value('inkStart'), inkStart);
  };
  const name = card.locator('[data-ruler-name]');
  const openCustom = async key => {
    await customize.click();
    await card.locator('[data-ruler-name]:focus').waitFor();
    await assertSection(key);
    assert.equal(await custom.count(), 0, 'Only Save as creates a combination');
    await assertCurves();
  };
  await openCustom('window');
  await name.fill(' 单轨渐变 ');
  assert.ok(await card.locator('[data-ruler-add]').isDisabled(), 'Built-in names are reserved');
  await name.press('Enter');
  assert.equal(await custom.count(), 0);
  await name.fill('阅读标尺');
  await name.press('Escape');
  await name.waitFor({ state: 'hidden' });
  await assertSection('window');
  await openCustom('window');
  assert.equal(await name.inputValue(), '阅读标尺', 'Refocusing preserves the draft name');
  await section('ticks').click();
  await name.waitFor({ state: 'hidden' });
  await assertSection('ticks');
  await canvas.click();
  await params.click();
  await assertSection('ticks');
  assert.equal(await pointSwitch.count(), 0);
  assert.ok(await card.locator('[data-ruler-section="long"]').isChecked());
  // Seven items can fit at desktop width. Exercise overflow at a real phone width.
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 800 });
  await settle();
  await openCustom('ticks');
  assert.equal(await name.inputValue(), '阅读标尺');
  assert.deepEqual(await saved(), original, 'Changing pages keeps the unsaved combination local');
  await click('[data-ruler-add]');
  await name.waitFor({ state: 'hidden' });
  const afterCopy = await saved();
  assert.deepEqual(afterCopy.saved.map(item => item.name), ['阅读标尺']);
  assert.equal(afterCopy.saved[0].params.bandTop, bandTop);
  assert.equal(afterCopy.saved[0].params.inkStart, inkStart);
  assert.deepEqual(afterCopy, { ...original, saved: afterCopy.saved }, 'Save as only adds a copy, leaving the active ruler unchanged');
  await assertSection('ticks');
  const assertCustomSelected = async () => {
    assert.equal(await custom.getAttribute('aria-pressed'), 'true');
    assert.equal(await strip.locator('[aria-pressed="true"]').count(), 1);
    assert.equal((await custom.locator('span').innerText()).trim(), '阅读标尺');
  };
  await assertCustomSelected();
  const samples = await strip.locator('svg[data-ruler-sample]').evaluateAll(els => els.map(el => el.dataset.rulerSample));
  assert.deepEqual(samples.slice(0, -1), presets, 'Custom previews follow the built-ins');
  assert.equal(new Set(samples).size, presets.length + 1);
  assert.equal(await custom.locator('svg[data-ruler-sample]').getAttribute('data-ruler-sample'), samples.at(-1));
  assert.ok(await strip.evaluate(el => el.scrollWidth > el.clientWidth + 2), 'The narrow strip overflows');
  await card.locator('[data-ruler-strip][data-fade-left]:not([data-fade-right])').waitFor();
  assert.ok(await strip.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft <= 2),
    'Adding a combination scrolls to the last preview');
  await shot('custom-added');
  const box = await strip.boundingBox();
  const dragRow = async (from, to) => {
    const y = box.y + box.height * .62;
    await page.mouse.move(box.x + box.width * from, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * to, y, { steps: 8 });
    await page.mouse.up();
    await assertCustomSelected();
  };
  await dragRow(.1, .9);
  await assertFades(false, true);
  await dragRow(.9, .1);
  await assertFades(true, false);
  await assertSection('ticks');
  for (const fraction of [0, .5, 1]) {
    await strip.evaluate((el, fraction) => {
      el.scrollTo({ left: (el.scrollWidth - el.clientWidth) * fraction, behavior: 'instant' });
    }, fraction);
    await assertFades(fraction > 0, fraction < 1);
    await assertCustomSelected();
  }
  await page.setViewportSize(desktop);
  await settle();
  await assertCustomSelected();
  await close(false);
  await reopenFromDisk();
  assert.deepEqual(await saved(), afterCopy, 'The new copy survives closing without applying and a fresh load');
  assert.equal(await selectedPreset(card).getAttribute('data-ruler-sample'), 'number-line');
  assert.equal(await band.count(), 0);
  assert.equal(await custom.getAttribute('aria-pressed'), 'false');
  await custom.click();
  await assertCustomSelected();
  await assertSection('ticks');
  await band.waitFor();
  await assertCurves();
  assert.deepEqual(await saved(), afterCopy);
  await close(true);
  const applied = await saved();
  assert.equal(applied.saved[0].name, '阅读标尺');
  assert.equal(applied.design.bandTop, bandTop);
  assert.equal(applied.design.inkStart, inkStart);
  const savedSizes = { ...defaults, numberSize: 10, nodeGap: 8 };
  for (const [key, value] of Object.entries(savedSizes)) assert.equal(applied.design[key], value, key + ' applied');
  assert.ok(applied.design.reading && applied.design.lines && applied.design.mark === 'number');
  assert.equal(applied.design.step, 3);
  assert.deepEqual(applied.saved[0].params, applied.design);
  assert.equal('scale' in applied.design, false);
  assert.equal(applied.design.section, 'long');
  assert.equal('summary' in applied.design || 'previous' in applied.design, false);
  assert.equal(applied.design.point, false);
  assert.ok(applied.design.spans);
  await reopenFromDisk();
  await band.waitFor();
  await ruler.locator('[data-ruler-span]').first().waitFor();
  await node.locator('[data-overview-ruler]:not([data-ruler-dot])').waitFor();
  assert.deepEqual(await saved(), applied, 'Reloading restores the full combination');
  await assertCustomSelected();
  await assertCurves();
  assert.equal(await card.locator(sizeControl('numberSize')).inputValue(), '10');
  await assertNumberSize(10);
  assert.equal(await gapSlider.inputValue(), '8');
  assert.ok(Math.abs((await horizontalOffsets()).gap - 8) < .1, 'Restored span keeps the chosen gap');
  await focusRuler();
  await click('[data-ruler-method="complement"] + span');
  await node.locator('[data-ruler-reading="complement"]').waitFor();
  await page.waitForTimeout(350);
  const chapter = ruler.locator('[data-ruler-number="02"]');
  await scroll(await chapter.evaluate(el => parseFloat(el.style.top) / 100));
  const beforeColors = await position();
  const swatch = curves.locator('.ruler-curves-swatch');
  const sample = strip.locator('[data-ruler-sample="single-gradient"]');
  const assertPalette = async (labels, chips, inks) => {
    assert.deepEqual(await reading.locator('[data-ruler-tone] + span').allTextContents(), labels);
    const tones = reading.locator('.ruler-tone');
    assert.deepEqual(await tones.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor)), chips);
    assert.ok(await tones.evaluateAll(els => els.every(el => el.offsetWidth === 8 && el.offsetHeight === 8)),
      'Swatches keep their circular shape in the segmented control');
    assert.equal(await sample.locator('[data-ruler-sample-edge]').evaluate(el => getComputedStyle(el).fill), chips[0]);
    assert.equal(await sample.locator('g > g:not([mask])').nth(1).evaluate(el => getComputedStyle(el).fill), inks[0]);
    for (const tone of [1, 2, 0]) {
      await click(`[data-ruler-tone="${tone}"] + span`);
      await settle();
      assert.equal(await band.evaluate(el => getComputedStyle(el, '::before').backgroundColor), chips[tone]);
      assert.ok(await swatch.locator('.ruler-curves-fill').evaluate((el, edge) => {
        const style = getComputedStyle(el);
        return style.backgroundImage.includes(edge) && style.backgroundImage.includes(' 2px') && style.maskImage.includes('linear-gradient');
      }, chips[tone]), 'The reading preview shows the selected two-pixel edge and fade');
      assert.ok(await band.evaluate(el => {
        const style = getComputedStyle(el);
        const scale = Number(style.getPropertyValue('--ruler-drawing-scale'));
        return style.maskImage.includes('linear-gradient') && Math.abs(parseFloat(style.left) + 3 * scale) < .01;
      }), 'Fade and edge stay in the gutter');
      assert.equal(await swatch.locator('span').nth(6).evaluate(el => getComputedStyle(el).color), inks[tone]);
      assert.equal(await chapter.evaluate(el => getComputedStyle(el).color), inks[tone]);
      assert.deepEqual(await position(), beforeColors);
    }
  };
  await assertPalette(['晴蓝', '青瓷', '青灰'],
    ['rgb(50, 120, 201)', 'rgb(20, 127, 118)', 'rgb(92, 113, 137)'],
    ['rgb(18, 62, 118)', 'rgb(16, 78, 72)', 'rgb(35, 57, 79)']);
  // Switch only the preview. The surrounding settings page remains light.
  await card.locator('.visual-bar button:first-of-type').click();
  await card.locator('[data-ruler-theme="dark"]').waitFor();
  await settle();
  await assertPalette(['冰蓝', '雾紫', '雾银'],
    ['rgb(126, 197, 255)', 'rgb(194, 178, 255)', 'rgb(193, 196, 199)'], Array(3).fill('rgb(236, 237, 255)'));
  await click('[data-ruler-method="slant"] + span');
  await settle();
  assert.match(await chapter.locator('.ruler-number').evaluate(el => getComputedStyle(el).backgroundImage), /rgb\(236, 237, 255\) 100%/);
  await click('[data-ruler-method="complement"] + span');
  await settle();
  await shot('adjust');
  await page.setViewportSize({ width: 930, height: 690 });
  await focusRuler();
  await page.waitForTimeout(330);
  assert.ok(await card.locator('.visual-options:visible').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot('narrow');
  const activeOptions = card.locator('[data-ruler-page]:visible');
  await activeOptions.evaluate(el => { el.scrollTop = 180; });
  const offsetBefore = await activeOptions.evaluate(el => el.scrollTop);
  await canvas.click();
  await params.click();
  assert.ok(await card.locator('[data-ruler-method="complement"] + span').isVisible());
  assert.equal(await activeOptions.evaluate(el => el.scrollTop), offsetBefore);
  await customize.click();
  await name.fill('阅读标尺');
  assert.ok(await card.locator('[data-ruler-add]').isDisabled(), 'An existing custom name cannot be overwritten');
  await name.fill('阅读标尺副本');
  await name.press('Enter');
  await name.waitFor({ state: 'hidden' });
  const fork = await saved();
  assert.deepEqual(fork.saved.map(item => item.name), ['阅读标尺', '阅读标尺副本']);
  assert.equal(fork.saved[1].params.method, 'complement');
  assert.deepEqual({ ...fork, saved: fork.saved.slice(0, 1) }, applied, 'Saving edits to a custom ruler preserves its source and the active design');
  await custom.last().hover();
  await strip.locator('button[data-ruler-remove]').last().click();
  const remove = strip.locator('button[data-ruler-remove]');
  await custom.hover();
  await remove.click({ trial: true });
  await page.mouse.move(0, 0);
  await custom.focus();
  await page.keyboard.press('Tab');
  assert.ok(await remove.evaluate(el => el === document.activeElement), 'The delete action is keyboard accessible');
  await remove.click();
  await custom.waitFor({ state: 'detached' });
  await assertPresets(card);
  await customize.click();
  await name.fill('阅读标尺');
  assert.ok(await card.locator('[data-ruler-add]').isDisabled(), 'Pending removal does not free the original name');
  await name.press('Escape');
  await name.waitFor({ state: 'hidden' });
  assert.deepEqual(await saved(), fork, 'Removing a preview stays local until Apply');
  await close(true);
  assert.equal((await saved()).saved, undefined);
  const lastSaved = await saved();
  await page.setViewportSize(desktop);
  await page.evaluate(() => { location.hash = 'settings/nodes/ruler/number'; });
  await card.locator('[data-visual-apply]:enabled').waitFor({ timeout: 30000 });
  const highlights = ruler.locator('[data-ruler-kind="highlight"]');
  await node.locator('[data-ruler-style="number"][data-ruler-dot]:not([data-ruler-composed])').waitFor();
  await highlights.first().waitFor();
  await canvas.click();
  await card.locator('[data-focus-highlight]').click();
  await params.click();
  await page.waitForTimeout(420);
  assert.equal(await pointSwitch.count(), 0);
  const reference = await geometry();
  for (const mode of ['bar', 'point']) {
    // Match the number preset's chapter marks and shared lane, varying only highlight shape.
    if (mode === 'bar') {
      await choose('number-line');
      await click('[data-ruler-mark="number"] + span');
      await node.locator('[data-ruler-label="number"][data-ruler-composed]').waitFor();
    } else await choose('number');
    await node.locator(mode === 'point' ? '[data-ruler-dot]' : '[data-overview-ruler]:not([data-ruler-dot])').waitFor();
    await settle();
    const free = ruler.locator('[data-ruler-kind="highlight"]:not([data-ruler-linked])').first();
    assert.equal(await free.evaluate(el => getComputedStyle(el).backgroundImage.includes('radial-gradient')), mode === 'point');
    const measured = await geometry();
    assert.deepEqual(measured.tracks, reference.tracks, mode + ' keeps tracks fixed');
    // React Flow rounds offsetHeight to integer canvas units. Check the
    // painted outlet independently when switching from a dot to a bar.
    assert.equal(measured.ports.length, reference.ports.length);
    measured.ports.forEach(([id, x, y, tip, center], i) => {
      const [expected, left, top, oldTip, oldCenter] = reference.ports[i];
      assert.equal(id, expected);
      assert.ok(Math.abs(tip - oldTip) < .01 && Math.abs(center - oldCenter) < .025, mode + ' keeps the painted endpoint still');
      assert.ok(Math.abs(x - left) < .001 && Math.abs(y - top) <= .5, mode + ' keeps the handle within the rounding bound');
    });
    assert.equal(await ruler.locator('[data-ruler-summary-bin]').count(), 0);
  }
  assert.equal(await highlights.count(), 2);
  await highlights.first().click();
  await ruler.locator('[data-ruler-kind="highlight"][aria-current="true"]').waitFor();
  if (await card.locator('[data-ruler-theme="light"]').count()) await card.locator('.visual-bar button:first-of-type').click();
  await click('[data-ruler-layer="reading"]');
  await click('[data-ruler-tone="2"] + span');
  await click('[data-ruler-method="slant"] + span');
  const dot = ruler.locator('[data-ruler-kind="highlight"]:not([data-ruler-linked])').first();
  await scroll(await dot.evaluate(el => parseFloat(el.style.top) / 100));
  const dotPaint = () => dot.evaluate(el => getComputedStyle(el).backgroundImage);
  assert.match(await dotPaint(), /radial-gradient\(.*rgb\(236, 237, 255\)/);
  await card.locator('.visual-bar button:first-of-type').click();
  await card.locator('[data-ruler-theme="light"]').waitFor();
  await settle();
  assert.match(await dotPaint(), /radial-gradient\(.*rgb\(35, 57, 79\)/);
  await click('[data-ruler-lanes="separate"] + span');
  await settle();
  assert.equal(await dot.getAttribute('data-ruler-main'), null);
  assert.doesNotMatch(await dotPaint(), /rgb\(35, 57, 79\)/);
  await card.locator('.visual-bar button:first-of-type').click();
  await card.locator('[data-ruler-theme="dark"]').waitFor();
  await settle();
  assert.doesNotMatch(await dotPaint(), /rgb\(236, 237, 255\)/);
  await close(false);
  assert.deepEqual(await saved(), lastSaved, 'Opening a preset directly must not apply it');
  await open('[data-ruler-customize]');
  await choose('dual-track');
  const width = await reveal('[data-ruler-page="fine"] input[type="range"]');
  const assertDualWidth = async expected => {
    await settle();
    assert.equal(await width.inputValue(), String(expected));
    const rails = await ruler.locator('[data-ruler-lane]').evaluateAll(els =>
      els.map(el => Math.round(el.getBoundingClientRect().width / window.__rf.getZoom() * 100) / 100));
    assert.deepEqual(rails, [expected, expected], 'Both canvas rails use the active width');
    const thumbnail = await strip.locator('[data-ruler-sample="dual-track"] g > rect[y="3"]')
      .evaluateAll(els => els.map(el => Number(el.getAttribute('width'))));
    assert.deepEqual(thumbnail, [6, 6], 'The built-in dual-track thumbnail keeps its original width');
  };
  await assertDualWidth(6);
  await width.press('ArrowRight');
  await assertDualWidth(7);
  assert.equal(await selectedPreset(card).count(), 0);
  await close(true);
  const unnamed = await saved();
  assert.equal(unnamed.design.width, 7);
  assert.equal(unnamed.savedName, undefined);
  assert.equal(unnamed.saved, undefined, 'Apply does not require a name or create a copy');
  await reopenFromDisk();
  assert.deepEqual(await saved(), unnamed);
  await assertDualWidth(7);
  await choose('dual-track');
  await assertDualWidth(6);
  await close(false);
  assert.deepEqual(await saved(), unnamed, 'Re-selecting a preset in preview does not discard an applied edit');
  await page.setViewportSize({ width: 390, height: 700 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await open('[data-preview-settings="nodes"]');
  for (const [name, tab] of [['params', params], ['navigation', canvas]]) {
    await tab.click();
    await settle();
    const size = await card.boundingBox();
    assert.ok(size.x >= 0 && size.x + size.width <= 390 && size.y + size.height <= 700);
    assert.ok(await card.locator('.visual-options:visible').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('mobile-' + name);
  }
  await close(false);
  console.log('PASS six immutable presets, numbered marks by default, optional gradient, independent ranges, scrolling and edge fades, custom drafts, camera, grouped ticks, ten size sliders, line spacing, highlight shapes, both reading curves, fixed ports, reset, cancel, direct apply and independent save-as');
});
