// Exercise the real reader and attachment store with an isolated, synthetic PDF.
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { degrees, PDFDocument, PDFName, PDFNumber, rgb } from 'pdf-lib';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';

const doc = await PDFDocument.create();
const first = doc.addPage([660, 480]);
first.setCropBox(30, 24, 600, 432);
first.drawRectangle({ x: 210, y: 284, width: 60, height: 42, color: rgb(1, 0, 0) });
first.drawLine({ start: { x: 200, y: 138 }, end: { x: 470, y: 306 }, thickness: .24 });
const rotated = doc.addPage([452, 640]);
rotated.setCropBox(10, 20, 432, 600);
rotated.setRotation(degrees(90));
rotated.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
rotated.drawRectangle({ x: 140, y: 200, width: 42, height: 60, color: rgb(1, 0, 0) });
doc.addPage([3600, 3600]);
const bytes = Buffer.from(await doc.save());
const attachment = { id: 'clip-source', type: 'application/pdf', name: 'Source.pdf', size: bytes.length,
  content: bytes.toString('base64'), numPages: 3, pdfHighlightsIndexed: true };

await withInteractionApp(async (page, settle) => {
  await page.evaluate(file => {
    // Use the browser's real ClipboardItem, without replacing the user's clipboard.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async write([item]) {
        if (window.denyClip) throw new DOMException('Denied', 'NotAllowedError');
        const blob = await item.getType('image/png');
        window.copiedClip = await new Promise(resolve => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(blob);
        });
      },
    } });
    const nodes = [{ id: 'original', type: 'thought', position: { x: 140, y: 100 }, width: 540, height: 600,
      data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [file] } }];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setReaderMode('dock');
    ui.setReaderWidth(780);
    ui.setReaderNodeId('original', { attachmentId: file.id });
  }, attachment);
  const toggle = page.locator('[data-reader-clip-toggle]');
  const bar = page.locator('[data-reader-body] .pdf-clip-toolbar');
  const copy = bar.locator('[data-pdf-clip-copy]');
  const confirm = page.locator('[data-pdf-clip-confirm]');
  const cancel = page.locator('[data-pdf-clip-cancel]');
  const count = () => page.evaluate(() => window.__store.getState().nodes.length);
  const region = n => page.locator(`[data-reader-body] [data-clip-overlay="${n}"]`);
  const checkPosition = async n => {
    const overlay = region(n);
    const frame = await overlay.locator('[data-region-handle="move"]').boundingBox();
    const sheet = await overlay.boundingBox();
    const reader = await page.locator('[data-reader-body]').boundingBox();
    const box = await bar.boundingBox();
    assert.ok(box.y > frame.y + frame.height, 'The toolbar must stay below the selection');
    assert.ok(Math.abs(box.x - Math.max(sheet.x, frame.x + frame.width - box.width)) < 1,
      'Align with the bottom right or clamp to the page');
    assert.ok(box.x >= reader.x - 1 && box.x + box.width <= reader.x + reader.width + 1 &&
      box.y + box.height <= reader.y + reader.height + 1, 'The toolbar must fit in the reader');
    assert.ok(await bar.evaluate(el => [...el.querySelectorAll('button')].every(button => {
      const b = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    })), 'All three buttons must be reachable');
  };
  const select = async (n, dimensions) => {
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    const overlay = region(n);
    await overlay.scrollIntoViewIfNeeded();
    await page.waitForFunction(n => {
      const canvas = document.querySelector(`[data-reader-body] [data-page="${n}"] canvas.pdf-document-canvas`);
      const sheet = canvas?.closest('[data-pdf-page]');
      return canvas?.width && Math.abs(canvas.width - parseFloat(sheet.style.width) * Math.min(devicePixelRatio, 1.75)) <= 1;
    }, n);
    await settle();
    // A preview-only crop would be solid black even if it was upscaled.
    await overlay.evaluate(el => {
      const canvas = el.parentElement.querySelector('.pdf-document-canvas');
      canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
    });
    const box = await overlay.boundingBox();
    await page.mouse.move(box.x + box.width * .75, box.y + box.height * .75);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .25, box.y + box.height * .25, { steps: 4 });
    const label = overlay.locator('.pdf-document-clip-size');
    await label.waitFor();
    assert.equal(await label.innerText(), dimensions);
    const live = await label.boundingBox(), band = await overlay.locator('.pdf-document-region-band').boundingBox();
    assert.ok(live.y > band.y + band.height && Math.abs(live.x + live.width - band.x - band.width) < 1);
    await page.mouse.up();
    await overlay.locator('[data-region-handle="move"]').waitFor();
    await settle();
    assert.equal(await count(), 1, 'Releasing the pointer must not create a file');
    assert.equal(await confirm.isEnabled(), true);
    assert.equal(await copy.isEnabled(), true);
    assert.equal(await page.locator('[data-pdf-clip-pixels]').innerText(), dimensions);
    const buttons = await bar.locator('button').allTextContents();
    assert.ok(['取消,复制,提取', 'Cancel,Copy,Extract'].includes(buttons.join(',')));
    assert.equal(await bar.textContent(), dimensions + buttons.join(''));
    await checkPosition(n);
    return box.width;
  };
  const capture = async (n, width, height) => {
    const screen = await select(n, width + ' × ' + height + ' px');
    await confirm.click();
    await page.waitForFunction(() => window.__store.getState().nodes.length === 2);
    const data = await page.evaluate(() => window.__store.getState().nodes.at(-1).data);
    const png = data.attachments[0], buffer = Buffer.from(png.content, 'base64');
    assert.equal(data.stepKind, 'file');
    assert.equal(png.type, 'image/png');
    assert.equal(png.name, 'clip-p' + n + '.png');
    assert.equal(png.size, buffer.length);
    assert.match(png.thumbnailUrl, /^data:image\/jpeg/);
    assert.equal(data.anchor.page, n);
    assert.equal(data.anchor.attId, attachment.id);
    data.anchor.rects[0].forEach((value, i) => assert.ok(Math.abs(value - [.25, .25, .5, .5][i]) < .0001));
    const pixels = pngPixels(buffer);
    assert.deepEqual([pixels.width, pixels.height], [width, height]);
    assert.deepEqual(pixels.color(width * .2, height * .2), [255, 0, 0]);
    assert.deepEqual(pixels.color(width * .7, height * .7), [255, 255, 255]);
    const chunk = buffer.indexOf('pHYs');
    assert.ok(chunk > 0 && chunk < buffer.indexOf('IDAT'));
    assert.deepEqual([buffer.readUInt32BE(chunk + 4), buffer.readUInt32BE(chunk + 8), buffer[chunk + 12]], [11811, 11811, 1]);
    assert.equal(buffer.readUInt32BE(chunk + 13), crc32(buffer.subarray(chunk, chunk + 13)));
    await page.evaluate(() => window.__store.getState().undo());
    await settle();
    assert.equal(await count(), 1);
    return { screen, buffer };
  };
  await toggle.click();
  assert.equal(await confirm.count(), 0);
  await select(1, '1250 × 900 px');
  const frame = region(1).locator('[data-region-handle="move"]');
  const bounds = async () => {
    const { x, y, width, height } = await frame.boundingBox();
    return { w: x, n: y, e: x + width, s: y + height };
  };
  const adjust = async (handle, dx, dy, escape = false) => {
    const grip = region(1).locator(`[data-region-handle="${handle}"]`);
    const box = await grip.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const before = await bounds();
    await page.mouse.move(x, y);
    const cursor = handle === 'move' ? 'grab' : handle.length === 2
      ? (['nw', 'se'].includes(handle) ? 'nwse-resize' : 'nesw-resize')
      : (['n', 's'].includes(handle) ? 'ns-resize' : 'ew-resize');
    assert.equal(await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]), cursor);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await settle();
    assert.equal(await region(1).evaluate(el => getComputedStyle(el).cursor), handle === 'move' ? 'grabbing' : cursor);
    if (escape) await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
    const after = await bounds();
    for (const side of ['w', 'e', 'n', 's']) {
      const distance = !escape && (handle === 'move' || handle.includes(side)) ? (side === 'w' || side === 'e' ? dx : dy) : 0;
      assert.ok(Math.abs(after[side] - before[side] - distance) < .5, handle + ' moved the wrong edge: ' + side);
    }
    assert.equal(await count(), 1);
    await checkPosition(1);
  };
  await adjust('move', -15, 13);
  await adjust('move', 10, -10, true);
  for (const handle of ['w', 'e', 'n', 's', 'nw', 'ne', 'sw', 'se']) {
    await adjust(handle, handle.includes('w') ? -5 : 5, handle.includes('n') ? -5 : 5);
  }
  await cancel.click();
  await region(1).waitFor({ state: 'detached' });
  assert.equal(await count(), 1);
  await select(1, '1250 × 900 px');
  await adjust('move', 18, 10);
  await adjust('e', 16, 0);
  const edited = await bounds(), sheet = await region(1).boundingBox();
  const expected = [(edited.w - sheet.x) / sheet.width, (edited.n - sheet.y) / sheet.height,
    (edited.e - edited.w) / sheet.width, (edited.s - edited.n) / sheet.height];
  const label = await page.locator('[data-pdf-clip-pixels]').innerText();
  await page.evaluate(() => { window.denyClip = true; });
  await copy.click();
  await settle();
  assert.equal(await count(), 1);
  assert.equal(await copy.isEnabled(), true);
  assert.equal(await page.evaluate(() => window.copiedClip), undefined);
  await page.evaluate(() => { window.denyClip = false; });
  await copy.click();
  await page.waitForFunction(() => window.copiedClip && !document.querySelector('[data-pdf-clip-copy]').disabled);
  assert.equal(await count(), 1);
  assert.deepEqual(await bounds(), edited);
  assert.equal(await confirm.isEnabled(), true);
  await confirm.click();
  await page.waitForFunction(() => window.__store.getState().nodes.length === 2);
  const result = await page.evaluate(() => window.__store.getState().nodes.at(-1).data);
  result.anchor.rects[0].forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < .0002));
  const actual = pngPixels(Buffer.from(result.attachments[0].content, 'base64'));
  assert.equal(await page.evaluate(() => window.copiedClip), 'data:image/png;base64,' + result.attachments[0].content);
  assert.equal(label, actual.width + ' × ' + actual.height + ' px');
  console.log('PASS copy retries after denial, keeps the selection and writes the same PNG as extraction without creating a node');
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  console.log('PASS move, all eight resize handles, gesture rollback, cancel, explicit extraction and adjusted PNG dimensions');
  const wide = await capture(1, 1250, 900);
  await page.evaluate(() => window.__ui.getState().setReaderWidth(420));
  await page.waitForFunction(w => document.querySelector('[data-reader-body] [data-pdf-page]').getBoundingClientRect().width < w - 100, wide.screen);
  const narrow = await capture(1, 1250, 900);
  assert.ok(wide.buffer.equals(narrow.buffer), 'Changing the column must not change the PNG');
  await page.evaluate(async () => {
    const { browserZoom } = await window.__importLive('/src/lib/ui-scale.ts');
    document.documentElement.style.setProperty('--app-zoom', '1.25');
    browserZoom.setState(1.25);
  });
  await settle();
  const zoomed = await capture(1, 1250, 900);
  assert.ok(zoomed.screen > narrow.screen * 1.2);
  assert.ok(wide.buffer.equals(zoomed.buffer), 'Changing zoom must not change the PNG');
  await capture(2, 2500, 1800);
  console.log('PASS PDF source pixels, 300 DPI, column and zoom independence, rotated CropBox, UserUnit, source anchor and undo');

  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      if (this.width !== 1250) return original.call(this, callback, ...args);
      HTMLCanvasElement.prototype.toBlob = original;
      window.finishClip = () => original.call(this, callback, ...args);
    };
  });
  await select(1, '1250 × 900 px');
  await confirm.click();
  await page.waitForFunction(() => window.finishClip);
  assert.equal(await region(1).evaluate(el => getComputedStyle(el).cursor), 'progress');
  await page.keyboard.press('Escape');
  await region(1).waitFor({ state: 'detached' });
  await page.evaluate(() => window.finishClip());
  await settle();
  assert.equal(await count(), 1);
  await select(3, '7500 × 7500 px');
  await confirm.click();
  await page.waitForFunction(() => !document.querySelector('[data-clip-overlay][aria-busy=true]'));
  await settle();
  assert.equal(await count(), 1);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  console.log('PASS cancellation and oversized clips never publish an empty node or fall back to preview pixels');

  await region(3).evaluate(el => el.scrollIntoView({ block: 'end' }));
  await settle();
  const last = await region(3).boundingBox();
  await page.mouse.move(last.x + last.width * .03, last.y + last.height * .8);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width * .23, last.y + last.height - 2, { steps: 4 });
  await page.mouse.up();
  await settle();
  await checkPosition(3);
  await cancel.click();
  await bar.waitFor({ state: 'detached' });
  assert.equal(await count(), 1);
  console.log('PASS pixel dimensions and actions follow the frame and remain reachable at the bottom-left of the last page');
});
