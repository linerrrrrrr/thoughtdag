// A real PDF.js render with a controlled conversion response. This verifies
// visible-page painting and navigation independently of native Office layout.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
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
const workbookPdfs = new Map();
const packageRevision = content => createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex');
// Use the application's real package, with a hidden sheet between visible
// tabs. The sheet ID, visible position and workbook index must not coincide.
async function workbookFixture(page) {
  const blank = await page.evaluate(async () => {
    const { blankOfficeBlob } = await import('/src/lib/office-formats.ts');
    const { encodeBytes } = await import('/src/lib/attachment-vault.ts');
    return encodeBytes(new Uint8Array(await (await blankOfficeBlob('xlsx')).arrayBuffer()));
  });
  const zip = await JSZip.loadAsync(blank, { base64: true });
  const xml = part => zip.file(part).async('string');
  const book = (await xml('xl/workbook.xml')).replace('</sheets>',
    '<sheet name="Hidden" sheetId="5" r:id="rId2" state="hidden"/><sheet name="明细" sheetId="9" r:id="rId3"/></sheets>');
  zip.file('xl/workbook.xml', book);
  const rels = 'xl/_rels/workbook.xml.rels';
  const extra = [2, 3];
  zip.file(rels, (await xml(rels)).replace('</Relationships>', extra.map(n =>
    `<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`
  ).join('') + '</Relationships>'));
  zip.file('[Content_Types].xml', (await xml('[Content_Types].xml')).replace('</Types>', extra.map(n =>
    `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  ).join('') + '</Types>'));
  const empty = await xml('xl/worksheets/sheet1.xml');
  const save = async values => {
    values.forEach((value, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, empty.replace('<sheetData/>',
      `<sheetData><row r="1"><c r="A1"><v>${value}</v></c></row></sheetData>`)));
    return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  };
  const content = await save([101, 202, 303]);
  zip.file('xl/workbook.xml', book.replace('明细', '草稿明细'));
  return { content, draft: await save([401, 502, 603]) };
}

// The controlled converter reads the submitted package, never the clicked tab.
async function convertWorkbook(content) {
  const zip = await JSZip.loadAsync(content, { base64: true, checkCRC32: true });
  const xml = async part => new DOMParser().parseFromString(await zip.file(part).async('string'), 'application/xml');
  const book = await xml('xl/workbook.xml');
  const index = Number(book.getElementsByTagName('workbookView')[0]?.getAttribute('activeTab') || 0);
  const sheet = book.getElementsByTagName('sheet')[index];
  assert.ok(sheet && (!sheet.getAttribute('state') || sheet.getAttribute('state') === 'visible'));
  const data = await xml(`xl/worksheets/sheet${index + 1}.xml`);
  const pdf = await PDFDocument.create();
  pdf.addPage([520, 360]).drawText('A1 = ' + data.getElementsByTagName('v')[0].textContent, { x: 60, y: 250 });
  workbookPdfs.set(packageRevision(content), Buffer.from(await pdf.save()));
}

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
  async slides(){
    const {SlidePosition}=await import('/src/lib/office-slides.ts');
    const {officeMime}=await import('/src/lib/office-formats.ts');
    const slides=new SlidePosition();
    const file={id:'deck',name:'Slides.pptx',type:officeMime('pptx'),content:'',size:0};
    const source={access:{id:'preview-session',clientToken:'preview-secret'},revision:'${revision}'};
    root.render(['card','reader'].map(host=>React.createElement('section',{
      key:host,id:'slides-'+host,style:{width:'50%'}},
      React.createElement(OfficeDocumentPreview,{projectId:'preview-project',nodeId:'slides',attachment:file,
        slides,source,reading:host==='reader'?reading:undefined,onOpen(){window.previewFixture.opened++;}}))));
  },
  async workbook(content,baseRevision){
    const {default:OfficeDocumentEditor}=await import('/src/components/OfficeDocumentEditor.tsx');
    const {getOfficeSession}=await import('/src/lib/office-document-session.ts');
    const {officeReadingMetadata}=await import('/src/lib/office-index.ts');
    const {officeMime}=await import('/src/lib/office-formats.ts');
    const {officeIndex}=await officeReadingMetadata('xlsx',content);
    const book={id:'workbook',name:'Book.xlsx',type:officeMime('xlsx'),content,size:atob(content).length,officeIndex,
      officeReadingMarks:{[baseRevision]:[{id:'first-cell',kind:'highlight',page:1,rects:[[.1,.25,.18,.07]],color:'#ffff00',createdAt:new Date().toISOString()}]}};
    const session=getOfficeSession('preview-project','sheet-node',book);
    const show=()=>root.render([true,false].map(compact=>React.createElement('section',{
      key:String(compact),id:compact?'sheet-card':'sheet-reader',style:{width:'50%'}},
      React.createElement(OfficeDocumentEditor,{nodeId:'sheet-node',attachment:book,compact,
        reading:compact?undefined:{anchorsByPage:new Map(),activeThreadId:null,onAnchorClick(){}}}))));
    this.workbookState=()=>({original:session.attachment.content===content,dirty:session.dirty,editing:!!session.owner,
      status:session.status,draft:session.readingSnapshot?.content ?? null});
    this.retainDraft=(content,draftRevision)=>{
      session.dirty=true;
      session.readingEpoch=session.epoch;
      session.readingSnapshot={content,baseRevision,draftRevision};
      session.remote={id:'preview-session',clientToken:'preview-secret',baseRevision,draftRevision};
      show();
    };
    show();
  },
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
      const revision = packageRevision(body.content);
      const workbook = body.name.endsWith('.xlsx');
      if (workbook) await convertWorkbook(body.content);
      return route.fulfill({ headers, json: { id: 'preview-session', clientToken: 'preview-secret', baseRevision: revision, draftRevision: revision,
        recoveredDraft: false, apiUrl: 'https://unused.test/web-apps/apps/api/documents/api.js', config: { token: 'unused-view-token', documentType: workbook ? 'cell' : 'word',
          document: { key: revision, fileType: workbook ? 'xlsx' : 'docx', title: body.name, url: 'https://unused.test/' + body.name }, editorConfig: { mode: 'view' } } } });
    }
    assert.equal(request.method(), 'GET');
    assert.equal(url.pathname, '/api/office/sessions/preview-session/preview');
    assert.equal(request.headers().authorization, 'Bearer preview-secret');
    const expected = url.searchParams.get('revision');
    const gate = gates.get(expected);
    if (gate) { gate.arrived(); await gate.blocked; }
    return route.fulfill({ contentType: 'application/pdf', headers: { ...headers, 'x-document-revision': expected },
      body: workbookPdfs.get(expected) ?? (expected === canonicalRevision ? canonicalPdf : expected === nextRevision ? nextPdf : firstPdf) });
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
  assert.equal(await preview.locator('[data-office-sheet-tabs]').count(), 0);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'preview.png') });

  // Reuse the 24-page projection to exercise the shared reader and card controls.
  await page.evaluate(() => window.previewFixture.slides());
  const slideCard = page.locator('#slides-card'), slideReader = page.locator('#slides-reader');
  const slide = (host, n) => host.locator(`[data-office-slide="${n}"]`);
  const checkSlide = async n => {
    for (const host of [slideCard, slideReader]) {
      await host.locator(`[data-office-slide="${n}"][aria-selected="true"] [data-painted]`).waitFor();
      assert.equal(await host.locator('[data-page-jump]').inputValue(), String(n));
      const visible = await host.locator('[data-slide-thumbnail][data-painted]').count();
      assert.ok(visible > 0 && visible < 24, 'Render only the visible thumbnails');
    }
  };
  await checkSlide(1);
  await slide(slideCard, 3).click();
  await checkSlide(3);
  await slide(slideReader, 3).press('End');
  await checkSlide(24);
  await slide(slideReader, 24).press('Home');
  await checkSlide(1);
  await slideCard.locator('[data-page-next]').click();
  await checkSlide(2);
  await slideReader.locator('.pdf-page-viewport').evaluate(view => { view.scrollTop = view.scrollHeight; });
  await checkSlide(24);
  await slide(slideCard, 24).dblclick();
  assert.equal(await page.evaluate(() => window.previewFixture.opened), 1, 'Slide tabs do not enter editing');
  check('Slide thumbnails, scrolling and the pager share one position across the card and reader');

  const { content, draft } = await workbookFixture(page);
  await page.evaluate(args => window.previewFixture.workbook(...args), [content, packageRevision(content)]);
  const card = page.locator('#sheet-card'), reader = page.locator('#sheet-reader');
  const tabs = '[data-office-sheet-tabs] [role="tab"]';
  const tab = (host, id) => host.locator(tabs + `[data-office-sheet="${id}"]`);
  async function checkSheet(id, value, marked) {
    const revisions = new Set();
    for (const host of [card, reader]) {
      await host.locator(tabs + `[data-office-sheet="${id}"][aria-selected="true"]`).waitFor();
      await host.locator('.tdag-textlayer').filter({ hasText: 'A1 = ' + value }).waitFor();
      assert.equal(await host.locator(tabs + '[aria-selected="true"]').count(), 1);
      assert.equal(await host.locator('[data-pdf-annotation="first-cell"]').count(), marked ? 1 : 0);
      assert.equal(await host.locator('[data-office-open]').isVisible(), true);
      revisions.add(await host.locator('[data-office-preview]').getAttribute('data-office-preview-revision'));
    }
    assert.equal(revisions.size, 1);
    return [...revisions][0];
  }
  assert.equal(await checkSheet(1, 101, true), packageRevision(content));
  assert.equal(await page.locator('[data-office-slide-tabs]').count(), 0);
  for (const host of [card, reader]) {
    assert.deepEqual(await host.locator(tabs).allTextContents(), ['Sheet1', '明细']);
  }
  await tab(card, 9).click();
  const details = await checkSheet(9, 303, false);
  assert.ok(details && details !== packageRevision(content));
  await page.screenshot({ path: path.join(output, 'workbook.png') });
  await tab(reader, 9).press('ArrowLeft');
  assert.equal(await checkSheet(1, 101, true), packageRevision(content));
  assert.deepEqual(await page.evaluate(() => window.previewFixture.workbookState()),
    { original: true, dirty: false, editing: false, status: 'idle', draft: null });
  check('Workbook tabs skip hidden sheets, synchronize card and reader, and isolate highlights without opening an editor');

  await convertWorkbook(draft);
  await page.evaluate(args => window.previewFixture.retainDraft(...args), [draft, packageRevision(draft)]);
  await checkSheet(1, 401, false);
  await tab(reader, 9).filter({ hasText: '草稿明细' }).waitFor();
  await tab(reader, 9).click();
  assert.notEqual(await checkSheet(9, 603, false), details);
  assert.deepEqual(await page.evaluate(() => window.previewFixture.workbookState()),
    { original: true, dirty: true, editing: false, status: 'idle', draft });
  check('Switching sheets reads the retained draft names and cells while keeping both the draft and original workbook intact');
  assert.deepEqual(report.errors, []);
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
