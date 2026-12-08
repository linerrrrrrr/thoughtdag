import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import {
  OMML_CASES, OMML_NS, WORD_NS, SAME_TEXT_SUB, SAME_TEXT_SUP,
  canonicalXml, parseFixtureXml,
} from './fixtures/docx-omml-fixture.mjs';

// A malformed XML document fails here just as the browser's parsererror root
// fails production validation; valid trees use an independent DOM library.
globalThis.DOMParser = class extends DOMParser {
  constructor() { super({ errorHandler: {
    warning(error) { throw new Error(error); }, error(error) { throw new Error(error); }, fatalError(error) { throw new Error(error); },
  } }); }
};
globalThis.XMLSerializer = XMLSerializer;
const bundle = await build({ entryPoints: ['src/lib/docx-omml.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const model = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const { parseOmml, serializeOmml, createOmml, ommlPlacement, setOmmlPlacement, ommlFields,
  setOmmlField, insertOmmlTemplate, removeOmmlStructure, ommlStructure, setOmmlProperty,
  resizeOmmlMatrix, ommlMathML, ommlPreview, OMML_TEMPLATES } = model;
const fixture = id => OMML_CASES.find(item => item.id === id).xml;
const element = (root, localName, namespace = OMML_NS) => root.getElementsByTagNameNS(namespace, localName)[0];
const all = (root, localName, namespace = OMML_NS) => Array.from(root.getElementsByTagNameNS(namespace, localName));
const tree = draft => canonicalXml(serializeOmml(draft));
const fields = (draft, role) => ommlFields(draft).filter(field => !role || field.role === role);
const expectedTextChange = (xml, oldText, value) => {
  const document = parseFixtureXml(xml);
  const leaf = all(document, 't').find(item => item.textContent === oldText);
  assert.ok(leaf, 'The independent expected fixture has the target text');
  leaf.textContent = value;
  if (/^\s|\s$/.test(value)) leaf.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  return canonicalXml(document.documentElement);
};
const failures = [];
let checks = 0;
function check(name, action) {
  try { action(); checks++; console.log('PASS', name); }
  catch (error) { failures.push({ name, error }); console.error('FAIL', name, error); }
}

check('all imported structures survive an unchanged model round trip', () => {
  for (const sample of OMML_CASES) {
    const draft = parseOmml(sample.xml);
    assert.deepEqual(tree(draft), canonicalXml(sample.xml), sample.id);
    assert.equal(ommlPlacement(draft), sample.placement, sample.id);
    const preview = parseFixtureXml(ommlMathML(draft)).documentElement;
    assert.equal(preview.namespaceURI, 'http://www.w3.org/1998/Math/MathML');
    assert.equal(preview.localName, 'math');
  }
});

check('ordinary equation previews exactly retain the complete projection and source', () => {
  for (const sample of OMML_CASES) {
    const draft = parseOmml(sample.xml), active = fields(draft)[0]?.id;
    const before = serializeOmml(draft), preview = ommlPreview(draft, active);
    assert.equal(preview.simplified, false, sample.id);
    assert.equal(preview.mathml, ommlMathML(draft, active), sample.id);
    assert.equal(new XMLSerializer().serializeToString(draft.root), before, 'Preview does not rewrite the imported equation');
  }
});

check('a maximum-length edited field uses a bounded preview while remaining fully editable', () => {
  const draft = createOmml('inline', 'x'.repeat(32_768)), selected = fields(draft)[0];
  const before = serializeOmml(draft), preview = ommlPreview(draft, selected.id);
  assert.equal(preview.simplified, true);
  const rendered = parseFixtureXml(preview.mathml), tokens = all(rendered, 'mtext', 'http://www.w3.org/1998/Math/MathML');
  assert.equal(rendered.getElementsByTagName('*').length, 2, 'Only math and one mtext are created, not one token per character');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].textContent.length, 512, 'The displayed field and ellipsis fit the text budget');
  assert.ok(tokens[0].textContent.endsWith('…'));
  assert.equal(tokens[0].getAttribute('data-omml-field'), selected.id);
  assert.equal(tokens[0].getAttribute('data-omml-active'), 'true');
  assert.equal(fields(draft)[0].value.length, 32_768, 'The full source field remains available for editing');
  assert.equal(new XMLSerializer().serializeToString(draft.root), before);
  const shortened = setOmmlField(draft, selected.id, 'x+1');
  assert.deepEqual(ommlPreview(shortened, selected.id), { mathml: ommlMathML(shortened, selected.id), simplified: false },
    'A new smaller immutable draft regains its complete preview');
  assert.equal(fields(draft)[0].value.length, 32_768, 'The earlier large draft is retained for undo');
});

check('an imported field above the editing text limit previews safely without splitting a surrogate pair', () => {
  const prefix = '<img onerror="bad()"> & ';
  const value = prefix + 'x'.repeat(510 - prefix.length) + '😀' + 'z'.repeat(65_536);
  const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const source = `<m:oMath xmlns:m="${OMML_NS}"><m:r><m:t>${escaped}</m:t></m:r></m:oMath>`;
  const draft = parseOmml(source), selected = fields(draft)[0], before = serializeOmml(draft);
  const preview = ommlPreview(draft, selected.id);
  assert.equal(preview.simplified, true);
  const rendered = parseFixtureXml(preview.mathml);
  assert.equal(rendered.getElementsByTagName('*').length, 2);
  assert.equal(rendered.getElementsByTagName('img').length, 0, 'The summary remains escaped text');
  assert.equal(rendered.documentElement.textContent, value.slice(0, 510) + '…');
  assert.ok(rendered.documentElement.textContent.length <= 512);
  assert.equal(fields(draft)[0].value, value, 'The imported field is not truncated in the model');
  assert.equal(new XMLSerializer().serializeToString(draft.root), before);
});

check('large field counts retain all fields and preview the selected field in a single bounded token', () => {
  const source = `<m:oMathPara xmlns:m="${OMML_NS}"><m:oMath>${'<m:r><m:t/></m:r>'.repeat(1_100)}</m:oMath></m:oMathPara>`;
  const draft = parseOmml(source), originalFields = fields(draft), selected = originalFields.at(-1);
  const before = serializeOmml(draft), preview = ommlPreview(draft, selected.id);
  assert.equal(preview.simplified, true, 'Empty text still respects the element budget');
  const rendered = parseFixtureXml(preview.mathml), token = element(rendered, 'mtext', 'http://www.w3.org/1998/Math/MathML');
  assert.equal(rendered.getElementsByTagName('*').length, 2);
  assert.equal(rendered.documentElement.getAttribute('display'), 'block');
  assert.equal(token.getAttribute('data-omml-field'), selected.id, 'Selection beyond the preflight limit is still editable');
  assert.equal(token.getAttribute('data-omml-active'), 'true');
  assert.equal(token.getAttribute('data-omml-empty'), 'true');
  assert.equal(token.textContent, '□…');
  assert.equal(fields(draft).length, 1_100);
  assert.equal(new XMLSerializer().serializeToString(draft.root), before);
  const fallback = parseFixtureXml(ommlPreview(draft, 'missing').mathml);
  assert.equal(element(fallback, 'mtext', 'http://www.w3.org/1998/Math/MathML').getAttribute('data-omml-field'), originalFields[0].id);
  const changed = setOmmlField(draft, selected.id, 'edited');
  assert.equal(parseFixtureXml(ommlPreview(changed, selected.id).mathml).documentElement.textContent, 'edited…');
  assert.equal(fields(changed).length, 1_100);
  assert.ok(fields(draft).every(field => field.value === ''), 'Editing retains every earlier field and the original draft');
});

check('one numerator edit changes one leaf and preserves the source draft', () => {
  const xml = fixture('fraction-bar'), draft = parseOmml(xml);
  const numerator = fields(draft, 'numerator')[0];
  assert.ok(numerator && fields(draft, 'denominator')[0]);
  const changed = setOmmlField(draft, numerator.id, 'n+1');
  assert.notStrictEqual(changed, draft);
  assert.deepEqual(tree(changed), expectedTextChange(xml, 'a', 'n+1'));
  assert.deepEqual(tree(draft), canonicalXml(xml));
  assert.strictEqual(setOmmlField(draft, numerator.id, numerator.value), draft);
});

check('all four fraction previews use MathML Core while retaining OMML and editable operands', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const children = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
  for (const type of ['bar', 'noBar', 'skw', 'lin']) {
    const source = fixture('fraction-' + type), draft = parseOmml(source);
    const numerator = fields(draft, 'numerator')[0], denominator = fields(draft, 'denominator')[0];
    const preview = parseFixtureXml(ommlMathML(draft, numerator.id));
    const fractions = all(preview, 'mfrac', mathml), superscripts = all(preview, 'msup', mathml), subscripts = all(preview, 'msub', mathml);
    assert.equal(fractions.length, ['bar', 'noBar'].includes(type) ? 1 : 0, type);
    assert.equal(superscripts.length, type === 'skw' ? 1 : 0, type);
    assert.equal(subscripts.length, type === 'skw' ? 1 : 0, type);
    if (fractions.length) {
      assert.equal(children(fractions[0]).length, 2, 'A stacked fraction has exactly two operands');
      assert.equal(fractions[0].getAttribute('linethickness') || '', type === 'noBar' ? '0' : '');
      assert.equal(fractions[0].hasAttribute('bevelled'), false);
    }
    if (type === 'skw') {
      for (const [script, field] of [[superscripts[0], numerator], [subscripts[0], denominator]]) {
        assert.equal(children(script).length, 2, 'A skewed operand uses valid script arity');
        assert.equal(children(script)[0].localName, 'mrow');
        assert.equal(children(script)[0].textContent, '', 'The script base has no duplicate operand');
        assert.equal(children(script)[1].textContent, field.value);
      }
    }
    const slashes = all(preview, 'mo', mathml).filter(node => node.textContent === '/');
    assert.equal(slashes.length, ['lin', 'skw'].includes(type) ? 1 : 0, type);
    const marked = all(preview, 'mrow', mathml).filter(node => node.hasAttribute('data-omml-field'));
    assert.deepEqual(marked.map(node => node.getAttribute('data-omml-field')), [numerator.id, denominator.id]);
    assert.equal(marked[0].getAttribute('data-omml-active'), 'true');
    assert.deepEqual(tree(draft), canonicalXml(source), 'A preview never rewrites the persisted fraction type');
  }
});

check('foreign opaque trees stay intact and are never offered as editable leaves', () => {
  const xml = fixture('opaque'), draft = parseOmml(xml);
  assert.deepEqual(fields(draft).map(field => field.value), ['opaque']);
  const changed = setOmmlField(draft, fields(draft)[0].id, 'edited');
  assert.deepEqual(tree(changed), expectedTextChange(xml, 'opaque', 'edited'));
  const originalOpaque = element(draft.root, 'retained', 'urn:thoughtdag:omml:fixture');
  const changedOpaque = element(changed.root, 'retained', 'urn:thoughtdag:omml:fixture');
  assert.deepEqual(canonicalXml(changedOpaque), canonicalXml(originalOpaque));
});

check('complex imported structures keep all untouched XML after one nested edit', () => {
  const xml = fixture('complex'), draft = parseOmml(xml);
  const target = fields(draft).find(field => field.value === 'x');
  assert.ok(target);
  assert.deepEqual(tree(setOmmlField(draft, target.id, 'x+h')), expectedTextChange(xml, 'x', 'x+h'));
  assert.deepEqual(tree(draft), canonicalXml(xml));
});

check('multiple display equations and paragraph properties survive local editing', () => {
  const xml = fixture('multiple-display'), draft = parseOmml(xml);
  const target = fields(draft).find(field => field.value === 'v=2');
  assert.deepEqual(tree(setOmmlField(draft, target.id, 'v=3')), expectedTextChange(xml, 'v=2', 'v=3'));
  assert.throws(() => setOmmlPlacement(draft, 'inline'), /group|inline/i);
});

check('display-to-inline refuses paragraph properties that cannot be preserved', () => {
  const run = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>';
  for (const properties of [
    '<m:oMathParaPr><m:jc m:val="left"/><extension:retained extension:setting="payload"/></m:oMathParaPr>',
    '<m:oMathParaPr extension:setting="payload"><m:jc m:val="left"/></m:oMathParaPr>',
    '<m:oMathParaPr><m:jc m:val="left" extension:setting="payload"/></m:oMathParaPr>',
    '<m:oMathParaPr><m:jc m:val="left"><extension:retained/></m:jc></m:oMathParaPr>',
  ]) {
    const source = `<m:oMathPara xmlns:m="${OMML_NS}" xmlns:extension="urn:retained">${properties}${run}</m:oMathPara>`;
    const draft = parseOmml(source);
    assert.throws(() => setOmmlPlacement(draft, 'inline'), /properties.*preserved inline/);
    assert.deepEqual(tree(draft), canonicalXml(source), 'Rejected conversion leaves the full source available for the draft');
  }
  const plain = parseOmml(`<m:oMathPara xmlns:m="${OMML_NS}"><m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr>${run}</m:oMathPara>`);
  const inline = setOmmlPlacement(plain, 'inline');
  assert.equal(ommlPlacement(inline), 'inline');
  assert.deepEqual(fields(inline).map(field => field.value), ['x']);
  assert.equal(ommlPlacement(plain), 'display');
});

check('Word character properties survive editing and selected-text template insertion', () => {
  const xml = fixture('run-formatting'), draft = parseOmml(xml), field = fields(draft)[0];
  assert.deepEqual(tree(setOmmlField(draft, field.id, ' beta & gamma ')), expectedTextChange(xml, field.value, ' beta & gamma '));
  const inserted = insertOmmlTemplate(draft, field.id, 'fraction', 1, 6);
  const originalStyle = canonicalXml(element(draft.root, 'rPr', WORD_NS));
  for (const properties of all(inserted.draft.root, 'rPr', WORD_NS)) assert.deepEqual(canonicalXml(properties), originalStyle);
  assert.equal(all(inserted.draft.root, 'rPr', WORD_NS).length, 3, 'Before, selected and after runs retain their own source formatting');
  assert.equal(fields(inserted.draft, 'numerator')[0].value, 'alpha');
  assert.equal(fields(inserted.draft, 'denominator')[0].id, inserted.fieldId);
  assert.deepEqual(tree(draft), canonicalXml(xml));
});

check('positioned manual breaks are never duplicated by splitting a formatted math run', () => {
  const source = `<m:oMath xmlns:m="${OMML_NS}" xmlns:w="${WORD_NS}" xmlns:extension="urn:retained"><m:r><m:rPr><m:brk m:alnAt="1"/><extension:retained extension:value="opaque"/></m:rPr><w:rPr><w:color w:val="315A7D"/></w:rPr><m:t>abc</m:t></m:r></m:oMath>`;
  const draft = parseOmml(source), selected = fields(draft)[0];
  const originalMathProperties = canonicalXml(element(draft.root, 'rPr'));
  const originalWordProperties = canonicalXml(element(draft.root, 'rPr', WORD_NS));
  for (const [start, end] of [[1, 2], [1, 1], [0, 1], [1, 3]]) {
    assert.throws(() => insertOmmlTemplate(draft, selected.id, 'fraction', start, end), /manual break.*cannot be split safely/);
    assert.deepEqual(canonicalXml(draft.root), canonicalXml(source), 'A rejected split does not alter the source or its opaque properties');
  }
  for (const [start, end] of [[0, 3], [0, 0], [3, 3]]) {
    const changed = insertOmmlTemplate(draft, selected.id, 'fraction', start, end).draft;
    assert.equal(all(changed.root, 'brk').length, 1, 'A whole run or boundary insertion retains the one original break');
    assert.deepEqual(all(changed.root, 'rPr').map(canonicalXml), [originalMathProperties]);
    assert.deepEqual(all(changed.root, 'rPr', WORD_NS).map(canonicalXml), [originalWordProperties]);
    assert.deepEqual(tree(parseOmml(serializeOmml(changed))), tree(changed));
  }
  const empty = parseOmml(source.replace('<m:t>abc</m:t>', '<m:t/>'));
  const wrappedEmpty = insertOmmlTemplate(empty, fields(empty)[0].id, 'fraction').draft;
  assert.equal(all(wrappedEmpty.root, 'brk').length, 1, 'Wrapping an empty original run preserves its positional property once');
  assert.deepEqual(all(wrappedEmpty.root, 'rPr').map(canonicalXml), [originalMathProperties]);
  assert.deepEqual(all(wrappedEmpty.root, 'rPr', WORD_NS).map(canonicalXml), [originalWordProperties]);
});

check('prefix aliases and explicit namespaces survive new generated structures', () => {
  const source = fixture('opaque').replaceAll('xmlns:m=', 'xmlns:math=').replaceAll('<m:', '<math:')
    .replaceAll('</m:', '</math:').replaceAll(' m:', ' math:');
  const draft = parseOmml(source);
  const inserted = insertOmmlTemplate(draft, fields(draft)[0].id, 'superscript');
  const serialized = serializeOmml(inserted.draft), reopened = parseOmml(serialized);
  assert.ok(element(reopened.root, 'sSup'));
  assert.deepEqual(canonicalXml(element(reopened.root, 'retained', 'urn:thoughtdag:omml:fixture')),
    canonicalXml(element(draft.root, 'retained', 'urn:thoughtdag:omml:fixture')));
  assert.equal(element(reopened.root, 'rPr', WORD_NS).namespaceURI, WORD_NS);
});

check('generated structures preserve namespace bindings used by opaque QName attributes', () => {
  const compatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
  const source = `<q:oMath xmlns:q="${OMML_NS}" xmlns:m="urn:opaque-m" xmlns:w="urn:opaque-w" xmlns:mc="${compatibility}" mc:Ignorable="m w"><m:payload m:target="w:value"/><q:r><q:t>x</q:t></q:r></q:oMath>`;
  const draft = parseOmml(source);
  const inserted = insertOmmlTemplate(draft, fields(draft)[0].id, 'fraction').draft;
  const changed = setOmmlProperty(inserted, fields(inserted, 'numerator')[0].id, 'type', 'skw');
  const reopened = parseOmml(serializeOmml(changed));
  assert.equal(reopened.root.lookupNamespaceURI('m'), 'urn:opaque-m');
  assert.equal(reopened.root.lookupNamespaceURI('w'), 'urn:opaque-w');
  assert.equal(reopened.root.getAttributeNS(compatibility, 'Ignorable'), 'm w');
  assert.deepEqual(canonicalXml(element(reopened.root, 'payload', 'urn:opaque-m')),
    canonicalXml(element(draft.root, 'payload', 'urn:opaque-m')));
  assert.equal(element(reopened.root, 'type').getAttributeNS(OMML_NS, 'val'), 'skw');
  const display = setOmmlPlacement(changed, 'display');
  assert.deepEqual(tree(setOmmlPlacement(display, 'inline')), tree(changed));
  assert.deepEqual(tree(draft), canonicalXml(source));
});

check('default-namespace equations do not steal an extension prefix when inserting properties', () => {
  const source = `<oMath xmlns="${OMML_NS}" xmlns:m="urn:opaque-m" xmlns:math1="urn:opaque-math1"><m:payload m:target="math1:original"/><r><t>x</t></r></oMath>`;
  const draft = parseOmml(source);
  const inserted = insertOmmlTemplate(draft, fields(draft)[0].id, 'radical').draft;
  const changed = setOmmlProperty(inserted, fields(inserted, 'base')[0].id, 'degHide', '0');
  const reopened = parseOmml(serializeOmml(changed));
  assert.equal(reopened.root.lookupNamespaceURI('m'), 'urn:opaque-m');
  assert.equal(reopened.root.lookupNamespaceURI('math1'), 'urn:opaque-math1');
  assert.equal(element(reopened.root, 'degHide').getAttributeNS(OMML_NS, 'val'), '0');
  assert.deepEqual(canonicalXml(element(reopened.root, 'payload', 'urn:opaque-m')),
    canonicalXml(element(draft.root, 'payload', 'urn:opaque-m')));
});

check('editing an existing unprefixed property preserves opaque null-prefix QName bindings', () => {
  const compatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
  for (const existing of ['', ' m:val="bar"']) {
    const source = `<oMath xmlns="${OMML_NS}" xmlns:m="${OMML_NS}" xmlns:null="urn:opaque" xmlns:extension="urn:attributes" xmlns:mc="${compatibility}"><f><fPr><type${existing} mc:Ignorable="null extension" extension:qualified="null:payload"/></fPr><num><r><t>x</t></r></num><den/></f></oMath>`;
    const draft = parseOmml(source);
    assert.equal(element(draft.root, 'type').prefix, null);
    const changed = setOmmlProperty(draft, fields(draft, 'numerator')[0].id, 'type', 'skw');
    const reopened = parseOmml(serializeOmml(changed)), property = element(reopened.root, 'type');
    assert.equal(property.lookupNamespaceURI('null'), 'urn:opaque');
    assert.equal(property.getAttributeNS(compatibility, 'Ignorable'), 'null extension');
    assert.equal(property.getAttributeNS('urn:attributes', 'qualified'), 'null:payload');
    assert.equal(property.getAttributeNS(OMML_NS, 'val'), 'skw');
    assert.equal(Array.from(property.attributes).filter(attribute => attribute.namespaceURI === OMML_NS && attribute.localName === 'val').length, 1);
    assert.deepEqual(tree(draft), canonicalXml(source));
  }
});

check('same-text upper-to-lower script changes the structure and preview', () => {
  const draft = parseOmml(SAME_TEXT_SUP), exponent = fields(draft, 'superscript')[0];
  const changed = setOmmlProperty(draft, exponent.id, 'scriptType', 'sSub');
  assert.deepEqual(tree(changed), canonicalXml(SAME_TEXT_SUB));
  assert.equal(fields(changed).map(field => field.value).join(''), fields(draft).map(field => field.value).join(''));
  assert.match(ommlMathML(draft), /<msup>/);
  assert.match(ommlMathML(changed), /<msub>/);
  assert.doesNotMatch(ommlMathML(changed), /<msup>/);
  assert.deepEqual(tree(draft), canonicalXml(SAME_TEXT_SUP));
});

check('changing script sides does not rename foreign elements with the same local name', () => {
  const source = `<m:oMath xmlns:m="${OMML_NS}" xmlns:other="urn:other"><m:sSup><other:sSupPr other:keep="yes"><other:payload/></other:sSupPr><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>`;
  const draft = parseOmml(source), changed = setOmmlProperty(draft, fields(draft, 'superscript')[0].id, 'scriptType', 'sSub');
  const opaque = element(changed.root, 'sSupPr', 'urn:other');
  assert.ok(opaque, 'A foreign property stays in its original namespace and keeps its name');
  assert.deepEqual(canonicalXml(opaque), canonicalXml(element(draft.root, 'sSupPr', 'urn:other')));
});

check('an empty normal-text property renders upright text in the local preview', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:r><m:rPr><m:nor/></m:rPr><m:t>limit</m:t></m:r></m:oMath>`);
  const preview = parseFixtureXml(ommlMathML(draft));
  assert.equal(element(preview, 'mstyle', 'http://www.w3.org/1998/Math/MathML').getAttribute('mathvariant'), 'normal');
});

check('math runs retain one editable field while numbers and operators get correct preview tokens', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const draft = createOmml('inline', 'n+1'), field = fields(draft)[0];
  const preview = parseFixtureXml(ommlMathML(draft, field.id));
  const marked = all(preview, 'mrow', mathml).filter(node => node.hasAttribute('data-omml-field'));
  assert.equal(marked.length, 1);
  assert.equal(marked[0].getAttribute('data-omml-field'), field.id);
  assert.equal(marked[0].getAttribute('data-omml-active'), 'true');
  assert.deepEqual(Array.from(marked[0].childNodes).filter(node => node.nodeType === 1)
    .map(node => [node.localName, node.textContent]), [['mi', 'n'], ['mo', '+'], ['mn', '1']]);
  assert.equal(marked[0].textContent, 'n+1');
  assert.equal(fields(draft).length, 1, 'Preview tokenization does not split the persisted run or editing identity');
  const normal = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:r><m:rPr><m:nor/></m:rPr><m:t>n + 1</m:t></m:r></m:oMath>`);
  const normalPreview = parseFixtureXml(ommlMathML(normal));
  assert.equal(all(normalPreview, 'mo', mathml).length, 0);
  assert.equal(all(normalPreview, 'mtext', mathml)[0].textContent, 'n + 1');
});

check('new function names use explicit upright math styling and preserve the argument', () => {
  const draft = createOmml('inline', 'x');
  const inserted = insertOmmlTemplate(draft, fields(draft)[0].id, 'function').draft;
  const functionName = element(inserted.root, 'fName');
  assert.equal(element(functionName, 'sty').getAttributeNS(OMML_NS, 'val'), 'p');
  assert.equal(element(functionName, 't').textContent, 'sin');
  assert.equal(fields(inserted, 'argument')[0].value, 'x');
  const preview = parseFixtureXml(ommlMathML(inserted));
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const styledName = all(preview, 'mstyle', mathml).find(node => node.textContent === 'sin');
  assert.equal(styledName.getAttribute('mathvariant'), 'normal');
  const nameTokens = all(styledName, 'mi', mathml);
  assert.deepEqual(nameTokens.map(node => [node.textContent, node.getAttribute('mathvariant')]),
    [['s', 'normal'], ['i', 'normal'], ['n', 'normal']], 'Core upright styling must reach each mi, not only its mstyle parent');
  const argumentToken = all(preview, 'mi', mathml).find(node => node.textContent === 'x');
  assert.ok(argumentToken);
  assert.equal(argumentToken.hasAttribute('mathvariant'), false, 'The ordinary variable retains automatic math italics');
});

check('empty on/off properties apply while explicit false remains false', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const run = value => `<m:r><m:t>${value}</m:t></m:r>`;
  const root = body => parseOmml(`<m:oMath xmlns:m="${OMML_NS}">${body}</m:oMath>`);
  for (const [property, hidden] of [['<m:degHide/>', true], ['<m:degHide m:val="true"/>', true],
    ['<m:degHide m:val="false"/>', false], ['', false]]) {
    const draft = root(`<m:rad><m:radPr>${property}</m:radPr><m:deg>${run('3')}</m:deg><m:e>${run('x')}</m:e></m:rad>`);
    const preview = parseFixtureXml(ommlMathML(draft));
    assert.equal(all(preview, 'msqrt', mathml).length, hidden ? 1 : 0, property);
    assert.equal(all(preview, 'mroot', mathml).length, hidden ? 0 : 1, property);
  }
  for (const [property, text] of [['<m:subHide/><m:supHide/>', '∑x'],
    ['<m:subHide m:val="false"/><m:supHide m:val="false"/>', '∑inx']]) {
    const draft = root(`<m:nary><m:naryPr><m:chr m:val="∑"/>${property}</m:naryPr><m:sub>${run('i')}</m:sub><m:sup>${run('n')}</m:sup><m:e>${run('x')}</m:e></m:nary>`);
    assert.equal(parseFixtureXml(ommlMathML(draft)).documentElement.textContent, text);
  }
});

check('an explicit empty delimiter separator stays absent and grow respects false values', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  for (const [separator, expected] of [['<m:sepChr/>', ''], ['<m:sepChr m:val=""/>', ''], ['', '|']]) {
    for (const [grow, stretchy] of [['<m:grow/>', 'true'], ['<m:grow m:val="false"/>', 'false'],
      ['<m:grow m:val="0"/>', 'false'], ['', 'true']]) {
      const source = `<m:oMath xmlns:m="${OMML_NS}"><m:d><m:dPr>${separator}${grow}</m:dPr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:r><m:t>b</m:t></m:r></m:e></m:d></m:oMath>`;
      const draft = parseOmml(source);
      const preview = parseFixtureXml(ommlMathML(draft));
      assert.equal(preview.documentElement.textContent, `(a${expected}b)`);
      const operators = all(preview, 'mo', mathml).filter(node => node.hasAttribute('fence') || node.hasAttribute('separator'));
      assert.ok(operators.every(node => node.getAttribute('stretchy') === stretchy));
      assert.deepEqual(tree(draft), canonicalXml(source), 'Projection does not rewrite stored properties');
    }
  }
});

check('phantom projection respects visibility and independently zeroed layout dimensions', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const cases = [
    { properties: '', hidden: false, dimensions: {} },
    { properties: '<m:show/>', hidden: false, dimensions: {} },
    { properties: '<m:show m:val="false"/>', hidden: true, dimensions: {} },
    { properties: '<m:show m:val="1"/><m:zeroWid/><m:zeroAsc m:val="0"/><m:zeroDesc m:val="true"/>',
      hidden: false, dimensions: { width: '0', depth: '0' } },
    { properties: '<m:show m:val="0"/><m:zeroWid/><m:zeroAsc/><m:zeroDesc/>',
      hidden: true, dimensions: { width: '0', height: '0', depth: '0' } },
  ];
  for (const sample of cases) {
    const source = `<m:oMath xmlns:m="${OMML_NS}"><m:phant><m:phantPr>${sample.properties}</m:phantPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:phant></m:oMath>`;
    const draft = parseOmml(source), preview = parseFixtureXml(ommlMathML(draft));
    assert.equal(all(preview, 'mphantom', mathml).length, sample.hidden ? 1 : 0);
    const padded = all(preview, 'mpadded', mathml);
    assert.equal(padded.length, Object.keys(sample.dimensions).length ? 1 : 0);
    if (padded.length) for (const dimension of ['width', 'height', 'depth']) {
      assert.equal(padded[0].getAttribute(dimension) ?? '', sample.dimensions[dimension] ?? '', dimension);
    }
    assert.equal(preview.documentElement.textContent, 'x');
    assert.deepEqual(tree(draft), canonicalXml(source));
  }
});

check('border-box projection preserves hidden edges and strike direction semantics', () => {
  const mathml = 'http://www.w3.org/1998/Math/MathML';
  const hiddenEdges = '<m:hideTop/><m:hideBot/><m:hideLeft/><m:hideRight/>';
  const cases = [
    { properties: '', notation: ['top', 'bottom', 'left', 'right'] },
    { properties: hiddenEdges, notation: [] },
    { properties: hiddenEdges + '<m:strikeH/>', notation: ['horizontalstrike'] },
    { properties: '<m:hideTop m:val="false"/><m:hideBot m:val="true"/><m:hideLeft m:val="1"/><m:hideRight m:val="0"/><m:strikeV m:val="1"/><m:strikeBLTR/><m:strikeTLBR m:val="0"/>',
      notation: ['top', 'right', 'verticalstrike', 'updiagonalstrike'] },
  ];
  for (const sample of cases) {
    const source = `<m:oMath xmlns:m="${OMML_NS}"><m:borderBox><m:borderBoxPr>${sample.properties}</m:borderBoxPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:borderBox></m:oMath>`;
    const draft = parseOmml(source), preview = parseFixtureXml(ommlMathML(draft));
    const enclosures = all(preview, 'menclose', mathml);
    assert.equal(enclosures.length, sample.notation.length ? 1 : 0);
    if (enclosures.length) assert.deepEqual(enclosures[0].getAttribute('notation').split(/\s+/).sort(), [...sample.notation].sort());
    assert.equal(preview.documentElement.textContent, 'x');
    assert.deepEqual(tree(draft), canonicalXml(source));
  }
});

check('every advertised template yields editable arguments and a valid local preview', () => {
  const names = { fraction: 'f', superscript: 'sSup', subscript: 'sSub', subsup: 'sSubSup', radical: 'rad', root: 'rad',
    sum: 'nary', integral: 'nary', product: 'nary', delimiter: 'd', matrix: 'm', function: 'func', accent: 'acc',
    bar: 'bar', limit: 'limLow', aligned: 'eqArr' };
  assert.deepEqual([...OMML_TEMPLATES].sort(), Object.keys(names).sort());
  for (const template of OMML_TEMPLATES) {
    const draft = createOmml('inline', 'x');
    const inserted = insertOmmlTemplate(draft, fields(draft)[0].id, template);
    assert.ok(element(inserted.draft.root, names[template]), template);
    assert.ok(fields(inserted.draft).some(field => field.id === inserted.fieldId), template + ': focus field');
    assert.ok(fields(inserted.draft).some(field => field.value === 'x'), template + ': selected base');
    assert.deepEqual(tree(parseOmml(serializeOmml(inserted.draft))), tree(inserted.draft));
    assert.equal(parseFixtureXml(ommlMathML(inserted.draft)).documentElement.localName, 'math');
    assert.equal(fields(draft)[0].value, 'x');
  }
});

check('empty arguments are editable without losing their existing properties', () => {
  const source = `<m:oMath xmlns:m="${OMML_NS}"><m:f><m:num><m:argPr><m:argSz m:val="-1"/></m:argPr></m:num><m:den/></m:f></m:oMath>`;
  const draft = parseOmml(source), numerator = fields(draft, 'numerator')[0];
  assert.equal(numerator.kind, 'slot');
  const changed = setOmmlField(draft, numerator.id, 'n');
  assert.equal(fields(changed, 'numerator')[0].value, 'n');
  assert.equal(element(changed.root, 'argSz').getAttributeNS(OMML_NS, 'val'), '-1');
  assert.deepEqual(tree(draft), canonicalXml(source));
});

check('matrix resize preserves surviving cells, non-count properties and column formats', () => {
  const draft = parseOmml(fixture('matrix')), selected = fields(draft, 'matrixCell')[0];
  assert.deepEqual([ommlStructure(draft, selected.id).rows, ommlStructure(draft, selected.id).columns], [2, 2]);
  const changed = resizeOmmlMatrix(draft, selected.id, 3, 3);
  assert.deepEqual([ommlStructure(changed, fields(changed, 'matrixCell')[0].id).rows,
    ommlStructure(changed, fields(changed, 'matrixCell')[0].id).columns], [3, 3]);
  const originalRows = all(draft.root, 'mr'), changedRows = all(changed.root, 'mr');
  for (let row = 0; row < 2; row++) for (let column = 0; column < 2; column++) {
    assert.deepEqual(canonicalXml(all(changedRows[row], 'e')[column]), canonicalXml(all(originalRows[row], 'e')[column]));
  }
  assert.deepEqual(all(changed.root, 'mcJc').map(node => node.getAttributeNS(OMML_NS, 'val')), ['left', 'right']);
  assert.equal(all(changed.root, 'count').reduce((count, node) => count + Number(node.getAttributeNS(OMML_NS, 'val')), 0), 3);
  assert.equal(element(changed.root, 'rSp').getAttributeNS(OMML_NS, 'val'), '120');
  assert.throws(() => resizeOmmlMatrix(draft, selected.id, 0, 3));
  assert.throws(() => resizeOmmlMatrix(draft, selected.id, 2, 13));
  assert.deepEqual(tree(draft), canonicalXml(fixture('matrix')));
});

check('explicit structure removal keeps its base and preserves the original for undo', () => {
  const draft = parseOmml(fixture('fraction-bar'));
  const removed = removeOmmlStructure(draft, fields(draft, 'numerator')[0].id);
  assert.equal(all(removed.draft.root, 'f').length, 0);
  assert.deepEqual(fields(removed.draft).map(field => field.value), ['a']);
  assert.deepEqual(tree(draft), canonicalXml(fixture('fraction-bar')));
});

check('property edits retain unrelated structure and disallow lossy script conversion', () => {
  const draft = parseOmml(fixture('fraction-skw')), selected = fields(draft, 'numerator')[0];
  const expected = parseFixtureXml(fixture('fraction-skw'));
  element(expected, 'type').setAttributeNS(OMML_NS, 'm:val', 'noBar');
  assert.deepEqual(tree(setOmmlProperty(draft, selected.id, 'type', 'noBar')), canonicalXml(expected.documentElement));
  assert.throws(() => setOmmlProperty(draft, selected.id, 'type', 'unsupported'));
  const combined = parseOmml(fixture('sub-sup'));
  assert.throws(() => setOmmlProperty(combined, fields(combined, 'superscript')[0].id, 'scriptType', 'sSub'));
});

check('new mathematical properties follow OOXML order and preserve control formatting', () => {
  const control = '<m:ctrlPr><w:rPr><w:color w:val="315A7D"/><w:sz w:val="30"/></w:rPr></m:ctrlPr>';
  const cases = [
    { body: `<m:f><m:fPr>${control}</m:fPr><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den/></m:f>`,
      property: 'type', value: 'skw', props: 'fPr', order: ['type', 'ctrlPr'] },
    { body: `<m:nary><m:naryPr><m:limLoc m:val="undOvr"/>${control}</m:naryPr><m:sub/><m:sup/><m:e><m:r><m:t>a</m:t></m:r></m:e></m:nary>`,
      property: 'chr', value: '∑', props: 'naryPr', order: ['chr', 'limLoc', 'ctrlPr'] },
  ];
  for (const sample of cases) {
    const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}" xmlns:w="${WORD_NS}">${sample.body}</m:oMath>`);
    const changed = setOmmlProperty(draft, fields(draft).find(field => field.value === 'a').id, sample.property, sample.value);
    const propertyNames = Array.from(element(changed.root, sample.props).childNodes)
      .filter(node => node.nodeType === 1).map(node => node.localName);
    assert.deepEqual(propertyNames, sample.order);
    assert.deepEqual(canonicalXml(element(changed.root, 'ctrlPr')), canonicalXml(element(draft.root, 'ctrlPr')));
  }
});

check('re-reading one immutable equation serializes it once, and a changed equation serializes separately', () => {
  const original = globalThis.XMLSerializer;
  let serializations = 0;
  globalThis.XMLSerializer = class extends XMLSerializer {
    serializeToString(...args) { serializations++; return super.serializeToString(...args); }
  };
  try {
    const draft = createOmml('inline', 'cached');
    const expected = serializeOmml(draft);
    for (let count = 0; count < 30; count++) {
      ommlFields(draft);
      assert.equal(serializeOmml(draft), expected);
    }
    assert.equal(serializations, 1, 'Repeated UI reads of an unchanged equation do not repeat serialization');
    const changed = setOmmlField(draft, fields(draft)[0].id, 'changed');
    assert.notEqual(serializeOmml(changed), expected);
    assert.equal(serializations, 2, 'The changed equation receives its own serialization');
    assert.equal(serializeOmml(draft), expected);
    assert.equal(serializations, 2, 'Undo can reuse the earlier immutable draft');
  } finally { globalThis.XMLSerializer = original; }
});

check('repeated local structure edits reject excessive nesting before accepting an unreadable draft', () => {
  let draft = createOmml('inline', 'x'), selected = fields(draft)[0].id, accepted = 0, rejected = false;
  for (let index = 0; index < 70; index++) {
    const previousXml = new XMLSerializer().serializeToString(draft.root);
    let inserted;
    try { inserted = insertOmmlTemplate(draft, selected, 'fraction'); }
    catch (error) {
      assert.match(error.message, /structural editing limit/);
      assert.equal(new XMLSerializer().serializeToString(draft.root), previousXml, 'Rejected nesting leaves the last accepted draft intact');
      rejected = true;
      break;
    }
    draft = inserted.draft;
    selected = inserted.fieldId;
    accepted++;
    assert.deepEqual(tree(parseOmml(serializeOmml(draft))), tree(draft), 'Every accepted draft remains reopenable');
  }
  assert.ok(accepted > 0 && rejected, 'Repeated nesting reaches a guarded limit');
  const recovered = setOmmlField(draft, selected, 'still editable');
  assert.ok(fields(parseOmml(serializeOmml(recovered))).some(field => field.value === 'still editable'));
});

check('all node-growing local edits enforce the imported structural budget without mutating the source', () => {
  const cases = [
    { body: '<m:r><m:t>x</m:t></m:r>', edit: draft => insertOmmlTemplate(draft, fields(draft)[0].id, 'fraction') },
    { body: '<m:f><m:num/><m:den/></m:f>', edit: draft => setOmmlField(draft, fields(draft, 'numerator')[0].id, 'x') },
    { body: '<m:f><m:num/><m:den/></m:f>', edit: draft => setOmmlProperty(draft, fields(draft, 'numerator')[0].id, 'type', 'skw') },
    { body: '<m:m><m:mr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:mr></m:m>', edit: draft => resizeOmmlMatrix(draft, fields(draft, 'matrixCell')[0].id, 2, 2) },
    { body: '<m:r><m:t>x</m:t></m:r>', edit: draft => setOmmlPlacement(draft, 'display') },
  ];
  for (const sample of cases) {
    const bare = `<m:oMath xmlns:m="${OMML_NS}" xmlns:extension="urn:retained">${sample.body}</m:oMath>`;
    const elementCount = parseFixtureXml(bare).getElementsByTagName('*').length;
    const source = bare.replace('</m:oMath>', '<extension:retained/>'.repeat(12_000 - elementCount) + '</m:oMath>');
    const draft = parseOmml(source);
    const before = new XMLSerializer().serializeToString(draft.root);
    assert.throws(() => sample.edit(draft), /structural editing limit/);
    assert.equal(new XMLSerializer().serializeToString(draft.root), before);
    assert.deepEqual(fields(draft).map(field => field.value), fields(parseOmml(before)).map(field => field.value));
  }
});

check('a local text edit cannot exceed the serialized equation budget through preserved opaque content', () => {
  const source = `<m:oMath xmlns:m="${OMML_NS}" xmlns:extension="urn:retained"><extension:payload>${'u'.repeat(1_048_576 - 1_024)}</extension:payload><m:r><m:t>x</m:t></m:r></m:oMath>`;
  const draft = parseOmml(source), selected = fields(draft)[0], before = new XMLSerializer().serializeToString(draft.root);
  assert.ok(source.length < 1_048_576 && source.length + 2_047 > 1_048_576);
  assert.throws(() => setOmmlField(draft, selected.id, 'x'.repeat(2_048)), /excessively large equation XML/);
  assert.equal(new XMLSerializer().serializeToString(draft.root), before, 'The original opaque subtree remains intact after rejection');
  const recovered = setOmmlField(draft, selected.id, 'ok');
  assert.equal(fields(parseOmml(serializeOmml(recovered)))[0].value, 'ok');
});

check('local input budget checks reuse one serialization and do not reparse each changed equation', () => {
  const originalParser = globalThis.DOMParser, originalSerializer = globalThis.XMLSerializer;
  let parses = 0, serializations = 0;
  globalThis.DOMParser = class extends originalParser {
    parseFromString(...args) { parses++; return super.parseFromString(...args); }
  };
  globalThis.XMLSerializer = class extends XMLSerializer {
    serializeToString(...args) { serializations++; return super.serializeToString(...args); }
  };
  try {
    let draft = createOmml('inline', 'x');
    for (let index = 0; index < 24; index++) {
      draft = setOmmlField(draft, fields(draft)[0].id, 'x' + index);
      serializeOmml(draft);
      ommlMathML(draft);
      serializeOmml(draft);
    }
    assert.equal(parses, 1, 'Only the initial equation is parsed');
    assert.equal(serializations, 25, 'Initial construction and each changed equation serialize once despite repeated consumers');
  } finally { globalThis.DOMParser = originalParser; globalThis.XMLSerializer = originalSerializer; }
});

check('text insertion escapes markup and keeps astral characters intact', () => {
  const draft = createOmml(), field = fields(draft)[0];
  const value = ' 中文 <img onerror="bad()"> & 𝑥 😀 ';
  const changed = setOmmlField(draft, field.id, value);
  assert.equal(fields(parseOmml(serializeOmml(changed)))[0].value, value);
  const preview = parseFixtureXml(ommlMathML(changed));
  assert.equal(preview.getElementsByTagName('img').length, 0);
  assert.equal(preview.documentElement.textContent, value);
  assert.throws(() => setOmmlField(draft, field.id, '\u0000'));
  assert.throws(() => setOmmlField(draft, field.id, '\uD835'));
  assert.throws(() => setOmmlField(draft, field.id, 'x'.repeat(32769)));
});

check('unsafe XML and unreasonable structures fail without changing a valid draft', () => {
  assert.throws(() => parseOmml('<!DOCTYPE m:oMath [<!ENTITY x "x">]><m:oMath/>'));
  assert.throws(() => parseOmml('<m:oMath xmlns:m="wrong"/>'));
  assert.throws(() => parseOmml('<m:oMath xmlns:m="' + OMML_NS + '"><m:f></m:oMath>'));
  assert.throws(() => parseOmml(`<m:oMath xmlns:m="${OMML_NS}">${'<m:e>'.repeat(98)}${'</m:e>'.repeat(98)}</m:oMath>`));
  const draft = createOmml('inline', 'safe');
  assert.throws(() => setOmmlField(draft, '99.99', 'bad'));
  assert.equal(fields(draft)[0].value, 'safe');
});

assert.equal(failures.length, 0, failures.map(({ name }) => name).join('\n'));
console.log(`PASS ${checks} OMML model invariants; no browser, document export or native editor is used`);
