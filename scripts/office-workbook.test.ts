import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { workbookInfo, workbookSheetContent } from '../src/lib/office-workbook.ts';

const { DOMParser, XMLSerializer } = new JSDOM().window;
Object.assign(globalThis, { DOMParser, XMLSerializer });

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const part = 'xl/workbook.xml';
const formula = '<worksheet xmlns="' + ns + '"><sheetData><row><c><f>Data!A1+1</f><v>42</v></c></row></sheetData></worksheet>';
async function workbook(xml: string | Buffer) {
  const zip = new JSZip();
  const options = { date: new Date('2000-01-01T00:00:00Z'), createFolders: false };
  zip.file(part, xml, options);
  zip.file('xl/worksheets/sheet1.xml', formula, options);
  zip.file('xl/worksheets/sheet2.xml', '<worksheet xmlns="' + ns + '"><sheetData/></worksheet>', options);
  return zip.generateAsync({ type: 'base64' });
}

test('visible tabs retain their workbook positions, IDs and decoded names', async () => {
  const content = await workbook(`<x:workbook xmlns:x="${ns}">
    <x:bookViews><x:workbookView activeTab="3"/><x:workbookView activeTab="2"/></x:bookViews>
    <x:sheets>
      <x:sheet sheetId="1" name="Internal" state="hidden"/>
      <x:sheet sheetId="8" name="收入 &amp; 支出 &#x1F4CA;"/>
      <x:sheet sheetId="2" name="Data" state="veryHidden"/>
      <x:sheet sheetId="6" name="Summary" state="visible"/>
    </x:sheets>
  </x:workbook>`);
  const { sheets, active, needsActivation } = await workbookInfo(content);
  assert.equal(needsActivation, false);
  assert.deepEqual(sheets, [{ id: '8', index: 1, title: '收入 & 支出 📊' }, { id: '6', index: 3, title: 'Summary' }]);
  assert.deepEqual(active, sheets[1]);
  assert.equal(await workbookSheetContent(content, active), content);
  await assert.rejects(workbookSheetContent(content, { id: '2', index: 2, title: 'Data' }));
  await assert.rejects(workbookSheetContent(content, { ...active, index: 1 }));
  const preview = await workbookSheetContent(content, sheets[0]);
  assert.deepEqual((await workbookInfo(preview)).active, sheets[0]);
  assert.deepEqual((await workbookInfo(content)).active, active);
  const zip = await JSZip.loadAsync(preview, { base64: true, checkCRC32: true });
  const xml = await zip.file(part)!.async('string');
  assert.match(xml, /activeTab="1".*activeTab="2"/);
  assert.match(xml, /state="veryHidden"/);
  assert.equal(await zip.file('xl/worksheets/sheet1.xml')!.async('string'), formula);
  assert.equal(zip.file(part)!.date.toISOString(), '2000-01-01T00:00:00.000Z');
  assert.equal(zip.files['xl/'], undefined);
  assert.equal(await workbookSheetContent(content, sheets[0]), preview);
});

test('missing or empty bookViews can gain a first view in the correct namespace and schema order', async () => {
  for (const views of ['', '<bookViews/>', '<bookViews><workbookView/></bookViews>']) {
    const xml = `<workbook xmlns="${ns}"><workbookPr/>${views}<sheets>
      <sheet name="原始表" sheetId="12"/><sheet name="Data" sheetId="7"/>
    </sheets></workbook>`;
    const content = await workbook(Buffer.from('\uFEFF' + xml, 'utf16le'));
    const { active, sheets, needsActivation } = await workbookInfo(content);
    assert.equal(needsActivation, false);
    assert.equal(active.title, '原始表');
    const preview = await workbookSheetContent(content, sheets[1]);
    const zip = await JSZip.loadAsync(preview, { base64: true });
    const doc = new DOMParser().parseFromString(await zip.file(part)!.async('string'), 'application/xml');
    assert.deepEqual(Array.from(doc.documentElement.children, el => el.localName), ['workbookPr', 'bookViews', 'sheets']);
    assert.equal(doc.getElementsByTagNameNS(ns, 'workbookView').length, 1);
    assert.deepEqual((await workbookInfo(preview)).active, sheets[1]);
  }
});

test('only an invalid or hidden active tab needs a projected copy for the initial preview', async () => {
  for (const tab of ['0', '1', '2', '-1', 'invalid', '']) {
    const content = await workbook(`<workbook xmlns="${ns}"><bookViews><workbookView activeTab="${tab}"/></bookViews>
      <sheets><sheet name="Hidden" state="hidden" sheetId="2"/><sheet name="Data" sheetId="4"/></sheets></workbook>`);
    const { active, needsActivation } = await workbookInfo(content);
    assert.equal(active.index, 1);
    assert.equal(needsActivation, tab !== '1');
    const preview = await workbookSheetContent(content, active);
    assert.equal(preview !== content, needsActivation);
    assert.equal((await workbookInfo(preview)).needsActivation, false);
  }
});

test('unsafe or empty metadata is rejected', async () => {
  for (const xml of ['<workbook>', '<workbook><sheets/></workbook>',
    '<!DOCTYPE workbook><workbook><sheets><sheet name="Data" sheetId="4"/></sheets></workbook>',
    '<workbook><sheets><sheet name="Internal" state="veryHidden" sheetId="2"/></sheets></workbook>']) {
    await assert.rejects(workbookInfo(await workbook(xml)));
  }
});
