import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  const root = page.locator('[data-root-topic]');
  const edit = page.locator('[data-topic-body-editor]');
  const unavailable = edit.locator('[role="alert"]');
  const tools = page.locator('[data-topic-action="body"]');
  const body = root.locator(':scope > [data-topic-body]');
  const current = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.data.mindMap?.layout));
  const shot = async name => {
    if (process.env.TOPIC_OUTPUT) await page.screenshot({ path: process.env.TOPIC_OUTPUT + '/' + name + '.png' });
  };
  await page.evaluate(async () => {
    const { createMindMap } = await window.__importLive('/src/lib/mind-map.ts');
    createMindMap({ x: 0, y: 0 });
  });
  await page.locator('[data-topic-input]').fill('观察笔记');
  await page.locator('[data-topic-input]').press('Enter');
  await tools.waitFor();
  await page.evaluate(async () => {
    const n = window.__store.getState().nodes.find(n => n.data.mindMap);
    await window.__rf.setViewport({ x: 600 - n.position.x, y: 320 - n.position.y, zoom: 1 });
  });
  await settle();
  // Legacy Markdown, images, equations and tables remain readable even
  // where no document host is available. The first open migrates in memory.
  const legacy = await page.evaluate(async () => {
    const { topicSource } = await window.__importLive('/src/lib/mind-map-document.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 125;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#159F88';
    ctx.fillRect(0, 0, 400, 125);
    const topic = { body: '**样本**\n\n$a+b$\n\n|日期|高度|\n|---|---|\n|周一|12|\n|周三|17|\n\n![图](#tdag-figure-1)',
      figures: [{ src: canvas.toDataURL(), width: 400, height: 125, percent: 95 }] };
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.data.mindMap ? { ...node,
      width: 344, data: { ...node.data, mindMap: { ...node.data.mindMap, ...topic } } } : node) }));
    return topicSource(topic);
  });
  const zip = await JSZip.loadAsync(legacy, { base64: true });
  const xml = await zip.file('word/document.xml').async('string');
  for (const item of ['样本', '<w:tbl', '<m:oMath', '<w:drawing']) assert.ok(xml.includes(item), item);
  await body.locator('table').waitFor();
  assert.equal(await body.locator('td').count(), 4);
  assert.ok(await body.locator('.katex').count());
  await body.locator('img').click();
  await page.locator('[data-attachment-original]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-attachment-original]').waitFor({ state: 'detached' });
  await body.locator('strong').dblclick();
  await unavailable.waitFor();
  await body.locator('img').waitFor();
  await shot('offline');
  assert.equal(await edit.locator('textarea').count(), 0);
  const download = page.waitForEvent('download');
  await edit.locator('button:has(svg.lucide-file-down)').click();
  assert.ok((await download).suggestedFilename().endsWith('.docx'));
  await unavailable.locator('button').click();
  await unavailable.waitFor();
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'detached' });
  assert.equal(await root.locator('.topic-draft').count(), 0);
  assert.ok(!(await current()).data.mindMap.bodyDocument);
  console.log('PASS legacy migration, unavailable host, read-only fallback, download, retry, cancel');
  await root.locator('.mind-map-topic-label').click();
  await page.locator('[data-topic-action="child"]').click();
  await page.locator('[data-topic-input]').press('Enter');
  const child = page.locator('[data-mindmap-topic]:not([data-root-topic])');
  await child.waitFor();
  await page.mouse.click(210, 684);
  await root.locator('.mind-map-topic-label').click();
  await root.locator('[data-topic-toggle-body]').click();
  await body.waitFor({ state: 'detached' });
  assert.ok(await child.isVisible());
  await root.locator('[data-topic-toggle-body]').hover();
  await page.locator('[role="tooltip"]').filter({ hasText: '样本' }).waitFor();
  await page.locator('[data-topic-action="fold"]').click();
  await child.waitFor({ state: 'detached' });
  await root.locator('[data-topic-toggle-body]').click();
  await body.waitFor();
  assert.ok(!await child.isVisible());
  await page.locator('[data-topic-action="fold"]').click();
  await child.waitFor();
  console.log('PASS body and branches fold separately');

  const box = await root.boundingBox();
  const x = box.x + box.width, y = box.y + 26;
  const cursor = await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]);
  assert.equal(cursor, 'ew-resize');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 72, y, { steps: 8 });
  await page.mouse.up();
  await settle();
  const width = (await current()).width;
  assert.ok(width > box.width + 50);
  await root.locator('.mind-map-topic-label').dblclick();
  await page.locator('[data-topic-input]').fill('日记');
  await page.locator('[data-topic-input]').press('Enter');
  assert.equal((await current()).width, width);
  const edge = await root.boundingBox();
  await page.mouse.dblclick(edge.x + edge.width, edge.y + 26);
  await settle();
  assert.equal((await current()).width, box.width);
  console.log('PASS edge cursor, manual width, rename and fit');

  await root.locator('[data-topic-toggle-body]').click();
  await tools.click();
  await unavailable.waitFor();
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await window.__importLive('/src/lib/canvas-html.ts');
    const { nodes, edges } = window.__store.getState();
    return buildCanvasHtml('Body', nodes, edges);
  });
  assert.ok(!html.includes('data-topic-body-editor="true"'));
  assert.ok(html.includes('样本') && html.includes('data:image/png;base64,'));
  assert.ok(!html.includes('data-reading-node="' + (await current()).id + '"'));
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'detached' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await root.waitFor();
  await root.locator('[data-topic-toggle-body]').click();
  await body.locator('img').waitFor();
  assert.equal(await body.locator('img').evaluate(img => img.naturalWidth), 400);
  console.log('PASS folded export, persistence and editor isolation');
}, async (route, path) => {
  if (!path.startsWith('/api/office/')) return false;
  await route.fulfill({ status: 503, json: { error: 'unavailable' } });
  return true;
});
