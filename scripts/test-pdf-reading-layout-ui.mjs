// Exercise the original PDF on a real canvas, with a disposable document and store.
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { pngPixels } from './fixtures/png-pixels.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const lines = ['Finding a path through the hills', 'Heading back to the valley'].map((title, i) => {
  const p = pdf.addPage([540, 650]);
  const rows = Array.from(
    { length: 17 },
    (_, row) => 'Line ' + (row + 1) + '. The path leads past the old bridge and follows a stream.'
  );
  p.drawText(title, { font, x: 54, y: 554, size: 20 });
  for (const [j, line] of rows.entries()) p.drawText(line, { font, x: 54, y: 509 - 25 * j, size: 13 });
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
  numPages: 2,
  pdfHighlightsIndexed: true,
  extractedText: lines.join('\n\n'),
};

await withInteractionApp(
  async (page, settle) => {
    await page.evaluate(async (file) => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const { internAttachment } = await window.__importLive('/src/lib/attachment-vault.ts');
      const n = buildContentNode('file', { x: 0, y: 0 });
      Object.assign(n, { id: 'trail', width: 780, height: 680 });
      n.data.attachments = [await internAttachment(file)];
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
  },
  undefined,
  { viewport: { width: 1440, height: 940 }, reducedMotion: 'reduce' }
);
