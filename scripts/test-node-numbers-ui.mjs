// Run against an isolated development server with disk storage disabled.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

async function checkLabelStart(selected, combined) {
  const rail = await selected.locator('.node-border-labels').boundingBox();
  const label = await selected.locator('.node-reference-label').boundingBox();
  const fold = await selected.locator('[data-node-header-fold]').boundingBox();
  const mode = await selected.locator('.node-header-author > :first-child').boundingBox();
  const divider = (fold.x + fold.width + mode.x) / 2;
  const ring = (rail.height - label.height) / 2;
  const proportional = rail.x + (combined
    ? (rail.width / 2 - label.width - 2 * ring) * 0.382
    : rail.width / 2 * (1 - 0.618) ** 2);
  assert.ok(Math.abs(label.x - ring - Math.min(proportional, divider)) < 1,
    `painted left edge ${label.x - ring}, proportional start ${proportional}, divider ${divider}`);
  assert.ok(label.x >= rail.x && label.x + label.width < rail.x + rail.width / 2,
    'both label forms stay clear of the central port');
  return proportional > divider;
}

async function checkReadonlyReference(selected) {
  const snapshot = await selected.locator('.node-reference-label').evaluate(async label => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    const { nodes, edges } = window.__store.getState();
    const html = await buildCanvasHtml('References', nodes, edges);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const copy = doc.querySelector('.node-reference-label');
    return {
      original: label.textContent,
      saved: copy?.textContent,
      commands: copy?.querySelectorAll('button, [aria-haspopup], [data-tooltip], [tabindex]').length,
    };
  });
  assert.equal(snapshot.saved, snapshot.original, 'Offline labels keep the selected number and any source count');
  assert.equal(snapshot.commands, 0, 'A frozen reference has no copy or menu commands');
}

const origin = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5293').origin;
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const out = 'local-tests/node-numbers';
  await mkdir(out, { recursive: true });
  for (const [lang, colorScheme] of [['zh', 'light'], ['en', 'dark']]) {
    const context = await browser.newContext({ locale: lang, colorScheme, viewport: { width: 1380, height: 800 } });
    await context.routeWebSocket('**', socket => socket.close());
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/__thoughtdag_storage')) return route.abort();
      return route.continue();
    });
    await context.addInitScript(lighting => {
      localStorage.setItem('thoughtdag.seeded', 'yes');
      localStorage.setItem('thoughtdag.tutorialDone', '1');
      localStorage.setItem('thoughtdag.lighting', lighting);
      window.numberCopies = [];
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async text => { window.numberCopies.push(text); } },
      });
    }, colorScheme);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?lang=' + lang, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && !!window.__rf && !!window.__ui,
      undefined, { timeout: 60000 });
    assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme);
    await page.evaluate(() => {
      const data = { question: '', response: '', responses: [], responseIndex: -1, isLoading: false, isEditing: false,
        isEditingResponse: false, isCollapsed: false, tokenCount: 0, highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [] };
      const nodes = ['file-a', 'file-b', 'question', 'frame'].map((id, i) => ({
        id, type: 'thought', position: { x: 95 + (i % 2) * 470, y: 120 + Math.floor(i / 2) * 310 }, width: 430,
        ...(id === 'frame' && { height: 240 }),
        data: id.startsWith('file') ? { ...data, nodeNumber: i ? 12 : 3, stepKind: 'file', attachments: [
          { id: 'attachment-' + id, name: 'plan.txt', type: 'text/plain', size: 4, content: 'text' }] }
          : { ...data, stepKind: id === 'frame' ? 'frame' : undefined, question: id === 'frame' ? 'Group' : 'Review plan' },
      }));
      window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
      window.__ui.getState().setTutorialOpen(false);
      window.__ui.getState().setReleaseNotesOpen(false);
      window.__ui.getState().setPanelOpen(false);
    });
    // Adding the fixture schedules a 400ms camera animation to its last node.
    await page.waitForFunction(() => window.__store.getState().nodes[0]?.measured?.height);
    await page.waitForTimeout(600);
    const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
    const menu = page.locator('body > [data-selection-menu]');
    const action = menu.getByRole('button', { name: lang === 'zh' ? /复制节点编号/ : /Copy node number/i });
    const copies = () => page.evaluate(() => window.numberCopies);
    const expectedCopies = [];
    const levels = [['full', 1], ['summary', 0.65], ['compact', 0.35]];
    async function setLevel(level, zoom) {
      await page.evaluate(async ([level, zoom]) => {
        window.__ui.getState().setCanvasDetail(level);
        await window.__rf.setViewport({ x: 20, y: 15, zoom }, { duration: 0 });
      }, [level, zoom]);
    }
    async function checkNumber(id, number, level) {
      const surface = card(id).locator('[data-node-detail-level="' + level + '"]');
      await surface.waitFor();
      assert.doesNotMatch(await surface.innerText(), /#\d+/, id + ' in ' + level);
      await surface.click({ button: 'right', position: { x: 16, y: 10 } });
      await action.waitFor();
      assert.ok((await action.innerText()).includes('#' + number));
      assert.deepEqual(await copies(), expectedCopies, 'Opening the menu leaves the clipboard alone');
      if (level === 'full' && id === 'file-a') await page.screenshot({ path: out + '/' + lang + '-menu.png', animations: 'disabled' });
      await action.click();
      await menu.waitFor({ state: 'hidden' });
      expectedCopies.push('#' + number);
      assert.deepEqual(await copies(), expectedCopies);
    }
    for (const [level, zoom] of levels) {
      await setLevel(level, zoom);
      await page.evaluate(() => window.__store.getState().setSelectedNodeId('question'));
      const number = card('question').locator('[data-node-number="question"]');
      const selected = card('question').locator('[data-node-detail-level="' + level + '"]');
      await selected.waitFor();
      if (level === 'compact') {
        assert.equal(await number.count(), 0);
      } else {
        await number.waitFor();
        assert.equal(await number.innerText(), '#13');
        await checkLabelStart(selected, false);
        assert.equal(await selected.locator('[data-context-sources-trigger]').count(), 0);
        assert.deepEqual(await copies(), expectedCopies);
        await number.click();
        expectedCopies.push('#13');
        assert.deepEqual(await copies(), expectedCopies);
        assert.equal(await page.locator('[data-context-sources-popover]').count(), 0);
      }
      await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
      await number.waitFor({ state: 'detached' });
      for (const [id, number] of [['file-a', 3], ['file-b', 12], ['question', 13]]) {
        await checkNumber(id, number, level);
      }
      await page.screenshot({ path: out + '/' + lang + '-' + level + '.png' });
    }
    await card('file-a').locator('[data-node-detail-level="compact"]').click({ button: 'right', position: { x: 16, y: 10 } });
    await action.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await card('file-b').locator('[data-node-detail-level="compact"]').click({ button: 'right', position: { x: 16, y: 10 } });
    await action.waitFor();
    await page.mouse.click(1250, 700);
    await menu.waitFor({ state: 'hidden' });
    assert.deepEqual(await copies(), expectedCopies, 'Dismissing a menu never copies');
    const frame = card('frame').locator('[data-frame-header]');
    assert.doesNotMatch(await frame.innerText(), /#\d+/);
    await frame.click({ button: 'right' });
    await menu.waitFor();
    assert.equal(await action.count(), 0, 'Frames have no node number');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });

    // Keep the same selected node mounted while crossing the divider in both directions.
    await page.evaluate(() => {
      window.__store.setState(({ nodes }) => ({
        nodes: nodes.filter(n => n.id !== 'frame').map(n => n.id === 'question' ? { ...n, width: 1120 } : n),
      }));
      window.__store.getState().setSelectedNodeId('question');
    });
    const summary = card('question').locator('[data-node-detail-level="summary"]');
    for (const combined of [false, true]) {
      if (combined) {
        await page.evaluate(() => window.__store.setState({
          edges: ['file-a', 'file-b'].map(source => ({ id: source, source, target: 'question', type: 'smoothstep' })),
        }));
        await summary.locator('[data-context-sources-trigger]').waitFor();
      }
      // Short and translated labels reach the cap at different intermediate zooms.
      for (const zoom of [0.34, 0.5, 1, 0.34]) {
        await setLevel('summary', zoom);
        await summary.locator('[data-node-number]').waitFor();
        await waitForInitialCamera(page);
        const capped = await checkLabelStart(summary, combined);
        if (zoom === 1) assert.ok(capped, 'a wide label rail reaches the divider');
        if (zoom === 0.34) assert.ok(!capped, 'zooming out releases the divider limit');
      }
      await checkReadonlyReference(summary);
    }
    const combinedNumber = summary.locator('[data-node-number]');
    const sources = summary.locator('[data-context-sources-trigger]');
    const popover = page.locator('[data-context-sources-popover]');
    await combinedNumber.press('Enter');
    expectedCopies.push('#13');
    assert.deepEqual(await copies(), expectedCopies);
    assert.equal(await popover.count(), 0, 'Copying the number leaves the source menu closed');
    await page.keyboard.press('Tab');
    assert.ok(await sources.evaluate(button => button === document.activeElement), 'Tab reaches the second action');
    await page.keyboard.press('Space');
    await popover.waitFor();
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'hidden' });
    assert.deepEqual(await copies(), expectedCopies, 'Inspecting sources never copies the number');
    await setLevel('compact', 0.35);
    const compact = card('question').locator('[data-node-detail-level="compact"]');
    await compact.locator('[data-context-sources-trigger]').waitFor();
    assert.equal(await compact.locator('[data-node-number]').count(), 0);
    await setLevel('summary', 0.34);
    await sources.waitFor();
    await page.evaluate(() => window.__store.setState(({ edges }) => ({ edges: edges.slice(0, 1) })));
    const single = summary.locator('[data-node-number]:only-child');
    await single.waitFor();
    assert.equal(await single.innerText(), '#13', 'A single input leaves only the number');
    await waitForInitialCamera(page);
    await checkLabelStart(summary, false);
    await page.evaluate(() => window.__store.setState(({ nodes }) => ({
      nodes: nodes.map(node => node.id === 'question' ? { ...node, data: { ...node.data, stepKind: 'todo' } } : node),
    })));
    for (const [level, zoom] of levels) {
      await setLevel(level, zoom);
      const todo = card('question').locator('[data-todo-node][data-node-detail-level="' + level + '"]');
      await todo.waitFor();
      const number = todo.locator('[data-node-number]');
      if (level === 'compact') {
        assert.equal(await number.count(), 0);
      } else {
        assert.equal(await number.innerText(), '#13');
        await waitForInitialCamera(page);
        await checkLabelStart(todo, false);
      }
    }
    assert.deepEqual(await copies(), expectedCopies);
    console.log('PASS static HTML references, single input and to-do detail levels (' + lang + ', ' + colorScheme + ')');
    console.log('PASS both label forms reach the fold divider and return to their proportional starts (' + lang + ', ' + colorScheme + ')');
    assert.deepEqual(errors, []);
    console.log('PASS selected number, copy from file/conversation menus at all detail levels, frame exclusion and dismissal (' + lang + ', ' + colorScheme + ')');
    await context.close();
  }
} finally {
  await browser.close();
}
