import assert from 'node:assert/strict';

// Run the same trusted input against a generated or locally supplied graph.
// The caller places both document cards on screen and selects a PDF page with text.
export async function exerciseDocumentZoomPan(page, { home, deltaY, pageNumber, pdfId, docxId, label }) {
  const setHome = () => page.evaluate(home => window.__rf.setViewport(home, { duration: 0 }), home);
  await setHome();
  const selector = `[data-pdf-document="${pdfId}"] [data-page="${pageNumber}"]`;
  const sheet = page.locator(selector);
  await sheet.waitFor({ state: 'attached' });
  await sheet.evaluate(element => {
    const view = element.closest('.pdf-page-viewport');
    view.scrollTop += (element.getBoundingClientRect().top - view.getBoundingClientRect().top) / window.__rf.getZoom();
  });
  // A settled page has a full-resolution bitmap, aligned selectable text, and
  // the committed reading scale for this camera. A stale frame fails this check.
  const pageReady = async () => page.waitForFunction(({ selector }) => {
    const sheet = document.querySelector(selector);
    const canvas = sheet?.querySelector('canvas');
    const layer = sheet?.querySelector('.tdag-textlayer');
    const span = [...(layer?.querySelectorAll('span') || [])].find(el => el.textContent.trim());
    if (!canvas || !span || getComputedStyle(span).userSelect === 'none') return false;
    const logicalWidth = parseFloat(sheet.style.width);
    const view = sheet.closest('.pdf-page-viewport');
    const style = getComputedStyle(view);
    const contentWidth = view.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const expectedWidth = Math.max(160, Math.min(900, contentWidth - 32));
    const textWidth = parseFloat(layer.style.width);
    const ratio = Math.min(devicePixelRatio || 1, 1.75);
    if (!Number.isFinite(textWidth) || Math.abs(expectedWidth - logicalWidth) > 1 ||
        Math.abs(canvas.width - logicalWidth * ratio) > 1 || Math.abs(textWidth - logicalWidth) > 1) return false;
    const zoom = window.__rf.getZoom();
    const scale = Number(document.querySelector('.react-flow').style.getPropertyValue('--canvas-conversation-scale'));
    if (Math.abs(scale - Math.min(zoom, 1) / zoom) > .0001) return false;
    const range = document.createRange(); range.selectNodeContents(span);
    return range.getBoundingClientRect().width > 0 && range.toString().trim();
  }, { selector });
  await pageReady();
  const gap = await page.evaluate(selector => {
    const canvas = document.querySelector('.react-flow');
    const sheet = document.querySelector(selector);
    const scale = () => canvas.style.getPropertyValue('--canvas-conversation-scale');
    const probe = window.__documentGesture = { scales: new Set([scale()]), widths: new Set([sheet.style.width]),
      frameTimes: [], cameraChanges: 0, lastZoom: window.__rf.getZoom() };
    document.addEventListener('pointerup', () => { probe.releasedAt = performance.now(); }, { capture: true, once: true });
    probe.observer = new MutationObserver(() => {
      probe.scales.add(scale());
      probe.widths.add(sheet.style.width);
      const zoom = window.__rf.getZoom();
      if (zoom !== probe.lastZoom) { probe.lastZoom = zoom; probe.cameraChanges++; }
    });
    probe.observer.observe(canvas, { attributes: true, attributeFilter: ['style'] });
    probe.observer.observe(sheet, { attributes: true, attributeFilter: ['style'] });
    let previous;
    const frame = time => {
      if (previous !== undefined) probe.frameTimes.push(time - previous);
      previous = time;
      probe.frame = requestAnimationFrame(frame);
    };
    probe.frame = requestAnimationFrame(frame);
    probe.panePoint = () => {
      for (let y = innerHeight - 120; y > 150; y -= 45) {
        for (let x = innerWidth / 3; x < innerWidth - 150; x += 12) {
          if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return { x, y };
        }
      }
      throw Error('Could not find the pane between the cards');
    };
    return probe.panePoint();
  }, selector);
  const cdp = await page.context().newCDPSession(page);
  let held;
  try {
    for (let i = 0; i < 9; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...gap, deltaX: 0, deltaY, modifiers: 2 });
    }
    const { start, drag } = await page.evaluate(() => ({
      start: window.__rf.getViewport(), drag: window.__documentGesture.panePoint(),
    }));
    await page.mouse.move(drag.x, drag.y);
    await page.mouse.down({ button: 'middle' });
    try {
      await page.mouse.move(drag.x + 55, drag.y + 10, { steps: 6 });
      // Hold beyond the wheel settle interval, then keep moving the same drag.
      await page.waitForTimeout(250);
      await page.mouse.move(drag.x + 95, drag.y + 18, { steps: 6 });
      held = await page.evaluate(() => {
        const p = window.__documentGesture;
        p.observer.disconnect(); cancelAnimationFrame(p.frame);
        const times = p.frameTimes.sort((a,b) => a-b);
        return { zoom: window.__rf.getZoom(), x: window.__rf.getViewport().x, scales: [...p.scales], widths: [...p.widths],
          cameraChanges: p.cameraChanges, p95: times[Math.ceil(times.length * .95)-1], max: times.at(-1) };
      });
      assert.ok(held.x > start.x + 40, label + ': middle-button drag must move the camera');
    } finally { await page.mouse.up({ button: 'middle' }); }
  } finally { await cdp.detach(); }
  assert.ok(held.cameraChanges > 1 && held.zoom > home.zoom, label + ': wheel must continuously zoom the camera');
  assert.equal(held.scales.length, 1, label + ': reading scale changed during the wheel or ensuing drag');
  assert.equal(held.widths.length, 1, label + ': PDF pages reflowed before the drag ended');
  await pageReady();
  const selected = await sheet.evaluate(element => {
    const span = [...element.querySelectorAll('.tdag-textlayer span')].find(el => el.textContent.trim());
    const range = document.createRange(); range.selectNodeContents(span);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const text = selection.toString(); selection.removeAllRanges();
    return text;
  });
  assert.ok(selected.trim(), label + ': the settled PDF text must be selectable');
  const card = page.locator(`[data-document-card="${docxId}"]`);
  assert.ok((await card.locator('[data-docx-preview] article').innerText()).trim());
  assert.equal(await card.locator('[data-superdoc-ready="true"]').count(), 0);
  const readyAfterReleaseMs = await page.evaluate(() => Math.round(performance.now() - window.__documentGesture.releasedAt));
  return { ...held, readyAfterReleaseMs };
}
