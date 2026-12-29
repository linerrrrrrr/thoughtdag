// Isolated real native host. Measure from an input event to observable UI
// state, including cleanup and the selectable first reading page.
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { createOfficeTestServer } from './fixtures/office-test-server.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const dwell = Number(process.env.TOPIC_DWELL ?? 1550);
const idle = Number(process.env.TOPIC_IDLE ?? 1100);
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
};
const app = await createOfficeTestServer({ cacheDir: 'node_modules/.vite-td-topic', output: 'local-tests/topic' });
process.env.APP_URL = app.origin;
const api = async (route, url) => {
  if (!url.startsWith('/api/office/')) return false;
  await route.continue();
  return true;
};
try {
  await withInteractionApp(async (page, settle) => {
    const root = page.locator('[data-root-topic]');
    const edit = root.locator('[data-topic-body-editor]');
    const body = root.locator('[data-topic-body]');
    const start = page.locator('[data-topic-action="body"]');
    let time = Date.now();
    const elapsed = () => Date.now() - time;
    if (process.env.DEBUG_TOPIC) {
      page.on('requestfinished', request => {
        const { pathname } = new URL(request.url());
        if (pathname.includes('/api/office/') || /office\.html|sdk-all|app-all|native-office-bridge|pdf.worker/.test(pathname)) {
          const body = pathname.endsWith('/native') ? request.postDataJSON() : null;
          console.log(elapsed(), body?.topicPreview ? 'prepare' : body?.action ?? pathname.split('/').at(-1),
            Math.round(request.timing().responseEnd));
        }
      });
    }
    await page.evaluate(async () => {
      const { createMindMap } = await window.__importLive('/src/lib/mind-map.ts');
      createMindMap({ x: 0, y: 0 });
    });
    await page.locator('[data-topic-input]').fill('实验记录');
    await page.locator('[data-topic-input]').press('Enter');
    await page.evaluate(async () => {
      const n = window.__store.getState().nodes.find(n => n.data.mindMap);
      window.__store.setState(state => ({ nodes: state.nodes.map(item => item.id === n.id ? { ...item, width: 540,
        data: { ...item.data, mindMap: { ...item.data.mindMap, fixedWidth: true } } } : item) }));
      await window.__rf.setViewport({ x: 405 - n.position.x, y: 240 - n.position.y, zoom: 1 });
    });
    const resizing = { editing: [], reading: [] };
    const measure = async (label, distance = -180) => {
      if (!await root.getAttribute('data-topic-selected')) await root.locator('.mind-map-topic-label').click();
      const rect = await root.locator('[data-resize-edge="right"]').boundingBox();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height * .35;
      await page.mouse.move(x, y);
      await page.mouse.down();
      const t = Date.now();
      await page.mouse.move(x + distance, y, { steps: 24 });
      await page.mouse.up();
      await settle();
      const width = (await root.boundingBox()).width;
      assert.equal(width, distance < 0 ? 360 : 540);
      if (await edit.count()) {
        const frame = page.frames().find(f => f.url().includes('documenteditor/main/'));
        await frame.waitForFunction(w => Math.abs(window.editor.asc_getPageSize(0).W * 96 / 25.4 - w) < 1, width);
      } else if (width === 360) await body.locator('math').first().waitFor();
      else await body.locator('.tdag-textlayer').first().waitFor({ state: 'attached' });
      const ms = Date.now() - t;
      resizing[label].push(ms);
      console.log('resize', label, distance, ms);
    };
    const runs = [];
    let appended = 0;
    const current = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.data.mindMap).data.mindMap);
    console.log({ dwell, idle });
    for (const action of ['first', 'unchanged', 'append', 'unchanged', 'append', 'append']) {
      const first = action === 'first';
      await (first ? start : body).hover();
      await page.waitForTimeout(dwell);
      const original = await current();
      time = Date.now();
      await (first ? start.click() : body.dblclick());
      await page.waitForFunction(() => document.querySelector('[data-office-ready="true"]'), undefined, { timeout: 15000 });
      await settle();
      const enter = elapsed();
      console.log('enter', action, enter);
      if (first) {
        await page.keyboard.insertText('温水组有 50 粒种子，第七天共有 45 粒萌发。');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.type('P=45/50');
        await page.keyboard.press('Space');
        await page.keyboard.press('Control+End');
        await page.keyboard.press('Enter');
        await page.keyboard.insertText('对照组的发芽率为 60%，两组相差 30 个百分点。');
      }
      if (action === 'append') {
        appended++;
        await page.keyboard.press('Control+End');
        await page.keyboard.insertText('结果一致。');
      }
      if (first || action === 'append' && runs.length === 4) {
        await measure('editing');
        await measure('editing', 180);
      }
      await page.waitForTimeout(idle);
      time = Date.now();
      await page.keyboard.press('Control+Enter');
      await page.waitForFunction(() => !document.querySelector('[data-topic-body-editor]'), undefined, { timeout: 15000 });
      const exit = elapsed();
      await page.waitForFunction(() => document.querySelector('[data-topic-body] .tdag-textlayer'));
      await settle();
      const painted = elapsed();
      const files = await readdir(path.join(app.dataRoot, 'office-sessions'));
      assert.deepEqual(files.filter(file => !file.startsWith('.')), []);
      const saved = await current();
      assert.equal(saved.bodyDocument.width, 540);
      assert.equal(saved.body.replace(/\s/g, '').split('结果一致。').length - 1, appended);
      if (action === 'unchanged') assert.deepEqual(saved.bodyDocument, original.bodyDocument);
      runs.push({ action, enter, exit, painted });
      console.log('exit', action, exit, painted);
      if (first || runs.length === 5) {
        await measure('reading');
        await measure('reading', 180);
      }
    }
    console.table(runs);
    const edited = runs.filter(run => run.action === 'append');
    console.log('Medians (ms)', {
      reopen: median(runs.slice(1).map(run => run.enter)), save: median(edited.map(run => run.exit)),
      selectable: median(edited.map(run => run.painted)), editDrag: median(resizing.editing), readDrag: median(resizing.reading),
    });
  }, api, { officeAssetOrigin: app.assetOrigin });
} finally { await app.close(); }
