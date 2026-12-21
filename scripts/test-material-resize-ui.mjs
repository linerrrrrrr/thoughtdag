// Exercise the displayed document, not just the dimensions in the graph.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const rows = Array.from({ length: 128 }, (_, i) => `Task ${i + 1}`);
const article = `<!DOCTYPE html><style>body {margin:0; background:white; font:18px/32px sans-serif}
  @media (max-width:1250px) { body {line-height:25px} }</style>
  <body>${rows.map(row => `<div>${row}</div>`).join('')}</body>`;
const file = (type, name, content) => ({
  stepKind: 'file', attachments: [{ id: name, type, name, content, size: content.length }],
});
const pdf = await PDFDocument.create();
pdf.addPage([400, 1000]).drawText('Single page resize test', { x: 40, y: 900 });
const samples = {
  pdf: file('application/pdf', 'page.pdf', await pdf.saveAsBase64()),
  image: file('image/png', 'figure.png', ''),
  html: file('text/html', 'tasks.html', article),
  snapshot: { stepKind: 'link', linkTitle: 'Snapshot', linkUrl: 'https://example.test/', linkSnapshotHtml: article },
  text: file('text/plain', 'tasks.txt', rows.join('\n')),
  markdown: { stepKind: 'markdown', question: rows.slice(0, 70).join('\n\n') },
};

async function exercise(page, settle) {
  const failures = [];
  for (const [id, data] of Object.entries(samples)) {
    const check = (ok, message) => { if (!ok) failures.push(`${id}: ${message}`); };
    const near = (actual, expected, message, tolerance = 2) =>
      check(Math.abs(actual - expected) <= tolerance, `${message} (${actual} vs ${expected})`);
    await page.evaluate(({ id, data }) => {
      if (id === 'image') {
        const canvas = document.createElement('canvas');
        canvas.width = 100;
        canvas.height = 200;
        canvas.getContext('2d').fillRect(0, 0, 100, 200);
        data.attachments[0].content = canvas.toDataURL().split(',')[1];
      }
      const nodes = [{ id, type: 'thought', dragHandle: '.drag-handle', selected: true,
        width: 1402.6, height: 1100, position: { x: 0, y: 0 },
        data: { detailLevel: 'full', question: '', response: '', responses: [], responseIndex: 0, highlights: [],
          attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 0, ...data } }];
      window.__store.setState({ nodes, edges: [], selectedNodeId: id, selectedNodeIds: [id],
        history: [{ nodes, edges: [] }], historyIndex: 0 });
    }, { id, data });
    const card = page.locator(`.react-flow__node[data-id="${id}"]`);
    const html = id === 'html' || id === 'snapshot';
    const ready = html ? 'iframe[data-html-loaded]' : id === 'pdf' ? '[data-pdf-page] canvas' : '[data-content-body]';
    await card.locator(ready).waitFor({ timeout: 30000 });
    await waitForInitialCamera(page);
    const zoom = .18;
    await page.evaluate(zoom => window.__rf.setViewport({ x: 160, y: 110, zoom }, { duration: 0 }), zoom);
    await settle();

    const inspect = () => card.evaluate(el => {
      const root = el.querySelector('.content-card');
      const body = root.querySelector('[data-content-body]');
      const content = body.querySelector('iframe') ?? body.firstElementChild;
      const node = window.__store.getState().nodes.find(node => node.id === el.dataset.id);
      const box = root.getBoundingClientRect(), viewport = body.getBoundingClientRect();
      // A tall iframe may still be clipped by a stale max-height on its scroller.
      const end = Math.min(viewport.bottom, content.getBoundingClientRect().bottom);
      return { height: root.offsetHeight, width: root.offsetWidth, gap: box.bottom - end,
        remaining: body.scrollHeight - body.clientHeight, saved: node.height, fit: node.data.fitContentHeight,
        loaded: content.tagName !== 'IFRAME' || content.contentDocument?.body.innerText.includes('Task 128') };
    });
    const edgePoint = async edge => {
      const handle = card.locator(`[data-resize-edge="${edge}"]`);
      const box = await handle.boundingBox();
      // Stay clear of the output port at the midpoint.
      const point = { x: box.x + box.width * .35, y: box.y + box.height * .35 };
      await page.mouse.move(point.x, point.y);
      assert.ok(await handle.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point));
      return point;
    };
    const fit = async () => {
      const p = await edgePoint('bottom');
      await page.mouse.dblclick(p.x, p.y);
      await settle();
      const fitted = await inspect();
      assert.ok(fitted.fit && fitted.saved == null && fitted.height > 1600, JSON.stringify(fitted));
      assert.ok(fitted.loaded && fitted.remaining <= 1 && fitted.gap < 12, JSON.stringify(fitted));
      return fitted;
    };
    const drag = async (edge, distance, end = 'release') => {
      const p = await edgePoint(edge);
      await page.mouse.down();
      await page.mouse.move(p.x + (edge === 'right' ? distance : 0), p.y + (edge === 'bottom' ? distance : 0), { steps: 8 });
      await settle();
      const preview = await inspect();
      if (end === 'cancel') await page.keyboard.press('Escape');
      await page.mouse.up();
      await settle();
      return [preview, await inspect()];
    };

    const full = await fit();
    const [short, released] = await drag('bottom', -108);
    near(short.height, full.height - 108 / zoom, 'bottom follows the pointer');
    check(short.loaded && short.fit && short.saved == null, 'preview keeps the source and committed geometry');
    near(short.gap, full.gap, 'reading viewport reaches the dragged edge');
    near(released.saved, short.height, 'release keeps the preview height');
    near(released.gap, short.gap, 'release does not change visible content');
    check(released.remaining > 500, 'remaining rows are reachable by scrolling');
    const [narrow, reverted] = await drag('right', -36, 'cancel');
    near(narrow.width, full.width - 36 / zoom, 'right edge follows the pointer');
    near(narrow.gap, full.gap, 'horizontal preview keeps the content visible');
    near(reverted.width, full.width, 'Escape restores the original width');
    near(reverted.height, released.height, 'Escape preserves the fixed height');

    const [expanded, saved] = await drag('bottom', 180);
    near(expanded.height, full.height, 'growth stops at the document end during drag');
    near(saved.height, full.height, 'release stops at the document end');
    near(saved.saved, full.height, 'stored height agrees with the visible content limit');
    near(expanded.gap, full.gap, 'no empty tail during drag');
    check(saved.loaded && saved.remaining <= 1, 'all rows are visible at the limit');
    const bottom = card.locator('[data-resize-edge="bottom"]');
    await bottom.press('Shift+ArrowDown');
    await settle();
    near((await inspect()).height, full.height, 'Shift+ArrowDown stops at the content limit');
    await bottom.press('Shift+ArrowUp');
    await settle();
    near((await inspect()).height, full.height - 10, 'Shift+ArrowUp shrinks the card by ten');
    const reopen = page.locator('[data-node-format-reopen]');
    if (await reopen.isVisible()) await reopen.click();
    const field = page.locator('[data-node-format-field="height"]');
    await field.fill('10000');
    await field.press('Enter');
    await settle();
    near((await inspect()).saved, full.height, 'oversized property edit applies the same limit');
    const refit = await fit();
    const [overshoot, committed] = await drag('bottom', 72);
    near(overshoot.height, refit.height, 'dragging past an already fitted end respects the limit');
    near(committed.height, refit.height, 'an already fitted card stays tight on release');
    check(committed.fit && committed.saved == null, 'pulling past the fitted end preserves automatic height');
    near(overshoot.gap, full.gap, 'fitted page stays visible during overshoot');
    if (html || id === 'image' || id === 'pdf') {
      // A new column changes the responsive HTML, image or PDF page height.
      const distance = id === 'pdf' ? -117 : -36;
      await drag('bottom', -18);
      const [previewWidth, afterWidth] = await drag('right', distance);
      await card.locator(ready).waitFor();
      const atNewWidth = await fit();
      check(atNewWidth.height < full.height - 150, 'the fixture reflows at the new width');
      near(previewWidth.height, atNewWidth.height, 'width drag recomputes the height limit immediately');
      near(afterWidth.saved, atNewWidth.height, 'width edit stores the new height limit');
    }
    console.log(id, { full: full.height, preview: short.height, gap: short.gap, expanded: expanded.height, released: saved.height });
  }
  assert.deepEqual(failures, [], 'Material resize regressions');

  // In the short layout the title shares the header. At full height it
  // becomes a separate row, which must be included on the very first drag.
  for (const zoom of [1, 2]) {
    const id = 'short-link-' + zoom;
    await page.evaluate(id => {
      const nodes = [{ id, type: 'thought', position: { x: 0, y: 0 }, width: 460, height: 120,
        data: { detailLevel: 'full', stepKind: 'link', displayName: 'Title', linkTitle: 'Title',
          question: 'One\n\nTwo\n\nThree\n\nFour', response: '', highlights: [], tokenCount: 0, attachments: [] } }];
      window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    }, id);
    const card = page.locator(`[data-id="${id}"] .content-card`);
    await card.locator('[data-link-text]').waitFor();
    await page.evaluate(zoom => window.__rf.setViewport({ x: 100, y: 60, zoom }, { duration: 0 }), zoom);
    await waitForInitialCamera(page);
    await settle();
    let previous;
    for (let edit = 0; edit < 2; edit++) {
      await page.evaluate(id => window.__store.getState().setSelectionGeometry([id], { height: 9999 }), id);
      await settle();
      const size = await card.evaluate(root => {
        const body = root.querySelector('[data-content-body]');
        return { height: root.offsetHeight, gap: body.clientHeight - body.firstElementChild.offsetHeight };
      });
      assert.ok(Math.abs(size.gap) <= 1, JSON.stringify({ zoom, edit, size }));
      if (previous) assert.equal(size.height, previous.height, 'one edit should reach the final height');
      previous = size;
    }
  }
}

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({
  logLevel: 'error', cacheDir: 'node_modules/.vite-material-resize-ui', server: { hmr: false, watch: null },
});
try {
  if (server) {
    await server.listen();
    process.env.APP_URL = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  await withInteractionApp(exercise);
  console.log('PASS material preview, content limits, width, Escape and release at 18% zoom');
} finally {
  await server?.close();
}
