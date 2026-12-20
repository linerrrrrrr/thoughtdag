// Reading previews and structural round trips for the staged Windows x64 converter.
// No application, installation, external service or user documents.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path, { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { digest } from '../runtime/embedded-office.mjs';
import { nativeCatalogDigest, readNativeCatalog, startNativeOffice } from '../runtime/native-office.mjs';
import { createEmbeddedFixture } from './fixtures/office-embedded-fixture.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';

const directory = path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native');
const output = path.resolve('local-tests/office-native/fidelity');
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const figure = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAHklEQVR4nGNQTX6tmvz66zzur/O4GVA4EAoihMIBAH9CGInzV3tzAAAAAElFTkSuQmCC', 'base64');
const report = { nativeCatalogDigest, platform: process.platform, arch: process.arch, node: process.version,
  mode: 'x2t PDF preview, open and export without interactive edits', previews: {}, files: {}, failures: [] };
const catalog = await readNativeCatalog(directory);
await mkdir(output, { recursive: true });

async function insert(z, file, marker, extra) {
  const text = await z.file(file).async('string');
  assert.ok(text.includes(marker), file);
  z.file(file, text.replace(marker, () => extra + marker));
}
const link = (kind, target) => `<Relationship Id="rId40" Type="${rel}/${kind}" Target="${target}"/>`;
const links = (kind, target) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${link(kind, target)}</Relationships>`;
async function workbook(z) {
  await insert(z, '[Content_Types].xml', '</Types>', `
    <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
    <Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
  await insert(z, 'xl/workbook.xml', '</sheets>', '<sheet name="Data" sheetId="2" r:id="rId40"/>');
  await insert(z, 'xl/_rels/workbook.xml.rels', '</Relationships>', link('worksheet', 'worksheets/sheet2.xml'));
  const sheet = rows => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}">${rows}</worksheet>`;
  z.file('xl/worksheets/sheet1.xml', sheet(`<sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>合计</t></is></c></row>
    <row r="2"><c r="A2"><f>SUM(Data!B1:B2)</f><v>42</v></c></row>
    </sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells><drawing r:id="rId40"/>`));
  z.file('xl/worksheets/sheet2.xml', sheet(`<sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>甲</t></is></c><c r="B1"><v>12</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>乙</t></is></c><c r="B2"><v>30</v></c></row>
    </sheetData>`));
  z.file('xl/worksheets/_rels/sheet1.xml.rels', links('drawing', '../drawings/drawing1.xml'));
  z.file('xl/drawings/_rels/drawing1.xml.rels', links('chart', '../charts/chart1.xml'));
  const chart = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  z.file('xl/drawings/drawing1.xml', `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="${chart}" xmlns:r="${rel}">
    <xdr:oneCellAnchor><xdr:from><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:ext cx="4200000" cy="2600000"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Sales"/>
    <xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
    <a:graphic><a:graphicData uri="${chart}"><c:chart r:id="rId40"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/>
    </xdr:oneCellAnchor></xdr:wsDr>`);
  const axis = (kind, id, cross, pos) => `<c:${kind}><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling>
    <c:axPos val="${pos}"/><c:crossAx val="${cross}"/></c:${kind}>`;
  z.file('xl/charts/chart1.xml', `<c:chartSpace xmlns:c="${chart}"><c:chart><c:plotArea>
    <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/>
    <c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f><c:strCache><c:ptCount val="2"/>
    <c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt></c:strCache></c:strRef></c:cat>
    <c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="2"/>
    <c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>30</c:v></c:pt></c:numCache></c:numRef></c:val>
    </c:ser><c:axId val="21"/><c:axId val="22"/></c:barChart>${axis('catAx',21,22,'b')}${axis('valAx',22,21,'l')}
    </c:plotArea></c:chart></c:chartSpace>`);
}

async function presentation(z) {
  const slide = 'ppt/slides/slide1.xml';
  await insert(z, '[Content_Types].xml', '</Types>', '<Default Extension="png" ContentType="image/png"/>');
  await insert(z, 'ppt/slides/_rels/slide1.xml.rels', '</Relationships>', link('image', '../media/sample.png'));
  z.file('ppt/media/sample.png', figure);
  await insert(z, slide, '<a:endParaRPr', '<a:r><a:t>季度汇报</a:t></a:r>');
  await insert(z, 'ppt/notesSlides/notesSlide1.xml', '<a:endParaRPr', '<a:r><a:t>演讲者备注：销售额 42</a:t></a:r>');
  await insert(z, 'ppt/slideMasters/slideMaster1.xml', '</p:spTree>', `<p:sp><p:nvSpPr>
    <p:cNvPr id="91" name="MasterFooter"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="400000" y="5700000"/><a:ext cx="3200000" cy="430000"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    <p:txBody><a:bodyPr/><a:p><a:r><a:t>母版标记</a:t></a:r></a:p></p:txBody></p:sp>`);
  await insert(z, slide, '</p:spTree>', `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Sample"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rId40"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr><a:xfrm><a:off x="100000" y="130000"/><a:ext cx="910000" cy="910000"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
  await insert(z, slide, '</p:sld>', `<p:transition spd="slow"><p:fade/></p:transition>
    <p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot">
    <p:childTnLst><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="2" dur="750" fill="hold"/>
    <p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst>
    </p:cTn></p:par></p:tnLst></p:timing>`);
}

// Follow relationships instead of assuming stable object IDs or ZIP filenames.
const elements = (node, tag) => Array.from(node?.getElementsByTagNameNS('*', tag) ?? []);
const find = (node, tag) => elements(node, tag)[0];
const attr = (node, key) => node?.getAttribute(key) ?? null;
const rid = (node, key = 'id') => node?.getAttributeNS(rel, key) || null;

async function inspect(bytes, format, record) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const xml = async file => {
    if (!file || !zip.file(file)) return null;
    const text = await zip.file(file).async('string');
    return new DOMParser({ errorHandler: error => { throw Error(file + ' ' + error); } }).parseFromString(text, 'application/xml');
  };
  async function related(file, type, id) {
    if (!file) return null;
    const refs = await xml(posix.join(posix.dirname(file), '_rels', posix.basename(file) + '.rels'));
    const entry = elements(refs, 'Relationship').find(item => attr(item, 'Type').endsWith('/' + type)
      && (id === undefined || (id && attr(item, 'Id') === id)));
    if (!entry || attr(entry, 'TargetMode') === 'External') return null;
    return posix.resolve('/', posix.dirname(file), attr(entry, 'Target')).slice(1);
  }
  function check(label, actual, expected) {
    const passed = isDeepStrictEqual(actual, expected);
    record[label] = { passed, actual: actual ?? null, expected };
    if (!passed) report.failures.push({ format, label, actual, expected });
  }

  if (format === 'xlsx') {
    const book = 'xl/workbook.xml';
    const sheets = elements(await xml(book), 'sheet');
    check('sheet order', sheets.map(s => attr(s, 'name')), ['Sheet1', 'Data']);
    const sheet = await related(book, 'worksheet', rid(sheets[0]));
    const source = await xml(await related(book, 'worksheet', rid(sheets[1])));
    const summary = await xml(sheet);
    const cell = (page, address) => elements(page, 'c').find(c => attr(c, 'r') === address);
    const v = (page, address) => find(cell(page, address), 'v')?.textContent;
    check('chart data cells', ['B1', 'B2'].map(address => v(source, address)), ['12', '30']);
    check('cross-sheet formula', find(cell(summary, 'A2'), 'f')?.textContent, 'SUM(Data!B1:B2)');
    check('stored result', v(summary, 'A2'), '42');
    check('merge', attr(find(summary, 'mergeCell'), 'ref'), 'A1:B1');
    const drawing = await related(sheet, 'drawing', rid(find(summary, 'drawing')));
    const chart = await xml(await related(drawing, 'chart', rid(find(await xml(drawing), 'chart'))));
    const series = find(find(chart, 'barChart'), 'ser');
    check('chart category source', find(find(series, 'cat'), 'f')?.textContent, 'Data!$A$1:$A$2');
    check('chart value source', find(find(series, 'val'), 'f')?.textContent, 'Data!$B$1:$B$2');
    check('chart data cache', elements(series, 'pt').map(pt => find(pt, 'v')?.textContent), ['甲', '乙', '12', '30']);
  } else {
    const deck = 'ppt/presentation.xml';
    const slide = await related(deck, 'slide', rid(find(await xml(deck), 'sldId')));
    const content = await xml(slide);
    const notes = await xml(await related(slide, 'notesSlide'));
    const layout = await related(slide, 'slideLayout');
    const master = await xml(await related(layout, 'slideMaster'));
    const runs = doc => elements(doc, 't').map(t => t.textContent).join('');
    check('slide title', runs(content), '季度汇报');
    check('speaker notes', runs(notes).includes('演讲者备注：销售额 42'), true);
    check('master via layout', runs(master).includes('母版标记'), true);
    check('master layout count', elements(master, 'sldLayoutId').length, 11);
    check('fade transition', !!find(find(content, 'transition'), 'fade'), true);
    const image = find(content, 'pic');
    const effect = find(find(content, 'timing'), 'animEffect');
    check('animation', [attr(effect, 'transition'), attr(effect, 'filter'), attr(find(effect, 'cTn'), 'dur')], ['in', 'fade', '750']);
    const pictureId = attr(find(image, 'cNvPr'), 'id');
    check('animation target', !!pictureId && attr(find(effect, 'spTgt'), 'spid') === pictureId, true);
    const transform = find(image, 'xfrm');
    const offset = find(transform, 'off'), size = find(transform, 'ext');
    check('picture geometry', [attr(offset, 'x'), attr(offset, 'y'), attr(size, 'cx'), attr(size, 'cy')],
      ['100000', '130000', '910000', '910000']);
    const path = await related(slide, 'image', rid(find(image, 'blip'), 'embed'));
    const png = path && zip.file(path);
    check('image relationship', !!png, true);
    const pixels = buffer => {
      const image = pngPixels(buffer);
      return { width: image.width, height: image.height,
        rgb: Array.from({ length: 16 }, (_, i) => image.color(i % 4, Math.floor(i / 4))).flat() };
    };
    check('picture pixels', png ? pixels(await png.async('nodebuffer')) : null, pixels(figure));
  }
}

// A PDF with missing glyphs can still be valid and have the right page count.
// Read the first projection before any editor has opened the document.
async function checkPreview(format, bytes, expected) {
  const { content } = await host.convert({ action: 'pdf', format, bytes });
  const task = getDocument({ data: new Uint8Array(Buffer.from(content, 'base64')) });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      // The fraction uses mathematical italic code points for its numerator and denominator.
      pages.push(items.map(item => item.str).join('').normalize('NFKC').replace(/\s+/g, ''));
    }
    const missing = expected.filter(text => !pages.some(page => page.includes(text)));
    report.previews[format] = { pages: doc.numPages, missing };
    if (missing.length) report.failures.push({ format, label: 'PDF preview', missing });
    else console.log(format, 'PDF preview text passed');
  } finally {
    await task.destroy();
  }
}

const host = await startNativeOffice(directory, 'http://127.0.0.1:5173');
try {
  await checkPreview('docx', await createEmbeddedFixture(), [
    '研究记录', '内部校样', 'αb', 'INTERACTION', '第一章实验记录', '重点结论', '正文结束。',
  ]);
  for (const [format, populate] of [['xlsx', workbook], ['pptx', presentation]]) {
    const file = report.files[format] = { input: {}, output: {} };
    try {
      const template = 'converter/empty/en-US/new.' + format;
      const blank = await readFile(path.join(directory, template));
      assert.equal(digest(blank), catalog.get(template));
      const zip = await JSZip.loadAsync(blank, { checkCRC32: true });
      await populate(zip);
      zip.forEach((_, entry) => { entry.date = new Date('2026-01-01T00:00:00Z'); });
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      file.sourceSha256 = digest(bytes);
      const start = report.failures.length;
      await inspect(bytes, format, file.input);
      assert.equal(report.failures.length, start, 'Invalid source fixture');
      await checkPreview(format, bytes, format === 'xlsx' ? ['合计', '42', '甲', '乙'] : ['季度汇报', '母版标记']);
      const { content: binary, media } = await host.convert({ action: 'open', format, bytes });
      const { content } = await host.convert({ action: 'export', format, binary, media });
      const exported = Buffer.from(content, 'base64');
      file.exportSha256 = digest(exported);
      await inspect(exported, format, file.output);
      const checked = Object.values(file.output);
      file.passed = checked.filter(r => r.passed).length;
      file.total = checked.length;
      console.log(format, file.passed + '/' + file.total, 'round-trip checks passed');
    } catch (error) {
      report.failures.push({ format, error: error.message });
    }
  }
} finally {
  await host.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
if (report.failures.length) {
  console.error(report.failures);
  process.exitCode = 1;
}
