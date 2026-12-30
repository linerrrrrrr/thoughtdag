import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { createOfficeTestServer } from './fixtures/office-test-server.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const output = process.env.TOPIC_OUTPUT || 'local-tests/topic';
const app = await createOfficeTestServer({ cacheDir: 'node_modules/.vite-td-topic', output });
process.env.APP_URL = app.origin;
let failPdf = false;
let writes = 0;
let loseAck = false, busyClose = false;
const routeApi = async (route, url) => {
  const req = route.request();
  if (!url.startsWith('/api/office/') || new URL(req.url()).origin !== app.origin) return false;
  const action = req.postData()?.startsWith('{') ? req.postDataJSON().action : null;
  if (url.endsWith('/draft')) writes++;
  if (process.env.DEBUG_TOPIC) console.log(req.method(), url.slice(-16), action);
  if (failPdf && action === 'pdf') {
    failPdf = false;
    await route.fulfill({ status: 503, json: { error: 'unavailable' } });
  } else if (loseAck && url.endsWith('/ack')) {
    loseAck = false;
    // The host persisted the acknowledgement, but the response was lost.
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ status: 502, json: { error: 'unavailable' } });
  } else if (busyClose && url.endsWith('/close')) {
    busyClose = false;
    await route.fulfill({ status: 409, json: { error: 'office_busy' } });
  } else await route.continue();
  return true;
};
const checkClean = async () => {
  const files = await readdir(path.join(app.dataRoot, 'office-sessions'));
  assert.deepEqual(files.filter(file => !file.startsWith('.')), [], 'Unexpected leftover topic session');
};
const xml = async topic => {
  assert.ok(topic.bodyDocument.pdf.startsWith('JVBERi0'));
  const zip = await JSZip.loadAsync(topic.bodyDocument.docx, { base64: true });
  return zip.file('word/document.xml').async('string');
};

try {
  await withInteractionApp(async (page, settle) => {
    const root = page.locator('[data-root-topic]');
    const edit = root.locator('[data-topic-body-editor]');
    const body = root.locator('[data-topic-body]');
    const current = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.data.mindMap?.layout).data.mindMap);
    const shot = async name => {
      const box = await root.boundingBox();
      const width = Math.max(box.width, 620);
      await page.screenshot({ path: path.join(output, name + '.png'),
        clip: name === 'failure' ? undefined : { x: Math.max(0, box.x + (box.width - width) / 2 - 48),
          y: Math.max(0, box.y - 164), width: width + 96, height: Math.min(Math.max(name === 'native-formulas' ? 490 : 0, box.height + 202), 880) } });
    };
    const editorFrame = () => page.frames().find(f => f.url().includes('documenteditor/main/'));
    const waitForPreparation = () => page.waitForResponse(response =>
      response.url().endsWith('/native') && response.request().postDataJSON()?.topicPreview && response.ok());
    const ready = async () => {
      await root.locator('[data-office-ready="true"]').waitFor({ timeout: 25000 });
      assert.equal(await edit.locator('textarea, [data-topic-ribbon]').count(), 0);
      const native = editorFrame();
      await native.locator('#toolbar .ribtab.active #home').waitFor();
      const dock = await page.locator('[data-topic-command-area]').boundingBox();
      const panel = await native.locator('#toolbar').boundingBox();
      for (const key of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(panel[key] - dock[key]) < 1.5, 'Native commands must fill their dock at ' + key);
      }
      assert.deepEqual(await native.locator('#toolbar .ribtab:visible a').evaluateAll(items => items.map(el => el.id)),
        ['home', 'ins', 'draw', 'layout', 'view']);
      const home = native.locator('#toolbar .box-panels>.panel[data-tab=home]');
      for (const tool of ['#slot-field-fontname', '#slot-btn-markers', '#slot-btn-align-left', '#slot-btn-linespace', '#slot-field-styles']) {
        assert.ok(await home.locator(tool).isVisible(), tool + ' must be directly available in Home');
      }
      assert.equal(await native.locator('#toolbar .more-box:visible').count(), 0);
      await settle();
    };
    const insertTab = async () => {
      const native = editorFrame();
      await native.locator('#toolbar #ins').click();
      await native.locator('#toolbar #tlbtn-insertequation button.inner-box-icon').waitFor();
      assert.ok(await native.locator('#toolbar #home').isVisible());
      assert.ok(await native.locator('#toolbar #tlbtn-inserttable').isVisible());
      assert.ok(await native.locator('#toolbar #tlbtn-insertimage-0').isVisible());
      await settle();
    };
    const viewport = () => page.evaluate(() => {
      const view = window.__rf.getViewport();
      const box = document.querySelector('.react-flow').getBoundingClientRect();
      return { x: (box.width / 2 - view.x) / view.zoom, y: (box.height / 2 - view.y) / view.zoom, zoom: view.zoom };
    });
    const centered = async before => {
      await settle();
      const after = await viewport();
      assert.equal(after.zoom, before.zoom);
      assert.ok(Math.abs(before.x - after.x) < 1 && Math.abs(before.y - after.y) < 1, JSON.stringify({ before, after }));
    };
    const checkTools = async original => {
      const native = editorFrame();
      const toggle = page.locator('[data-topic-tools] [aria-expanded]');
      const restore = page.locator('[data-topic-tools-mini] button').first();
      const divider = page.locator('[data-topic-divider]');
      const dock = page.locator('[data-topic-tools]');
      const inspector = page.locator('[data-selection-properties]');
      const initial = await dock.boundingBox();
      const grip = await divider.boundingBox();
      await centered(original);
      await page.mouse.move(grip.x + 1, 210);
      await page.mouse.down();
      await page.mouse.move(grip.x - 117, 210, { steps: 8 });
      await centered(original);
      assert.ok((await dock.boundingBox()).width > initial.width + 100);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await centered(original);
      assert.equal((await dock.boundingBox()).width, initial.width);
      await divider.press('ArrowLeft');
      await centered(original);
      assert.ok((await dock.boundingBox()).width > initial.width);
      await divider.dblclick();
      await centered(original);
      assert.equal((await dock.boundingBox()).width, initial.width);
      for (const name of ['ins', 'draw', 'layout', 'view', 'home']) {
        await native.locator('#toolbar #' + name).click();
        const active = native.locator('#toolbar .panel.active[data-tab="' + name + '"]');
        await active.locator('.btn-slot:visible').first().waitFor();
        assert.equal(await native.locator('#toolbar .more-box:visible').count(), 0);
        if (name !== 'view') continue;
        const viewing = page.locator('[data-topic-office-stage][data-topic-view]');
        await viewing.waitFor();
        await native.locator('html[data-topic-view] #id_viewer').waitFor();
        const sheet = native.locator('#viewport-vbox-layout>.middle');
        const area = await sheet.boundingBox();
        const card = await inspector.boundingBox();
        const palette = await page.locator('[data-content-palette]').boundingBox();
        assert.ok(area.x >= palette.x + palette.width && area.x + area.width <= card.x + 1);
        assert.ok(area.y >= 50 && area.width > 430 && area.height > 240);
        const viewerWidth = async () => (await native.locator('#id_viewer').boundingBox()).width;
        const full = await viewerWidth();
        await native.locator('#slot-btn-navigation button').click();
        await settle();
        assert.ok(await viewerWidth() < full - 80);
        await native.locator('.slot-btn-ftw button').click();
        await native.waitForFunction(() => document.querySelector('.slot-field-zoom input').value !== '100%');
        await centered(original);
        assert.equal((await root.boundingBox()).width, 430);
        await page.keyboard.press('Escape');
        await viewing.waitFor({ state: 'detached' });
        await native.locator('#toolbar .ribtab.active #home').waitFor();
        await native.waitForFunction(() => document.querySelector('.slot-field-zoom input').value === '100%');
        await centered(original);
        assert.equal(editorFrame(), native);
        console.log('PASS document navigation, local fit, Escape to inline and unchanged canvas viewport');
      }
      await native.locator('#slot-field-fontname button').first().click();
      const fonts = native.locator('#slot-field-fontname .dropdown-menu:visible').first();
      await fonts.waitFor();
      await settle();
      const rect = await fonts.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width + 1);
      await page.keyboard.press('Escape');
      await fonts.waitFor({ state: 'hidden' });
      await toggle.click();
      await restore.waitFor();
      await centered(original);
      assert.equal(await dock.count(), 0);
      assert.ok(await inspector.isVisible());
      await restore.click();
      await centered(original);
      await page.setViewportSize({ width: 682, height: 750 });
      await page.locator('[data-topic-tools][data-bottom]').waitFor();
      await settle();
      const compact = await viewport();
      const bottom = await dock.boundingBox();
      const near = await inspector.boundingBox();
      assert.ok(near.y + near.height < bottom.y);
      assert.ok((await root.boundingBox()).y > 50);
      await toggle.click();
      await restore.waitFor();
      await centered(compact);
      await restore.click();
      await centered(compact);
      assert.equal(editorFrame(), native);
      await page.keyboard.type('Test of a wide topic under a narrow viewport 12345');
      await settle();
      const cursor = await native.locator('#id_target_cursor').boundingBox();
      assert.ok(cursor.x < near.x && cursor.y > 50 && cursor.y < bottom.y);
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      await native.locator('#toolbar #view').click();
      const fullPage = native.locator('html[data-topic-view] #viewport-vbox-layout>.middle');
      await fullPage.waitFor();
      const beside = await fullPage.boundingBox();
      assert.ok(beside.x + beside.width < near.x && beside.y + beside.height < bottom.y);
      await page.setViewportSize({ width: 410, height: 790 });
      await native.waitForFunction(() => {
        const toolbar = document.querySelector('#toolbar').getBoundingClientRect();
        const sheet = document.querySelector('#viewport-vbox-layout>.middle').getBoundingClientRect();
        return sheet.y >= toolbar.y && sheet.width <= toolbar.width + 1;
      });
      assert.ok(await inspector.isVisible());
      const inside = await fullPage.boundingBox();
      const scrollBox = await native.locator('#toolbar .box-controls').boundingBox();
      assert.ok(inside.height >= 70 && inside.y + inside.height <= scrollBox.y + 1);
      await toggle.click();
      await restore.waitFor();
      await page.locator('[data-topic-view]').waitFor({ state: 'detached' });
      await restore.click();
      await native.locator('#toolbar .ribtab.active #home').waitFor();
      await page.setViewportSize({ width: 1650, height: 1020 });
      await divider.waitFor();
      await settle();
      assert.equal(editorFrame(), native);
      assert.equal((await root.boundingBox()).width, 430);
      assert.ok(await native.evaluate(() => document.hasFocus() && document.activeElement.id === 'area_id'));
      console.log('PASS dock center, keyboard & pointer sizing, collapse, compact layout, active editor and caret');
    };
    const saved = async () => {
      await edit.waitFor({ state: 'detached', timeout: 15000 });
      await body.locator('[data-topic-flow] p, .tdag-textlayer').first().waitFor({ state: 'attached' });
      await checkClean();
    };
    const edge = side => root.locator('[data-resize-edge="' + side + '"]');
    const drag = async (side, dx, dy, cancel = false) => {
      if (!await root.getAttribute('data-topic-selected')) {
        assert.equal(await edge(side).count(), 0);
        await root.locator('.mind-map-topic-label').click();
      }
      const box = await edge(side).boundingBox();
      assert.ok(box, side + ' must stay available');
      const x = box.x + box.width * (dx ? .5 : .35);
      const y = box.y + box.height * (dy ? .5 : .35);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      await settle();
      assert.equal(await edge(side).getAttribute('data-resize-active'), 'true', side);
      assert.deepEqual(await root.locator('[data-topic-toggle-body], [data-topic-insert], [data-topic-insert-menu], [data-resize-edge], .react-flow__handle')
        .evaluateAll(items => items.filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
          .map(el => el.getAttribute('data-resize-edge') || el.className)), [], side);
      assert.equal(await page.locator('[data-mindmap-toolbar], [data-alignment-size-label]:visible').count(), 0);
      if (cancel) {
        await page.keyboard.press('Escape');
        await settle();
      }
      await page.mouse.up();
      await settle();
    };
    const resetHeight = async (fraction = .35) => {
      const box = await edge('bottom').boundingBox();
      await page.mouse.dblclick(box.x + box.width * fraction, box.y + box.height / 2);
      await settle();
      assert.equal((await current()).canvasHeight, undefined);
    };
    if (process.env.DEBUG_TOPIC) {
      page.on('pageerror', e => console.log(e.message));
      page.on('console', msg => { if (msg.type() === 'error' && !msg.text().startsWith('Permissions policy')) console.log(msg.text().slice(0, 700)); });
      page.on('response', res => { if (res.status() >= 400 && res.url().includes('/api/office')) console.log(res.status(), res.url().slice(-36)); });
    }
    try {
      await page.evaluate(async () => {
        const { createMindMap } = await window.__importLive('/src/lib/mind-map.ts');
        createMindMap({ x: 0, y: 0 });
      });
      await page.locator('[data-topic-input]').fill('实验记录');
      await page.locator('[data-topic-input]').press('Enter');
      await page.evaluate(async () => {
        const n = window.__store.getState().nodes.find(n => n.data.mindMap);
        window.__store.setState(state => ({ nodes: state.nodes.map(item => item.id === n.id ? { ...item, width: 430,
          data: { ...item.data, mindMap: { ...item.data.mindMap, fixedWidth: true } } } : item) }));
        await window.__rf.setViewport({ x: 540 - n.position.x, y: 210 - n.position.y, zoom: 1 });
      });
      const initialView = await viewport();
      await page.locator('[data-topic-action="body"]').click();
      await ready();
      await checkTools(initialView);
      assert.equal((await root.boundingBox()).width, 430);
      const emptyHeight = (await root.boundingBox()).height;
      await page.keyboard.type('Sample A');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Alt+Equal');
      await page.keyboard.type('32/16');
      await page.keyboard.press('Space');
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await insertTab();
      await editorFrame().locator('#toolbar #tlbtn-insertequation button.inner-box-icon').click();
      await edit.locator('[data-topic-insert]:enabled').waitFor();
      await page.keyboard.type('x^2');
      await page.keyboard.press('Space');
      await settle();
      await shot('fraction');
      assert.ok((await root.boundingBox()).height > emptyHeight + 25);
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await edit.locator('[data-topic-insert]').click();
      await shot('insert');
      await edit.locator('[data-topic-table]').click();
      await edit.locator('[data-topic-insert]:enabled').waitFor();
      await page.keyboard.type('A1');
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 200; canvas.height = 60;
        const ctx = canvas.getContext('2d');
        for (const [i, height] of [16, 32, 20, 44, 54].entries()) {
          ctx.fillStyle = i === 4 ? '#127a74' : '#8fcfc6';
          ctx.fillRect(i * 36, 60 - height, 24, height);
        }
        return canvas.toDataURL().split(',')[1];
      });
      const beforeImage = (await root.boundingBox()).height;
      const picker = page.waitForEvent('filechooser');
      await editorFrame().locator('#tlbtn-insertimage-0 .dropdown-toggle').click();
      await editorFrame().locator('#tlbtn-insertimage-0 .menu-item').first().click();
      await (await picker).setFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
      await page.waitForFunction(height => document.querySelector('[data-root-topic]').offsetHeight > height + 20, beforeImage);
      await settle();
      await shot('editor');
      const before = await root.boundingBox();
      await page.mouse.click(265, 782);
      await saved();
      await settle();
      await shot('pdf');
      assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
      const first = await current();
      assert.equal((await root.boundingBox()).width, before.width);
      assert.ok(Math.abs((await root.boundingBox()).height - before.height) < 8, 'Body size jumped on exit');
      const firstXml = await xml(first);
      assert.match(firstXml, /Sample A/);
      assert.match(firstXml.match(/<m:num>.*?<\/m:num>/s)?.[0] ?? '', />32</);
      assert.match(firstXml.match(/<m:den>.*?<\/m:den>/s)?.[0] ?? '', />16</);
      for (const tag of ['m:oMath', 'm:sSup', 'w:tbl', 'w:drawing']) assert.ok(firstXml.includes('<' + tag), tag);
      console.log('PASS inline DOCX, equation, table, image, toolbar, click-away PDF and cleanup');

      await drag('right', 96, 0);
      const flow = body.locator('[data-topic-flow]');
      await flow.locator('math mfrac').waitFor();
      await flow.locator('table').waitFor();
      await flow.locator('img').waitFor();
      assert.match(await flow.innerText(), /A1/);
      assert.equal((await root.boundingBox()).width, 526);
      const passive = await page.evaluate(async () => {
        const { buildCanvasHtml } = await window.__importLive('/src/lib/canvas-html.ts');
        const { nodes, edges } = window.__store.getState();
        const html = await buildCanvasHtml('Reflow', nodes, edges);
        const content = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-topic-flow]');
        return !!content?.querySelector('math mfrac') && !!content.querySelector('table') &&
          !!content.querySelector('img[src^="data:image/"]') && !html.includes(nodes.find(n => n.data.mindMap).data.mindMap.bodyDocument.docx);
      });
      assert.equal(passive, true);
      await shot('reflow-media');
      // Wait for the spare SDK to make its normal startup focus attempt
      // while the resize handle still owns keyboard input.
      await page.waitForFunction(() => document.querySelector('body > iframe[inert]'));
      const standby = page.frames().find(f => f.url().includes('documenteditor/main/'))
        ?? await page.waitForEvent('framenavigated', f => f.url().includes('documenteditor/main/'));
      await standby.waitForFunction(() => document.documentElement.inert && window.AscDesktopEditor);
      await settle();
      assert.equal(await edge('right').evaluate(el => document.activeElement === el), true);
      await checkClean();
      await drag('right', -96, 0);
      await saved();
      assert.equal((await root.boundingBox()).width, 430);
      assert.equal((await current()).bodyDocument.docx, first.bodyDocument.docx);
      console.log('PASS reading reflow retains native equations, table cells and embedded image without writes');

      await body.dblclick();
      await ready();
      await page.keyboard.press('Control+Home');
      const beforePreparation = writes;
      const prepared = waitForPreparation();
      await page.keyboard.type('Second ');
      await prepared;
      assert.equal(writes, beforePreparation);
      await page.keyboard.type('Updated ');
      failPdf = true;
      await page.mouse.click(265, 782);
      await edit.locator('[role="alert"]').waitFor();
      assert.equal(failPdf, false);
      assert.ok((await current()).bodyDocument.docx === first.bodyDocument.docx);
      await edit.locator('[role="alert"] button').click();
      await saved();
      const second = await current();
      const secondXml = await xml(second);
      for (const item of ['Second', 'Updated', 'Sample A', '<m:oMath', '<w:tbl', '<w:drawing']) assert.ok(secondXml.includes(item), item);
      assert.ok(second.bodyDocument.pdf !== first.bodyDocument.pdf);
      assert.ok(!await page.evaluate(old => JSON.stringify(window.__store.getState()).includes(old), first.bodyDocument.docx));
      console.log('PASS conversion failure retains working content, retry replaces both files, no prior copy');

      await body.dblclick();
      await ready();
      const beforeCancel = writes;
      const cancelled = waitForPreparation();
      await page.keyboard.type('Cancelled');
      await cancelled;
      await page.keyboard.press('Escape');
      await saved();
      assert.equal(writes, beforeCancel);
      assert.ok((await current()).bodyDocument.docx === second.bodyDocument.docx);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await saved();
      assert.ok((await current()).bodyDocument.docx === second.bodyDocument.docx);
      console.log('PASS Escape, reload and persisted latest DOCX/PDF');

      await root.locator('[data-topic-toggle-body]').click();
      const exported = await page.evaluate(async () => {
        const { buildCanvasHtml } = await window.__importLive('/src/lib/canvas-html.ts');
        const { nodes, edges } = window.__store.getState();
        const html = await buildCanvasHtml('Body', nodes, edges);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return { pages: doc.querySelectorAll('.topic-pages img[src^="data:image/"]').length,
          leaks: html.includes(nodes.find(n => n.data.mindMap).data.mindMap.bodyDocument.docx) };
      });
      assert.ok(exported.pages > 0);
      assert.equal(exported.leaks, false);
      await root.locator('[data-topic-toggle-body]').click();
      await body.dblclick();
      await ready();
      await page.keyboard.press('Control+Home');
      await page.keyboard.type('Latest ');
      await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
      await saved();
      assert.match(await xml(await current()), /Latest/);
      assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
      console.log('PASS offline PDF export, programmatic deselection and final cleanup');

      await root.locator('.mind-map-topic-label').click();
      await root.evaluate(el => {
        const data = new DataTransfer();
        data.setData('text/plain', 'Long note\n\n' + 'More observations.\n\n'.repeat(42));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await ready();
      await page.locator('[data-topic-done]').click();
      await saved();
      assert.equal(await body.locator('[data-topic-page]').count(), 1);
      assert.ok((await root.boundingBox()).height > 600);
      const long = await current();
      const longXml = await xml(long);
      const pdf = await PDFDocument.load(long.bodyDocument.pdf);
      assert.equal(pdf.getPageCount(), 1);
      assert.ok(pdf.getPage(0).getHeight() > pdf.getPage(0).getWidth());
      for (const item of ['Long note', 'Latest', '<m:oMath', '<w:tbl', '<w:drawing']) assert.ok(longXml.includes(item), item);
      await body.dblclick({ position: { x: 50, y: 30 } });
      await ready();
      await page.evaluate(() => {
        const state = window.__store.getState();
        state.setSelectionGeometry([state.nodes.find(n => n.data.mindMap?.layout).id], { height: 210 });
      });
      await settle();
      const short = await root.boundingBox();
      await page.mouse.move(short.x + short.width / 2, short.y + short.height - 50);
      await page.mouse.wheel(0, 2800);
      await page.waitForFunction(() => document.querySelector('.topic-scroll').scrollTop > 500);
      await editorFrame().waitForFunction(() => window.editor.wa.Ec.dl[0].zp.top < -450);
      assert.ok(await editorFrame().evaluate(() => document.querySelector('#id_viewer').getBoundingClientRect().bottom > 300));
      await page.keyboard.press('Control+Home');
      await page.waitForFunction(() => document.querySelector('.topic-scroll').scrollTop < 40);
      await page.keyboard.press('Control+End');
      await page.waitForFunction(() => {
        const area = document.querySelector('.topic-scroll');
        return area.scrollTop > 500 && area.scrollHeight - area.scrollTop - area.clientHeight < 60;
      });
      const sheetBox = await edit.locator('.topic-editor-page').boundingBox();
      const officeBox = await page.locator('[data-topic-office-stage] iframe').boundingBox();
      await editorFrame().waitForFunction(({ y, height }) => {
        const caret = document.querySelector('#id_target_cursor').getBoundingClientRect();
        return caret.top >= y - 1 && caret.bottom <= y + height + 1;
      }, { y: sheetBox.y - officeBox.y, height: sheetBox.height });
      await shot('long-edit-scroll');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+Enter');
      await edit.waitFor({ state: 'detached' });
      await checkClean();
      assert.ok(!(await current()).bodyDocument);
      assert.equal((await current()).canvasHeight, undefined);
      assert.equal(await body.count(), 0);
      assert.ok(!await page.evaluate(old => JSON.stringify(window.__store.getState()).includes(old), long.bodyDocument.docx));
      console.log('PASS append to native package, one continuous long page, clear body, keyboard completion');

      // At 96 CSS px/in a 20 cm node is 756 canvas units wide, independent
      // of viewport zoom. Three lines should fit one short landscape page.
      const changeWidth = width => page.evaluate(async width => {
        window.__store.setState(state => ({ nodes: state.nodes.map(n => n.data.mindMap ? { ...n, width } : n) }));
        const n = window.__store.getState().nodes.find(n => n.data.mindMap);
        await window.__rf.setViewport({ x: 680 - n.position.x - width / 2, y: 200 - n.position.y, zoom: 1 });
      }, width);
      await changeWidth(756);
      await root.locator('.mind-map-topic-label').click();
      await page.locator('[data-topic-action="body"]').click();
      await ready();
      await page.keyboard.insertText('温水组有 50 粒种子，第七天共有 45 粒萌发。');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Alt+Equal');
      await page.keyboard.type('P=45/50');
      await page.keyboard.press('Space');
      await page.keyboard.type('=90%');
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.insertText('对照组的发芽率为 60%，两组相差 30 个百分点。');
      await page.mouse.move(250, 700);
      await settle();
      const three = await root.boundingBox();
      assert.equal(three.width, 756);
      assert.ok(three.height < 230);
      await shot('wide-edit');
      await page.evaluate(async () => {
        const { useAppearance } = await window.__importLive('/src/lib/appearance.ts');
        window.__store.setState(state => ({ nodes: state.nodes.map(n => n.data.mindMap
          ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, filled: true, color: '#159F88' } } } : n) }));
        useAppearance.getState().setLighting('dark');
      });
      await settle();
      await editorFrame().locator('body.theme-type-dark').waitFor();
      await settle();
      await shot('wide-dark');
      const native = editorFrame();
      for (const lighting of ['light', 'dark']) {
        await page.evaluate(async lighting => {
          const { useAppearance } = await window.__importLive('/src/lib/appearance.ts');
          useAppearance.getState().setLighting(lighting, { persist: false });
        }, lighting);
        await native.locator('body.theme-type-' + lighting).waitFor();
        assert.equal(await native.evaluate(() => window.Common.UI.Themes.isContentThemeDark()), lighting === 'dark');
      }
      await insertTab();
      await native.locator('#tlbtn-insertequation .dropdown-toggle').click();
      await native.locator('#tlbtn-insertequation .menu-item').filter({ hasText: '分数' }).first().hover();
      const gallery = native.locator('#tlbtn-insertequation .dropdown-submenu.over .dropdown-menu').first();
      await gallery.waitFor();
      await settle();
      await shot('native-formulas');
      await page.keyboard.press('Escape');
      await gallery.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await native.locator('#tlbtn-insertequation > .dropdown-menu').waitFor({ state: 'hidden' });
      await native.locator('#home').click();
      await native.locator('#slot-field-fontname button').first().waitFor();
      await page.mouse.move(250, 700);
      await settle();
      await shot('native-home');
      await native.locator('#ins').click();
      console.log('PASS native tabs, equation gallery and nested Escape handling');
      loseAck = busyClose = true;
      await page.mouse.click(250, 700);
      await saved();
      assert.ok(!loseAck && !busyClose, 'Expected acknowledgement and cleanup recovery');
      console.log('PASS lost acknowledgement and busy host recover before deselection');
      const wide = await current();
      assert.equal(wide.bodyDocument.width, 756);
      const printed = await PDFDocument.load(wide.bodyDocument.pdf);
      assert.equal(printed.getPageCount(), 1);
      const sheet = printed.getPage(0);
      assert.ok(Math.abs(sheet.getWidth() * 2.54 / 72 - 20) < 0.02);
      assert.ok(sheet.getHeight() < sheet.getWidth() / 4);
      const wideXml = await xml(wide);
      assert.ok(wideXml.includes('w:w="11340"') && wideXml.includes('w:orient="landscape"'));
      assert.match(wideXml, /<m:f>/);
      assert.ok(Math.abs((await root.boundingBox()).height - three.height) <= 4);
      await shot('wide-reading');
      console.log('PASS 20 cm three-line landscape DOCX and matching PDF, dark theme, no size jump');
      await body.dblclick();
      await ready();
      const originalFrame = editorFrame();
      const ribbon = originalFrame.locator('#toolbar');
      const card = await page.evaluate(() => getComputedStyle(document.querySelector('[data-topic-action], .mind-map-topic')).getPropertyValue('--color-card').trim());
      assert.equal(await ribbon.evaluate(el => getComputedStyle(el).getPropertyValue('--td-card').trim()), card);
      assert.ok((await ribbon.boundingBox()).height > 700);
      const pageWidth = () => originalFrame.evaluate(() => window.editor.asc_getPageSize(0).W * 96 / 25.4);
      await drag('right', -108, 0, true);
      assert.equal((await root.boundingBox()).width, 756);
      await drag('right', -420, 0);
      await page.waitForFunction(h => document.querySelector('[data-root-topic]').offsetHeight > h + 35, three.height);
      assert.equal((await root.boundingBox()).width, 336);
      assert.ok(Math.abs(await pageWidth() - 336) < 1);
      assert.equal(await originalFrame.evaluate(() => window.editor.asc_getCanUndo()), false);
      await page.mouse.move(200, 780);
      await shot('resize-editor');
      const natural = await root.boundingBox();
      await drag('bottom', 0, 92);
      assert.ok(Math.abs((await root.boundingBox()).height - natural.height - 92) < 1);
      await drag('bottom', 0, -190);
      const manual = await root.boundingBox();
      assert.ok(Math.abs(manual.height + 98 - natural.height) < 1);
      const scrollBody = async selector => {
        const box = await root.boundingBox();
        const viewport = await page.evaluate(() => window.__rf.getViewport());
        await page.mouse.move(box.x + box.width / 2, box.y + box.height - 28);
        await page.mouse.wheel(0, 120);
        await page.waitForFunction(sel => document.querySelector(sel)?.scrollTop > 0, selector);
        assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), viewport);
        assert.deepEqual(await root.boundingBox(), box);
      };
      await scrollBody('.topic-scroll');
      await shot('resize-scroll');
      await resetHeight();
      assert.ok(Math.abs((await root.boundingBox()).height - natural.height) < 2);
      await drag('bottom', 0, -98);
      assert.equal(editorFrame(), originalFrame);
      await page.keyboard.press('Control+End');
      const pending = page.waitForRequest(req => req.url().endsWith('/native') && !!req.postDataJSON()?.topicPreview);
      await page.keyboard.insertText('记录');
      await pending;
      await page.keyboard.insertText('完毕。');
      await page.keyboard.press('Control+Enter');
      await saved();
      const resized = await current();
      assert.equal(resized.bodyDocument.width, 336);
      const content = await xml(resized);
      assert.match(content, /w:w="5040"/);
      assert.match(content, /记录完毕/);
      assert.match(content, /<m:f>/);
      assert.ok(Math.abs((await root.boundingBox()).height - manual.height) < 1);
      await scrollBody('[data-root-topic] [data-topic-body]');
      await resetHeight();
      await drag('right', 240, 0);
      await flow.locator('math mfrac').waitFor();
      await page.mouse.move(200, 780);
      await shot('resize-reading-wide');
      const typesetting = () => flow.evaluate(el => [el.querySelector('p').offsetHeight,
        getComputedStyle(el.querySelector('span')).fontSize, el.querySelector('math').getBoundingClientRect().width]);
      const [oneLine, font, formula] = await typesetting();
      await drag('right', -275, 0);
      const [wrapped, narrowFont, narrowFormula] = await typesetting();
      assert.ok(wrapped > oneLine * 1.5);
      assert.equal(narrowFont, font);
      assert.equal(narrowFormula, formula);
      await page.mouse.move(200, 780);
      await shot('resize-reading-narrow');
      await drag('bottom', 0, -85);
      await scrollBody('[data-root-topic] [data-topic-body]');
      const retainedHeight = (await current()).canvasHeight;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await saved();
      assert.equal((await current()).canvasHeight, retainedHeight);
      await changeWidth(301);
      await root.locator('.mind-map-topic-label').click();
      await resetHeight(.5);
      assert.ok((await current()).bodyDocument.docx === resized.bodyDocument.docx);
      console.log('PASS native and reading resize, automatic wrapping, scroll, fit, focus, Escape, and latest geometry');
      await changeWidth(146);
      await body.dblclick();
      await ready();
      await page.waitForTimeout(350);
      assert.equal((await root.boundingBox()).width, 146);
      assert.equal((await edit.locator('.topic-editor-page').boundingBox()).width, 146);
      const dock = await page.locator('[data-topic-command-area]').boundingBox();
      assert.ok(await page.locator('[data-topic-office-stage] iframe').evaluate((frame, { x, y, width }) =>
        document.elementFromPoint(x + width / 2, y + 12) === frame, dock), 'Native tabs must stay reachable after reflow');
      await shot('narrow-dark');
      await page.evaluate(async () => {
        const node = window.__store.getState().nodes.find(n => n.data.mindMap);
        await window.__rf.setViewport({ x: 680 - 3 * (node.position.x + 73), y: 210 - 3 * node.position.y, zoom: 3 });
      });
      await page.waitForTimeout(320);
      assert.equal((await root.boundingBox()).width, 438);
      const toolbar = editorFrame().locator('#toolbar');
      assert.ok(Math.abs((await toolbar.boundingBox()).width - dock.width) < 1.5);
      const title = await root.locator('.mind-map-topic-label').evaluate(el => ({
        height: el.offsetHeight, line: parseFloat(getComputedStyle(el).lineHeight),
      }));
      assert.ok(title.height <= title.line + 1);
      await shot('zoom-dark');
      await page.keyboard.press('Escape');
      await saved();
      console.log('PASS narrow node keeps original width');

      // Reproduce a new narrow central topic on a dark canvas at 300%.
      await page.evaluate(async () => {
        const store = window.__store;
        store.setState(state => ({ nodes: state.nodes.map(n => n.data.mindMap
          ? { ...n, width: 136, data: { ...n.data, question: '中心主题', mindMap: {
            ...n.data.mindMap, filled: false, body: undefined, bodyDocument: undefined,
          } } } : n) }));
        const n = store.getState().nodes.find(n => n.data.mindMap);
        await window.__rf.setViewport({ x: 680 - 3 * (n.position.x + 68), y: 222 - 3 * n.position.y, zoom: 3 });
      });
      await root.locator('.mind-map-topic-label').click();
      await page.locator('[data-topic-action="body"]').click();
      await ready();
      await page.mouse.move(1150, 700);
      await editorFrame().waitForFunction(() => {
        const caret = document.querySelector('#id_target_cursor');
        return caret && getComputedStyle(caret).visibility === 'visible' && caret.offsetHeight > 0;
      });
      await shot('native-center');
      const header = root.locator('.mind-map-topic-label');
      const lineHeight = (await header.boundingBox()).height;
      assert.ok(lineHeight < 90);
      await editorFrame().locator('#home').click();
      await page.mouse.move(1150, 700);
      await page.keyboard.press('Alt+Equal');
      await page.keyboard.type('a^2+b^2=c^2');
      await page.keyboard.press('Space');
      const strip = editorFrame().locator('#equation-container');
      await strip.waitFor();
      await settle();
      const bar = await strip.boundingBox();
      assert.ok(bar.x >= dock.x && bar.x + bar.width <= dock.x + dock.width + 1, 'Math strip must stay in its dock');
      const commands = editorFrame().locator('#toolbar .box-controls');
      assert.ok(bar.y + bar.height <= (await commands.boundingBox()).y + 1, 'Math strip must not obscure scrolling commands');
      await shot('native-math');
      await strip.locator('#id-document-holder-btn-equation-1 button').first().click();
      const templates = strip.locator('.dropdown-menu .item-equation:visible');
      await templates.first().waitFor();
      assert.ok(await templates.count() > 4);
      await settle();
      await shot('native-fraction-menu');
      await page.keyboard.press('Escape');
      await templates.first().waitFor({ state: 'hidden' });
      await page.keyboard.press('Control+End');
      await strip.waitFor({ state: 'hidden' });
      await settle();
      await shot('native-center-formula');
      await page.keyboard.press('Control+Enter');
      await saved();
      assert.equal((await header.boundingBox()).height, lineHeight);
      assert.equal((await root.boundingBox()).width, 408);
      assert.ok(await body.locator('canvas').first().evaluate(canvas =>
        canvas.width >= Math.floor(canvas.getBoundingClientRect().width * devicePixelRatio)));
      assert.match(await xml(await current()), /<m:sSup>/);
      await page.mouse.click(250, 710);
      await settle();
      await shot('native-center-pdf');
      console.log('PASS native math strip, readable title and PDF on a 136px dark node at 300%');
    } catch (error) {
      await shot('failure');
      console.log((await edit.allTextContents()).join(' ').slice(0, 240));
      throw error;
    }
  }, routeApi, { officeAssetOrigin: app.assetOrigin, deviceScaleFactor: Number(process.env.TOPIC_DPR || 1) });
} finally {
  await app.close();
}
