// Real canvas typography from Node settings, including nested overview zoom.
// Run against a local Vite dev server with APP_URL and optional CHROME_PATH.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { screenFont } from './fixtures/screen-font.mjs';
import { clickSettingsBackdrop, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertPropertyDetail, propertyCatalog, selectProperty, previewFit, unscaledSampleBox } from './fixtures/property-detail-contract.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = process.env.THOUGHTDAG_NODE_DISPLAY_REPORT ?? 'local-tests/canvas-type-scale';
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl.href, {
  executablePath, viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [], apiWrites = [];
page.on('pageerror', error => { errors.push(error.message); console.error(error); });
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin !== appUrl.origin) return route.abort();
  if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404, body: '' });
  if (url.pathname.startsWith('/api/')) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) apiWrites.push(url.pathname);
    return route.fulfill({ json: { models: [], sessions: [], providers: [], topics: [] } });
  }
  return route.continue();
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.lighting', 'dark');
});

const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
const answer = card('reading').locator('.conversation-answer');
const preview = card('overview').locator('[data-node-preview]');
const compact = card('compact').locator('.node-overview--compact .node-overview-name');
const readingCard = card('reading');
const reasoning = readingCard.locator('[data-reasoning-toggle]');
const copyButton = readingCard.getByRole('button', { name: '复制回答', exact: true });
const activity = card('activity').locator('[data-activity-history]');
const settingsPanel = page.locator('[data-settings-panel]');
const editor = settingsPanel.locator('[data-function-curve-editor]');
const point = id => editor.locator('[data-function-point="' + id + '"]');
const text = editor.locator('textarea');
const functionZoom = editor.locator('input[type=range]');
const reset = editor.getByRole('button', { name: '恢复默认函数' });
const apply = editor.locator('[data-editor-action=save]');
const chart = settingsPanel.locator('[data-property-part="chart"]');
// The common workbench exposes z, while these existing screen-size cases use percentages.
const previewZoomInput = settingsPanel.locator('[data-property-zoom]');
const previewZoom = {
  fill: percent => previewZoomInput.fill(String(Number(percent) / 100)),
  inputValue: async () => String(Number(await previewZoomInput.inputValue()) * 100),
};
const play = settingsPanel.locator('[data-property-play]');
const sample = role => page.locator('[data-canvas-typography-sample="' + role + '"]');
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const storedSettings = () => page.evaluate(() => localStorage.getItem('thoughtdag.canvasTypography'));
const propertyReset = settingsPanel.locator('[data-rule-reset]');
const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const geometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height }) => ({ id, position, width, height })));
const near = (actual, expected, label, tolerance = .15) => assert.ok(Math.abs(actual - expected) < tolerance, label + ': ' + actual + ' vs ' + expected);

async function expectPreviewMeasurement(read, expected, label) {
  // The nested camera, the display fit and the measured outline can paint on
  // different frames. Use the unchanged tolerance on the final DOM reading.
  const deadline = Date.now() + 2500;
  let actual;
  do {
    await settle();
    actual = await read();
  } while (Math.abs(actual - expected) >= .15 && Date.now() < deadline);
  near(actual, expected, label);
}

function expectSampleDimension(sample, dimension, expected, label) {
  return expectPreviewMeasurement(async () => (await unscaledSampleBox(sample))[dimension], expected, label);
}

async function setZoom(zoom) {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 75, y: 100, zoom }, { duration: 0 }), zoom);
  await page.waitForFunction(zoom => {
    const viewport = document.querySelector('.react-flow__viewport');
    const canvas = document.querySelector('.react-flow');
    return Math.abs(new DOMMatrix(getComputedStyle(viewport).transform).a - zoom) < .001
      && Math.abs(parseFloat(getComputedStyle(canvas).getPropertyValue('--tdag-zoom')) - zoom) < .001;
  }, zoom);
  await page.waitForFunction(() => !document.querySelector('.react-flow').hasAttribute('data-reading-zoom-pending'));
  await settle();
}

async function expectReading(zoom, body, summary, compactSize = 10.5 * Math.min(1, zoom / .22)) {
  await setZoom(zoom);
  near(await screenFont(answer), body, 'Full answer at ' + zoom);
  near(await screenFont(preview), summary, 'Summary at ' + zoom);
  near(await screenFont(compact), compactSize, 'Compact name at ' + zoom);
  near((await card('reading').boundingBox()).width, 520 * zoom, 'Full node width at ' + zoom);
}

async function expectSample(role, expected, label) {
  const element = sample(role);
  // Chromium can paint the local viewport transform one frame before
  // inheriting the new em size through its scaled, clipped scene.
  const end = Date.now() + 2500;
  let actual;
  do {
    await settle();
    actual = await screenFont(element) / await previewFit(element);
    if (Math.abs(actual - expected) < .15) return;
  } while (Date.now() < end);
  near(actual, expected, label);
}

async function expectFrame(zoom, body) {
  // A 100% card has 16px prose, 14px controls and 12px metadata.
  // Check what reaches the screen through every nested transform.
  const ratio = body / 16;
  const labels = [
    [reasoning.locator('span'), 14, 'Reasoning label'],
    [readingCard.locator('[data-node-execution-kind]'), 12, 'Header source label'],
    [readingCard.locator('[data-generated-at]'), 12, 'Timestamp'],
    [readingCard.locator('[data-node-metadata-toggle] span').first(), 14, 'Name and summary disclosure'],
    [readingCard.locator('[data-highlight-disclosure] span').first(), 14, 'Highlights disclosure'],
    [activity.locator('span').first(), 14, 'Activity heading'],
    [activity.locator('span').nth(1), 12, 'Activity duration'],
  ];
  for (const [element, base, label] of labels) {
    near(await screenFont(element), base * ratio, label + ' at ' + zoom);
  }
  for (const [element, base, label] of [
    [reasoning.locator('.lucide-chevron-right, .lucide-chevron-down'), 12, 'Reasoning chevron'],
    [copyButton.locator('svg'), 14, 'Copy icon'],
    [readingCard.locator('.node-header-identity button svg'), 18, 'Header chevron'],
    [activity.locator('svg').first(), 14, 'Activity icon'],
    [copyButton, 32, 'Copy hit area'],
  ]) {
    near((await element.boundingBox()).height, base * ratio, label + ' at ' + zoom);
  }
}

async function openSettings() {
  await openSettingsSection(page, 'nodes');
  if (!await editor.isVisible()) await selectRule('body');
}

const overview = settingsPanel.locator('[data-rule-overview]');
const detail = settingsPanel.locator('[data-rule-detail]');
const back = settingsPanel.locator('[data-rule-back]');
const ruleValue = () => settingsPanel.locator('[data-property-value]').innerText().then(parseFloat);
const ruleSample = id => settingsPanel.locator('[data-rule-sample="' + id + '"]');
let routes;
async function selectRule(id) {
  routes ??= await propertyCatalog(page);
  await selectProperty(page, id, routes);
}

async function checkSettingsMargin() {
  await selectRule('interfacePageInset');
  await settle();
  const actual = await settingsPanel.locator('.settings-page-scroll').evaluate(el => {
    const density = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'));
    return parseFloat(getComputedStyle(el).paddingInlineStart) * density;
  });
  assert.ok(actual > 0);
  near(await ruleValue(), actual, 'Settings margin follows the current container width');
}

async function checkNodePairSpacing() {
  async function measuredGap(axis) {
    // The scaled settings surface can finish applying an inherited camera
    // transform on the following paint after input or changing the example.
    await page.waitForFunction(() => {
      const root = document.querySelector('[data-property-preview][data-preview-fit]');
      const camera = root.querySelector('[data-property-preview-camera]');
      return Math.abs(new DOMMatrix(getComputedStyle(camera).transform).a - Number(root.dataset.previewFit)) < .00001;
    });
    return settingsPanel.locator('[data-pair-fit]').evaluate((sample, axis) => {
      const a = sample.querySelector('[data-rule-pair-card="A"]').getBoundingClientRect();
      const b = sample.querySelector('[data-rule-pair-card="B"]').getBoundingClientRect();
      const gap = axis === 'x' ? Math.max(b.left - a.right, a.left - b.right) : Math.max(b.top - a.bottom, a.top - b.bottom);
      return gap / Number(sample.dataset.pairFit);
    }, axis);
  }
  const expectGap = (axis, expected, label) => expectPreviewMeasurement(() => measuredGap(axis), expected, label);
  await selectRule('nodeRowGap');
  await settingsPanel.locator('[data-rule-placement]').selectOption('auto');
  await settingsPanel.locator('[data-rule-direction]').selectOption('vertical');
  await settingsPanel.locator('[data-rule-layout-density]').selectOption('standard');
  for (const zoom of [4, 11, 22, 44, 50, 100, 200]) {
    await previewZoom.fill(String(zoom));
    await expectGap('y', await ruleValue(), 'Visible gap between two compact Markdown node outlines at ' + zoom + '%');
  }
  await settingsPanel.locator('[data-rule-placement]').selectOption('manual');
  await previewZoom.fill('11');
  await settingsPanel.locator('[data-rule-coordinate="y"]').fill('40');
  const overlap = await ruleValue();
  assert.ok(overlap < 0, 'A compact Markdown node can overlap its neighbor at a close manual pitch');
  await expectGap('y', overlap, 'Negative gap matches the overlapping borders');
  await settingsPanel.locator('[data-rule-coordinate="y"]').fill('-40');
  await expectGap('y', overlap, 'Moving B across the origin preserves the signed edge clearance');
  await selectRule('nodeColumnGap');
  await settingsPanel.locator('[data-rule-placement]').selectOption('auto');
  await previewZoom.fill('11');
  await expectGap('x', 64 * .11, 'Vertical standard layout uses the cross-axis gap between columns');
  await settingsPanel.locator('[data-rule-direction]').selectOption('horizontal');
  await expectGap('x', 80 * .11, 'Horizontal layout uses the chain gap between columns');
  await settingsPanel.locator('[data-rule-layout-density]').selectOption('compact');
  await expectGap('x', 48 * .11, 'Changing sample density uses the actual compact layout value');
}

async function compactInteriorMeasurement(element, id) {
  return element.evaluate((root, id) => {
    const overview = root.querySelector('.node-overview--compact');
    const css = getComputedStyle(overview);
    // Read the fit and the transformed bounds in the same layout snapshot.
    const fit = Number(root.closest('[data-preview-fit]')?.getAttribute('data-preview-fit') ?? root.dataset.compactFit ?? 1);
    let cameraScale = 1;
    for (let element = overview; element; element = element.parentElement) {
      const matrix = new DOMMatrix(getComputedStyle(element).transform);
      cameraScale *= Math.hypot(matrix.a, matrix.b);
    }
    const ratio = overview.currentCSSZoom * cameraScale / fit;
    const heading = root.querySelector('.node-overview-heading');
    switch (id) {
      case 'compactPaddingY': return parseFloat(css.paddingTop) * ratio;
      case 'compactPaddingX': return parseFloat(css.paddingLeft) * ratio;
      case 'compactHeadingMin': return parseFloat(getComputedStyle(heading).minHeight) * ratio;
      case 'compactActionSize': return heading.querySelector('button').getBoundingClientRect().height / fit;
      case 'compactIconSize': return heading.querySelector('button svg').getBoundingClientRect().width / fit;
      case 'compactIdentityGap': {
        const identity = root.querySelector('.node-overview-identity').getBoundingClientRect();
        const title = heading.getBoundingClientRect();
        const gap = getComputedStyle(root.querySelector('.node-overview-caption')).display === 'flex' ?
          title.left - identity.right : title.top - identity.bottom;
        return gap / fit;
      }
      default: throw new Error(id);
    }
  }, id);
}

async function checkCompactInteriors() {
  const camera = await viewport();
  const ids = ['compactPaddingY', 'compactPaddingX', 'compactHeadingMin', 'compactActionSize', 'compactIconSize', 'compactIdentityGap'];
  let maxError = 0;
  for (const zoom of [11, 22, 32, 33, 44, 100]) {
    await setZoom(zoom / 100);
    for (const id of ids) {
      await selectRule(id);
      await previewZoom.fill(String(zoom));
      await settle();
      const expected = await ruleValue();
      const specimen = ruleSample(id);
      const node = card(id === 'compactIdentityGap' ? 'compact-file' : 'compact');
      const tolerance = id === 'compactIdentityGap' ? .2 : .15;
      const deadline = Date.now() + 2500;
      let previewValue;
      do {
        await settle();
        previewValue = await compactInteriorMeasurement(specimen, id);
      } while (Math.abs(previewValue - expected) >= tolerance && Date.now() < deadline);
      const liveValue = await compactInteriorMeasurement(node, id);
      // The preview magnifies very small cards, then Chromium snaps the two text boxes independently.
      near(previewValue, expected, id + ' rendered preview at ' + zoom + '%', tolerance);
      near(liveValue, expected, id + ' live node at ' + zoom + '%');
      maxError = Math.max(maxError, Math.abs(previewValue - expected), Math.abs(liveValue - expected));
      if (zoom === 11 && id === 'compactHeadingMin') {
        assert.ok((await node.locator('.node-overview-heading').boundingBox()).height > expected,
          'At low zoom the action and text line box can exceed the heading minimum');
      }
      if ((zoom === 11 && id === 'compactHeadingMin') || (zoom === 32 && id === 'compactIdentityGap')) {
        await settingsPanel.locator('[data-canvas-typography-settings]').screenshot({ path: output + '/' + id + '-' + zoom + '.png' });
      }
    }
  }
  await selectRule('compactIdentityGap');
  await previewZoom.fill('22');
  for (const width of [300, 960]) {
    await settingsPanel.locator('[data-rule-input="width"]').fill(String(width));
    const specimen = ruleSample('compactIdentityGap');
    // The container query, its descendant's margin and the preview's fit can
    // settle on successive paints after the sample width changes.
    const expected = await ruleValue();
    const deadline = Date.now() + 2500;
    let actual;
    do {
      await settle();
      actual = await compactInteriorMeasurement(specimen, 'compactIdentityGap');
    } while (Math.abs(actual - expected) >= .15 && Date.now() < deadline);
    const flow = await specimen.locator('.node-overview-caption').evaluate(el => getComputedStyle(el).display);
    assert.equal(flow, width === 300 ? 'flex' : 'block', 'A file can switch the direction of its identity gap by width');
    near(actual, expected, 'File identity gap follows available width at ' + width);
  }
  await settingsPanel.locator('[data-rule-input="width"]').fill('520');
  await page.evaluate(previous => window.__rf.setViewport(previous, { duration: 0 }), camera);
  await settle();
  console.log('PASS compact card measurements, maximum difference from screen readout ' + maxError.toFixed(3) + 'px');
}

async function checkEdgeDiagram() {
  await selectRule('edgeOrder');
  for (const [id, threshold, base, floor] of [
    ['edgeStroke', 0, 2.5, true], ['edgeHit', .7, 20, true],
    ['edgeLabel', 1, 14, false], ['edgeOrder', .6, 12, false],
  ]) {
    await selectRule(id);
    await page.screenshot({ path: output + '/' + id + '.png' });
    for (const z of [.04, .22, .32, .6, .7, 1, 2]) {
      await functionZoom.fill(String(z));
      await settle();
      const expected = base * (floor ? Math.max(z, threshold) : Math.min(z / threshold, 1));
      near(await ruleValue(), expected, id + ' default at ' + z);
      const sample = ruleSample(id);
      const deadline = Date.now() + 2000;
      let painted, diagnostic;
      do {
        await settle();
        if (floor) {
          diagnostic = await sample.evaluate(path => {
            const computed = getComputedStyle(path).strokeWidth;
            const matrix = path.getScreenCTM();
            const fit = Number(path.closest('[data-preview-fit]').getAttribute('data-preview-fit'));
            return { attribute: path.getAttribute('stroke-width'), computed, ctm: matrix.a, fit,
              density: getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'),
              readout: path.closest('[data-property-detail]').querySelector('[data-property-value]').textContent,
              value: parseFloat(computed) * matrix.a / fit };
          });
          painted = diagnostic.value;
        } else painted = await screenFont(sample) / await previewFit(sample);
      } while (Math.abs(painted - expected) >= .15 && Date.now() < deadline);
      near(painted, expected, id + ' preview at ' + z + (diagnostic ? ' ' + JSON.stringify(diagnostic) : ''));
    }
  }
}

async function checkRuleBindings() {
  const checked = await page.evaluate(async () => {
    const { designRules, designRuleById, designRuleValue, readDesignRuleTokens } = await import('/src/lib/design-rule-catalog.ts');
    const { ruleScenes } = await import('/src/lib/design-rule-families.ts');
    const { canvasFunctionAdapter, canvasFunctionStyles } = await import('/src/lib/canvas-function-styles.ts');
    const { DEFAULT_CANVAS_TYPOGRAPHY: defaults } = await import('/src/lib/canvas-typography.ts');
    const tokens = readDesignRuleTokens(document.querySelector('[data-canvas-typography-settings]'));
    const families = Object.values(ruleScenes).flat();
    if (new Set(families).size !== families.length || families.some(f => !designRules.some(r => r.family === f)) ||
        designRules.some(r => !families.includes(r.family))) throw new Error('Each property needs one reachable family');
    if (designRuleById('contentY') !== designRuleById('insetY')) throw new Error('Top offset must resolve to top padding');
    if (families.length !== 18 || designRules.length !== 85) throw new Error('Expected the full 85-property catalog');
    const sample = { zoom: .5, width: 520, height: 300, tokens, settings: defaults };
    for (const rule of designRules) {
      const baseline = rule.evaluate(sample);
      for (const [source, changes] of [['reading', { bodySize: 20, bodyExponent: .5 }], ['summary', { summaryExponent: .5 }]]) {
        const value = rule.evaluate({ ...sample, settings: { ...defaults, ...changes } });
        if ((Math.abs(value - baseline) > 1e-8) !== (rule.typographySource === source)) {
          throw new Error(rule.id + ' reset scope does not match its measured response to ' + source);
        }
      }
    }
    let comparisons = 0;
    function close(actual, expected, label) {
      if (!(Math.abs(actual - expected) < 1e-8)) throw new Error(label + ': ' + actual + ' vs ' + expected);
      comparisons++;
    }
    for (const zoom of [.04, .11, .22, .319, .32, .44, .6, 1, 1.28, 1.29, 2]) {
      for (const density of [.75, 1]) {
        for (const settings of [{ bodySize: 16, bodyExponent: 1, summaryExponent: 0 },
          { bodySize: 23, bodyExponent: .35, summaryExponent: .7 }]) {
          const c = { width: 300, height: 120, tokens: { ...tokens, density }, zoom, settings };
          const document = { version: 1, settings, overrides: {} };
          const { profiles, resolve } = canvasFunctionAdapter(document, c);
          if (Object.keys(profiles).length !== 7) throw new Error('Expected seven editable function sources');
          for (const rule of designRules) close(resolve(rule.id, zoom), rule.evaluate(c), rule.id + ' default runtime parity');
          const customDocument = { ...document, overrides: { compact: { kind: 'expression', source: '15' } } };
          const customized = canvasFunctionAdapter(customDocument, c).resolve;
          close(customized('compact', zoom), 15, 'Compact custom source');
          close(customized('nodeColumnGap', zoom), resolve('nodeColumnGap', zoom), 'Horizontal clearance is independent');
          const compensation = canvasFunctionStyles(customDocument, c)(zoom)['--canvas-compact-compensation'];
          close(compensation * tokens.type.control.size * density * zoom, 15, 'Live and export project compact text once');
          const value = id => designRuleValue(id, c);
          const reading = settings.bodySize / 16 * Math.min(1, zoom) ** settings.bodyExponent;
          const summary = density * zoom * Math.max(zoom, .32) ** (settings.summaryExponent - 1);
          for (const { id, typeMetric, family } of designRules) {
            if (!typeMetric) continue;
            const base = tokens.type[typeMetric.role][typeMetric.metric];
            close(value(id), base * (family === 'reading' ? reading : density), id);
          }
          close(value('summary'), tokens.type.control.size * summary, 'Summary excerpt');
          close(value('summaryTitle'), tokens.type.title.size * summary, 'Summary title');
          close(value('compact'), tokens.type.control.size * density * Math.min(1, zoom / .22), 'Compact floor');
          close(value('contentY'), tokens.length.surfaceInset * reading, 'Top offset and top padding');
          close(value('contentX') - value('insetX'), zoom, 'Left border separates horizontal measurements');
          close(value('width') / value('height'), c.width / c.height, 'Fixed shell aspect ratio');
          close(value('portHit') / value('port'), tokens.length.portHit / tokens.length.port, 'Port hit ratio');
          close(value('rulerThickness'), .72 * zoom, 'Numbered section strokes scale with the canvas');
          close(value('rulerTrack'), 6 * zoom, 'Each dual track scales with the canvas');
          close(value('rulerHighlightThickness'), 1.04 * .6 * value('edgeStroke'), 'Numbered highlights follow the selected edge curve');
          close(value('innerRadius'), Math.max(0, Math.min(120 * .06, tokens.length.nodeRadius) - 1) * zoom, 'Concentric radius');
        }
      }
    }
    return { comparisons, families: families.length, properties: designRules.length };
  });
  console.log('PASS projection identities and counterexamples', checked);
  const ids = await page.evaluate(async () => (await import('/src/lib/design-rule-catalog.ts')).designRules.map(item => item.id));
  assert.equal(new Set(ids).size, ids.length, 'Each property has one binding');
  for (const id of ids) {
    await selectRule(id);
    const route = routes.find(route => route.id === id);
    const frame = settingsPanel.locator(`[data-property-detail="${id}"]`);
    // A source, derived value and fixed rule must pass the same visible layout contract.
    await assertPropertyDetail(page, route);
    const path = await chart.locator('path.function-curve-editor__line').getAttribute('d');
    assert.ok(path && !/NaN|Infinity|undefined/.test(path), 'No invalid SVG coordinate for ' + id);
    const line = path.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)?.map(Number);
    assert.ok(line?.length >= 4 && line.every(Number.isFinite), 'Finite curve for ' + id);
    const formulaToggle = frame.locator('[data-property-part="formula-toggle"]');
    if (await formulaToggle.getAttribute('aria-expanded') !== 'true') await formulaToggle.click();
    await assertPropertyDetail(page, route, { expanded: true });
    if (route.capability.kind === 'source') {
      assert.ok((await text.inputValue()).startsWith('f(z) = '), 'Editable formula for ' + id);
    } else {
      assert.ok((await frame.locator('[data-property-rule-description]').innerText()).trim(), 'Formula for ' + id);
    }
    const current = await ruleValue();
    assert.ok(id === 'baseline' ? current === 0 : current > 0, 'Resolved source value for ' + id);
    const readout = settingsPanel.locator('[data-rule-projection]');
    if (await readout.isVisible()) {
      const [length, factor, result] = (await readout.locator('dd').allTextContents()).map(parseFloat);
      near(result, current, 'Projection readout matches the curve for ' + id);
      near(length * factor, result, 'Logical length times the displayed factor for ' + id);
    }
    assert.equal(await propertyReset.getAttribute('data-rule-reset'), id);
    assert.equal(await propertyReset.innerText(), '恢复样本');
    await previewZoom.fill('73');
    await propertyReset.click();
    assert.equal(await previewZoom.inputValue(), '100', 'Restore the preview for ' + id);
    assert.ok(await propertyReset.isDisabled(), id + ' is back at its defaults');
    await formulaToggle.click();
  }
  await checkEdgeDiagram();
  await checkPreviewResets();
  await checkCompactInteriors();
  for (const [id, dimension, value] of [
    ['rulerGap', 'width', 10 + 17 * 8 / 12 + 1 + 5.4 / 2], ['rulerTick', 'width', 5.4], ['rulerThickness', 'height', .72],
    ['rulerHighlightThickness', 'height', 1.56], ['rulerTrack', 'width', 6],
  ]) {
    await selectRule(id);
    await previewZoom.fill('100');
    await settle();
    near(await ruleValue(), value, id + ' at 100%');
    await expectSampleDimension(ruleSample(id), dimension, value, id + ' sample matches its curve');
  }
  await previewZoom.fill('16');
  await page.waitForFunction(() => {
    const readout = document.querySelector('[data-property-value]');
    return readout && Math.abs(parseFloat(readout.textContent) - .96) < .01;
  });
  const axis = ruleSample('rulerTrack');
  await expectSampleDimension(axis, 'width', .96, 'The preview track scales with the canvas');
  for (const [kind, height, width] of [['chapter', 1.33, 3.6], ['section', 1.56, 2.592], ['highlight', 4.8, 5.16]]) {
    const tick = axis.locator('..').locator(`[data-ruler-kind="${kind}"]`);
    await expectSampleDimension(tick, 'height', height * .16, kind + ' preview thickness at 16%');
    await expectSampleDimension(tick, 'width', width * .16, kind + ' preview length at 16%');
  }
  await previewZoom.fill('100');
  await selectRule('summaryTitle');
  await previewZoom.fill('100');
  near(await ruleValue(), await screenFont(card('overview').locator('.node-overview-name, .node-summary-name').first()), 'Title uses its real overview role');
  near(await screenFont(ruleSample('summaryTitle')) / await previewFit(ruleSample('summaryTitle')), await ruleValue(), 'Preview title uses the same role');
  await selectRule('compact');
  await functionZoom.fill('0.16');
  await expectSample('compact', await ruleValue(), 'Compact sample follows the low zoom curve');
  await page.screenshot({ path: output + '/compact.png' });
  await selectRule('outerRadius');
  await settingsPanel.locator('[data-rule-input="width"]').fill('300');
  await settingsPanel.locator('[data-rule-input="height"]').fill('120');
  await previewZoom.fill('100');
  near(await ruleValue(), 7.2, 'Outer radius uses the visible short side');
  await selectRule('cornerHit');
  await settingsPanel.locator('[data-rule-input="width"]').fill('20');
  await settingsPanel.locator('[data-rule-input="height"]').fill('100');
  await previewZoom.fill('100');
  near(await ruleValue(), 11.8, 'Corner hit responds to the shorter width');
  await settingsPanel.locator('[data-rule-input="width"]').fill('100');
  await settingsPanel.locator('[data-rule-input="height"]').fill('10');
  near(await ruleValue(), 9.4, 'Corner hit responds to the shorter height');
  await selectRule('insetX');
  await settingsPanel.locator('[data-rule-input="width"]').fill('300');
  await previewZoom.fill('128');
  near(await ruleValue(), 12, '384 logical pixels use the middle inset');
  await previewZoom.fill('129');
  near(await ruleValue(), 16, 'The next zoom crosses the inset threshold');
  await settle();
  await expectSampleDimension(ruleSample('insetX'), 'width', 16, 'Inset preview is drawn in screen pixels before display fitting');
  await settingsPanel.locator('[data-rule-input="width"]').fill('');
  assert.equal(await settingsPanel.locator('[data-rule-input="width"]').getAttribute('aria-invalid'), 'true');
  near(await ruleValue(), 16, 'Incomplete input retains the last valid sample');
  await settingsPanel.locator('[data-rule-input="width"]').fill('300');
  await settingsPanel.locator('[data-canvas-typography-settings]').screenshot({ path: output + '/horizontal-inset.png' });
  await checkNodePairSpacing();
  await checkSettingsMargin();
  await selectRule('insetY');
  await previewZoom.fill('50');
  const projection = settingsPanel.locator('[data-rule-projection="reading"]');
  near(Number(await projection.locator('[data-factor] dd').innerText()), .5, 'The visible reading factor follows the preview camera');
  near(parseFloat(await projection.locator('dd').last().innerText()), await ruleValue(), 'Projection and chart agree after zoom');
  const formulaToggle = settingsPanel.locator('[data-property-part="formula-toggle"]');
  if (await formulaToggle.getAttribute('aria-expanded') !== 'true') await formulaToggle.click();
  assert.ok(await settingsPanel.getByText('从正文区上沿量到首行', { exact: false }).isVisible());
  await settingsPanel.locator('[data-canvas-typography-settings]').screenshot({ path: output + '/inset-derivation.png' });
  await selectRule('insetX');
  await previewZoom.fill('50');
  const horizontalPadding = await ruleValue();
  await selectRule('contentX');
  await settingsPanel.locator('[data-rule-input="width"]').fill('300');
  await previewZoom.fill('50');
  near(await ruleValue() - horizontalPadding, .5, 'The visible left offset includes the projected border');
  await selectRule('body');
  await functionZoom.fill('1');
}

async function checkPreviewResets() {
  const saved = await storedSettings();
  const camera = await viewport();
  const width = settingsPanel.locator('[data-rule-input="width"]');
  const height = settingsPanel.locator('[data-rule-input="height"]');
  await selectRule('outerRadius');
  await width.fill('335');
  await height.fill('142');
  await selectRule('height');
  await height.fill('');
  await propertyReset.click();
  assert.equal(await height.inputValue(), '300');
  assert.equal(await height.getAttribute('aria-invalid'), 'false');
  near(await ruleValue(), 300, 'Reset replaces the last valid height as well as incomplete input');
  await selectRule('outerRadius');
  assert.equal(await width.inputValue(), '335', 'Restoring height preserves the sample width');
  await height.fill('173');
  await selectRule('width');
  await width.fill('400');
  await propertyReset.click();
  near(await ruleValue(), 520, 'Reset restores the width used by the live curve');
  await selectRule('outerRadius');
  assert.equal(await height.inputValue(), '173', 'Restoring width preserves the sample height');
  await propertyReset.click();

  await selectRule('nodeRowGap');
  const placement = settingsPanel.locator('[data-rule-placement]');
  const direction = settingsPanel.locator('[data-rule-direction]');
  const density = settingsPanel.locator('[data-rule-layout-density]');
  const initialDirection = await direction.inputValue();
  const initialDensity = await density.inputValue();
  await direction.selectOption(initialDirection === 'vertical' ? 'horizontal' : 'vertical');
  await density.selectOption(initialDensity === 'compact' ? 'relaxed' : 'compact');
  await placement.selectOption('manual');
  const y = settingsPanel.locator('[data-rule-coordinate="y"]');
  await y.fill('-92');
  await selectRule('nodeColumnGap');
  await placement.selectOption('manual');
  const x = settingsPanel.locator('[data-rule-coordinate="x"]');
  await x.fill('-71');
  await selectRule('nodeRowGap');
  await y.fill('');
  await propertyReset.click();
  assert.equal(await placement.inputValue(), 'auto');
  assert.equal(await direction.inputValue(), initialDirection);
  assert.equal(await density.inputValue(), initialDensity);
  await placement.selectOption('manual');
  assert.ok(Number(await y.inputValue()) > 0, 'Reset clears the pending and last valid coordinate');
  await selectRule('nodeColumnGap');
  assert.equal(await x.inputValue(), '-71', 'Restoring vertical clearance preserves the horizontal coordinate');
  await propertyReset.click();

  await selectRule('interfaceTitle');
  const stage = settingsPanel.locator('[data-canvas-typography-stage]');
  if (await propertyReset.isEnabled()) await propertyReset.click();
  const origin = await stage.evaluate(el => el.style.backgroundPosition);
  assert.ok(await propertyReset.isDisabled());
  await stage.press('ArrowRight');
  assert.ok(await propertyReset.isEnabled(), 'Panning alone enables a fixed property’s reset');
  assert.notEqual(await stage.evaluate(el => el.style.backgroundPosition), origin);
  await previewZoom.fill('78');
  await play.click();
  await propertyReset.click();
  await settle();
  assert.equal(await stage.evaluate(el => el.style.backgroundPosition), origin);
  assert.equal(await play.getAttribute('aria-pressed'), 'false');
  assert.equal(await previewZoom.inputValue(), '100');
  assert.equal(await storedSettings(), saved, 'Sample resets do not write typography preferences');
  assert.deepEqual(await viewport(), camera, 'Sample resets leave the canvas camera in place');
}

async function checkOverviewAndFixedInput() {
  await back.click();
  for (const scene of ['node', 'canvas', 'interface']) {
    await overview.locator(`[data-rule-scene="${scene}"]`).click();
    const first = overview.locator('[data-rule-family]').first();
    await first.press('Enter');
    assert.equal(await detail.evaluate(element => element === document.activeElement), true);
    await back.click();
    assert.equal(await first.evaluate(element => element === document.activeElement), true);
    await page.screenshot({ path: output + '/map-' + scene + '.png' });
  }
  const fixed = settingsPanel.locator('[data-connection-layout-settings][data-compact]');
  const enabled = fixed.locator('[data-connection-layout-enabled]');
  if (await enabled.getAttribute('aria-checked') === 'false') await enabled.click();
  const attachments = fixed.locator('[data-connection-layout-attachments]');
  for (const layout of ['sidebar', 'top', 'dock']) {
    await fixed.locator(`label:has([data-connection-layout-choice="${layout}"])`).click();
    assert.ok(await fixed.locator(`[data-connection-layout-choice="${layout}"]`).isChecked());
    for (const shown of ['false', 'true']) {
      if (await attachments.getAttribute('aria-checked') !== shown) await attachments.click();
      assert.equal(await attachments.getAttribute('aria-checked'), shown);
      await page.screenshot({ path: output + '/input-' + layout + '-' + shown + '.png' });
    }
  }
  await enabled.click();
  assert.equal(await attachments.count(), 0);
  await selectRule('body');
}

async function openFormula() {
  if (!await text.isVisible()) await editor.locator('[aria-controls][aria-expanded]').click();
}

async function editFormula(id, formula) {
  await selectRule(id);
  await openFormula();
  await text.fill(formula);
}

async function dragPoint(id, dx, dy, cancel) {
  const control = point(id);
  const role = { base: 'resize-height', threshold: 'resize-width', 'point-1': 'draggable' }[id];
  await expectCursor(control, role);
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await control.evaluate(el => el.addEventListener('pointerdown', event => {
    el.dataset.testPointer = String(event.pointerId);
  }, { once: true }));
  await page.mouse.down();
  assert.equal(await control.getAttribute('data-active'), 'true', 'The dragged handle owns a gesture');
  await expectCursor(control, role === 'draggable' ? 'dragging' : role);
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  if (cancel === 'Escape') await page.keyboard.press('Escape');
  else if (cancel) await control.evaluate((el, event) => {
    const pointerId = Number(el.dataset.testPointer);
    if (!el.hasPointerCapture(pointerId)) throw new Error('Expected the dragged handle to have pointer capture');
    if (event === 'lostpointercapture') el.releasePointerCapture(pointerId);
    else el.dispatchEvent(new PointerEvent(event, { pointerId, bubbles: true }));
  }, cancel);
  if (cancel === 'lostpointercapture') await page.mouse.move(x + dx + 1, y + dy);
  await page.mouse.up();
  await expectCursor(control, role);
}

async function reload() {
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
}

try {
  await page.goto(appUrl.href, { waitUntil: 'domcontentloaded' });
  await ready();
  await page.evaluate(() => {
    window.__ui.setState({ tutorialOpen: false, releaseNotesOpen: false, panelOpen: false });
    const response = [
      '放大画布时，节点可以容纳更多文字。正文达到设定字号后，继续放大能让同一行显示更多内容。',
      '思考过程放在回答前面，需要时可以展开。标题和旁边的箭头比正文轻一些。',
      '读到回答末尾，可以复制文字、编辑回答，再从时间戳辨认生成时间。',
    ].join('\n\n');
    const data = { question: '放大画布后，节点里的文字会怎样变化？', response, responses: [response], responseIndex: 0,
      tokenCount: 100, displayName: 'Next question', displaySummary: 'Keep the next answer in view.', highlights: [],
      attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], isCollapsed: false, isEditing: false, isLoading: false };
    const levels = { reading: 'full', overview: 'summary', activity: 'full', compact: 'compact' };
    const nodes = Object.entries(levels).map(([id, detailLevel], i) => ({ id, type: 'thought', dragHandle: '.drag-handle',
      width: 520, height: 335, position: { x: i < 2 ? 0 : 535, y: i % 2 * 355 },
      data: { ...data, nodeNumber: i + 1, detailLevel,
        generatedAts: ['2026-05-01T00:00:00Z'], reasonings: ['Reviewing the question.'],
        insertedAnswers: id === 'reading' ? [{ origin: 'material' }] : undefined,
        agentActivities: id === 'activity' ? [[{ id: 'step', kind: 'reasoning', status: 'completed',
          text: 'Reviewing the question.', startedAt: 1000, endedAt: 3000 }]] : undefined } }));
    nodes.push({ ...nodes[3], id: 'compact-file', position: { x: 15, y: 730 }, data: { ...nodes[3].data,
      stepKind: 'file', attachments: [{ id: 'source', name: 'Reading.pdf', type: 'application/pdf', content: '' }] } });
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await answer.waitFor();
  // Seeding cards schedules the camera's new-node animation.
  await page.waitForTimeout(650);
  const saved = await geometry();
  for (const zoom of [1, 2, .5, .99, 1.01, 1.25]) {
    const body = 16 * Math.min(zoom, 1);
    await expectReading(zoom, body, 10.5);
    await expectFrame(zoom, body);
    if (zoom === 2) await readingCard.screenshot({ path: output + '/conversation-200.png' });
  }

  await openSettingsSection(page, 'edges');
  await settingsPanel.getByRole('heading', { name: '连线走向', exact: true }).waitFor();
  assert.equal(await settingsPanel.getByText('这些设置用于各画布。选中一条连线，可单独指定它的走线。', { exact: true }).count(), 0);
  await openSettings();
  await settingsPanel.getByRole('heading', { name: '完整节点排版', level: 4 }).waitFor();
  assert.equal(await settingsPanel.getByRole('button', { name: '画布字号与尺寸', exact: true }).count(), 0);
  assert.equal(await settingsPanel.getByText('设定各画布的默认显示方式。单个节点可以锁定自己的详细程度。', { exact: true }).count(), 0);
  assert.equal(await settingsPanel.getByText('上游对话和文件接入同一个端口，延伸使用独立出口。', { exact: true }).count(), 0);
  assert.equal(await settingsPanel.locator('[data-canvas-detail]').count(), 0, 'Global display choices stay on the overview');
  const initialSettings = await storedSettings();
  await checkOverviewAndFixedInput();
  await checkRuleBindings();
  await editFormula('edgeStroke', '3 * max(z,.5)');
  const stage = settingsPanel.locator('[data-property-preview="edgeStroke"]');
  await stage.hover({ position: { x: 12, y: 12 } });
  await expectCursor(stage, 'draggable');
  await page.mouse.down();
  await expectCursor(stage, 'dragging');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectCursor(stage, 'draggable');
  await functionZoom.fill('0.5');
  const sourceMeasurement = settingsPanel.locator('[data-property-measurement="edgeStroke"] dd');
  near(parseFloat(await sourceMeasurement.first().innerText()), 3, 'The 100% reference uses the pending source formula even at a different preview zoom');
  near(parseFloat(await sourceMeasurement.last().innerText()), 1.5, 'The current measurement uses the same pending source formula');
  assert.equal(await storedSettings(), initialSettings, 'Changing a reference readout does not apply a function draft');
  await functionZoom.fill('1');
  near(await ruleValue(), 3, 'Typed expression drives the preview');
  await point('base').press('ArrowUp');
  near(await ruleValue(), 3.1, 'Keyboard changes the same function');
  const beforeGesture = await text.inputValue();
  for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture']) {
    await dragPoint('base', 0, -18, cancel);
    assert.equal(await text.inputValue(), beforeGesture, cancel + ' restores the entire gesture');
  }
  await dragPoint('base', 0, -16);
  assert.notEqual(await text.inputValue(), beforeGesture);
  await page.screenshot({ path: output + '/function-dragged.png' });
  const afterBase = await text.inputValue();
  await point('base').dispatchEvent('lostpointercapture', { pointerId: 1 });
  assert.equal(await text.inputValue(), afterBase, 'Late capture loss preserves a completed gesture');
  const oldThreshold = Number(await point('threshold').getAttribute('aria-valuenow'));
  await dragPoint('threshold', 18, 0);
  assert.ok(Number(await point('threshold').getAttribute('aria-valuenow')) > oldThreshold);
  assert.equal(await storedSettings(), initialSettings);
  await text.fill('1+z^2');
  await functionZoom.fill('1');
  for (let i = 0; i < 10; i++) await point('gain').press('ArrowUp');
  await functionZoom.fill('2');
  near(await ruleValue(), 7.5, 'Scaling keeps the quadratic');
  await text.fill('pw(z,.04,.8,.32,.8,1,2.5,2,5)');
  assert.equal(await editor.locator('[data-function-point]').count(), 4);
  await dragPoint('point-1', 18, -16);
  assert.match(await text.inputValue(), /pw/);
  assert.notEqual(await text.inputValue(), 'pw(z,.04,.8,.32,.8,1,2.5,2,5)');
  const lastValid = await ruleValue();
  const draftZoom = await functionZoom.inputValue();
  await text.focus();
  await text.press('End');
  await text.press('Enter');
  assert.match(await text.inputValue(), /\n$/);
  assert.equal(await storedSettings(), initialSettings);
  await text.fill('');
  assert.equal(await text.getAttribute('aria-invalid'), 'true');
  await expectCursor(point('point-1'), 'neutral');
  near(await ruleValue(), lastValid, 'Invalid input preserves the last valid curve');
  await page.screenshot({ path: output + '/function-error.png' });
  for (const key of ['Enter', 'Escape']) {
    await text.dispatchEvent('compositionstart');
    await text.dispatchEvent('keydown', { key, isComposing: true });
    await text.dispatchEvent('compositionend');
    assert.ok(await editor.isVisible());
  }
  await clickSettingsBackdrop(page);
  await openSettings();
  await selectRule('edgeStroke');
  await openFormula();
  assert.equal(await text.inputValue(), '');
  assert.equal(await apply.isEnabled(), false);
  assert.equal(await storedSettings(), initialSettings);
  await reset.click();
  assert.equal(await functionZoom.inputValue(), draftZoom);
  assert.equal(await text.getAttribute('aria-invalid'), 'false');
  assert.equal(await point('base').count(), 1);
  await editFormula('edgeStroke', '3 * max(z,.5)');
  await apply.click();
  const appliedEdgeSettings = await storedSettings();
  await selectRule('rulerHighlightThickness');
  const derivedDetail = settingsPanel.locator('[data-property-detail="rulerHighlightThickness"]');
  const derivedFormula = derivedDetail.locator('[data-property-part="formula-toggle"]');
  if (await derivedFormula.getAttribute('aria-expanded') !== 'true') await derivedFormula.click();
  assert.ok(await derivedDetail.locator('[data-property-default-rule]').isVisible(), 'A derived formula identifies its default rule illustration');
  assert.match(await derivedDetail.locator('[data-property-source-expression]').innerText(), /3\s*\*\s*max\s*\(\s*z\s*,\s*0?\.5\s*\)/,
    'The derived explanation displays the applied source expression');
  await previewZoom.fill('25');
  const derivedFloor = 3 * .5 * 1.04 * .6;
  near(await ruleValue(), derivedFloor, 'Highlight thickness uses the current source floor, including overrides');
  let derivedHeight;
  const derivedDeadline = Date.now() + 2000;
  do {
    await settle();
    derivedHeight = (await unscaledSampleBox(ruleSample('rulerHighlightThickness'))).height;
  } while (Math.abs(derivedHeight - derivedFloor) >= .15 && Date.now() < derivedDeadline);
  near(derivedHeight, derivedFloor, 'The real highlight specimen matches the current source expression');
  await assertPropertyDetail(page, routes.find(route => route.id === 'rulerHighlightThickness'), { expanded: true });
  assert.equal(await storedSettings(), appliedEdgeSettings, 'Inspecting a derived property does not write a configuration');
  await editFormula('edgeHit', '14');
  await apply.click();
  await editFormula('edgeLabel', '18');
  await apply.click();
  await editFormula('edgeOrder', '15');
  await apply.click();
  await editFormula('body', '20 * min(z,1)^0.5');
  await point('exponent').press('Shift+ArrowUp');
  near(Number(await point('exponent').getAttribute('aria-valuenow')), .4, 'Body exponent is a semantic slider');
  await point('exponent').press('Shift+ArrowDown');
  await page.screenshot({ path: output + '/body-exponent.png' });
  await selectRule('summary');
  await point('exponent').press('Shift+ArrowUp');
  assert.equal(Number(await point('exponent').getAttribute('aria-valuenow')), .1);
  await page.screenshot({ path: output + '/summary-exponent.png' });
  await editFormula('summary', '12');
  await apply.click();
  await editFormula('compact', '8 + 4 * z');
  await functionZoom.fill('0.22');
  near(await ruleValue(), 8.88, 'Compact draft reaches the shared preview');
  await apply.click();
  assert.equal(JSON.parse(await storedSettings()).overrides.body, undefined);
  await selectRule('body');
  await apply.click();
  await clickSettingsBackdrop(page);
  for (const z of [.16, .5, 1, 1.25, 2]) {
    await expectReading(z, 20 * Math.sqrt(Math.min(1, z)), 12, 8 + 4 * z);
    await expectFrame(z, 20 * Math.sqrt(Math.min(1, z)));
  }
  await page.evaluate(() => {
    const root = document.documentElement;
    root.style.fontSize = '20px';
    root.style.setProperty('--text-control', '18px');
    root.style.setProperty('--text-meta', '15px');
    root.style.setProperty('--ui-scale', '.6');
  });
  await setZoom(.5);
  near(await screenFont(answer), 20 * Math.sqrt(.5), 'Body override is screen px with a 20px root');
  near(await screenFont(reasoning.locator('span')), 18 * Math.sqrt(.5), 'Control inherits the reading factor');
  near(await screenFont(readingCard.locator('[data-generated-at]')), 15 * Math.sqrt(.5), 'Metadata inherits the reading factor');
  near(await screenFont(preview), 12, 'Summary override consumes density once');
  await page.evaluate(() => {
    for (const name of ['font-size', '--text-control', '--text-meta', '--ui-scale']) document.documentElement.style.removeProperty(name);
  });
  assert.deepEqual(await geometry(), saved);
  await reload();
  await expectReading(2, 20, 12, 16);
  await openSettings();
  for (const id of ['edgeStroke', 'edgeHit', 'edgeLabel', 'edgeOrder', 'body', 'summary', 'compact']) {
    await selectRule(id);
    const before = await storedSettings();
    await reset.click();
    assert.equal(await storedSettings(), before, 'Reset is a draft');
    if (id === 'compact') await page.screenshot({ path: output + '/function-restore-pending.png' });
    await editor.locator('[data-editor-action=cancel]').click();
    assert.equal(await apply.isEnabled(), false, 'Revert restores the applied curve');
    await reset.click();
    await apply.click();
  }
  assert.deepEqual(JSON.parse(await storedSettings()).overrides, {});
  await clickSettingsBackdrop(page);
  await reload();
  await expectReading(.5, 8, 10.5);
  await openSettings();
  await editFormula('body', '16');
  await apply.click();
  await clickSettingsBackdrop(page);
  await setZoom(.04);
  const minimumZoom = await readingCard.evaluate(wrapper => {
    const root = wrapper.querySelector('[data-node-detail-level="full"]');
    const box = root.getBoundingClientRect();
    const controlsOutside = [];
    // Edge resize grips intentionally straddle the border. Exercise the clipped content controls.
    for (const control of root.querySelectorAll('button:not([data-resize-edge])')) {
      const rect = control.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) continue;
      if (control.contains(document.elementFromPoint(x, y))) controlsOutside.push(control.getAttribute('aria-label') ?? control.textContent.trim());
    }
    return { width: box.width, height: box.height, controlsOutside };
  });
  near(minimumZoom.width, 520 * .04, 'Locked node width at minimum zoom');
  near(minimumZoom.height, saved.find(node => node.id === 'reading').height * .04, 'Locked node height at minimum zoom');
  assert.deepEqual(minimumZoom.controlsOutside, [], 'Interactive controls stay inside the locked card');
  await openSettings();
  await reset.click();
  await apply.click();
  await clickSettingsBackdrop(page);

  // A node restored at high zoom must compute the same saved height ceiling
  // as its identical content first mounted at the standard reading scale.
  // Finish the post-hydration camera animation before fixing a test viewport.
  await page.waitForTimeout(650);
  const mountHeights = [];
  const oversizedHeight = 5000;
  for (const zoom of [1, 2]) {
    await setZoom(zoom);
    const id = 'mount-at-' + zoom;
    await page.evaluate(({ id, oversizedHeight }) => {
      const state = window.__store.getState();
      const source = state.nodes.find(node => node.data.detailLevel === 'full');
      const fresh = { id, type: 'thought', position: { x: 0, y: 0 }, width: 520, height: oversizedHeight, data: source.data };
      // Replace the previous full card to mount a fresh instance without
      // triggering the intentional camera animation when node count grows.
      window.__store.setState({ nodes: state.nodes.map(node => node.id === source.id ? fresh : node) });
    }, { id, oversizedHeight });
    await page.waitForFunction(({ id, oversizedHeight }) => window.__store.getState().nodes.find(node => node.id === id)?.height < oversizedHeight, { id, oversizedHeight });
    await settle();
    assert.equal(await page.evaluate(() => window.__rf.getZoom()), zoom, 'Mount was measured at the requested zoom');
    const heights = await card(id).locator('[data-node-detail-level="full"]').evaluate(async el => {
      const { measureConversationContentHeight } = await import('/src/lib/node-content-height.ts');
      const saved = window.__store.getState().nodes.find(node => node.id === el.parentElement.dataset.id).height;
      return { limit: measureConversationContentHeight(el), saved };
    });
    assert.ok(heights.limit > 240 && heights.saved < oversizedHeight, 'The fixture exercised real content height normalization');
    mountHeights.push(heights);
  }
  assert.deepEqual(mountHeights[1], mountHeights[0], 'First mount at 200% and 100% yields the same canonical height limit and saved height');
  // File chrome and authored pages share a card, with different zoom rules.
  // Keep the node count stable so installing the fixture does not move the camera.
  await page.evaluate(() => {
    const source = window.__store.getState().nodes[0];
    const file = { id: 'original', name: 'original.docx', type: 'text/plain', content: 'Original',
      documentHtml: '<p style="font-size:20px">Author text</p>' };
    const nodes = ['markdown', 'link', 'file', 'python'].map((stepKind, index) => ({
      ...source, id: stepKind, width: 440, height: 420, position: { x: index * 15, y: index * 10 },
      data: { ...source.data, stepKind, detailLevel: 'full', question: 'Source', response: 'Result',
        displayName: stepKind === 'file' ? 'Named document' : undefined,
        linkTitle: 'Snapshot', attachments: stepKind === 'file' ? [file] : [] },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [] });
  });
  const originalText = card('file').locator('[data-document-rich-body] p');
  await originalText.waitFor();
  for (const zoom of [.5, 1, 2]) {
    await setZoom(zoom);
    for (const [node, selector] of [['markdown', '.markdown-body'], ['link', '.material-link-title'],
      ['python', '[data-runnable-source-view]'], ['python', '.runnable-stdout']]) {
      near(await screenFont(card(node).locator(selector)), 16 * Math.min(1, zoom), node + ' reading role at ' + zoom);
    }
    near(await screenFont(card('file').locator('.material-node-name')),
      14 * Math.min(1, zoom), 'File node header title at ' + zoom);
    near(await screenFont(card('file').locator('.material-node-name + .material-file-name')),
      14 * Math.min(1, zoom), 'Secondary filename next to the node title at ' + zoom);
    near(await screenFont(originalText), 20 * zoom, 'Authored document size at ' + zoom);
    near((await card('markdown').boundingBox()).width, 440 * zoom, 'Stored material width at ' + zoom);
  }
  // Without a custom node title the filename itself is the primary title.
  await page.evaluate(() => {
    const { nodes } = window.__store.getState();
    window.__store.setState({ nodes: nodes.map(node => node.id === 'file'
      ? { ...node, data: { ...node.data, displayName: undefined } } : node) });
  });
  await card('file').locator('.material-node-name').waitFor({ state: 'detached' });
  for (const zoom of [.5, 1, 2]) {
    await setZoom(zoom);
    near(await screenFont(card('file').locator('.material-file-name')),
      14 * Math.min(1, zoom), 'Primary filename at ' + zoom);
  }
  await page.setViewportSize({ width: 420, height: 900 });
  await page.evaluate(async () => {
    const { useI18n } = await import('/src/i18n/index.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useI18n.getState().setLang('en');
    useAppearance.getState().setLighting('light');
    useAppearance.getState().setPaper('grid');
  });
  await openSettings();
  await selectRule('edgeStroke');
  await openFormula();
  const plot = await editor.locator('.function-curve-editor__plot').boundingBox();
  const effect = await editor.locator('[data-canvas-typography-stage]').boundingBox();
  assert.ok(plot.y + plot.height <= effect.y, 'The graph precedes the effect at narrow widths');
  assert.ok(await settingsPanel.locator('.settings-page-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: output + '/narrow-light-en.png' });
  const touch = await context.newCDPSession(page);
  const handle = point('base');
  await handle.scrollIntoViewIfNeeded();
  const rect = await handle.boundingBox();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 16 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.ok(await apply.isEnabled(), 'Touching and dragging a handle produces a pending formula');
  await editor.locator('[data-editor-action=cancel]').click();
  assert.deepEqual(errors, []);
  assert.deepEqual(apiWrites, []);
  console.log('PASS curve editing, keyboard controls, preview playback and camera, screen sizes, saved preferences, geometry and reset');
} finally {
  await close();
}
