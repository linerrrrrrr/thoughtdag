// Exercise product nodes in an isolated browser. No files, commands or model requests are submitted.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { sampleCanvasWheel } from './fixtures/canvas-wheel.mjs';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';

process.env.APP_URL ??= 'http://127.0.0.1:5187';

const doc = await createDocxFixture('MATERIAL ZOOM');
const content = doc.buffer.toString('base64');
const pdf = await PDFDocument.create();
pdf.addPage().drawText('Material controls');
const bytes = Buffer.from(await pdf.save());
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScL6WQAAAABJRU5ErkJggg==';
const materials = [
  ['note', 'markdown', { question: '# 现场记录\n\n记录不同时间的树影位置，拍摄相同座椅并对比。'.repeat(8) }],
  ['run', 'python', { question: 'values = [2, 5, 8]\nprint(sum(values))' }],
  ['file', 'file', { attachments: [{ id: 'photo', name: '考察照片.png', type: 'image/png', content: image, size: 67, extractedText: '现场照片' }] }],
  ['link', 'link', { linkTitle: '观察笔记', question: '夜间样本', linkUrl: 'https://example.test/walk', linkFetchedAt: '2026-01-15' }],
  ['blank', 'file', {}],
  ['office', 'file', { attachments: [{ id: 'doc', name: '研究方案.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content, size: doc.buffer.length, extractedText: 'MATERIAL ZOOM' }] }],
].map(([id, stepKind, data], i) => ({
  id, type: 'thought', dragHandle: '.drag-handle', width: 444, height: 430,
  position: { x: (i % 3 - 1) * 470 - 222, y: Math.floor(i / 3) * 450 - 440 },
  data: { stepKind, displayName: '项目记录', question: '', response: '', responses: [], responseIndex: -1, tokenCount: 31,
    highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [], ...data },
}));

await withInteractionApp(async (page, settle) => {
  await page.evaluate(async nodes => {
    // Mount the saved representation. The boot migration can otherwise
    // replace an inline file and restart its preview during a wheel burst.
    const { internNodes } = await import('/src/lib/attachment-vault.ts');
    window.__store.setState({ nodes: await internNodes(nodes), edges: [], selectedNodeId: null, selectedNodeIds: [] });
  }, materials);
  await page.locator('[data-office-preview]').waitFor({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await waitForInitialCamera(page);
  await page.evaluate(() => {
    const flow = document.querySelector('.react-flow');
    return window.__rf.setViewport({ x: flow.clientWidth / 2, y: flow.clientHeight / 2, zoom: 1 });
  });
  await waitForInitialCamera(page);
  await page.locator('[data-office-preview-retry]').waitFor();
  await waitForInitialCamera(page);
  const controls = {
    note: '.material-markdown .material-header', name: '.material-markdown .material-content [data-node-name]',
    file: '[data-file-header="photo"]', extraction: '[data-extract-toggle]', upload: '.material-upload',
    link: '.material-link-title', stamp: '.material-link .material-content .font-mono',
    document: '[data-file-header="doc"] .material-file-name', open: '[data-office-open]', retry: '[data-office-preview-retry]',
    code: '.runnable-header', environment: '[data-runnable-environment]', divider: '[data-runnable-divider]',
    status: '[data-runnable-status]', run: '[data-runnable-run]',
  };
  function createReader(selectors) {
    const flow = document.querySelector('.react-flow');
    return () => {
      const camera = new DOMMatrix(getComputedStyle(flow.querySelector('.react-flow__viewport')).transform).a;
      const ink = Object.fromEntries(Object.entries(selectors).map(([id, target]) => {
        // An action after reflowing text is anchored to the end of that text.
        const [selector, after] = Array.isArray(target) ? target : [target];
        const el = flow.querySelector(selector);
        const rect = el?.getBoundingClientRect();
        const offset = after ? flow.querySelector(after).getBoundingClientRect().bottom : 0;
        return [id, rect?.height && { scale: camera * el.currentCSSZoom, height: rect.height, x: rect.x, y: rect.y - offset, width: rect.width }];
      }));
      const reading = flow.querySelector('.material-markdown .material-content')?.currentCSSZoom;
      const columns = [...flow.querySelectorAll('.material-markdown .markdown-body, .material-editor textarea, .runnable-source-pane, .runnable-output-scroll, [data-office-text-preview], .video-preview > p')]
        .map(el => ({ width: el.getBoundingClientRect().width / camera, zoom: el.currentCSSZoom }));
      const pdfPage = flow.querySelector('[data-pdf-page]');
      return { zoom: camera, ink, reading, columns, pageScale: pdfPage?.currentCSSZoom,
        pageWidth: pdfPage && pdfPage.getBoundingClientRect().width / camera };
    };
  }
  async function checkWheel(delta, selectors) {
    const { frames, wheels } = await sampleCanvasWheel(page, delta / 4, createReader, selectors);
    const index = frames.findLastIndex(f => f.pending);
    const moving = frames[index], idle = frames.at(-1);
    for (const frame of frames) for (const key of Object.keys(selectors)) {
      assert.ok(frame.ink[key]?.width, 'Missing control ' + key + ' at ' + frame.zoom);
      assert.ok(Math.abs(frame.ink[key].scale - Math.min(1, frame.zoom)) < .001, key + ' follows the live camera');
    }
    assert.ok(moving.pending && !idle.pending && moving.zoom === idle.zoom, 'Sample the same camera during motion and after release');
    assert.ok(Math.abs(idle.reading - Math.min(1, idle.zoom) / idle.zoom) < .001, 'Prose adopts the target scale when the wheel stops');
    const start = frames[0];
    for (let i = 1; i < frames.length; i++) {
      const frame = frames[i];
      if (start.pageWidth) {
        assert.ok(Math.abs(frame.pageScale - 1) < .001, 'Native PDF pages keep document coordinates');
        assert.ok(Math.abs(frame.pageWidth - start.pageWidth) < .1, 'PDF page width in document units stays stable');
      }
      if (!frame.pending) continue;
      const previous = wheels[frame.gesture].start;
      assert.equal(frame.reading, previous.reading, 'Prose keeps its previous layout during wheel zoom');
      assert.equal(frame.columns.length, previous.columns.length);
      for (const [j, col] of frame.columns.entries()) {
        assert.ok(Math.abs(col.width - previous.columns[j].width) < .1, 'Horizontal compensation must not reflow reading columns');
        assert.equal(col.zoom, previous.reading, 'Text and editors remain on the reading surface');
      }
    }
    for (const rest of frames.slice(index + 1)) {
      const failures = Object.entries(moving.ink).filter(([id, paint]) =>
        ['x', 'y', 'width', 'height'].some(key => Math.abs(paint[key] - rest.ink[id][key]) > .25));
      assert.deepEqual(failures.map(([id, ink]) => [id, ink, rest.ink[id]]), [], 'Material controls must keep their last wheel paint');
    }
    console.log('PASS', Object.keys(selectors).length, 'material controls at', moving.zoom);
  }
  await page.mouse.move(1070, 740);
  await checkWheel(-250, controls);
  await checkWheel(500, controls);
  await checkWheel(-250, controls);
  await page.locator('.material-markdown .markdown-body p').first().dblclick();
  await page.locator('[data-markdown-editor] textarea').waitFor();
  await checkWheel(-250, { save: '[data-markdown-editor] [data-editor-action="save"]' });
  await page.keyboard.press('Escape');
  await page.locator('[data-markdown-editor]').waitFor({ state: 'detached' });
  await page.evaluate(() => window.__rf.setCenter(470, -225, { zoom: window.__rf.getZoom() }));
  await waitForInitialCamera(page);
  await page.locator('[data-file-header="photo"] .material-file-name').click();
  await settle();
  await page.locator('[data-extract-toggle]').click();
  await settle();
  await page.locator('[data-extraction-editor] textarea').waitFor();
  await checkWheel(250, { cancel: '[data-extraction-editor] [data-editor-action="cancel"]', hint: '.material-edit-hint' });
  assert.equal(await page.locator('.material-content [data-node-control] [data-node-control]').count(), 0);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1650, height: 1020 });
  await settle();
  const narrow = [
    { ...materials[0], width: 238, height: 190, position: { x: -540, y: -180 } },
    { ...materials[2], width: 268, height: 230, position: { x: -280, y: -180 } },
    { ...materials[4], width: 440, position: { x: 0, y: -180 },
      data: { ...materials[4].data, attachments: [{ id: 'sheet', name: '材料.pdf', type: 'application/pdf',
        content: bytes.toString('base64'), size: bytes.length, numPages: 1,
        pdfAnnotations: [{ id: 'pending', page: 1, kind: 'highlight', rects: [[0.2, 0.1, 0.3, 0.04]], color: '#ffcc00' }] }] } },
  ];
  await page.evaluate(async nodes => {
    const { internNodes } = await import('/src/lib/attachment-vault.ts');
    window.__store.setState({ nodes: await internNodes(nodes), selectedNodeId: null, selectedNodeIds: [] });
    return window.__rf.setCenter(0, 0, { zoom: 1 });
  }, narrow);
  await page.locator('[data-pdf-page][data-pdf-sized]').waitFor({ timeout: 30000 });
  await page.locator('[data-pdf-save]:enabled').waitFor();
  await waitForInitialCamera(page);
  const count = page.locator('.material-token-count');
  assert.equal(await count.isVisible(), false, 'Narrow notes hide the token count');
  const compact = { header: '.material-markdown .material-header', file: controls.file, extraction: controls.extraction,
    pdf: '.pdf-document-toolbar', pages: '[data-pdf-page-tools]', save: '[data-pdf-save]' };
  await page.mouse.move(580, 430);
  await checkWheel(-250, compact);
  assert.equal(await count.isVisible(), true, 'The wider header can show metadata again');
  await checkWheel(250, compact);
  assert.equal(await count.isVisible(), false);
  assert.equal(await page.locator('.material-content [data-node-control] [data-node-control]').count(), 0);
  const withVideo = [
    { ...materials[0], position: { x: -235, y: -220 } },
    { ...materials[2], id: 'video', position: { x: 248, y: -220 }, data: { ...materials[2].data,
      attachments: [{ id: 'clip', name: '观察.mp4', type: 'video/mp4', content: '', size: 0, mediaDuration: 25,
        transcript: [{ start: 0, end: 1, text: '观察' }], thumbnailUrl: 'data:image/png;base64,' + image }] } },
  ];
  await page.setViewportSize({ width: 2140, height: 1160 });
  await settle();
  await page.evaluate(nodes => {
    window.__store.setState({ nodes, selectedNodeId: null, selectedNodeIds: [] });
    return window.__rf.setCenter(0, 0, { zoom: 1 });
  }, withVideo);
  await page.locator('[data-video-open]').waitFor();
  await waitForInitialCamera(page);
  const media = { reading: '[data-reading-entry="note"]', play: '.video-play', time: '.video-play-time' };
  await checkWheel(-250, media);
  await checkWheel(250, media);
  assert.equal(await page.locator('.material-content [data-node-control] [data-node-control]').count(), 0);
}, async (route, path) => {
  if (path !== '/api/office/sessions') return false;
  await route.fulfill({ status: 503, json: { error: 'Document service unavailable' } });
  return true;
}, { viewport: { width: 2140, height: 1480 } });
