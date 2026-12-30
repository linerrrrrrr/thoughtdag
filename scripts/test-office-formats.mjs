// Real packages, attachment vault, canvas files and the production import and save paths.
// The edited packages are fixtures. Native editor input is tested separately.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import managed from '../runtime/managed-documents.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'td-office-formats-'));
const workspaces = path.join(root, 'workspaces');
const server = await createTestServer({ cacheDir: path.join(root, 'vite-cache'), logLevel: 'error' });
let browser;
try {
  await server.listen();
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  const errors = [], modelWrites = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__thoughtdag_storage', route => route.fulfill({ status: 404, body: '' }));
  await page.route('**/api/**', route => {
    const request = route.request();
    if (request.method() === 'POST' && !request.url().includes('/api/office/')) modelWrites.push(request.url());
    return route.fulfill({ json: { models: [], providers: [], configured: false, available: false } });
  });
  await page.exposeFunction('testOfficeManagedFile', managed.createManagedDocuments(workspaces));
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = { managedDocument: request => window.testOfficeManagedFile(request) };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  const samples = await page.evaluate(async () => {
    const { createBlankOffice } = await import('/src/lib/content.ts');
    const { FILE_INPUT_ACCEPT } = await import('/src/lib/attachments.ts');
    const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const { useProjects } = await import('/src/store/projects.ts');
    const { officeMime, hasNativeOfficeSource } = await import('/src/lib/office-formats.ts');
    const samples = {};
    const canvasId = useProjects.getState().activeId;
    for (const [i, format] of ['docx', 'xlsx', 'pptx'].entries()) {
      const node = await createBlankOffice({ x: 10 + i * 500, y: 20 }, format);
      const att = window.__store.getState().nodes.find(n => n.id === node)?.data.attachments?.[0];
      if (!att || !hasNativeOfficeSource(att) || att.type !== officeMime(format)
          || !att.contentInVault || att.content || !FILE_INPUT_ACCEPT.includes('.' + format)) throw new Error('Invalid creation: ' + format);
      // A saved attachment can lack MIME metadata. A PDF preview can retain the Office filename.
      if (!hasNativeOfficeSource({ ...att, type: undefined }) || hasNativeOfficeSource({ ...att, type: 'application/pdf' })) {
        throw new Error('Incorrect Office source detection: ' + format);
      }
      const file = await openNodeFile(canvasId, node, att);
      samples[format] = { node, canvasId, id: att.id, name: att.name, path: file.path, relative: file.relativePath,
        base64: await loadDocumentContent(att), overview: att.officeIndex };
    }
    return samples;
  });
  for (const [format, sample] of Object.entries(samples)) {
    assert.ok(sample.name.endsWith('.' + format));
    assert.equal((await readFile(sample.path)).toString('base64'), sample.base64);
    await JSZip.loadAsync(sample.base64, { base64: true, checkCRC32: true });
  }
  assert.equal(samples.xlsx.overview.entries[0].title, 'Sheet1');
  assert.equal(samples.pptx.overview.entries[0].id, '256');
  console.log('PASS blank DOCX, XLSX, PPTX creation to native canvas files with the same vaulted bytes');

  const geometry = ids => page.evaluate(async ids => {
    const { nextRatioOrientation } = await import('/src/lib/node-geometry.ts');
    return ids.map(id => {
      const node = window.__store.getState().nodes.find(n => n.id === id);
      return [node.width, node.height == null ? null : Number(node.height.toFixed(2)), !!node.data.lockAspectRatio,
        nextRatioOrientation([node], 'pairedGoldenRatio')];
    });
  }, ids);
  const landscape = width => [width, Number((width * (1 + Math.sqrt(5)) / 4).toFixed(2)), false, 'portrait'];
  const presentation = [800, 800, false, 'landscape'];
  assert.deepEqual(await geometry([samples.docx.node, samples.xlsx.node, samples.pptx.node]),
    [[800, null, false, 'landscape'], landscape(800), presentation]);

  function fixtureEdits(archive, part, before, after) {
    return archive.file(part).async('string').then(xml => {
      assert.ok(xml.includes(before));
      archive.file(part, xml.replace(before, after));
    });
  }
  const workbook = await JSZip.loadAsync(samples.xlsx.base64, { base64: true });
  await fixtureEdits(workbook, 'xl/workbook.xml', '</sheets>', '<sheet name="数据" sheetId="8" r:id="rId2"/></sheets>');
  await fixtureEdits(workbook, 'xl/_rels/workbook.xml.rels', '</Relationships>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/custom.xml"/>' +
    '<Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
  await fixtureEdits(workbook, 'xl/worksheets/sheet1.xml', '<sheetData/>',
    '<sheetData><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3"><f>数据!B2*2</f><v>42</v></c><c r="C3"><f>NOW()</f></c></row></sheetData>');
  workbook.file('xl/worksheets/custom.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>金额</t></is></c><c r="B2"><v>21</v></c></row></sheetData></worksheet>');
  workbook.file('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><r><t>本期</t></r><r><t>合计</t></r></si></sst>');
  await fixtureEdits(workbook, '[Content_Types].xml', '</Types>',
    '<Override PartName="/xl/worksheets/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>');

  const deck = await JSZip.loadAsync(samples.pptx.base64, { base64: true });
  const shape = (id, text, role) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${role}"/></p:nvPr></p:nvSpPr>
    <p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  await fixtureEdits(deck, 'ppt/slides/slide1.xml', '</p:spTree>',
    shape(12, '季度总结', 'title') + '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="31" name="图表"/></p:nvGraphicFramePr>' +
    '<a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree>');
  await fixtureEdits(deck, 'ppt/slides/_rels/slide1.xml.rels', '</Relationships>',
    '<Relationship Id="chart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/figure.xml"/>' +
    '<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notes.xml"/></Relationships>');
  deck.file('ppt/charts/figure.xml', '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:ser>' +
    '<c:val><c:numRef><c:f>数据!$B$2</c:f><c:numCache><c:pt idx="0"><c:v>21</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:chart></c:chartSpace>');
  deck.file('ppt/notesSlides/notes.xml', `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${shape(2, '演讲者备注', 'body')}${shape(3, '27', 'sldNum')}</p:spTree></p:cSld></p:notes>`);
  await fixtureEdits(deck, '[Content_Types].xml', '</Types>',
    '<Override PartName="/ppt/notesSlides/notes.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>' +
    '<Override PartName="/ppt/charts/figure.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>');

  const edited = {
    xlsx: await workbook.generateAsync({ type: 'base64', compression: 'DEFLATE' }),
    pptx: await deck.generateAsync({ type: 'base64', compression: 'DEFLATE' }),
  };
  const result = await page.evaluate(async ({ samples, edited }) => {
    const { officeRevisionPatch } = await import('/src/lib/node-file-edits.ts');
    const { saveNodeFile, openNodeFile } = await import('/src/lib/node-files.ts');
    const { readOfficeIndex } = await import('/src/lib/office-index.ts');
    const { documentCopyText } = await import('/src/lib/document-copy.ts');
    const { decodeBytes, internAttachment, inlineVaultedAttachment, loadDocumentContent, loadAttachmentContent } =
      await import('/src/lib/attachment-vault.ts');
    const { placeTreeFile } = await import('/src/lib/canvas-files.ts');
    const { readFileToAttachment } = await import('/src/lib/attachments.ts');
    const graph = window.__store;
    const current = id => graph.getState().nodes.find(node => node.id === id).data.attachments[0];
    const results = {};
    for (const [format, data] of Object.entries(edited)) {
      const source = samples[format];
      const att = current(source.node);
      const alias = await placeTreeFile(source.canvasId, source.relative, { x: 0, y: 700 });
      if (current(alias.id).officeFileId !== att.id || current(alias.id).officeNodeId !== source.node) throw new Error('Lost shared file identity');
      const bytes = decodeBytes(data);
      const imported = await readFileToAttachment(new File([bytes], '测试.' + format.toUpperCase()));
      if (imported.type !== att.type || imported.content !== data) throw new Error('Imported bytes or MIME differ');
      const legacy = await internAttachment({ id: 'old-' + format, name: att.name, type: 'application/octet-stream', size: bytes.byteLength,
        opaqueFile: true, content: data, documentFrozen: true, treePath: source.relative });
      if (legacy.opaqueFile || !legacy.documentFrozen || legacy.treePath !== source.relative || legacy.type !== att.type
        || await loadDocumentContent(legacy) !== data) throw new Error('Legacy migration changed a file');
      const patch = await officeRevisionPatch(att, new Blob([bytes], { type: att.type }));
      await saveNodeFile(source.canvasId, source.node, att, data, () => {}, revision => {
        graph.getState().setAttachmentData(source.node, att.id, { ...patch, nodeFileRevision: revision });
      });
      const saved = current(source.node);
      if (await loadAttachmentContent(saved) !== source.base64) throw new Error('Import overwritten');
      const backup = await inlineVaultedAttachment(saved);
      if (backup.editedDocxContent !== data || await loadDocumentContent(await internAttachment(backup)) !== data) throw new Error('Backup lost a revision');
      const sibling = await openNodeFile(source.canvasId, alias.id, current(alias.id));
      if (sibling.path !== source.path || await loadDocumentContent(current(alias.id)) !== data) throw new Error('Shared content not synchronized');
      const index = await readOfficeIndex(format, await loadDocumentContent(saved));
      results[format] = { index, text: documentCopyText(saved), alias: alias.id };
    }
    await officeRevisionPatch(current(samples.pptx.node), new Blob([decodeBytes(edited.xlsx)]))
      .then(() => { throw new Error('Accepted a mismatched revision'); }, () => {});
    return results;
  }, { samples, edited });
  assert.deepEqual(await geometry([result.xlsx.alias, result.pptx.alias]), [landscape(800), presentation]);
  assert.equal(result.xlsx.index.sheets[0].cells[0].value, '本期合计');
  assert.equal(result.xlsx.index.sheets[0].cells[1].formula, '数据!B2*2');
  assert.equal(result.xlsx.index.sheets[0].cells[1].value, '42');
  assert.equal(result.xlsx.index.sheets[0].cells[2].value, undefined);
  assert.equal(result.xlsx.index.sheets[1].cells[0].value, '金额');
  assert.match(result.xlsx.text, /B3 =数据!B2\*2 42/);
  assert.equal(result.pptx.index.slides[0].objects.find(object => object.id === '12').text, '季度总结');
  assert.equal(result.pptx.index.slides[0].title, '季度总结');
  assert.equal(result.pptx.index.slides[0].notes, '演讲者备注');
  assert.deepEqual(result.pptx.index.slides[0].objects.find(object => object.id === '31').chart.series[0],
    { references: ['数据!$B$2'], cache: ['21'] });
  assert.match(result.pptx.text, /季度总结/);
  console.log('PASS worksheet order, addresses, formulas, cached results, slide IDs, notes, chart data and model text');

  for (const format of ['xlsx', 'pptx']) {
    const sample = samples[format];
    assert.equal((await readFile(sample.path)).toString('base64'), edited[format]);
    const moved = path.join(path.dirname(sample.path), 'moved.' + format);
    await rename(sample.path, moved);
    const ids = [sample.node, result[format].alias];
    await page.waitForFunction(({ ids, name }) => ids.every(id =>
      window.__store.getState().nodes.find(node => node.id === id).data.attachments[0].treePath === name),
    { ids, name: path.basename(moved) });
    await writeFile(moved + '.tmp', Buffer.from(sample.base64, 'base64'));
    await rename(moved + '.tmp', moved);
    await page.waitForFunction(({ ids, fileId }) => ids.every(id => {
      const file = window.__store.getState().nodes.find(node => node.id === id).data.attachments[0];
      return file.officeFileId === fileId && file.officeIndex.entries.length === 1 && file.editedText?.length < 10;
    }), { ids, fileId: sample.id });
  }
  const slots = await page.evaluate(async edited => {
    const { spawnContentNode, ingestFiles } = await import('/src/lib/content.ts');
    const { decodeBytes } = await import('/src/lib/attachment-vault.ts');
    const file = format => new File([decodeBytes(edited[format])], 'Import.' + format.toUpperCase());
    const state = () => window.__store.getState();
    const first = spawnContentNode('file', { x: 0, y: 1700 });
    state().setSelectionGeometry([first], { width: 475 });
    await ingestFiles(first, [file('xlsx'), file('pptx')]);
    const sibling = state().nodes.at(-1).id;
    const resized = spawnContentNode('file', { x: 0, y: 2600 });
    state().setSelectionGeometry([resized], { height: 310 });
    await ingestFiles(resized, [file('xlsx')]);
    return [first, sibling, resized];
  }, edited);
  assert.deepEqual(await geometry(slots), [landscape(475), presentation, [800, 310, false, 'landscape']]);
  console.log('PASS landscape sheets and square slides on creation, file tree and batch import, retaining manual sizes');
  assert.deepEqual(errors, []);
  assert.deepEqual(modelWrites, []);
  console.log('PASS native save, portable backup, legacy migration, shared identity, rename and external replacement without model requests');
} finally {
  await browser?.close();
  await server.close();
  await rm(root, { recursive: true, force: true });
}
