// Production node tools and real browser confirmation. No model calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import managed from '../runtime/managed-documents.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createOfficeDocumentFixture, alignOfficeCanvas, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';
import { createOfficeRuntime } from '../runtime/onlyoffice-service.mjs';
import { startNativeOffice } from '../runtime/native-office.mjs';

const native = process.argv.includes('--native');
const out = path.resolve('local-tests/office-suite');
await mkdir(out, { recursive: true });
const dataRoot = await mkdtemp(path.join(out, 'agent-'));
let browser, host, assets;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-office-agent',
  server: { hmr: false, watch: null }, plugins: [{
    name: 'office-agent-test', enforce: 'pre', configureServer(server) {
      server.middlewares.use((req, res, next) => req.url.startsWith('/api/office/') && host ? host.handle(req, res, next) : next());
    },
  }] });
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  if (native) {
    assets = await startNativeOffice(path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native'), origin);
    host = createOfficeRuntime({ dataRoot, nativeOrigin: assets.origin, nativeConvert: assets.convert, env: {} });
    await host.start();
  }
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, serviceWorkers: 'block' });
  const errors = [], sends = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === assets?.origin) return route.continue();
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/__thoughtdag')) return route.fulfill({ status: 404 });
    if (!url.pathname.startsWith('/api/') || (native && url.pathname.startsWith('/api/office/'))) return route.continue();
    if (route.request().method() === 'POST' && !url.pathname.startsWith('/api/office/')) sends.push(url.pathname);
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  });
  const files = new Map();
  if (native) {
    const manage = managed.createManagedDocuments(path.join(dataRoot, 'workspaces'));
    await page.exposeFunction('testManagedFile', async request => {
      const file = await manage(request);
      if (request.attachmentId && file?.path) files.set(request.attachmentId, file.path);
      return file;
    });
    await page.addInitScript(() => {
      window.desktopAgents = { managedDocument: request => window.testManagedFile(request) };
    });
  }
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  await page.goto(origin);
  const original = await createOfficeDocumentFixture('ORIGINAL');
  await seedOfficeDocument(page, original);
  const other = await page.evaluate(async () => {
    const { blankOfficeBlob } = await import('/src/lib/office-formats.ts');
    const { encodeBytes } = await import('/src/lib/attachment-vault.ts');
    const get = async type => encodeBytes(new Uint8Array(await (await blankOfficeBlob(type)).arrayBuffer()));
    return { xlsx: await get('xlsx'), pptx: await get('pptx') };
  });
  for (const [format, part, from, to] of [
    ['xlsx', 'xl/worksheets/sheet1.xml', '<sheetData/>', '<sheetData><row r="1"><c r="A1"><v>21</v></c><c r="B1"><f>A1*2</f><v>42</v></c></row></sheetData>'],
    ['pptx', 'ppt/slides/slide1.xml', '<a:p><a:endParaRPr', '<a:p><a:r><a:t>Old report</a:t></a:r><a:endParaRPr'],
  ]) {
    const zip = await JSZip.loadAsync(other[format], { base64: true });
    const source = await zip.file(part).async('string');
    assert.ok(source.includes(from));
    zip.file(part, source.replace(from, to));
    other[format] = await zip.generateAsync({ type: 'base64' });
  }
  await page.evaluate(async files => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { officeMime } = await import('/src/lib/office-formats.ts');
    const agent = buildContentNode('markdown', { x: 2000, y: 0 }, { question: 'Test' });
    const doc = window.__store.getState().nodes[0];
    const nodes = [{ ...doc, data: { ...doc.data, nodeNumber: 1 } }];
    for (const [format, content] of Object.entries(files)) {
      const node = buildContentNode('file', { x: 2600, y: nodes.length * 1000 });
      node.data.nodeNumber = nodes.length + 1;
      node.data.attachments = [{ id: format, name: 'Report.' + format, content, type: officeMime(format), size: atob(content).length }];
      nodes.push(node);
    }
    agent.data.nodeNumber = 4;
    nodes.push(agent);
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const canvas = window.__projects.getState().activeId;
    window.tools = createCanvasNodeTools(canvas, agent.id, '检查 #1 #2 #3', []);
    window.readOffice = n => window.tools.execute('canvas_read_office', { nodeNumber: n });
    window.propose = changes => { window.result = window.tools.execute('canvas_propose_office', { changes, confirmed: true }); };
    window.paragraphs = options => window.tools.execute('canvas_read_paragraphs', options);
    window.editParagraph = options => { window.result = window.tools.execute('canvas_edit_paragraph', options); };
  }, other);
  const read = n => page.evaluate(n => window.readOffice(n), n);
  const waitForFields = async check => {
    let latest;
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(125);
      latest = await read(1);
      if (check(latest.fields)) return;
    }
    assert.fail('Expected draft text did not settle ' + JSON.stringify(latest.fields.map(f => f.value)));
  };
  const propose = async changes => {
    await page.evaluate(items => window.propose(items), changes);
    await page.locator('[data-office-review]').waitFor({ timeout: 5000 });
  };
  const apply = async () => {
    await page.locator('[data-office-apply]').click();
    return page.evaluate(async () => (await window.result).results);
  };
  const inspect = async () => {
    const [doc, sheet, deck] = await Promise.all([read(1), read(2), read(3)]);
    assert.equal(sheet.fields[1].result, '42');
    return [doc, sheet, deck].map((file, i) => {
      const field = i === 1 ? file.fields[1] : file.fields.find(field => field.editable);
      return { nodeNumber: i + 1, revision: file.revision, target: field.target, before: field.value,
        after: ['Updated report', '=A1*3', 'New presentation'][i] };
    });
  };
  await assert.rejects(read(4), /unavailable/);
  const edits = await inspect();
  const passage = await page.evaluate(() => window.tools.execute('canvas_read_office', { nodeNumber: 1, scope: 'focus' }));
  assert.equal(passage.source, 'saved');
  assert.ok(!('revision' in passage) && !('fields' in passage));
  // The following proposal must still accept the original inspection revision.
  const disk = async id => readFile(files.get(id));
  if (native) assert.deepEqual(await disk('office-file'), original);
  await propose(edits);
  await page.screenshot({ path: path.join(out, 'office-review.png') });
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  await page.keyboard.press('Escape');
  assert.ok((await page.evaluate(async () => (await window.result).results)).every(f => f.status === 'cancelled'));
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  if (native) assert.deepEqual(await disk('office-file'), original);
  console.log('PASS explicit scope, structured reads, no model writes, model confirmation ignored, Escape cancels');
  await propose(edits);
  await page.locator('[data-office-review] input').nth(1).uncheck();
  const partial = await apply();
  assert.deepEqual(partial.map(result => result.status), ['written-to-canvas', 'cancelled', 'written-to-canvas'], JSON.stringify(partial));
  assert.equal((await read(1)).fields[1].value, 'Updated report');
  assert.equal((await read(2)).fields[1].value, '=A1*2');
  assert.equal((await read(3)).fields[0].value, 'New presentation');
  const replacement = await inspect();
  await propose([replacement[1]]);
  assert.equal((await apply())[0].status, 'written-to-canvas');
  const sheet = await read(2);
  assert.equal(sheet.fields[1].value, '=A1*3');
  assert.equal(sheet.fields[1].result, undefined, 'No stale cached formula result');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await read(2)).fields[1].value, '=A1*2');
  await page.evaluate(() => window.__store.getState().redo());
  assert.equal((await read(2)).fields[1].value, '=A1*3');
  console.log('PASS checked DOCX and PPTX only, separate XLSX formula confirmation, re-read, canvas undo and redo');
  const paragraphs = options => page.evaluate(options => window.paragraphs(options), options);
  const paragraphReview = async args => {
    await page.evaluate(options => window.editParagraph(options), args);
    await page.locator('[data-office-review]').waitFor({ timeout: 5000 });
  };
  const found = await paragraphs({ nodeNumber: 1, search: 'Saving must' });
  assert.equal(found.matches, 1);
  assert.equal(found.rows[0].paragraph, 3);
  const part = await paragraphs({ nodeNumber: 1, paragraph: 3, around: 2 });
  assert.equal(part.rows[0].editable, false);
  assert.equal(part.rows[1].text, 'Updated report');
  const span = { nodeNumber: 1, paragraph: 3, match: 'span', before: 'Saving must', after: 'Saving should' };
  await assert.rejects(page.evaluate(args => window.tools.execute('canvas_edit_paragraph',args),
    { ...span, revision: found.revision }), /changed/);
  await paragraphReview({ ...span, revision: part.revision });
  assert.equal((await apply())[0].status, 'written-to-canvas');
  const afterPart = await paragraphs({ nodeNumber: 1, paragraph: 3, around: 2 });
  assert.equal(afterPart.rows[1].text, 'Updated report');
  assert.equal(afterPart.rows[2].text, part.rows[2].text.replace('Saving must','Saving should'));
  const packageBytes = await readCommittedOfficeDocument(page);
  const xml = await (await JSZip.loadAsync(packageBytes)).file('word/document.xml').async('string');
  assert.ok(xml.includes('Saving should') && xml.includes('oMath'));
  if (native) assert.deepEqual(await disk('office-file'), packageBytes);
  console.log('PASS targeted DOCX paragraph and unique phrase, review, sibling text, math preservation and read-back.');
  const updated = await read(1);
  await propose([{ ...edits[0], revision: updated.revision, before: updated.fields[1].value, after: 'Stale' }]);
  if (native) {
    const before = await disk('office-file');
    assert.deepEqual(before, await readCommittedOfficeDocument(page));
    const external = await JSZip.loadAsync(before);
    external.comment = 'Independent modification';
    await writeFile(files.get('office-file'), await external.generateAsync({ type: 'nodebuffer' }));
  } else await page.evaluate(() => window.__store.getState().setAttachmentData('office-node', 'office-file', { nodeFileRevision: 'external' }));
  assert.equal((await apply())[0].status, 'failed');
  assert.equal((await read(1)).fields[1].value, 'Updated report');
  console.log('PASS revision changed during review; stale confirmation did not overwrite');
  if (native) {
    const base = await readCommittedOfficeDocument(page);
    await alignOfficeCanvas(page);
    assert.equal((await JSZip.loadAsync(await disk('office-file'))).comment, 'Independent modification');
    assert.deepEqual(await disk('office-file'), base);
    const doc = page.locator('.react-flow__node[data-id="office-node"]');
    await doc.locator('[data-office-open]').click();
    await doc.locator('[data-office-ready="true"]').waitFor();
    const frame = page.locator('[data-office-frame="office-file"] > iframe');
    const box = await frame.boundingBox();
    await page.mouse.click(box.x + box.width * .46, box.y + box.height * .58);
    await page.keyboard.press('Control+End');
    await page.keyboard.type('manual usertext', { delay: 22 });
    for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowLeft');
    await doc.locator('[data-office-dirty="true"]').waitFor();
    const before = await read(1);
    assert.equal(before.destination, 'draft');
    assert.equal(before.selection.value.toLowerCase(), 'usertext');
    await propose([{ nodeNumber: 1, revision: before.revision, target: 'selection', before: before.selection.value, after: 'agenttext' }]);
    assert.deepEqual(await readCommittedOfficeDocument(page), base);
    const receipt = await apply();
    assert.equal(receipt[0].status, 'applied-to-draft', JSON.stringify(receipt));
    await waitForFields(fields => fields.some(row => /manual agenttext/i.test(row.value)));
    assert.deepEqual(await readCommittedOfficeDocument(page), base);
    await page.mouse.click(box.x + box.width * .46, box.y + box.height * .58);
    await page.keyboard.press('Control+z');
    await waitForFields(fields => fields.some(row => /manual usertext/i.test(row.value)));
    assert.deepEqual(await readCommittedOfficeDocument(page), base);
    assert.deepEqual(await disk('office-file'), base);
    console.log('PASS actual native draft selection, approved edit, editor undo, no disk commit');

    const open = await paragraphs({ nodeNumber:1, paragraph:2, around:1 });
    assert.equal(open.destination,'draft');
    assert.equal(open.unsaved,true);
    assert.equal(open.rows[1].text,'Updated report');
    assert.equal(open.rows[1].editable,true);
    assert.match(open.rows[2].text,/manual usertext/i);
    await paragraphReview({ nodeNumber:1, paragraph:2, revision:open.revision, match:'span', before:'report', after:'评审稿' });
    const [draftReceipt] = await apply();
    assert.equal(draftReceipt.status,'applied-to-draft',JSON.stringify(draftReceipt));
    await waitForFields(fields => fields[1].value === 'Updated 评审稿');
    const modified = await paragraphs({ nodeNumber:1, paragraph:2, around:1 });
    assert.equal(modified.rows[2].text,open.rows[2].text);
    assert.equal(modified.count,open.count);
    assert.deepEqual(await readCommittedOfficeDocument(page), base);
    assert.deepEqual(await disk('office-file'),base);
    await page.mouse.click(box.x + box.width * .46, box.y + box.height * .58);
    await page.keyboard.press('Control+z');
    await waitForFields(fields => fields[1].value === 'Updated report');
    assert.equal((await paragraphs({nodeNumber:1,paragraph:3})).rows[0].text,open.rows[2].text);
    console.log('PASS open native paragraph edit by number, existing unsaved edits preserved, draft-only changes and undo.');

    const handle = await frame.elementHandle();
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), false);
    const exit = page.locator('[data-window-exit]');
    await exit.getByRole('button', { name: /关闭文件|Close file/ }).click();
    const review = page.locator('[data-office-close-dialog]');
    await review.waitFor();
    await page.keyboard.press('Escape');
    await review.waitFor({ state: 'hidden' });
    assert.equal(await exit.isVisible(), true);
    await page.keyboard.press('Escape');
    await exit.waitFor({ state: 'hidden' });
    assert.ok(await handle.evaluate(iframe => iframe.isConnected));
    assert.equal((await read(1)).unsaved, true);
    assert.deepEqual(await disk('office-file'), base);
    console.log('PASS exit guard, per-document review, top-layer Escape and unsaved draft retention');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(sends, []);
} finally {
  await browser?.close();
  await server.close();
  await host?.close();
  await assets?.close();
  assert.equal(path.dirname(dataRoot), out);
  await rm(dataRoot, { recursive: true, force: true });
}
