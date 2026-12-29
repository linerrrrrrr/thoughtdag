// Run against a disposable local Vite server. This is a rendered contract, not a route counter.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertPropertyDetail, propertyCatalog, selectProperty, unscaledSampleBox } from './fixtures/property-detail-contract.mjs';
import { propertyConditionCases, propertyCoveragePlan, representativePropertyIds, visualEnvironments } from './fixtures/property-detail-cases.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = path.resolve(process.env.THOUGHTDAG_PROPERTY_REPORT ?? 'local-tests/property-detail');
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl.href, {
  executablePath, viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [], writes = [];
const report = { schemaVersion: 1, startedAt: new Date().toISOString(), status: 'running', properties: [], conditions: [], errors, writes };
let currentCase = 'startup';
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== appUrl.origin) return route.abort();
  if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
  if (url.pathname.startsWith('/api/')) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(url.pathname);
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  }
  return route.continue();
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.lighting', 'dark');
});
const panel = page.locator('[data-settings-panel]');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const near = (actual, expected, label, tolerance = .04) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `${label}: measured ${actual}, expected ${expected}`);

async function formulaState(detail, expanded) {
  const toggle = detail.locator('[data-property-part="formula-toggle"]');
  if (await toggle.getAttribute('aria-expanded') !== String(expanded)) await toggle.click();
  await settle();
}

async function setEnvironment(environment) {
  await page.setViewportSize({ width: environment.width, height: environment.height });
  await page.evaluate(async ({ lang, theme }) => {
    const { useI18n } = await import('/src/i18n/index.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useI18n.getState().setLang(lang);
    useAppearance.getState().setLighting(theme);
  }, environment);
  await page.evaluate(() => document.fonts.ready);
  await settle();
  assert.equal(await page.locator('html').getAttribute('data-theme'), environment.theme);
}

async function measureCondition(route) {
  const detail = panel.locator(`[data-property-detail="${route.id}"]`);
  const expected = parseFloat(await detail.locator('[data-property-value]').innerText());
  assert.ok(Number.isFinite(expected), route.id + ' has a finite current screen value');
  const sample = detail.locator(`[data-rule-sample="${route.id}"]`).first();
  if (route.family === 'clearance') {
    const measured = await detail.locator('[data-pair-fit]').evaluate((root, id) => {
      const a = root.querySelector('[data-rule-pair-card="A"]').getBoundingClientRect();
      const b = root.querySelector('[data-rule-pair-card="B"]').getBoundingClientRect();
      const distance = id === 'nodeColumnGap' ? Math.max(b.left - a.right, a.left - b.right) : Math.max(b.top - a.bottom, a.top - b.bottom);
      return distance / Number(root.dataset.pairFit);
    }, route.id);
    near(measured, expected, route.id + ' actual outline clearance', .2);
    return { expected, measured };
  }
  if (['outerRadius', 'innerRadius', 'portRadius'].includes(route.id)) {
    const measured = await sample.evaluate(element => {
      let transform = 1;
      for (let parent = element; parent; parent = parent.parentElement) {
        const matrix = new DOMMatrix(getComputedStyle(parent).transform);
        transform *= Math.hypot(matrix.a, matrix.b);
      }
      const fit = Number(element.closest('[data-preview-fit]').getAttribute('data-preview-fit'));
      return parseFloat(getComputedStyle(element).borderTopLeftRadius) * element.currentCSSZoom * transform / fit;
    });
    near(measured, expected, route.id + ' actual corner radius');
    return { expected, measured };
  }
  const dimension = ['height', 'insetY', 'rulerThickness', 'rulerHighlightThickness'].includes(route.id) ? 'height' : 'width';
  const measured = (await unscaledSampleBox(sample))[dimension];
  near(measured, expected, route.id + ' actual ' + dimension);
  if (route.family === 'bodyInsets') {
    const contentOrigin = await detail.locator('[data-property-preview]').evaluate((root, id) => {
      const fit = Number(root.dataset.previewFit);
      const node = root.querySelector('[data-preview-node]').getBoundingClientRect();
      const firstLine = root.querySelector('[data-preview-first-line]').getBoundingClientRect();
      const boundary = root.querySelector('.property-preview-body-boundary').getBoundingClientRect();
      const zoom = Number(root.closest('[data-property-detail]').querySelector('[data-property-zoom]').value);
      return id === 'insetY' ? (firstLine.top - boundary.top) / fit
        : (firstLine.left - node.left) / fit - (id === 'insetX' ? zoom : 0);
    }, route.id);
    near(contentOrigin, expected, route.id + ' actual first-line alignment, independently of the annotation band');
    return { expected, measured, contentOrigin };
  }
  return { expected, measured };
}

async function conditionCase(route, testCase) {
  const detail = panel.locator(`[data-property-detail="${route.id}"]`);
  const reset = detail.locator('[data-rule-reset]');
  if (await reset.isEnabled()) await reset.click();
  const { width, height, placement, direction, density, coordinate, touching, zoom } = testCase.values;
  for (const [name, value] of Object.entries({ width, height })) if (value !== undefined) await detail.locator(`[data-rule-input="${name}"]`).fill(String(value));
  for (const [name, value] of [['placement', placement], ['direction', direction], ['layout-density', density]]) if (value !== undefined) await detail.locator(`[data-rule-${name}]`).selectOption(value);
  if (zoom !== undefined) await detail.locator('[data-property-zoom]').fill(String(zoom));
  if (coordinate) await detail.locator(`[data-rule-coordinate="${coordinate.axis}"]`).fill(String(coordinate.value));
  if (touching) {
    await settle();
    const nextStart = await page.evaluate(async id => {
      const { NODE_DISPLAY_SESSION_KEY } = await import('/src/lib/node-display-route.ts');
      const { markdownPairGeometry, readDesignRuleTokens } = await import('/src/lib/design-rule-catalog.ts');
      const { canvasFunctionAdapter } = await import('/src/lib/canvas-function-styles.ts');
      const { useCanvasTypographyPreferences } = await import('/src/lib/canvas-typography-preferences.ts');
      const route = JSON.parse(window.__ui.getState().drafts[NODE_DISPLAY_SESSION_KEY]);
      const view = route.views[id];
      const documentState = useCanvasTypographyPreferences.getState().document;
      const context = { width: view.width.value, height: view.height.value, zoom: view.zoom / 100, pair: view.pair,
        tokens: readDesignRuleTokens(document.querySelector('[data-canvas-typography-settings]')), settings: documentState.settings };
      const { resolve } = canvasFunctionAdapter(documentState, context);
      return id === 'nodeColumnGap' ? context.width : markdownPairGeometry('y', { ...context, resolve }).compactHeight;
    }, route.id);
    const axis = route.id === 'nodeColumnGap' ? 'x' : 'y';
    await detail.locator(`[data-rule-coordinate="${axis}"]`).fill(String(nextStart));
  }
  await settle();
  await assertPropertyDetail(page, route);
  // Wait for inherited camera and compact layout changes to reach the same paint.
  let measurement, lastError;
  const deadline = Date.now() + 2000;
  do {
    try { measurement = await measureCondition(route); lastError = undefined; break; }
    catch (error) { lastError = error; await settle(); }
  } while (Date.now() < deadline);
  if (lastError) throw lastError;
  if (touching) {
    near(measurement.expected, 0, route.id + ' touching readout is zero', .001);
    near(measurement.measured, 0, route.id + ' actual outlines touch', .02);
  }
  const screenshot = path.join('conditions', testCase.id.replaceAll('/', '-') + '.png');
  await detail.screenshot({ path: path.join(output, screenshot) });
  report.conditions.push({ ...testCase, environment: 'wide-zh-dark', status: 'passed', measurement, screenshot });
  if (await reset.isEnabled()) await reset.click();
}

try {
  await page.goto(appUrl.href, { timeout: 60000 });
  await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  await openSettingsSection(page, 'nodes');
  const catalog = await propertyCatalog(page);
  assert.equal(catalog.length, 85);
  assert.equal(new Set(catalog.map(row => row.id)).size, catalog.length);
  const plan = propertyCoveragePlan(catalog);
  report.claim = plan.claim;
  await writeFile(path.join(output, 'coverage-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  const representatives = new Set(representativePropertyIds(catalog));
  const observed = new Set(), kinds = new Set(), parts = new Set();
  for (const environment of visualEnvironments) {
    await setEnvironment(environment);
    await mkdir(path.join(output, environment.id), { recursive: true });
    await mkdir(path.join(output, 'conditions'), { recursive: true });
    let composition;
    for (const route of catalog.filter(row => environment.scope === 'all-properties' || representatives.has(row.id))) {
      currentCase = environment.id + '/' + route.id;
      const detail = await selectProperty(page, route.id, catalog);
      await formulaState(detail, false);
      const collapsed = await assertPropertyDetail(page, route, { expanded: false });
      if (composition) assert.deepEqual(collapsed.composition, composition, currentCase + ' uses the same visual composition tokens');
      composition = collapsed.composition;
      const curve = detail.locator('[data-property-part="chart"] path.function-curve-editor__line');
      const curvePath = await curve.getAttribute('d');
      assert.ok(curvePath && !/NaN|Infinity|undefined/.test(curvePath), currentCase + ' has no invalid SVG coordinate');
      const coordinates = curvePath.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)?.map(Number);
      assert.ok(coordinates?.length >= 4 && coordinates.every(Number.isFinite), currentCase + ' draws a finite curve');
      await formulaState(detail, true);
      const expanded = await assertPropertyDetail(page, route, { expanded: true });
      if (route.capability.kind === 'source') {
        assert.ok((await detail.locator('textarea').inputValue()).trim(), currentCase + ' contains its editable expression');
        assert.ok(await detail.locator('[data-editor-action="save"]').isVisible());
      } else {
        assert.ok((await detail.locator('[data-property-rule-description]').innerText()).trim(), currentCase + ' explains its rule in the same disclosure');
      }
      const screenshot = path.join(environment.id, route.id + '.png');
      await detail.screenshot({ path: path.join(output, screenshot) });
      let footerScreenshot;
      const scroll = panel.locator('.settings-page-scroll');
      const scrollBounds = await scroll.boundingBox();
      if (expanded.detail.height > scrollBounds.height) {
        // A tall element screenshot can include areas clipped by the settings scroller.
        // Also record the actual viewport after scrolling the common footer fully into view.
        const footer = detail.locator('[data-property-part="footer"]');
        await footer.scrollIntoViewIfNeeded();
        await settle();
        const footerBounds = await footer.boundingBox(), visibleScroll = await scroll.boundingBox();
        assert.ok(footerBounds.y >= visibleScroll.y - 1.5 && footerBounds.y + footerBounds.height <= visibleScroll.y + visibleScroll.height + 1.5,
          currentCase + ' footer can be brought fully into the visible settings viewport');
        footerScreenshot = path.join(environment.id, route.id + '-footer-viewport.png');
        await panel.screenshot({ path: path.join(output, footerScreenshot) });
      }
      report.properties.push({ id: route.id, family: route.family, capability: route.capability.kind, previewKind: route.preview.kind, previewPart: route.preview.part,
        environment: environment.id, states: ['formula-collapsed', 'formula-expanded'], status: 'passed', screenshot, footerScreenshot,
        geometry: { collapsed, expanded } });
      if (environment.scope === 'all-properties') {
        observed.add(route.id); kinds.add(route.preview.kind); parts.add(route.preview.kind + ':' + route.preview.part);
        if (route.capability.kind === 'derived') {
          await detail.locator(`[data-property-source="${route.capability.sourceId}"]`).click();
          assert.ok(await panel.locator(`[data-property-detail="${route.capability.sourceId}"][data-property-capability="source"]`).isVisible(), currentCase + ' source link reaches the actual editor');
          await selectProperty(page, route.id, catalog);
        }
        for (const testCase of propertyConditionCases(route.id)) {
          currentCase = 'conditions/' + testCase.id;
          await conditionCase(route, testCase);
        }
      }
      await formulaState(panel.locator(`[data-property-detail="${route.id}"]`), false);
    }
    console.log('PASS shared detail geometry', environment.id, environment.scope);
  }
  assert.deepEqual([...observed].sort(), catalog.map(row => row.id).sort(), 'Every base route was actually rendered and measured');
  assert.deepEqual([...kinds].sort(), [...new Set(catalog.map(row => row.preview.kind))].sort(), 'Every explicit renderer was exercised');
  assert.deepEqual([...parts].sort(), [...new Set(catalog.map(row => row.preview.kind + ':' + row.preview.part))].sort(), 'Every explicit selected part was exercised');
  assert.equal(report.conditions.length, catalog.flatMap(row => propertyConditionCases(row.id)).length, 'Every named priority branch was measured');
  assert.deepEqual(errors, [], 'No runtime rendering errors');
  assert.deepEqual(writes, [], 'Viewing, source navigation and specimen changes submit no configuration');
  await rm(path.join(output, 'failure.png'), { force: true });
  report.status = 'passed';
  report.summary = { baseProperties: observed.size, previewKinds: kinds.size, previewParts: parts.size, renderedEnvironmentCases: report.properties.length, measuredConditionCases: report.conditions.length };
  console.log('PASS property detail rendered coverage', report.summary);
} catch (error) {
  report.status = 'failed';
  report.failure = { case: currentCase, message: error.message, stack: error.stack };
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'execution-report.json'), JSON.stringify(report, null, 2) + '\n');
  await close();
}
