import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { pngPixels } from './png-pixels.mjs';

// Each test owns an isolated browser context. Import and save need no
// persistent filesystem handles or special browser permissions.
export async function documentBrowser(appUrl, launchOptions) {
  const url = new URL(appUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Use a loopback test server');
  const { executablePath, headless = true, ...contextOptions } = launchOptions;
  const browser = await chromium.launch({ executablePath, headless });
  const context = await browser.newContext(contextOptions);
  return { context, close: () => browser.close() };
}

// The computed outline can be correct even when a page or iframe paints over it.
export async function assertDocumentOutline(page, id) {
  const selector = `.react-flow__node[data-id="${id}"] > .material-file`;
  const card = page.locator(selector);
  const { viewport, selection, position } = await page.evaluate(id => ({
    viewport: window.__rf.getViewport(), selection: window.__store.getState().selectedNodeIds,
    position: window.__rf.getNode(id).position,
  }), id);
  const move = async camera => {
    await page.evaluate(camera => window.__rf.setViewport(camera, { duration: 0 }), camera);
    await page.waitForFunction(({ selector, zoom }) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform);
      if (matrix.a !== zoom || document.querySelector('.react-flow[data-reading-zoom-pending]')) return false;
      const host = document.querySelector(selector)?.querySelector('[data-office-host]');
      if (!host) return true;
      const frame = document.querySelector(`[data-office-frame="${host.dataset.officeRulerHost}"]:not([hidden])`);
      return !frame || Math.abs(host.getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom) < 1;
    }, { selector, zoom: camera.zoom });
  };
  // Align the shell to whole screen pixels at a zoom that exposes the overlap.
  await move({ x: 200 - position.x / 2, y: 160 - position.y / 2, zoom: .5 });
  const bounds = await card.boundingBox();
  await page.evaluate(id => window.__store.getState().setSelectedNodeId(id), id);
  await page.locator(`${selector}.node-selected [data-page-surface]`).waitFor();
  assert.deepEqual(await card.boundingBox(), bounds, 'Selection preserves document geometry');
  const accent = await card.evaluate(async el => {
    // Capture the settled color in both normal and reduced-motion profiles.
    await Promise.all(el.getAnimations().filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
    return getComputedStyle(el).outlineColor.match(/\d+/g).map(Number);
  });
  const { x, y, width, height } = bounds;
  const image = pngPixels(await page.screenshot({ scale: 'css', clip: { x: x - 2, y: y - 2, width: width + 4, height: height + 4 } }));
  const stroke = (u, v) => {
    const pixel = image.color(Math.floor(u + 2), Math.floor(v + 2));
    assert.ok(pixel.every((value, i) => Math.abs(value - accent[i]) < 65),
      `${id} selection missing at ${u},${v}: ${pixel} vs ${accent}`);
  };
  // Sample away from the ports, including the 45-degree point of each arc.
  const radius = await card.evaluate(el => parseFloat(getComputedStyle(el).borderBottomLeftRadius) * .5);
  const diagonal = radius - (radius + .75) * Math.SQRT1_2;
  for (const u of [-.5, width + .5]) stroke(u, height * .7);
  for (const v of [-.5, height + .5]) stroke(width * .3, v);
  for (const u of [diagonal, width - diagonal]) stroke(u, height - diagonal);
  await page.evaluate(ids => window.__store.getState().setSelectedNodeIds(ids), selection);
  await move(viewport);
}

export async function dropFixtureFiles(page, files, x, y) {
  const root = path.resolve('local-tests') + path.sep;
  const paths = files.map(file => path.resolve(file));
  if (paths.some(file => !file.startsWith(root))) throw new Error('Expected generated test fixtures');
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  } finally { await cdp.detach(); }
}
