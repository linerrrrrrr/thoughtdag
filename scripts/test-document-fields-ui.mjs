import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false } });
await server?.listen();
const origin = new URL(process.env.APP_URL ?? server.resolvedUrls.local[0]).origin;
const browser = await chromium.launch({ executablePath });
try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try { await checkFields(context, theme); } finally { await context.close(); }
  }
} finally {
  await browser.close();
  await server?.close();
}

async function checkFields(context, theme) {
  await context.addInitScript(initNodePickerFixture);
  await context.addInitScript(theme => {
    localStorage.setItem('thoughtdag.lighting', theme);
    const topic = { id: 'walk', name: '南岸踏查' };
    window.desktopWhy = {
      topics: async () => ({ topics: [topic], labeled: 4, turns: 4, status: { running: false } }),
      dossiers: async () => [{ topicId: topic.id, name: topic.name, built: true, labeled: 4, pending: 2, newTurns: 3,
        lead: '标出沿线长椅的位置。', updatedAt: '2026-01-05T10:30:00Z' }],
      dossier: async () => ({ topicId: topic.id, builtAt: '2026-01-05', covered: ['survey'], sources: {},
        sections: { what: [], decisions: [{ text: '标出沿线长椅的位置。', src: [] }], now: [], open: [] }, pending: [], changelog: [] }),
      memories: async () => [], turns: async () => ({ turns: [], total: 1 }), find: async () => ({ hits: [], total: 0 }),
    };
  }, theme);
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
    if (url.pathname === '/__thoughtdag_run') return route.fulfill({ json: { service: 'thoughtdag-local-runner', version: 1 } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], topics: [], sessions: [] } });
    if (url.origin !== origin || !['GET', 'HEAD'].includes(route.request().method())) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId);
  await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
  });

  async function install(id, fields) {
    await page.evaluate(({ id, fields }) => {
      window.__store.setState({ nodes: [{ id, type: 'thought', width: 570, height: 420, position: { x: 0, y: 0 },
        data: { question: '', response: '', responses: [], responseIndex: 0, highlights: [], attachments: [], detailLevel: 'full', ...fields },
      }], edges: [], selectedNodeId: null, selectedNodeIds: [] });
      return window.__rf.setViewport({ x: 180, y: 120, zoom: 1 });
    }, { id, fields });
    return page.locator('.react-flow__node[data-id="' + id + '"]');
  }

  async function checkLine(input, label) {
    // Remove any autofocus and hit the visible inset, including on embedded editors.
    await input.evaluate(el => { if (el.contains(document.activeElement)) document.activeElement.blur(); });
    await input.click({ position: { x: 4, y: 12 } });
    const settled = await page.waitForFunction(el => {
      const css = getComputedStyle(el);
      // Normalize both the theme token and the resolved CSS color to the same representation.
      const palette = document.createElement('canvas').getContext('2d');
      const color = value => { palette.fillStyle = value; return palette.fillStyle; };
      if (!el.contains(document.activeElement) || color(css.borderTopColor) !== color(css.getPropertyValue('--color-line-strong').trim())) return false;
      return { style: css.borderStyle, width: parseFloat(css.borderWidth), outline: css.outlineStyle, shadow: css.boxShadow };
    }, await input.elementHandle(), { timeout: 5000 });
    const result = await settled.jsonValue();
    await settled.dispose();
    assert.ok(result.width > 0 && result.width < 2, label);
    assert.deepEqual([result.style, result.outline, result.shadow], ['solid', 'none', 'none'], theme + '/' + label);
  }

  const sign = { id: 'sign', name: '路牌.png', type: 'image/png', extractedText: '沿岸步道', content:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=' };
  const file = await install('picture', { stepKind: 'file', attachments: [sign] });
  await file.locator('[data-extract-toggle]').click();
  await checkLine(file.locator('[data-extraction-editor] textarea'), 'canvas extraction');

  for (const kind of ['python', 'notebook-cell', 'cli']) {
    const card = await install(kind, { stepKind: kind, question: kind === 'cli' ? 'echo route' : 'print(2)' });
    await card.locator('[data-runnable-edit]').click();
    // The embedded editor owns the caret and line layout. Its frame owns the border.
    const frame = card.locator('[data-runnable-code-editor]');
    const source = frame.locator('[data-runnable-source] .monaco-editor');
    await source.locator('.view-line').first().waitFor();
    await checkLine(frame, kind);
    assert.ok(await source.evaluate(el => el.contains(document.activeElement)), kind + ' padding focuses the source');
    assert.equal(await source.locator('.view-line').first().evaluate(el => getComputedStyle(el).textWrapMode), 'nowrap');
  }

  const attachments = [
    { id: 'text', name: '踏查.txt', type: 'text/plain', content: '现场记录' },
    { id: 'model', name: '简报.pdf', type: 'application/pdf', content: '', extractedText: '模型可读的正文' }, sign,
  ];
  for (const attachment of attachments) {
    const card = await install('ask-' + attachment.id, { attachments: [attachment], executionKind: 'api', isEditing: true, questionEditor: 'canvas' });
    await card.locator('[data-attachment-open]').click();
    const dialog = page.locator(attachment.type.startsWith('image/') ? '[data-question-attachment-dialog]' : '[data-attachment-details]');
    await checkLine(dialog.locator('[data-attachment-text]'), attachment.name);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  }

  await page.evaluate(() => {
    const { profile, setMemoryManagerOpen } = window.__ui.getState();
    window.__ui.setState({ profile: { ...profile, preferences: {
      ...profile.preferences, text: '- 先给结论\n- 列明依据', updatedAt: '2026-12-12T23:10:00-08:00',
    } } });
    setMemoryManagerOpen(true);
  });
  const memory = page.locator('[data-memory-manager]');
  for (const kind of ['preferences', 'identity']) {
    const entry = memory.locator('[data-mp-doc="' + kind + '"]');
    const summary = entry.locator('span').last();
    const title = await entry.locator('span').first().boundingBox();
    const detail = await summary.boundingBox();
    assert.ok(detail.y >= title.y + title.height && Math.abs(detail.x - title.x) < 1, kind + ' summary starts below its title');
    if (kind === 'preferences') {
      assert.equal(await entry.locator('time').getAttribute('datetime'), '2026-12-12');
      assert.equal(await summary.textContent(), '先给结论 · 列明依据');
      const date = await entry.locator('time').boundingBox();
      assert.ok(Math.abs(date.y + date.height / 2 - title.y - title.height / 2) < 1 && detail.width > title.width);
    } else {
      assert.equal(await entry.locator('time').count(), 0);
      assert.ok(await summary.innerText(), 'An empty profile still explains how to get started');
    }
    await entry.click();
    assert.equal(await entry.getAttribute('aria-expanded'), 'true');
    const drawer = memory.locator('[data-mp-profile-drawer="' + kind + '"]');
    await drawer.locator('[data-mp-profile-edit]').click();
    await checkLine(drawer.locator('textarea'), kind);
    await drawer.locator('[data-editor-action="cancel"]').click();
    await entry.click();
    assert.equal(await entry.getAttribute('aria-expanded'), 'false');
  }
  const project = memory.locator('[data-mp-project="walk"]');
  const title = project.getByText('南岸踏查', { exact: true });
  const lead = project.getByText('标出沿线长椅的位置。', { exact: true });
  const status = project.getByText('3 轮新内容', { exact: true });
  const pending = project.getByText('2 条待并入', { exact: true });
  const date = project.locator('time');
  assert.equal(await date.getAttribute('datetime'), '2026-01-05');
  for (const narrow of [false, true]) {
    if (narrow) await page.setViewportSize({ width: 360, height: 780 });
    const [name, first, second, updated, summary] = await Promise.all([title, status, pending, date, lead].map(el => el.boundingBox()));
    assert.ok(Math.abs(name.y + name.height / 2 - updated.y - updated.height / 2) < 1);
    assert.ok(narrow ? first.y >= name.y + name.height : first.x >= name.x + name.width);
    assert.ok(second.x >= first.x + first.width && second.x + second.width <= summary.x + summary.width + 1);
    assert.ok(summary.y >= second.y + second.height && Math.abs(summary.x - name.x) < 1);
    assert.ok(Math.abs(summary.x + summary.width - updated.x - updated.width) < 1, 'The summary uses the full row');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await project.click();
  assert.equal(await project.getAttribute('aria-expanded'), 'true');
  const section = memory.locator('[data-mp-dossier-section="decisions"]');
  await section.hover();
  await section.getByRole('button', { name: '编辑', exact: true }).click();
  await checkLine(section.locator('textarea'), 'dossier section');
  assert.deepEqual(errors, []);
  console.log('PASS', theme, 'clicking the inset focuses all ten document fields with a single neutral border');
}
