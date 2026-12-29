// Run against the development or built Storybook. Set STORYBOOK_URL or CHROME_PATH as needed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6006');
const entries = JSON.parse(readFileSync(new URL('../workbench/generated/inventory.json', import.meta.url)));
const canvas = new Map(entries.filter(entry => entry.group === 'canvas').map(entry => [entry.key, entry]));
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath });

try {
  const page = await browser.newPage({ viewport: { width: 720, height: 700 }, locale: 'zh-CN', serviceWorkers: 'block' });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__thoughtdag_') || url.port === '3001') {
      requests.push(request.method() + ' ' + url.pathname);
    }
  });
  async function open(key) {
    const entry = canvas.get(key);
    assert.ok(entry, 'Missing canvas card: ' + key);
    const url = new URL('iframe.html', base);
    url.search = new URLSearchParams({ id: entry.storyId, viewMode: 'story', 'wb-example': key }).toString();
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-example="' + key + '"] .wb-canvas-fixture').waitFor();
  }

  await open('ThoughtEdgeView');
  const relationWire = page.locator('[data-graph-edge="observation-question"]');
  const incomingContext = page.locator('[data-example-incoming-context]');
  const chooseRelation = value => page.locator(`[data-edge-relation="${value}"]`);
  await relationWire.waitFor({ state: 'attached' });
  assert.ok(await chooseRelation('association').isChecked());
  assert.equal(await relationWire.getAttribute('data-edge-purpose'), 'association');
  assert.equal(await relationWire.locator('[data-edge-direction]').count(), 0);
  assert.equal(await incomingContext.innerText(), '没有上游内容');

  await chooseRelation('reference').check();
  assert.equal(await relationWire.getAttribute('data-edge-purpose'), 'reference');
  assert.match(await incomingContext.innerText(), /上周按主题检索三次才找到了原文/);
  assert.doesNotMatch(await incomingContext.innerText(), /检索记录\.txt/);

  await chooseRelation('continue').check();
  assert.equal(await relationWire.getAttribute('data-edge-purpose'), 'continue');
  assert.match(await incomingContext.innerText(), /检索记录\.txt/);
  await chooseRelation('association').check();
  assert.equal(await incomingContext.innerText(), '没有上游内容');
  console.log('PASS · association, reference and continuation update the edge and its incoming context');

  await open('CanvasChat');
  await page.locator('[data-chat-input]').fill('比较画布中的笔记。');
  await page.locator('[data-chat-send]').click();
  await page.getByText('示例回答：观察记录', { exact: false }).first().waitFor();

  await open('CanvasLibraryDialog');
  await page.locator('[data-library-dialog] input[data-library-name]').fill('检索观察');
  await page.locator('[data-library-create]').click();
  await page.getByText('检索观察', { exact: true }).waitFor();

  await open('CanvasWheelZoom');
  const viewport = page.locator('.react-flow__viewport');
  const before = await viewport.getAttribute('style');
  await page.locator('.react-flow__pane').dispatchEvent('wheel', { ctrlKey: true, deltaY: -140 });
  await page.waitForFunction(previous => document.querySelector('.react-flow__viewport').getAttribute('style') !== previous, before);

  await open('NodeContextSources');
  const reference = page.locator('.node-border-labels > .node-reference-label');
  const number = reference.locator('[data-node-number]');
  await number.waitFor();
  assert.match(await number.innerText(), /^#[1-9]\d*$/);
  const author = page.locator('.node-header-author');
  assert.equal(await author.locator('[data-node-execution-kind]').textContent(), 'Codex Agent');
  assert.equal(await author.locator('[data-node-header-effort]').textContent(), '· High');
  await reference.locator('[data-context-sources-trigger]').click();
  await page.locator('[data-context-sources-popover]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-context-sources-popover]').waitFor({ state: 'hidden' });

  await open('ThoughtNodeHeader');
  assert.equal(await author.locator('[data-node-execution-kind]').textContent(), 'Chat');
  assert.equal(await author.locator('[data-node-header-model] .truncate').textContent(), 'deepseek-v4-pro');
  assert.equal(await author.locator('[data-node-header-effort]').textContent(), '· High');

  await open('ExtractionEditor');
  const extracted = page.locator('[data-extraction-editor] textarea');
  await extracted.fill('按使用情境检索耗时两分钟。');
  await extracted.press('Escape');
  await extracted.waitFor({ state: 'hidden' });

  await open('FrameObjectActions');
  await page.locator('[data-frame-copy="only"]').click();
  await page.getByText('分区数量 2', { exact: true }).waitFor();
  await page.locator('[data-frame-delete]').click();
  await page.getByRole('alertdialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  await page.getByText('分区数量 2', { exact: true }).waitFor();

  await open('GeometryEditor');
  const width = page.locator('[data-node-format-field="width"]');
  await width.fill('290');
  await width.press('Enter');
  assert.equal(await width.inputValue(), '290');

  await open('SelectionRegion');
  const selection = page.locator('[data-selection-region-mode="editing"]');
  const fill = page.locator('[data-selection-move]');
  await fill.waitFor();
  const bounds = await selection.boundingBox();
  const point = await fill.evaluate(button => {
    const rect = button.getBoundingClientRect();
    for (const x of [.25, .5, .75]) for (const y of [.25, .5, .75]) {
      const point = { x: rect.left + rect.width * x, y: rect.top + rect.height * y };
      if (document.elementFromPoint(point.x, point.y) === button) return point;
    }
  });
  assert.ok(bounds && point, 'The selection example exposes its move surface');
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 24, point.y + 12, { steps: 4 }); await page.mouse.up();
  await page.waitForFunction(({ x, y }) => {
    const moved = document.querySelector('[data-selection-region-mode="editing"]')?.getBoundingClientRect();
    return moved && Math.abs(moved.x - x - 24) < 1 && Math.abs(moved.y - y - 12) < 1;
  }, bounds);
  await page.locator('[data-selection-target="edges"]').click();
  await page.locator('[data-selection-region-target="edges"]').waitFor();

  await open('LabelLayer');
  const annotation = page.locator('[data-edge-annotation]');
  const labelGeometry = () => annotation.evaluate(label => {
    const rect = label.getBoundingClientRect();
    const route = document.querySelector('.react-flow__edge-path');
    const center = new DOMPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const camera = route.getScreenCTM();
    const anchor = center.matrixTransform(camera.inverse());
    const scale = Math.min(camera.a, 1);
    return { width: rect.width, height: rect.height, x: anchor.x, y: anchor.y,
      expectedWidth: label.offsetWidth * scale, expectedHeight: label.offsetHeight * scale };
  });
  const initial = await labelGeometry();
  for (const delta of [700, -1800]) {
    await annotation.hover();
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(delta => {
      const camera = document.querySelector('.react-flow__edge-path').getScreenCTM().a;
      const zoom = parseFloat(getComputedStyle(document.querySelector('.react-flow')).getPropertyValue('--tdag-zoom'));
      return Math.abs(zoom - camera) < .001 && (delta > 0 ? zoom < .6 : zoom > 1.5);
    }, delta);
    const actual = await labelGeometry();
    assert.ok(Math.abs(actual.width - actual.expectedWidth) < 1 && Math.abs(actual.height - actual.expectedHeight) < 1,
      'The label shrinks with the diagram and stops growing at its reading size');
    assert.ok(Math.hypot(initial.x - actual.x, initial.y - actual.y) < 1, 'Edge label stays at its canvas anchor');
  }
  assert.ok(await annotation.evaluate(label => {
    const rect = label.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const center = document.elementFromPoint(x, rect.top + rect.height / 2);
    const outside = document.elementFromPoint(x, rect.bottom + 4);
    return label.contains(center) && outside && !outside.closest('.react-flow__edgelabel-renderer');
  }), 'Only the visible label intercepts clicks at high zoom');
  await annotation.click();
  await page.locator('.react-flow__edge.selected').waitFor();

  await open('PaletteDragPreview');
  const ghost = page.locator('[data-palette-drag-preview]');
  await ghost.waitFor();
  await page.keyboard.press('Escape');
  await ghost.waitFor({ state: 'hidden' });
  await page.locator('[data-creation-trigger="document"]').click();
  const markdown = page.locator('[data-creation-menu="document"] [data-create-markdown]');
  await markdown.hover();
  const source = await markdown.boundingBox();
  assert.ok(source, 'The Markdown menu item must be visible');
  const count = await page.locator('.react-flow__node .material-markdown').count();
  const x = source.x + source.width / 2, y = source.y + source.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(source.x + source.width + 75, y + 30, { steps: 5 });
  await ghost.waitFor();
  await page.mouse.up();
  await ghost.waitFor({ state: 'hidden' });
  await page.waitForFunction(oldCount => document.querySelectorAll('.react-flow__node .material-markdown').length > oldCount, count);

  assert.deepEqual(errors, [], 'Unexpected canvas runtime errors');
  assert.deepEqual(requests, [], 'Canvas samples should run entirely on their local fixtures');
  console.log('PASS · canvas chat, library, zoom, nodes, selections, connection labels and palette placement');
} finally {
  await browser.close();
}
