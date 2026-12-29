// A real PDF.js render with a controlled conversion response. This verifies
// visible-page painting and navigation, not the external engine's DOCX layout.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createOfficeDocumentFixture } from './fixtures/office-document-fixture.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = path.resolve('local-tests/office-document-preview-ui');
const docx = await createOfficeDocumentFixture();
const canonicalDocx = await createOfficeDocumentFixture('CANONICAL');
const revision = createHash('sha256').update(docx).digest('hex');
const nextRevision = createHash('sha256').update('another DOCX revision').digest('hex');
const canonicalRevision = createHash('sha256').update(canonicalDocx).digest('hex');
async function pdfFixture(label, destination = 17) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  for (let i = 1; i <= 24; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`${label} styled heading ${i}`, { x: 55, y: 760, size: 26, font: bold, color: rgb(.1, .2, .8) });
    page.drawRectangle({ x: 50, y: 694, width: 470, height: 24, color: rgb(1, .9, .1) });
    page.drawText(`Highlighted paragraph on page ${i}.`, { x: 55, y: 700, size: 17, font });
    page.drawText('A fraction belongs to the original page drawing:', { x: 55, y: 650, size: 15, font });
    page.drawText('a + 1', { x: 85, y: 600, size: 17, font });
    page.drawLine({ start: { x: 80, y: 593 }, end: { x: 127, y: 593 }, thickness: 1.5 });
    page.drawText('b', { x: 100, y: 574, size: 17, font });
    page.drawRectangle({ x: 55, y: 390, width: 400, height: 100, borderColor: rgb(.7, .1, .15), borderWidth: 2 });
    page.drawLine({ start: { x: 255, y: 390 }, end: { x: 255, y: 490 }, color: rgb(.7, .1, .15), thickness: 2 });
    page.drawText('Styled table cell', { x: 65, y: 445, size: 16, font });
    page.drawText('Second cell', { x: 270, y: 445, size: 16, font });
    if (i === destination) page.drawText('Revision destination passage.', { x: 55, y: 530, size: 17, font });
  }
  return Buffer.from(await pdf.save());
}
const firstPdf = await pdfFixture('ORIGINAL'), nextPdf = await pdfFixture('UPDATED', 5), canonicalPdf = await pdfFixture('CANONICAL', 21);
const fixture = { id: 'preview-file', name: 'Styled.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  content: docx.toString('base64'), size: docx.length,
  documentHighlights: [{ id: 'target-mark', text: 'Highlighted paragraph on page 17.', fraction: 16.5 / 24, color: '#ffff00' },
    { id: 'revision-mark', text: 'Revision destination passage.', fraction: .5, color: '#ffff00' }] };
const html = `<!doctype html><html><head><meta charset="UTF-8"></head><body><main id="fixture" style="width:960px;height:700px;display:flex"></main><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import OfficeDocumentPreview from '/src/components/OfficeDocumentPreview.tsx';
import { useProjects } from '/src/store/projects.ts';
import { revealMountedDocxHighlight } from '/src/lib/docx-ruler-navigation.ts';
import '/src/index.css';
useProjects.setState({activeId:'preview-project',switching:false});
const root = createRoot(document.getElementById('fixture'));
let attachment = ${JSON.stringify(fixture)};
let revision = '${revision}';
let external = true, landing;
let reading = { activeThreadId: null, onAnchorClick() {}, anchorsByPage: new Map([[1, [{
  id: 'anchored-question', docxRevision: revision, question: 'Which heading?', rects: [[.1,.1,.3,.03]],
}]]]) };
function Fixture(props) {
  React.useLayoutEffect(() => {
    const preview = document.querySelector('[data-office-preview]');
    window.previewFixture.commits.push({requested:props.expected,rendered:preview?.getAttribute('data-office-preview-revision'),external:props.external});
  }, [props.expected,props.attachment,props.source]);
  return React.createElement(OfficeDocumentPreview,props);
}
function draw() {
  root.render(React.createElement(Fixture,{projectId:'preview-project',nodeId:'preview-node',attachment,expected:revision,external,reading,
    source:external?{access:{id:'preview-session',clientToken:'preview-secret'},revision}:undefined,rulerMark:landing,
    onRulerMarkHandled(mark){
      const ranges=[...(CSS.highlights.get('ruler-destination')??[])];
      const range=ranges.find(range=>range.toString().includes(mark.text));
      const node=range?.startContainer;
      window.previewFixture.handled.push({id:mark.documentMarkId,revision,page:(node?.parentElement??node)?.closest?.('[data-pdf-page]')?.getAttribute('data-page')});
    },onOpen(){window.previewFixture.opened++;}}));
}
const destination = () => ({id:'ruler/mark/preview-file/revision-mark',attachmentId:attachment.id,documentMarkId:'revision-mark',text:'Revision destination passage.',fraction:.5,color:'#ffff00'});
window.previewFixture = {opened:0,commits:[],handled:[],render(next){if(next)revision=next;draw();},
  showCard(){reading=undefined;draw();},
  replaceAndJump(next){revision=next;external=true;attachment={...attachment,documentHighlights:[...attachment.documentHighlights]};landing=destination();draw();},
  canonical(content,next,jump=false){revision=next;external=false;attachment={...attachment,editedDocxContent:content,documentHighlights:[...attachment.documentHighlights]};landing=jump?destination():undefined;draw();},
  jump(){return revealMountedDocxHighlight(document.getElementById('fixture'),{id:'ruler/mark/preview-file/target-mark',attachmentId:attachment.id,documentMarkId:'target-mark',text:attachment.documentHighlights[0].text,fraction:16.5/24,color:'#ffff00'});}};
window.previewFixture.render();
</script></body></html>`;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null, open: false },
  plugins: [{ name: 'office-preview-fixture', configureServer(server) { server.middlewares.use('/office-preview-fixture.html', async (req, res, next) => {
    if (req.url.includes('?')) return next();
    try {
      const transformed = await server.transformIndexHtml('/office-preview-fixture.html', html);
      res.setHeader('Content-Type', 'text/html');
      res.end(transformed);
    } catch (error) { next(error); }
  }); } }],
});
const report = { checks: [], errors: [], requests: [] };
const check = text => { report.checks.push(text); console.log('PASS', text); };
const gates = new Map();
function holdRevision(revision) {
  let arrived, release;
  const entered = new Promise(resolve => { arrived = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  gates.set(revision, { arrived, blocked, release });
  return { release, wait: async () => {
    let timeout;
    try { await Promise.race([entered, new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('The expected preview request did not arrive')), 15000); })]); }
    finally { clearTimeout(timeout); }
  } };
}
let browser, page;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.route('**/api/office/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type,x-thoughtdag-office,authorization',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Expose-Headers': 'x-document-revision', 'Access-Control-Allow-Credentials': 'true' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    report.requests.push({ method: request.method(), path: url.pathname, revision: url.searchParams.get('revision') });
    if (url.pathname === '/api/office/sessions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      assert.equal(body.mode, 'view');
      assert.equal(body.previewOnly, true);
      const revision = createHash('sha256').update(Buffer.from(body.content, 'base64')).digest('hex');
      return route.fulfill({ headers, json: { id: 'preview-session', clientToken: 'preview-secret', baseRevision: revision, draftRevision: revision,
        recoveredDraft: false, apiUrl: 'https://unused.test/web-apps/apps/api/documents/api.js', config: { token: 'unused-view-token', documentType: 'word',
          document: { key: revision, fileType: 'docx', title: body.name, url: 'https://unused.test/source.docx' }, editorConfig: { mode: 'view' } } } });
    }
    assert.equal(request.method(), 'GET');
    assert.equal(url.pathname, '/api/office/sessions/preview-session/preview');
    assert.equal(request.headers().authorization, 'Bearer preview-secret');
    const expected = url.searchParams.get('revision');
    const gate = gates.get(expected);
    if (gate) { gate.arrived(); await gate.blocked; }
    return route.fulfill({ contentType: 'application/pdf', headers: { ...headers, 'x-document-revision': expected },
      body: expected === canonicalRevision ? canonicalPdf : expected === nextRevision ? nextPdf : firstPdf });
  });
  await page.goto(origin + '/office-preview-fixture.html');
  const preview = page.locator('[data-office-preview="preview-file"]');
  await preview.locator('[data-pdf-page][data-page="1"] .tdag-textlayer').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-page="1"] .tdag-textlayer')?.textContent.includes('ORIGINAL styled heading'));
  async function visibleWindow() {
    return preview.evaluate(host => {
      const viewport = host.querySelector('.pdf-page-viewport').getBoundingClientRect();
      const canvases = [...host.querySelectorAll('[data-pdf-page] canvas')].filter(canvas => canvas.width > 0);
      return { placeholders: host.querySelectorAll('[data-pdf-page]').length, painted: canvases.length,
        offscreen: canvases.filter(canvas => { const r = canvas.closest('[data-pdf-page]').getBoundingClientRect();
          return r.bottom <= Math.max(0, viewport.top) || r.top >= Math.min(innerHeight, viewport.bottom) || r.right <= viewport.left || r.left >= viewport.right;
        }).length,
        colors: canvases.map(canvas => { const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; let blue=0,yellow=0,red=0;
          for(let i=0;i<pixels.length;i+=4){if(pixels[i+2]>120&&pixels[i]<100)blue++;if(pixels[i]>180&&pixels[i+1]>160&&pixels[i+2]<100)yellow++;if(pixels[i]>130&&pixels[i+1]<100&&pixels[i+2]<100)red++;}return {blue,yellow,red};}) };
    });
  }
  const first = await visibleWindow();
  assert.equal(first.placeholders, 24);
  assert.ok(first.painted > 0 && first.painted <= 3);
  assert.equal(first.offscreen, 0);
  assert.ok(first.colors.some(color => color.blue > 30 && color.yellow > 100 && color.red > 30));
  check('Styled native page pixels, table rules and highlight backgrounds survive in a visible PDF page');
  const navigation = preview.locator('[data-pdf-page-tools]');
  assert.equal(await navigation.count(), 1);
  assert.equal(await preview.locator('.pdf-document-page-label').count(), 0);
  await navigation.locator('[data-page-next]').click();
  assert.equal(await navigation.locator('[data-page-jump]').inputValue(), '2');
  await navigation.locator('[data-page-prev]').click();
  assert.equal(await page.evaluate(() => window.previewFixture.opened), 0);
  check('Read-only Office pages share a single navigation bar and never activate the editor during page changes');
  await preview.locator('[data-anchor-bubble="anchored-question"]').waitFor();
  await preview.locator('[data-page="1"] .tdag-textlayer span').filter({ hasText: 'ORIGINAL styled heading' }).first().dblclick();
  assert.equal(await page.evaluate(() => window.previewFixture.opened), 0);
  assert.ok(await page.evaluate(() => {
    const selection = window.getSelection();
    const selected = selection.toString().trim();
    // The PDF viewport intentionally pins pages with a live browser selection.
    selection.removeAllRanges();
    return selected;
  }));
  check('A double-click in the reader retains the selectable projection and the current question anchor');
  assert.equal(await page.evaluate(() => window.previewFixture.jump()), true);
  await page.waitForFunction(() => [...(CSS.highlights.get('ruler-destination') ?? [])].some(range => range.toString().includes('Highlighted paragraph on page 17.')));
  assert.equal((await visibleWindow()).offscreen, 0);
  assert.equal(await preview.locator('[data-page="1"] canvas').count(), 0);
  check('Overview navigation loads the distant text layer and releases the first page surface');
  await preview.locator('.pdf-page-viewport').evaluate(view => { view.scrollTop = view.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('[data-page="24"] .tdag-textlayer')?.textContent.includes('ORIGINAL styled heading 24'));
  await page.waitForFunction(() => !document.querySelector('[data-page="17"] canvas'));
  await page.waitForFunction(() => document.querySelector('[data-page-jump]')?.value === '24');
  assert.equal((await visibleWindow()).offscreen, 0);
  check('Scrolling to page 24 retains only pages intersecting the real viewport');
  const handledBefore = await page.evaluate(() => window.previewFixture.handled.length);
  const pendingNext = holdRevision(nextRevision);
  await page.evaluate(next => window.previewFixture.replaceAndJump(next), nextRevision);
  await pendingNext.wait();
  const switching = await page.evaluate(() => ({ commit: window.previewFixture.commits.at(-1), handled: window.previewFixture.handled.length }));
  assert.equal(switching.commit.requested, nextRevision);
  assert.equal(switching.commit.rendered, null, 'A source change must detach the old PDF in the commit before passive effects run');
  assert.equal(switching.handled, handledBefore, 'The landing must remain pending while the new source conversion is blocked');
  pendingNext.release();
  await page.waitForFunction(expected => window.previewFixture.handled.some(mark => mark.revision === expected && mark.id === 'revision-mark' && mark.page === '5'), nextRevision);
  assert.equal(await preview.getAttribute('data-office-preview-revision'), nextRevision);
  assert.equal(await preview.locator('[data-anchor-bubble]').count(), 0, 'A changed revision must not reuse stale page rectangles');
  assert.equal(report.requests.length, 2);
  assert.ok(report.requests.every(request => request.method === 'GET' && request.path.endsWith('/preview')));
  check('A revision replacement invalidates the reading copy without any save or acknowledgement');
  check('A pending ruler landing waits for the matching draft revision and follows its moved passage to page 5');

  await page.evaluate(({ content, revision }) => window.previewFixture.canonical(content, revision), { content: docx.toString('base64'), revision });
  await page.waitForFunction(expected => document.querySelector('[data-office-preview]')?.getAttribute('data-office-preview-revision') === expected
    && [...document.querySelectorAll('.tdag-textlayer')].some(layer => layer.textContent.includes('ORIGINAL styled heading')), revision);
  const handledCanonical = await page.evaluate(() => window.previewFixture.handled.length);
  const pendingCanonical = holdRevision(canonicalRevision);
  await page.evaluate(({ content, revision }) => window.previewFixture.canonical(content, revision, true), { content: canonicalDocx.toString('base64'), revision: canonicalRevision });
  await pendingCanonical.wait();
  const canonicalSwitch = await page.evaluate(() => ({ commit: window.previewFixture.commits.at(-1), handled: window.previewFixture.handled.length }));
  assert.equal(canonicalSwitch.commit.requested, canonicalRevision);
  assert.equal(canonicalSwitch.commit.external, false);
  assert.equal(canonicalSwitch.commit.rendered, null, 'Changing canonical DOCX bytes must also detach the previous PDF during commit');
  assert.equal(canonicalSwitch.handled, handledCanonical);
  pendingCanonical.release();
  await page.waitForFunction(expected => window.previewFixture.handled.some(mark => mark.revision === expected && mark.id === 'revision-mark' && mark.page === '21'), canonicalRevision);
  assert.ok(report.requests.every(request => request.path.endsWith('/preview') || (request.path.endsWith('/sessions') && request.method === 'POST')));
  check('Canonical byte replacement preserves the pending landing until its exact new PDF moves the passage to page 21');
  await page.evaluate(() => window.previewFixture.showCard());
  await navigation.locator('[data-page-jump]').dblclick();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.previewFixture.opened), 0, 'Editing a page number does not open the native editor');
  await preview.locator('[data-page="21"] .tdag-textlayer span').filter({ hasText: 'Revision destination passage.' }).dblclick();
  assert.equal(await page.evaluate(() => window.previewFixture.opened), 1);
  check('Double-click keeps the document editing entry available above the read-only PDF child');
  assert.deepEqual(report.errors, []);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'preview.png') });
} catch (error) {
  report.failure = error instanceof Error ? error.stack : String(error);
  await mkdir(output, { recursive: true });
  if (page) {
    const diagnostics = await Promise.allSettled([
      page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }),
      page.content().then(html => writeFile(path.join(output, 'failure.html'), html)),
    ]);
    report.diagnosticErrors = diagnostics.filter(result => result.status === 'rejected').map(result => String(result.reason));
  }
  throw error;
} finally {
  gates.forEach(gate => gate.release());
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server.close();
}
