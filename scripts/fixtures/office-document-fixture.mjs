import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const escapeXml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// This deliberately small, independently authored package keeps the first
// equation on the first page. Real-engine tests edit it with pointer/keyboard
// input, then inspect the returned OOXML instead of trusting an editor event.
export async function createOfficeDocumentFixture(label = 'ORIGINAL', equation = 'x=1', { fraction = false, tables = false } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="${relationships}"><Relationship Id="rDocument" Type="${officeRelationships}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${relationships}">
<Relationship Id="rStyles" Type="${officeRelationships}/styles" Target="styles.xml"/>
<Relationship Id="rSettings" Type="${officeRelationships}/settings" Target="settings.xml"/>
</Relationships>`);
  zip.file('word/styles.xml', `<w:styles xmlns:w="${word}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`);
  zip.file('word/settings.xml', `<w:settings xmlns:w="${word}" xmlns:m="${math}"><m:mathPr><m:mathFont m:val="Cambria Math"/></m:mathPr></w:settings>`);
  const equationXml = fraction
    ? '<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num><m:r><m:t>α</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>'
    : `<m:r><m:t>${escapeXml(equation)}</m:t></m:r>`;
  const cell = (text, span = 1) => `<w:tc><w:tcPr><w:tcW w:w="${1800 * span}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const row = cells => `<w:tr><w:trPr><w:trHeight w:val="480" w:hRule="exact"/></w:trPr>${cells}</w:tr>`;
  const table = (layout, rows) => `<w:tbl><w:tblPr><w:tblW w:w="3600" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge => `<w:${edge} w:val="single" w:sz="8" w:color="000000"/>`).join('')}</w:tblBorders><w:tblLayout w:type="${layout}"/><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid>${rows.join('')}</w:tbl>`;
  const tablesXml = tables ? table('fixed', [row(cell('Fixed example', 2)), row(cell('A1') + cell('A2')), row(cell('B1') + cell('B2'))])
    + '<w:p><w:r><w:t>AutoFit example</w:t></w:r></w:p>'
    + table('autofit', [row(cell('C1') + cell('C2')), row(cell('D1') + cell('D2'))])
    + '<w:p><w:r><w:t>Document end.</w:t></w:r></w:p>' : '';
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${word}" xmlns:m="${math}"><w:body>
<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><m:oMath>${equationXml}</m:oMath></w:p>
<w:p><w:r><w:t>${escapeXml(label)} document fixture. Native equation editing stays inside this page.</w:t></w:r></w:p>
<w:p><w:r><w:t>Second paragraph. Saving must preserve ordinary text and an editable Office Math object.</w:t></w:r></w:p>
${tablesXml}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// Anonymous interaction examples only. These layouts do not copy a user's
// document, text, table geometry or equations into public CI artifacts.
export function createOfficeInteractionFixture() {
  return createOfficeDocumentFixture('INTERACTION', '', { fraction: true, tables: true });
}

export async function inspectOfficeDocument(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  assert.ok(zip.file('word/document.xml'), 'The saved result must be a real DOCX package');
  const source = await zip.file('word/document.xml').async('string');
  const errors = [];
  const xml = new DOMParser({ errorHandler: {
    warning: error => errors.push(error), error: error => errors.push(error), fatalError: error => errors.push(error),
  } }).parseFromString(source, 'application/xml');
  assert.deepEqual(errors, [], 'The saved Word XML must parse without recovery');
  const equations = Array.from(xml.getElementsByTagNameNS(math, 'oMath')).map(element =>
    Array.from(element.getElementsByTagNameNS(math, 't')).map(text => text.textContent).join(''));
  const text = Array.from(xml.getElementsByTagNameNS(word, 't')).map(element => element.textContent).join('\n');
  const structures = Object.fromEntries(['sSup', 'sSub', 'f', 'rad', 'm'].map(name =>
    [name, xml.getElementsByTagNameNS(math, name).length]));
  return { equations, structures, text, source };
}

export async function seedOfficeDocument(page, buffer, { attachmentId = 'office-file', nodeId = 'office-node' } = {}) {
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 90000 });
  await page.evaluate(({ content, size, attachmentId, nodeId }) => {
    const node = { id: nodeId, type: 'thought', position: { x: 65, y: 90 }, width: 1040, height: 850,
      style: { width: 1040, height: 850 }, dragHandle: '.drag-handle',
      data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
        attachments: [{ id: attachmentId, name: 'Equations.docx', content, size,
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
    window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, { content: buffer.toString('base64'), size: buffer.length, attachmentId, nodeId });
}

export async function readCommittedOfficeDocument(page, { nodeId = 'office-node', attachmentId = 'office-file' } = {}) {
  const base64 = await page.evaluate(async ({ nodeId, attachmentId }) => {
    const attachment = window.__store.getState().nodes.find(node => node.id === nodeId)?.data.attachments
      .find(item => item.id === attachmentId);
    if (!attachment) throw new Error('The fixture attachment was lost');
    const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
    // The product stores original and committed native revisions separately.
    return loadDocumentContent(attachment);
  }, { nodeId, attachmentId });
  return Buffer.from(base64, 'base64');
}

export async function alignOfficeCanvas(page) {
  // React Flow performs its initial fit only after the newly seeded node has
  // measured. Position the actual canvas after that work, never force-click an
  // editor control that is off screen.
  await page.waitForFunction(() => window.__rf?.getNodes().some(node => node.id === 'office-node'
    && node.measured?.width > 0 && node.measured?.height > 0));
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  });
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.react-flow__viewport');
    if (!viewport) return false;
    const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
    return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .1 && Math.abs(matrix.f) < .1;
  });
}
