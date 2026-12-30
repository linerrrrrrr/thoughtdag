// Exercise the original PDF on a real canvas, with a disposable document and store.
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { pngPixels } from './fixtures/png-pixels.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const lines = Array.from({ length: 48 }, (_, i) => {
  const title = i ? 'Heading back to the valley' : 'Finding a path through the hills';
  // Before the first visit there is no stored aspect ratio for this taller sheet.
  const height = i === 5 ? 1190 : 650;
  const p = pdf.addPage([540, height]);
  const rows = Array.from(
    { length: 17 },
    (_, row) => 'Line ' + (row + 1) + '. The path leads past the old bridge and follows a stream.'
  );
  p.drawText(title, { font, x: 54, y: height - 96, size: 20 });
  for (const [j, line] of rows.entries()) p.drawText(line, { font, x: 54, y: height - 141 - 25 * j, size: 13 });
  p.drawText(String(i + 1), { font, x: 270, y: 35, size: 11 });
  return [title, ...rows, String(i + 1)].join('\n');
});
const bytes = Buffer.from(await pdf.save());
const file = {
  id: 'trail',
  name: 'Field notes.pdf',
  type: 'application/pdf',
  content: bytes.toString('base64'),
  size: bytes.length,
  numPages: lines.length,
  pdfHighlightsIndexed: true,
  pdfAnnotations: [{
    id: 'valley', kind: 'highlight', page: 23, text: 'Line 8. The path leads past the old bridge',
    rects: [[.1, .47, .44, .02]], textAligned: true, color: '#ffe100', createdAt: '2026-01-01T00:00:00Z',
  }],
  extractedText: lines.join('\n\n'),
};

await withInteractionApp(
  async (page, settle) => {
    await page.evaluate(async (file) => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const { internAttachment } = await window.__importLive('/src/lib/attachment-vault.ts');
      const { structureRevision } = await window.__importLive('/src/lib/structure/model.ts');
      const n = buildContentNode('file', { x: 0, y: 0 });
      Object.assign(n, { id: 'trail', width: 780, height: 680 });
      const attachment = await internAttachment(file);
      const body = file.extractedText;
      let start = 0;
      const headings = body.split('\n\n').map((text, i) => {
        const line = { page: i + 1, y: 96 / (i === 5 ? 1190 : 650), start };
        start += text.length + 2;
        return line;
      });
      attachment.readingStructure = {
        version: 1, revision: structureRevision(attachment), body, lines: headings,
        sections: [13, 33].map(page => ({
          id: 'part-' + page, depth: 1, source: 'manual', title: 'Part ' + page, start: headings[page - 1].start,
        })),
      };
      n.data.attachments = [attachment];
      window.__store.setState({ nodes: [n], edges: [], selectedNodeIds: [], selectedNodeId: null });
    }, file);
    const node = page.locator('.react-flow__node[data-id="trail"]');
    const body = node.locator('.pdf-page-viewport');
    const sheet = node.locator('[data-pdf-page]');
    await sheet.first().locator('.tdag-textlayer span').first().waitFor();
    await setInitialCamera(page, { x: 450, y: 105, zoom: 1 });
    const themes = async (theme) => {
      await page.evaluate(
        async (name) =>
          (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(name),
        theme
      );
      await page.waitForTimeout(360);
    };
    await body.evaluate((el) => {
      const [a, b] = el.querySelectorAll('[data-pdf-page]');
      el.scrollTop +=
        (a.getBoundingClientRect().bottom + b.getBoundingClientRect().top) / 2 -
        el.getBoundingClientRect().top -
        el.clientHeight / 2;
    });
    await settle();
    const journal = () =>
      page.evaluate(() => Object.values(window.__store.getState().readingRecords).flatMap((r) => r.pdfJournal ?? []));
    for (const theme of ['light', 'dark']) {
      await themes(theme);
      const [viewport, first, second] = await Promise.all([
        body.boundingBox(),
        sheet.nth(0).boundingBox(),
        sheet.nth(1).boundingBox(),
      ]);
      const gap = second.y - first.y - first.height;
      assert.ok(Math.abs(gap - 44) < 1, 'The next page number sits in a separate gutter');
      const label = await sheet.nth(1).evaluate((el) => getComputedStyle(el.parentElement, '::before').content);
      assert.match(label, /2/);
      const capture = process.env.PDF_READING_QA;
      if (capture) await node.screenshot({ path: capture + '/main-paper-' + theme + '.png' });
      const png = pngPixels(await body.screenshot());
      const mid = Math.round(second.y - gap / 2 - viewport.y);
      const gutter = png.color(44, mid);
      assert.deepEqual(png.color(6, mid - 50), gutter);
      assert.deepEqual(png.color(42, mid - 50), [255, 255, 255]);
      assert.ok(gutter[0] < 236);
      assert.ok(png.color(40, 0)[0] < 213, 'Visible edge at the top of the clipped page');
      assert.equal((await journal()).length, 0);
    }
    await themes('light');
    await body.evaluate((el) => {
      el.scrollTop = 0;
    });
    const wave = node.locator('[data-action=wave]');
    const frame = node.locator('[data-action=guide]');
    assert.equal(await wave.count(), 0);
    await node.locator('[data-document-more]').click();
    await page.locator('[data-document-actions-menu] [data-review-entry]').click();
    await node.locator('[data-history-card] [data-action=wave]').click();
    assert.equal(await page.locator('[data-wave-tools]').count(), 0);
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(830);
    await page.keyboard.up('ArrowRight');
    await page.waitForFunction(() =>
      Object.values(window.__store.getState().readingRecords).some((r) =>
        r.pdfJournal?.some((e) => e[3].kind === 'advance')
      )
    );
    assert.equal(await frame.getAttribute('aria-pressed'), 'false');
    assert.equal(await wave.getAttribute('aria-pressed'), 'true');
    await node.locator('canvas[data-reading-lens]').first().waitFor();
    const settings = node.locator('[data-action=wave-settings]');
    await settings.click();
    const tools = page.locator('[data-reading-popup] [data-wave-tools]');
    await tools.waitFor();
    assert.equal(await node.locator('[data-wave-tools]').count(), 0);
    assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('input')].every(input =>
      input.clientWidth >= 200 && input.clientHeight >= 28)));
    const offset = await node.locator('[data-wave-position]').getAttribute('data-wave-position');
    await tools.locator('[data-dir="1"]').click();
    await page.waitForFunction(before => document.querySelector('[data-wave-position]')?.dataset.wavePosition !== before, offset);
    assert.ok(await tools.isVisible());
    // Keep the popover open while both the dock width and camera change.
    const dock = node.locator('[data-reading-slot]');
    const popup = page.locator('[data-reading-popup]');
    const map = node.locator('[data-heat-map] [data-overview]');
    async function checkLensEdges(label) {
      await settle();
      const [cardBox, menuBox] = await Promise.all([dock.boundingBox(), popup.boundingBox()]);
      assert.ok(menuBox && cardBox, 'Lens settings remain open ' + label);
      assert.ok(Math.abs(menuBox.x - cardBox.x) < 1 &&
        Math.abs(menuBox.x + menuBox.width - cardBox.x - cardBox.width) < 1, 'Lens menu follows both dock edges ' + label);
      assert.ok(await popup.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'No cropped lens controls ' + label);
      return cardBox.width;
    }
    for (const [width, zoom] of [[256, .18], [256, .5], [320, .8], [420, 1.25], [320, 2], [320, 1]]) {
      await page.evaluate(sideChatWidth => window.__store.setState(s => ({
        nodes: s.nodes.map(n => ({ ...n, data: { ...n.data, sideChatWidth } })),
      })), width);
      await setInitialCamera(page, { x: 120 + (width + 8) * zoom, y: 105, zoom });
      const paintedWidth = await checkLensEdges('at ' + zoom);
      assert.ok(Math.abs(paintedWidth - width * zoom) < 1);
      const [paper, rail] = await Promise.all([body.boundingBox(), map.boundingBox()]);
      assert.ok(Math.abs(paper.x + paper.width - rail.x) < 1 &&
        Math.abs(paper.y - rail.y) < 1 &&
        Math.abs(paper.y + paper.height - rail.y - rail.height) < 1,
      'The overview touches the viewport and covers its full height at ' + zoom);
      if (zoom === .8 || zoom === 1.25) {
        const grip = await dock.locator('[data-side-width]').boundingBox();
        const x = grip.x + grip.width / 2, y = grip.y + grip.height * .75;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 40, y, { steps: 6 });
        assert.ok(Math.abs(await checkLensEdges('during a drag') - paintedWidth - 40) < 1);
        if (zoom === .8) await page.keyboard.press('Escape');
        await page.mouse.up();
        const finalWidth = await checkLensEdges('after the drag');
        assert.ok(Math.abs(finalWidth - paintedWidth - (zoom === .8 ? 0 : 40)) < 1);
      }
    }
    console.log('PASS lens settings follow the entire dock at 18–200% zoom');
    await frame.click();
    await tools.waitFor({ state: 'detached' });
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(230);
    const y1 = await body.evaluate((el) => el.scrollTop);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(230);
    const y2 = await body.evaluate((el) => el.scrollTop);
    assert.ok(y2 > y1 && y1 > 0);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(230);
    assert.ok(Math.abs((await body.evaluate((el) => el.scrollTop)) - y1) < 1);
    await wave.click();
    await page.mouse.move(80, 80);
    if (process.env.PDF_READING_QA) await page.screenshot({path: process.env.PDF_READING_QA + '/lens-card.png'});

    // Selecting the PDF opens Object Format. Keep the map clear of that panel.
    await setInitialCamera(page, { x: 360, y: 105, zoom: 1 });
    const preview = node.locator('[data-page-preview]');
    const windowBox = () => map.locator('.st-map-window').boundingBox();
    const scrollTop = () => body.evaluate(el => el.scrollTop);
    const jump = async number => {
      const field = node.locator('[data-page-jump]');
      await field.fill(String(number));
      await field.press('Enter');
      await sheet.nth(number - 1).locator('.tdag-textlayer span').first().waitFor();
      await settle();
    };
    await map.waitFor();
    assert.equal(await map.locator('.st-map-global').count(), 0);
    await node.locator('[data-wave-position^="1:"]').waitFor();
    for (const [number, wheel] of [[13, 0], [33, 140]]) {
      // Act in the same task, before PDF.js can publish the distant text layer.
      const tick = node.locator('[data-overview-ruler-mark$="/part-' + number + '"]');
      const landing = await tick.evaluate((mark, deltaY) => {
        const card = mark.closest('.react-flow__node');
        mark.click();
        const top = card.querySelector('.pdf-page-viewport').scrollTop;
        if (deltaY) card.querySelector('[data-heat-map] [data-overview]')
          .dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }));
        return top;
      }, wheel);
      await sheet.nth(number - 1).locator('.tdag-textlayer span').first().waitFor();
      await settle();
      assert.equal(await node.locator('[data-page-jump]').inputValue(), String(number));
      assert.equal(await scrollTop(), landing + wheel, 'Resolving a heading must not move it again or undo a wheel input');
    }
    const port = await node.locator('[data-overview-ruler-mark$="/part-33"]').boundingBox();
    const overview = await map.boundingBox();
    const atHeading = await scrollTop();
    await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
    await page.mouse.down();
    await page.mouse.move(overview.x + overview.width / 2, overview.y + overview.height * .4, { steps: 8 });
    await page.locator('body.tdag-connecting .react-flow__connection').waitFor();
    await page.waitForTimeout(180);
    assert.equal(await preview.count(), 0, 'Crossing the overview with a wire does not preview a page');
    await page.keyboard.press('Escape');
    await page.locator('body.tdag-connecting').waitFor({ state: 'detached' });
    await page.mouse.move(620, 850);
    await page.mouse.up();
    await settle();
    assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]), [1, 0]);
    assert.ok(await map.isVisible(), 'Escape cancels the wire without collapsing the reading card');
    assert.equal(await scrollTop(), atHeading);
    console.log('PASS chapter loading, wheel override and wire cancellation keep the current passage');
    await node.locator('[data-overview-ruler-mark][data-ruler-kind="highlight"]').click();
    const marked = sheet.nth(22);
    await marked.locator('.tdag-textlayer span').first().waitFor();
    await settle();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '23');
    const far = await scrollTop();
    await page.mouse.click(610, 850);
    const viewport = await body.boundingBox();
    await page.mouse.click(viewport.x + viewport.width * .92, viewport.y + viewport.height / 2);
    await settle();
    assert.equal(await scrollTop(), far, 'Refocusing the paper must not restore the lens bookmark');
    await page.mouse.wheel(0, 65);
    await page.waitForFunction(top => document.querySelector('.pdf-page-viewport').scrollTop > top, far);
    await settle();
    const reading = await scrollTop();
    // A pinned page number can mask a scroll offset that now shows a different sheet.
    const line = viewport.y + viewport.height * .36;
    const original = await marked.boundingBox();
    const fraction = (line - original.y) / original.height;
    assert.ok(fraction > 0 && fraction < 1);
    for (const visible of [false, true]) {
      const previous = await marked.boundingBox();
      await node.locator('[data-switch-map]').click();
      await map.waitFor({ state: visible ? 'visible' : 'detached' });
      await page.waitForFunction(width =>
        Math.abs(document.querySelector('[data-pdf-page][data-page="23"]').getBoundingClientRect().width - width) > 1,
      previous.width);
      await settle();
      const fitted = await marked.boundingBox();
      assert.ok(Math.abs(fitted.y + fitted.height * fraction - line) < 1, 'Toggling the map preserves the passage');
    }
    assert.ok(Math.abs(await scrollTop() - reading) < 1);
    const baseline = await windowBox();
    for (let step = 1; step <= 8; step++) {
      await body.evaluate((el, top) => { el.scrollTop = top; }, reading + step * 120);
      await settle();
      assert.ok(Math.abs((await windowBox()).y - baseline.y) < 1, 'Crossing a page must not snap the map by one sheet');
    }
    await jump(40);
    await body.focus();
    await page.keyboard.press('ArrowRight');
    await node.locator('[data-wave-position^="40:"]').waitFor();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '40');

    const box = await map.boundingBox();
    const x = box.x + box.width / 2, edge = box.x + box.width - 6, y = box.y + box.height * .3;
    const before = await scrollTop();
    const camera = await page.evaluate(() => window.__rf.getViewport());
    const [paper, current, next, shade] = await Promise.all([
      body.boundingBox(), sheet.nth(39).boundingBox(), sheet.nth(40).boundingBox(), windowBox(),
    ]);
    const gap = (current.y + current.height + next.y) / 2;
    const numberY = shade.y + (gap - paper.y) * shade.height / paper.height;
    await page.mouse.move(x, numberY);
    await preview.waitFor();
    assert.equal(await preview.getAttribute('data-page-preview'), '41', 'The page number above a sheet belongs to that sheet');
    await page.mouse.move(x, y);
    await settle();
    const target = await preview.getAttribute('data-page-preview');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached' });
    await page.waitForTimeout(350);
    assert.equal(await preview.count(), 0, 'A stationary pointer cannot reopen a dismissed preview');
    await page.mouse.move(edge, y);
    await preview.waitFor();
    assert.equal(await preview.getAttribute('data-page-preview'), target, 'The whole width previews the same passage');
    assert.equal(await scrollTop(), before);
    await page.mouse.click(edge, y);
    await settle();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), target);
    const clicked = await scrollTop();
    assert.ok(clicked < before);
    await page.mouse.click(x, y);
    await settle();
    assert.equal(await scrollTop(), clicked, 'Repeated clicks at one spot stay on the same passage');
    await page.mouse.down();
    await page.mouse.move(x, y + 90, { steps: 6 });
    await settle();
    const dragged = await scrollTop(), during = await windowBox();
    assert.ok(dragged > clicked);
    await page.mouse.up();
    await settle();
    assert.equal(await scrollTop(), dragged);
    assert.ok(Math.abs((await windowBox()).y - during.y) < 1, 'No recentering on release');
    await page.mouse.down();
    await page.mouse.move(x, y + 150, { steps: 4 });
    await settle();
    assert.ok(await scrollTop() > dragged);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
    assert.equal(await scrollTop(), dragged, 'Escape restores only this drag');
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(previous => document.querySelector('.pdf-page-viewport').scrollTop !== previous, dragged);
    await settle();
    assert.ok(Math.abs(await scrollTop() - dragged - 100) < 1, 'One wheel input has one owner');
    assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), camera);
    assert.ok(await map.isVisible());
    await map.focus();
    const atWheel = await scrollTop();
    await page.keyboard.press('End');
    await node.locator('[data-page-preview="48"]').waitFor();
    assert.equal(await scrollTop(), atWheel, 'Keyboard previews do not navigate until confirmed');
    await page.keyboard.press('Enter');
    await settle();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '48');
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await settle();
    assert.equal(await scrollTop(), 0);
    await page.mouse.move(x, box.y + 16);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await scrollTop(), 0, 'Cancelling at the top preserves the paper padding');
    // At high canvas zoom the toolbar and the native PDF have different CSS scales.
    await setInitialCamera(page, { x: 120, y: 40, zoom: 1.25 });
    const enlarged = await map.boundingBox();
    const nearBottom = enlarged.y + enlarged.height * .94;
    await page.mouse.move(enlarged.x + enlarged.width / 2, nearBottom);
    await preview.waitFor();
    const bottomPage = await preview.getAttribute('data-page-preview');
    assert.equal(bottomPage, '7');
    assert.equal(await sheet.nth(5).getAttribute('data-pdf-sized'), null);
    await page.mouse.click(enlarged.x + enlarged.width - 5, nearBottom);
    await node.locator('[data-pdf-page][data-page="6"][data-pdf-sized]').waitFor();
    await settle();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), bottomPage, 'Measuring page six must not displace page seven');
    await map.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await setInitialCamera(page, { x: 360, y: 105, zoom: 1 });
    await page.mouse.move(80, 80);
    console.log('PASS long PDF overview preview, click, drag, Escape, wheel and lens after manual navigation');
    for (const [width, height] of [
      [780, 660],
      [480, 590],
      [340, 490],
      [240, 440],
      [340, 120],
    ]) {
      await page.evaluate(
        ({ width, height }) =>
          window.__store.setState((s) => ({ nodes: s.nodes.map((n) => ({ ...n, width, height })) })),
        { width, height }
      );
      await page.waitForTimeout(220);
      const blocked = await node.evaluate((node) => {
        const bar = node.querySelector('.pdf-document-toolbar');
        const problems = bar.scrollWidth > bar.clientWidth + 1 ? ['overflow'] : [];
        for (const svg of bar.querySelectorAll('[data-pdf-mode] svg')) {
          if (!svg.getBoundingClientRect().width) problems.push('hidden ' + svg.parentElement.dataset.pdfMode);
        }
        for (const el of node.querySelectorAll('.material-header button,.pdf-document-toolbar :is(button,input)')) {
          const { x, y, width, height } = el.getBoundingClientRect();
          if (!width || el.disabled) continue;
          if (!el.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
            problems.push(el.dataset.action || el.ariaLabel);
        }
        return problems;
      });
      assert.deepEqual(blocked, [], width + 'x' + height);
      assert.ok(await node.locator('[data-flow-resume]').isVisible());
      assert.equal(await node.locator('[data-pdf-page-tools]').count(), 1);
      assert.ok((await body.boundingBox()).height >= 25);
    }
    console.log('PASS light and dark paper boundaries, lens, guide, native pager and compact PDF controls');

    // In the docked reader the map is inside the native scrolling ancestor.
    await node.locator('[data-flow-fold]').click();
    await map.waitFor({ state: 'detached' });
    await page.evaluate(() => window.__ui.getState().setReaderNodeId('trail', { attachmentId: 'trail' }));
    const reader = page.locator('[data-material-reader]');
    await reader.locator('[data-reading-paper]').waitFor();
    await reader.locator('[data-document-more]').click();
    await page.locator('[data-review-entry]').click();
    const detailMap = reader.locator('[data-heat-map] [data-overview]');
    const scroller = reader.locator('[data-reader-body]');
    await detailMap.waitFor();
    await reader.locator('[data-wave-position^="40:"]').waitFor();
    await settle();
    const here = await scroller.evaluate(el => el.scrollTop);
    assert.ok(here > 0, 'Explicitly reopening reading activity restores the saved lens position');
    const restored = await reader.locator('[data-pdf-page][data-page="40"]').boundingBox();
    const region = await scroller.boundingBox();
    assert.ok(restored.y < region.y + region.height && restored.y + restored.height > region.y);
    const wheel = async locator => {
      await locator.hover();
      const start = await scroller.evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, 90);
      await page.waitForFunction(y => document.querySelector('[data-reader-body]').scrollTop > y, start);
      await settle();
      return scroller.evaluate((el, y) => (el.scrollTop - y) * el.currentCSSZoom, start);
    };
    const normal = await wheel(scroller);
    const overMap = await wheel(detailMap);
    assert.ok(Math.abs(normal - overMap) < 2, 'The reader must not apply a second wheel delta');
    console.log('PASS reader bookmark restore and single native scroll over the map');

    // A cached PDF mounts its toolbar in the same commit as its scroll container.
    await page.evaluate(() => {
      window.__ui.getState().setReaderNodeId(null);
      window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, width: 780, height: 680 })) }));
    });
    await reader.waitFor({ state: 'detached' });
    await settle();
    // A quoted chat stays open while the reader moves on to another page.
    await jump(3);
    await page.evaluate(async () => {
      const { createSide } = await window.__importLive('/src/lib/side-chat.ts');
      const { showSide } = await window.__importLive('/src/components/side-chat/side-chat-view.ts');
      const { structureRevision } = await window.__importLive('/src/lib/structure/model.ts');
      const file = window.__store.getState().nodes.find(n => n.id === 'trail').data.attachments[0];
      const id = createSide('trail', {
        text: 'Heading back to the valley', attachmentId: file.id, occurrence: 0,
        previewAnchor: { revision: structureRevision(file), page: 3, fraction: (2 + 96 / 650) / file.numPages, occurrence: 0 },
      });
      showSide('trail', id);
    });
    const chat = node.locator('[data-side-placement="left"]');
    await chat.locator('textarea').fill('Keep this question');
    await jump(23);
    const beforeFold = await scrollTop();
    // Keep the point menu open: it lives outside the node and must follow the same tier.
    await node.locator('.material-header').click({ button: 'right', position: { x: 12, y: 8 } });
    const menu = page.locator('[data-node-context-menu]');
    const newChat = menu.locator('[data-new-chat]');
    await newChat.waitFor();
    const setDetail = async level => {
      await menu.locator(`[data-node-detail-controls="trail"] [data-node-detail="${level}"]`).click();
      await node.locator(`[data-node-detail-level="${level}"]`).waitFor();
      await newChat.waitFor({ state: level === 'full' ? 'visible' : 'detached' });
    };
    for (const level of ['summary', 'compact']) {
      await setDetail(level);
      assert.equal(await node.locator('[data-side-chat-available], [data-side-chat-open], .side-chat-rail, [data-heat-map], .pdf-page-viewport').count(), 0);
      assert.equal(await menu.locator('[data-show-side]').count(), 0);
      await node.locator('[data-overview-ruler-mark$="/part-33"]').waitFor();
      await node.locator('[data-overview-ruler-mark][data-ruler-kind="highlight"]').first().waitFor();
    }
    await setDetail('full');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await chat.locator('textarea').inputValue(), 'Keep this question');
    await sheet.nth(22).locator('.tdag-textlayer span').first().waitFor();
    await settle();
    assert.ok(Math.abs(await scrollTop() - beforeFold) < 2, 'Changing detail restores the same passage');
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '23');
    await node.locator('[data-page-next]').click();
    await sheet.nth(23).locator('.tdag-textlayer span').first().waitFor();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '24');
    await chat.locator('[data-chat-locate]').click();
    await sheet.nth(2).locator('.tdag-textlayer span').first().waitFor();
    await settle();
    assert.equal(await node.locator('[data-page-jump]').inputValue(), '3');
    console.log('PASS restoring a quoted chat preserves the reading position until the user locates the quote');
    console.log('PASS the PDF menu hides only side chat, retaining chapter and highlight ticks, page and next-page action');
  },
  undefined,
  { viewport: { width: 1440, height: 940 }, reducedMotion: 'reduce' }
);
