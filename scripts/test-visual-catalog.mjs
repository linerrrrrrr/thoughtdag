// Exercise product renderers on the workbench's isolated, offline Vite host.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, loadConfigFromFile } from 'vite';
import { chromium } from 'playwright-core';
import { componentInventory } from './workbench-inventory.mjs';
import { samples } from './visual-states.data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const report = path.join(root, 'local-tests/visual-states');
const inventory = new Map(componentInventory().map(x => [x.key, x]));
const capture = process.argv.includes('--report');
const keys = process.argv.slice(2).filter(key => key !== '--report');
const requested = keys.length ? keys : Object.keys(samples);
const selectors = {
  StartupFailure: '#root main section:has([role="alert"])',
  CanvasControls: '[data-canvas-controls] .react-flow__controls',
  AnswerMarkdown: '.markdown-body:has(p)',
  NodeMention: '[data-mention-picker]:has(button)',
  WorkspaceProvidersPage: '[data-connection-page="providers"] .settings-page',
  WorkspaceAgentsPage: '[data-connection-page="agents"] .settings-page',
  WorkspaceEdgesPage: '[data-settings-panel]:has([data-settings-section="edges"][aria-current="page"]) .settings-page',
};
const executablePath = process.env.CHROME_PATH || [
  chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);

function measure(selector) {
  function visible(node) {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }
  const targets = [...document.querySelectorAll(selector)].filter(visible);
  const shape = el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height].map(n => Math.round(n * 10) / 10);
  };
  const nodes = new Set();
  for (const target of targets) {
    nodes.add(target);
    for (const child of target.querySelectorAll('button, a, input, textarea, select, [role="switch"], svg.lucide, h1, h2, h3, p, span')) {
      if (visible(child)) nodes.add(child);
    }
  }
  return [...nodes].map(el => {
    const css = getComputedStyle(el);
    const kind = el.localName === 'svg' ? el.getAttribute('class') : el.localName;
    const semantic = ['aria-pressed','aria-expanded','aria-selected','aria-checked','disabled'].map(k => el.getAttribute(k));
    // Lighting itself is the one setting that must change when switching themes.
    if (el.matches('[data-appearance-lighting] button')) {
      const swatch = el.querySelector('[data-lighting]');
      if (semantic[0] !== String(swatch.dataset.lighting === document.documentElement.dataset.theme)) {
        throw new Error('Incorrect active theme swatch');
      }
      semantic[0] = swatch.dataset.lighting;
    }
    const contour = [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth,
      css.borderTopLeftRadius, css.borderBottomRightRadius, css.outlineWidth, css.outlineStyle];
    if (kind?.includes('lucide')) contour.push(css.strokeWidth);
    const paint = [css.color, css.backgroundColor];
    if (parseFloat(css.borderTopWidth)) paint.push(css.borderTopColor);
    if (parseFloat(css.outlineWidth)) paint.push(css.outlineColor);
    if (el instanceof SVGElement) paint.push(css.fill, css.stroke);
    return { kind, semantic, contour, rect: shape(el), paint };
  });
}

// This picker has an isolated workbench host only. Exercise its complete
// component contract without implying that any product input exposes it.
/** Check the rendered accessibility names, including native labels and
 * shared controls supplied by a parent. Portals may own a target elsewhere. */
async function controlIssues(frame) {
  const roles = ['button', 'link', 'textbox', 'spinbutton', 'slider', 'checkbox', 'radio', 'combobox',
    'searchbox', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'dialog', 'alertdialog'];
  const unnamed = roles.map(role => frame.getByRole(role, { name: /^\s*$/ })).reduce((a, b) => a.or(b));
  return unnamed.evaluateAll(nodes => {
    const visible = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0
      && !el.closest('[inert], [aria-hidden="true"]');
    const name = el => el.id || el.closest('[data-wb-path]')?.dataset.wbPath || el.localName;
    const issues = nodes.filter(visible).map(el => 'Unnamed ' + name(el));
    const ids = new Map();
    for (const el of document.querySelectorAll('[id]')) {
      if (!el.id) continue;
      if (ids.has(el.id) && (visible(el) || visible(ids.get(el.id)))) issues.push('Duplicate ' + el.id);
      ids.set(el.id, el);
    }
    for (const attr of ['aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-activedescendant']) {
      for (const el of document.querySelectorAll('[' + attr + ']')) {
        if (!visible(el) || (attr === 'aria-controls' && el.getAttribute('aria-expanded') === 'false')) continue;
        for (const id of el.getAttribute(attr).trim().split(/\s+/)) {
          if (!ids.has(id)) issues.push(name(el) + ' missing ' + attr + ' ' + id);
        }
      }
    }
    return issues;
  });
}

async function checkMentionPicker(page, frame) {
  const picker = frame.locator('[data-mention-picker]');
  const input = frame.getByRole('textbox');
  const options = picker.getByRole('option');
  const chip = frame.locator('[data-mention-chip]');
  const title = index => options.nth(index).locator('span').first().innerText();
  async function selected(index) {
    const result = await picker.evaluate(list => {
      const host = document.activeElement;
      const selected = list.querySelectorAll('[aria-selected="true"]');
      const option = selected[0];
      const rect = option?.getBoundingClientRect(), box = list.getBoundingClientRect();
      return [selected.length, [...list.querySelectorAll('[role="option"]')].indexOf(option),
        host.getAttribute('aria-controls') === list.id && host.getAttribute('aria-activedescendant') === option?.id,
        !!rect && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1];
    });
    assert.deepEqual(result, [1, index, true, true], 'Keep one reachable option matching the input and keyboard index');
  }
  async function picked(expected, suffix = '') {
    await chip.waitFor();
    assert.equal(await chip.locator('span').innerText(), expected);
    const marker = '@「' + expected + '」';
    assert.equal(await input.inputValue(), marker + suffix);
    assert.deepEqual(await input.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd,
      el.hasAttribute('aria-activedescendant')]), [true, marker.length, marker.length, false]);
    await chip.getByRole('button').click();
    assert.equal(await chip.count(), 0);
    assert.ok(await input.evaluate(el => el === document.activeElement));
  }
  await page.mouse.move(0, 0);
  await input.focus();
  const count = await options.count();
  assert.ok(count >= 3, 'Need enough candidates to exercise narrowing, wrapping and scrolling');
  const first = await title(0);
  await selected(0);
  await picker.evaluate(el => { el.style.maxHeight = '78px'; });
  await input.press('ArrowUp');
  await selected(count - 1);
  assert.ok(await picker.evaluate(el => el.scrollTop > 0), 'The last candidate is revealed in the list');
  await input.fill('@' + first.slice(0, 4));
  assert.ok(await options.count() < count, 'The active index would now be outside the list');
  await selected(0);
  for (const key of ['Enter', 'Escape', 'ArrowDown']) {
    await input.dispatchEvent('keydown', { key, isComposing: true, bubbles: true });
    await selected(0);
  }
  await input.press('Enter');
  await picked(first);
  await input.fill(' tail');
  await input.evaluate(el => el.setSelectionRange(0, 0));
  await page.keyboard.insertText('@');
  await picker.waitFor();
  await input.press('ArrowDown');
  await selected(1);
  const second = await title(1);
  await input.press('Tab');
  await picked(second, ' tail');
  await input.fill('@');
  await input.press('Escape');
  assert.equal(await picker.count(), 0, 'A selection event after Escape must not reopen the list');
  assert.equal(await input.inputValue(), '@');
  assert.equal(await chip.count(), 0);
  await input.fill('@missing-candidate-792');
  assert.equal(await picker.count(), 0);
  assert.equal(await input.getAttribute('aria-controls'), null);
  await input.fill('@');
  await options.first().click();
  await picked(first);
}

async function sample(page, key, url) {
  const entry = inventory.get(key);
  assert.ok(entry && Object.hasOwn(samples, key), 'Unknown visual sample: ' + key);
  const selector = selectors[key] ?? '[data-wb-path^="' + key + '@"], [data-wb-path*=" ' + key + '@"]';
  const frame = page.frames().find(f => f.parentFrame() === page.mainFrame());
  await frame.goto(url + '?wb-example=' + key + '&group=' + entry.group, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // The cold workspace import precedes the startup fixture's own UI.
  if (key === 'StartupFailure') await frame.locator('#root').waitFor({ state: 'attached', timeout: 60000 });
  await frame.locator(selector).filter({ visible: true }).first().waitFor({ timeout: 10000 });
  if (key === 'DocumentAttachmentCard' || key === 'PdfDocumentView') {
    await frame.locator('[data-pdf-page][data-page="2"]').waitFor({ state: 'attached', timeout: 15000 });
  }
  if (key === 'ReadingHistory') {
    await frame.locator('[data-reading-log][open]').getByRole('progressbar').waitFor({ timeout: 5000 });
  }
  if (key === 'VideoMaterial') {
    const player = frame.locator('[data-video-reader] video');
    await frame.waitForFunction(() => {
      const video = document.querySelector('[data-video-reader] video');
      return video && (video.error || video.readyState >= 1);
    }, null, { timeout: 10000 });
    assert.ok(await player.evaluate(video => !video.error && video.duration > 6), 'Video sample needs the bundled clip');
    await frame.locator('[data-video-seek="3"]').click();
    await frame.waitForFunction(() => {
      const video = document.querySelector('[data-video-reader] video');
      return !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 3) < .1;
    }, null, { timeout: 10000 });
    await frame.locator('[data-cue-current] [data-video-seek="3"]').waitFor();
    await page.mouse.move(0, 0);
  }
  // These examples promise editing and list actions. Opening them is part
  // of the fixture so a passing theme comparison cannot cover only the trigger.
  const disclosure = {
    NodeMetadataEditor: ['[data-node-metadata-toggle]', '[data-node-summary-input]', '[data-node-metadata-save]'],
    NodeHighlightsSection: ['[data-highlight-disclosure]', '[data-highlight-list]', '.node-highlight-modes [aria-pressed="true"]'],
  }[key];
  if (disclosure) {
    const [trigger, body, action] = disclosure;
    const toggle = frame.locator(trigger).first();
    const label = toggle.locator('[data-disclosure-label]');
    const before = await label.boundingBox();
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await frame.locator(body).first().waitFor();
    await frame.locator(action).first().waitFor();
    const after = await label.boundingBox();
    assert.ok(before && after && Math.abs(before.x - after.x) < 1, key + ' title moved horizontally');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await page.mouse.move(0, 0);
  }
  async function view(theme) {
    await frame.evaluate(async theme => {
      window.setTheme(theme);
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }, theme);
    assert.equal(await frame.locator('html').getAttribute('data-theme'), theme);
    // React Flow mounts handles after it measures each node. Compare settled
    // layouts on both sides, including async font and ResizeObserver effects.
    const deadline = Date.now() + 5000;
    let last = '', since = Date.now();
    while (Date.now() < deadline) {
      const measured = await frame.evaluate(measure, selector);
      const layout = JSON.stringify(measured.map(({ kind, rect }) => [kind, rect]));
      if (!measured.length || layout !== last) since = Date.now();
      else if (Date.now() - since >= 150) {
        assert.deepEqual(await controlIssues(frame), [], key + ' ' + theme + ' names and relationships');
        if (capture) await page.screenshot({ path: path.join(report, 'examples', key + '-' + theme + '.png') });
        return measured;
      }
      last = layout;
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    throw new Error('Unstable geometry in ' + theme);
  }
  const light = await view('light');
  const dark = await view('dark');
  assert.ok(light.length, 'No visible product surface');
  assert.equal(light.length, dark.length, 'Theme switch changed the visible element count');
  let paints = 0;
  for (const [i, before] of light.entries()) {
    const after = dark[i];
    assert.deepEqual([after.kind, after.semantic], [before.kind, before.semantic], 'Icon or control state changed');
    assert.deepEqual(after.contour, before.contour, before.kind + ' outline or stroke changed');
    assert.ok(before.rect.every((x, k) => Math.abs(x - after.rect[k]) <= 1),
      before.kind + ' moved: ' + before.rect + ' → ' + after.rect);
    if (before.paint.some((value, k) => value !== after.paint[k])) paints++;
  }
  assert.ok(paints, 'No theme response in the target');
  if (key === 'NodeMention') await checkMentionPicker(page, frame);
  return { key, elements: light.length, paints };
}

await mkdir(report, { recursive: true });
const temp = await mkdtemp(path.join(root, 'node_modules/.visual-'));
let browser, server;
const failures = [], results = [];
try {
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'test' }, path.join(root, '.storybook/vite.config.ts'));
  // No server-side workspace or regeneration of source files during tests.
  server = await createServer({
    // The standalone catalog runs without Storybook's staticDirs middleware.
    ...config, root, publicDir: 'public', configFile: false, cacheDir: temp,
    plugins: config.plugins.filter(p => !['workbench-canvas-files', 'workbench-inventory'].includes(p.name)),
    logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
    optimizeDeps: { entries: ['scripts/fixtures/visual-catalog.html'] },
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 }, reducedMotion: 'reduce' });
  await page.setContent('<button id="unnamed"><svg width="14" height="14" aria-hidden="true"></svg></button>'
    + '<button id="open" aria-controls="missing" aria-expanded="true">Open</button>'
    + '<button aria-expanded="false" aria-controls="unmounted">Show</button>'
    + '<label for="query">Query</label><input id="query" aria-describedby="help"/><span id="help" hidden>Tip</span>'
    + '<span id="dup">First</span><span id="dup">Second</span>');
  assert.deepEqual(await controlIssues(page), ['Unnamed unnamed', 'Duplicate dup', 'open missing aria-controls missing']);
  await page.goto(origin + '/scripts/fixtures/visual-catalog.html', { timeout: 60000 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const key of requested) {
    errors.length = 0;
    try {
      const result = await sample(page, key, origin + '/scripts/fixtures/visual-catalog.html');
      assert.deepEqual(errors, []);
      results.push(result);
      console.log('PASS', key, result.elements, 'elements,', result.paints, 'theme responses');
    } catch (err) {
      const frame = page.frames()[1];
      const details = await frame?.evaluate(() => [...new Set([...document.querySelectorAll('[data-wb-path]')].map(el => el.dataset.wbPath.split('@')[0]))].slice(0, 10)).catch(() => []);
      console.error('FAIL', key, err.stack ?? err.message, errors, details);
      failures.push(key);
      await page.screenshot({ path: path.join(report, key + '.png') });
    }
  }
  if (!keys.length) await writeFile(path.join(report, 'catalog.json'), JSON.stringify({ results, failures }, null, 2));
  assert.deepEqual(failures, []);
  if (capture && !keys.length) {
    const template = await readFile(path.join(root, 'scripts/visual-report.html'), 'utf8');
    const pairs = [];
    const append = (area, name, pattern, note) => {
      const paths = ['light','dark'].map(theme => pattern.replace('{theme}', theme));
      if (paths.every(file => existsSync(path.join(report, file)))) pairs.push({ area, name, paths, note });
    };
    for (const [id, name] of Object.entries({
      feedback: '成功、错误与信息通知', approval: '操作授权', danger: '危险操作', confirm: '普通操作',
      'composer-zh': '窄屏中文首问', 'composer-en': '英文首问', toolbar: '工具栏', layout: '排版面板',
      model: '模型选择', settings: '设置导航', reading: '问答与阅读', error: '生成失败',
    })) append('实际操作', name, id + '-{theme}.png', '主界面专项截图');
    for (const [id, name] of Object.entries({
      'desktop-startup': '启动进度', authorization: '授权完成', 'startup-error': '启动失败', 'native-document': '文档加载',
    })) append('独立页面', name, '../visual-hosts/' + id + '-{theme}-320.png', '320 像素窄屏');
    append('独立页面', '设计样张', '../design-system/desktop-{theme}.png', '设计系统');
    for (const id of ['discussion', 'mobile-reader']) {
      const paths = ['../canvas-html/' + id + '.png', '../canvas-html-dark/' + id + '.png'];
      if (paths.every(file => existsSync(path.join(report, file)))) pairs.push({
        area: '独立页面', name: id === 'discussion' ? '离线讨论' : '离线阅读', paths, note: '离线导出专项截图，语言和样例随导出设置变化',
      });
    }
    for (const { key, elements } of results) append('功能样例', samples[key], 'examples/' + key + '-{theme}.png',
      key + ' · ' + elements + ' 个元素通过两种主题的几何对照');
    await writeFile(path.join(report, 'index.html'), template.replace('<!--PAIRS-->', () => JSON.stringify(pairs).replaceAll('<', '\\u003c')));
    console.log(path.join(report, 'index.html'), pairs.length, 'pairs');
  }
} finally {
  await browser?.close();
  await server?.close();
  await rm(temp, { recursive: true, force: true });
}
