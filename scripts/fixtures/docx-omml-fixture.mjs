import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { createSuperdocFixture } from './superdoc-fixture.mjs';

export const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const OPAQUE_NS = 'urn:thoughtdag:omml:fixture';
const declarations = `xmlns:m="${OMML_NS}" xmlns:w="${WORD_NS}" xmlns:mc="${MC_NS}" xmlns:fixture="${OPAQUE_NS}"`;
const run = text => `<m:r><m:t>${text}</m:t></m:r>`;
const inline = content => `<m:oMath ${declarations}>${content}</m:oMath>`;
const block = content => `<m:oMathPara ${declarations}><m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr><m:oMath>${content}</m:oMath></m:oMathPara>`;
const script = (kind, slot) => inline(`<m:${kind}><m:e>${run('x')}</m:e><m:${slot}>${run('2')}</m:${slot}></m:${kind}>`);

export const SAME_TEXT_SUP = script('sSup', 'sup');
export const SAME_TEXT_SUB = script('sSub', 'sub');

// Independent OOXML constants are the oracle. They are deliberately not
// constructed with the application's parser, templates or serializer.
export const OMML_CASES = [
  { id: 'same-text-script', placement: 'inline', xml: SAME_TEXT_SUP },
  ...['bar', 'noBar', 'skw', 'lin'].map(type => ({
    id: 'fraction-' + type, placement: 'inline',
    xml: inline(`<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`),
  })),
  { id: 'sub-sup', placement: 'inline', xml: inline(`<m:sSubSup><m:sSubSupPr><m:alnScr m:val="0"/></m:sSubSupPr><m:e>${run('A')}</m:e><m:sub>${run('i')}</m:sub><m:sup>${run('j')}</m:sup></m:sSubSup>`) },
  { id: 'left-scripts', placement: 'inline', xml: inline(`<m:sPre><m:sub>${run('6')}</m:sub><m:sup>${run('12')}</m:sup><m:e>${run('C')}</m:e></m:sPre>`) },
  { id: 'root', placement: 'inline', xml: inline(`<m:rad><m:radPr><m:degHide m:val="0"/></m:radPr><m:deg>${run('3')}</m:deg><m:e><m:f><m:num>${run('p')}</m:num><m:den>${run('q')}</m:den></m:f></m:e></m:rad>`) },
  { id: 'hidden-root-degree', placement: 'inline', xml: inline(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run('z')}</m:e></m:rad>`) },
  { id: 'matrix', placement: 'display', xml: block(`<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/><m:grow m:val="1"/></m:dPr><m:e><m:m><m:mPr><m:baseJc m:val="center"/><m:plcHide m:val="0"/><m:rSpRule m:val="4"/><m:cGpRule m:val="3"/><m:rSp m:val="120"/><m:cGp m:val="90"/><m:mcs><m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="left"/></m:mcPr></m:mc><m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="right"/></m:mcPr></m:mc></m:mcs></m:mPr><m:mr><m:e>${run('a')}</m:e><m:e>${run('b')}</m:e></m:mr><m:mr><m:e>${run('c')}</m:e><m:e/></m:mr></m:m></m:e></m:d>`) },
  { id: 'sum', placement: 'inline', xml: inline(`<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/><m:grow m:val="1"/><m:subHide m:val="0"/><m:supHide m:val="0"/></m:naryPr><m:sub>${run('i=1')}</m:sub><m:sup>${run('n')}</m:sup><m:e><m:sSub><m:e>${run('a')}</m:e><m:sub>${run('i')}</m:sub></m:sSub></m:e></m:nary>`) },
  { id: 'integral', placement: 'inline', xml: inline(`<m:nary><m:naryPr><m:chr m:val="∫"/><m:limLoc m:val="subSup"/><m:grow m:val="0"/><m:subHide m:val="1"/><m:supHide m:val="1"/></m:naryPr><m:sub/><m:sup/><m:e>${run('f(x) dx')}</m:e></m:nary>`) },
  { id: 'delimiters', placement: 'inline', xml: inline(`<m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val="|"/><m:endChr m:val=""/><m:grow m:val="1"/><m:shp m:val="centered"/></m:dPr><m:e>${run('x')}</m:e><m:e>${run('x&gt;0')}</m:e></m:d>`) },
  { id: 'run-formatting', placement: 'inline', xml: inline('<m:r><m:rPr><m:sty m:val="p"/><m:nor/></m:rPr><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:b/><w:color w:val="315A7D"/><w:sz w:val="28"/><w:lang w:val="en-US"/></w:rPr><m:t xml:space="preserve"> alpha &amp; beta </m:t></m:r>') },
  { id: 'opaque', placement: 'inline', xml: inline(`<m:box><m:boxPr><m:opEmu m:val="1"/><m:noBreak m:val="1"/><m:ctrlPr><w:rPr><w:color w:val="7A315B"/></w:rPr></m:ctrlPr></m:boxPr><m:e>${run('opaque')}<fixture:retained fixture:kind="unsupported" mc:Ignorable="fixture"><fixture:payload xml:space="preserve"> x &amp; y </fixture:payload></fixture:retained></m:e></m:box>`) },
  { id: 'complex', placement: 'display', xml: block(`<m:eqArr><m:eqArrPr><m:baseJc m:val="top"/><m:maxDist m:val="1"/><m:rSpRule m:val="4"/><m:rSp m:val="180"/><m:ctrlPr><w:rPr><w:sz w:val="24"/></w:rPr></m:ctrlPr></m:eqArrPr><m:e><m:argPr><m:argSz m:val="0"/></m:argPr><m:func><m:fName><m:limLow><m:e>${run('lim')}</m:e><m:lim>${run('x→0')}</m:lim></m:limLow></m:fName><m:e><m:f><m:num><m:acc><m:accPr><m:chr m:val="̂"/></m:accPr><m:e>${run('f')}</m:e></m:acc></m:num><m:den>${run('x')}</m:den></m:f></m:e></m:func></m:e><m:e><m:groupChr><m:groupChrPr><m:chr m:val="⏟"/><m:pos m:val="bot"/><m:vertJc m:val="top"/></m:groupChrPr><m:e><m:borderBox><m:borderBoxPr><m:hideTop m:val="1"/><m:strikeH m:val="1"/></m:borderBoxPr><m:e><m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${run('v')}</m:e></m:bar></m:e></m:borderBox><m:phant><m:phantPr><m:show m:val="0"/><m:zeroWid m:val="1"/><m:zeroAsc m:val="0"/></m:phantPr><m:e>${run('hidden')}</m:e></m:phant></m:e></m:groupChr></m:e></m:eqArr>`) },
  { id: 'multiple-display', placement: 'display', xml: `<m:oMathPara ${declarations}><m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr><m:oMath>${run('u=1')}</m:oMath><m:oMath>${run('v=2')}</m:oMath></m:oMathPara>` },
];

export const MATH_SETTINGS_XML = `<m:mathPr xmlns:m="${OMML_NS}"><m:mathFont m:val="Cambria Math"/><m:brkBin m:val="after"/><m:brkBinSub m:val="+-"/><m:smallFrac m:val="0"/><m:dispDef/><m:defJc m:val="left"/><m:preSp m:val="120"/><m:postSp m:val="160"/><m:wrapIndent m:val="720"/><m:intLim m:val="subSup"/><m:naryLim m:val="undOvr"/></m:mathPr>`;

export function parseFixtureXml(source) {
  const errors = [];
  const document = new DOMParser({ errorHandler: {
    warning: error => errors.push(error), error: error => errors.push(error), fatalError: error => errors.push(error),
  } }).parseFromString(source, 'application/xml');
  assert.deepEqual(errors, [], 'The independent fixture XML must parse without recovery');
  assert.ok(document.documentElement, 'The fixture XML needs a root element');
  return document;
}

function expandedName(node) { return `{${node.namespaceURI ?? ''}}${node.localName ?? node.nodeName}`; }

/** XML namespace prefixes and attribute order are not document semantics.
 * Text whitespace, unknown content, attribute values and child order are. */
export function canonicalXml(source) {
  const root = typeof source === 'string' ? parseFixtureXml(source).documentElement : source;
  const visit = node => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      if (!node.data.trim() && node.parentNode?.localName !== 't'
        && node.parentNode?.getAttributeNS(XML_NS, 'space') !== 'preserve') return null;
      return node.data;
    }
    if (node.nodeType !== 1) return null;
    const attributes = Array.from(node.attributes).filter(attr => attr.namespaceURI !== XMLNS_NS)
      .map(attr => [expandedName(attr), attr.value]).sort(([left], [right]) => left.localeCompare(right));
    return { name: expandedName(node), attributes, children: Array.from(node.childNodes).map(visit).filter(child => child !== null) };
  };
  return visit(root);
}

function equationRoots(document) {
  const equations = [];
  const visit = node => {
    if (node.nodeType !== 1) return;
    if (node.namespaceURI === OMML_NS && ['oMath', 'oMathPara'].includes(node.localName)) {
      equations.push(node);
      return;
    }
    for (const child of Array.from(node.childNodes)) visit(child);
  };
  visit(document.documentElement);
  return equations;
}

export async function snapshotDocxMath(buffer) {
  const archive = await JSZip.loadAsync(buffer);
  const stories = {};
  for (const name of Object.keys(archive.files).filter(name => /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name)).sort()) {
    const roots = equationRoots(parseFixtureXml(await archive.file(name).async('string')));
    stories[name] = roots.map(root => ({ xml: new XMLSerializer().serializeToString(root), tree: canonicalXml(root) }));
  }
  const settings = archive.file('word/settings.xml');
  const mathPr = settings && parseFixtureXml(await settings.async('string')).getElementsByTagNameNS(OMML_NS, 'mathPr')[0];
  return { stories, mathProperties: mathPr ? canonicalXml(mathPr) : null };
}

export function assertMathSnapshotEqual(actual, expected, { except = [] } = {}) {
  assert.deepEqual(Object.keys(actual.stories), Object.keys(expected.stories), 'Math story parts must remain present');
  for (const [part, equations] of Object.entries(expected.stories)) {
    assert.equal(actual.stories[part].length, equations.length, `${part}: preserve the number of complete equations`);
    for (let index = 0; index < equations.length; index++) {
      if (except.some(item => item.part === part && item.index === index)) continue;
      assert.deepEqual(actual.stories[part][index].tree, equations[index].tree, `${part}: preserve equation ${index}`);
    }
  }
  assert.deepEqual(actual.mathProperties, expected.mathProperties, 'Preserve document-level math properties');
}

function importElement(document, xml) { return document.importNode(parseFixtureXml(xml).documentElement, true); }
function paragraph(document, text) {
  const node = document.createElementNS(WORD_NS, 'w:p');
  const run = document.createElementNS(WORD_NS, 'w:r');
  const value = document.createElementNS(WORD_NS, 'w:t');
  value.setAttributeNS(XML_NS, 'xml:space', 'preserve');
  value.appendChild(document.createTextNode(text)); run.appendChild(value); node.appendChild(run);
  return node;
}

export async function createDocxOmmlFixture({ cjk = false, storyMath = true, copies = 0 } = {}) {
  const { buffer, image } = await createSuperdocFixture(cjk ? 'OMML-CJK' : 'OMML');
  const archive = await JSZip.loadAsync(buffer);
  const document = parseFixtureXml(await archive.file('word/document.xml').async('string'));
  const body = document.getElementsByTagNameNS(WORD_NS, 'body')[0];
  const before = body.firstChild;
  const insert = node => body.insertBefore(node, before);
  insert(paragraph(document, cjk ? '中文 公式编辑验收 mixed content.' : 'Native equation editing acceptance.'));
  for (const fixture of OMML_CASES) {
    const label = paragraph(document, `OMML ${fixture.id}: `);
    if (fixture.placement === 'inline') {
      label.appendChild(importElement(document, fixture.xml));
      const suffix = paragraph(document, ` : END ${fixture.id}`).firstChild;
      label.appendChild(suffix);
      insert(label);
    } else {
      insert(label);
      const display = paragraph(document, '');
      display.removeChild(display.firstChild);
      display.appendChild(importElement(document, fixture.xml));
      insert(display);
    }
  }
  for (let index = 0; index < copies; index++) {
    const repeated = paragraph(document, `Distant equation ${index + 1}: `);
    repeated.appendChild(importElement(document, SAME_TEXT_SUP));
    insert(repeated);
  }
  archive.file('word/document.xml', new XMLSerializer().serializeToString(document));
  const settings = parseFixtureXml(await archive.file('word/settings.xml').async('string'));
  for (const previous of Array.from(settings.getElementsByTagNameNS(OMML_NS, 'mathPr'))) previous.parentNode.removeChild(previous);
  settings.documentElement.appendChild(importElement(settings, MATH_SETTINGS_XML));
  archive.file('word/settings.xml', new XMLSerializer().serializeToString(settings));
  if (storyMath) {
    for (const [pattern, text] of [[/^word\/header\d+\.xml$/, 'headerMath'], [/^word\/footer\d+\.xml$/, 'footerMath']]) {
      const part = Object.keys(archive.files).find(name => pattern.test(name));
      assert.ok(part, 'The shared fidelity fixture supplies header and footer parts');
      const story = parseFixtureXml(await archive.file(part).async('string'));
      const extra = paragraph(story, '');
      extra.removeChild(extra.firstChild);
      extra.appendChild(importElement(story, inline(run(text))));
      story.documentElement.appendChild(extra);
      archive.file(part, new XMLSerializer().serializeToString(story));
    }
  }
  return { buffer: await archive.generateAsync({ type: 'nodebuffer' }), image, cases: OMML_CASES,
    expectedBodyEquations: OMML_CASES.length + copies };
}
