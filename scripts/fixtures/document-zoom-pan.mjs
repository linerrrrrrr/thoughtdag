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
    // clientWidth rounds to an integer. That admitted a stale 497 px page
    // while the actual content box was already waiting to paint 496.375 px.
    const contentWidth = parseFloat(style.width) - (style.boxSizing === 'border-box'
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) : 0);
    const expectedWidth = Math.max(160, Math.min(900, contentWidth - 32));
    const textWidth = parseFloat(layer.style.width);
    const zoom = window.__rf.getZoom();
    const dpr = devicePixelRatio || 1;
    // Check the text in layout pixels. Live reading pages sharpen their
    // bitmap in quarter steps after zooming, within a 1440 x 2048 budget.
    const base = Math.min(dpr, 1.75);
    const scaleStep = Math.ceil((zoom * dpr - .01) * 4) / 4;
    const ratio = sheet.closest('[data-reading-paper]')
      ? Math.max(base, Math.min(3.5, scaleStep, 1440 / logicalWidth, 2048 / parseFloat(sheet.style.height))) : base;
    if (sheet.closest('.react-flow')?.hasAttribute('data-reading-zoom-pending') ||
        ![expectedWidth, logicalWidth, ratio, textWidth].every(Number.isFinite) || Math.abs(expectedWidth - logicalWidth) > .01 ||
        Math.abs(canvas.width - logicalWidth * ratio) > 1 || Math.abs(textWidth - logicalWidth) > .01) return false;
    const scale = Number(document.querySelector('.react-flow').style.getPropertyValue('--canvas-conversation-scale'));
    if (Math.abs(scale - Math.min(zoom, 1) / zoom) > .0001) return false;
    const range = document.createRange(); range.selectNodeContents(span);
    if (!(range.getBoundingClientRect().width > 0 && range.toString().trim())) return false;
    window.__pdfPageReady = { time: performance.now(), selector, logicalWidth, expectedWidth,
      contentWidth, canvasWidth: canvas.width, textWidth, zoom, scale,
      domCamera: document.querySelector('.react-flow__viewport').style.transform,
      pending: document.querySelector('.react-flow').hasAttribute('data-reading-zoom-pending') };
    return true;
  }, { selector });
  await pageReady();
  const gap = await page.evaluate(selector => {
    const canvas = document.querySelector('.react-flow');
    const camera = canvas.querySelector('.react-flow__viewport');
    const sheet = document.querySelector(selector);
    const scale = () => canvas.style.getPropertyValue('--canvas-conversation-scale');
    const probe = window.__documentGesture = { selector, initialReady: window.__pdfPageReady,
      scales: new Set([scale()]), widths: new Set([sheet.style.width]), samples: [], phase: 'before-camera-change',
      frameTimes: [], cameraChanges: 0, lastZoom: window.__rf.getZoom() };
    const record = (reason, targets) => probe.samples.push({ time: performance.now(), reason, targets, phase: probe.phase,
      camera: window.__rf.getViewport(), domCamera: camera.style.transform, scale: scale(), width: sheet.style.width,
      pending: canvas.hasAttribute('data-reading-zoom-pending') });
    record('armed');
    document.addEventListener('pointerup', () => {
      probe.releasedAt = performance.now(); probe.phase = 'released'; record('pointerup');
    }, { capture: true, once: true });
    probe.observer = new MutationObserver(records => {
      const nextScale = scale(), nextWidth = sheet.style.width;
      const changed = !probe.scales.has(nextScale) || !probe.widths.has(nextWidth);
      probe.scales.add(nextScale);
      probe.widths.add(nextWidth);
      const zoom = window.__rf.getZoom();
      if (zoom !== probe.lastZoom) {
        probe.firstCameraChangeAt ??= performance.now();
        probe.phase = 'wheel'; probe.lastZoom = zoom; probe.cameraChanges++;
      }
      // Keep normal performance sampling light; retain context only when one
      // of the invariants changes, without measuring layout in the observer.
      if (changed) record('mutation', records.map(record => record.target === sheet ? 'sheet' : 'canvas'));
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
    const { start, drag } = await page.evaluate(() => {
      window.__documentGesture.phase = 'drag';
      return { start: window.__rf.getViewport(), drag: window.__documentGesture.panePoint() };
    });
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
          cameraChanges: p.cameraChanges, p95: times[Math.ceil(times.length * .95)-1], max: times.at(-1),
          initialReady: p.initialReady, firstCameraChangeAt: p.firstCameraChangeAt, samples: p.samples };
      });
      assert.ok(held.x > start.x + 40, label + ': middle-button drag must move the camera');
    } finally { await page.mouse.up({ button: 'middle' }); }
  } finally { await cdp.detach(); }
  assert.ok(held.cameraChanges > 1 && held.zoom > home.zoom, label + ': wheel must continuously zoom the camera');
  if (held.scales.length !== 1 || held.widths.length !== 1) {
    console.error('Document gesture geometry:', JSON.stringify({ label, home, held }));
  }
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
  assert.ok((await card.locator('[data-office-preview] .tdag-textlayer').first().innerText()).trim());
  assert.equal(await card.locator('[data-office-ready="true"]').count(), 0);
  const readyAfterReleaseMs = await page.evaluate(() => Math.round(performance.now() - window.__documentGesture.releasedAt));
  return { ...held, readyAfterReleaseMs };
}
