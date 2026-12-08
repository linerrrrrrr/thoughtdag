import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { canonicalXml, OMML_NS, WORD_NS } from './fixtures/docx-omml-fixture.mjs';

globalThis.DOMParser = DOMParser;
globalThis.XMLSerializer = XMLSerializer;
const bundle = await build({ stdin: {
  contents: "export * from './src/lib/docx-omml.ts'; export * from './src/lib/docx-equation-shortcuts.ts';",
  resolveDir: process.cwd(), loader: 'ts',
}, bundle: true, platform: 'node', format: 'esm', write: false });
const { createOmml, parseOmml, serializeOmml, ommlFields, ommlInputFields, ommlPreview, setOmmlField, setOmmlProperty,
  expandOmmlShortcut, leaveOmmlStructure, materializeOmmlNavigation } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const all = (root, name, namespace = OMML_NS) => Array.from(root.getElementsByTagNameNS(namespace, name));
const fields = draft => ommlFields(draft);
const focused = result => fields(result.draft).find(field => field.id === result.fieldId);
const expand = (value, offset = value.length) => {
  const draft = createOmml('inline', value), original = serializeOmml(draft), field = fields(draft)[0];
  const result = expandOmmlShortcut(draft, field.id, offset);
  assert.equal(serializeOmml(draft), original, 'The source is still available unchanged for undo');
  return result;
};
const failures = [];
let passed = 0;
const check = (name, run) => {
  try { run(); passed++; console.log('PASS', name); }
  catch (error) { failures.push({ name, error }); console.error('FAIL', name, error); }
};

check('Greek symbols and operators replace only the command before the caret', () => {
  for (const [command, symbol] of [['alpha', 'α'], ['lambda', 'λ'], ['tau', 'τ'], ['pi', 'π'], ['Gamma', 'Γ'], ['infty', '∞'], ['leq', '≤']]) {
    const source = 'left+\\' + command + '+right', offset = source.indexOf('+right');
    const result = expand(source, offset);
    assert.equal(focused(result).value, 'left+' + symbol + '+right');
    assert.equal(result.selectionStart, 'left+'.length + symbol.length);
    assert.equal(result.selectionEnd, result.selectionStart);
    assert.equal(all(result.draft.root, 'r').length, 1);
  }
});
check('unknown, escaped, incomplete and ordinary text remain literal', () => {
  for (const source of ['hello', '\\unrecognized', '\\\\alpha', 'a/(b+', 'x^{', '^2', 'a//b', 'x^^2', 'x^2^3']) {
    assert.equal(expand(source), null, source);
  }
});
check('noncollapsed or invalid selections do not reinterpret text', () => {
  const draft = createOmml('inline', 'x^2'), id = fields(draft)[0].id;
  assert.equal(expandOmmlShortcut(draft, id, 0, 3), null);
  assert.equal(expandOmmlShortcut(draft, id, -1), null);
  assert.equal(expandOmmlShortcut(draft, id, 4), null);
  assert.equal(expandOmmlShortcut(draft, id, 1.2), null);
  assert.equal(expandOmmlShortcut(draft, 'missing', 3), null);
});
check('a slash creates a real fraction and returns to the outside insertion point', () => {
  const result = expand('a/b');
  assert.equal(all(result.draft.root, 'f').length, 1);
  assert.equal(all(result.draft.root, 'num')[0].textContent, 'a');
  assert.equal(all(result.draft.root, 'den')[0].textContent, 'b');
  assert.equal(focused(result).role, 'expression');
  assert.equal(focused(result).value, '');
  const changed = setOmmlField(result.draft, result.fieldId, '+c');
  assert.equal(all(changed.root, 'den')[0].textContent, 'b', 'Further typing must not enter the denominator');
  assert.equal(changed.root.textContent, 'ab+c');
});
check('grouped fractions use complete numerator and denominator expressions', () => {
  const result = expand('(a+b)/(c+d)');
  assert.equal(all(result.draft.root, 'num')[0].textContent, 'a+b');
  assert.equal(all(result.draft.root, 'den')[0].textContent, 'c+d');
  assert.equal(all(result.draft.root, 'd').length, 0, 'Input grouping is not retained as unwanted fraction parentheses');
});
check('scripts support upper, lower, combined, negative and grouped arguments', () => {
  for (const [source, name, base, sub, sup] of [
    ['x^2', 'sSup', 'x', null, '2'], ['x_1', 'sSub', 'x', '1', null],
    ['x_1^2', 'sSubSup', 'x', '1', '2'], ['x^{n+1}_{i,j}', 'sSubSup', 'x', 'i,j', 'n+1'],
    ['x^-2', 'sSup', 'x', null, '-2'], ['(a+b)^2', 'sSup', 'a+b', null, '2'],
  ]) {
    const result = expand(source), structure = all(result.draft.root, name)[0];
    assert.ok(structure, source);
    assert.equal(all(structure, 'e')[0].textContent, base, source);
    if (sub !== null) assert.equal(all(structure, 'sub')[0].textContent, sub, source);
    if (sup !== null) assert.equal(all(structure, 'sup')[0].textContent, sup, source);
    assert.equal(focused(result).role, 'expression', source);
  }
  assert.equal(all(expand('(a+b)^2').draft.root, 'd').length, 1, 'A sum used as a script base keeps its parentheses');
});
check('explicit fraction and square-root commands support nesting', () => {
  const result = expand('\\frac{\\sqrt{x^2+1}}{y_1}');
  assert.equal(all(result.draft.root, 'f').length, 1);
  assert.equal(all(result.draft.root, 'rad').length, 1);
  assert.equal(all(result.draft.root, 'sSup').length, 1);
  assert.equal(all(result.draft.root, 'sSub').length, 1);
  assert.equal(all(result.draft.root, 'degHide')[0].getAttributeNS(OMML_NS, 'val'), '1');
  assert.equal(all(result.draft.root, 'num')[0].textContent, 'x2+1');
  assert.equal(all(result.draft.root, 'den')[0].textContent, 'y1');
});
check('indexed roots preserve their index and grouped body', () => {
  const result = expand('\\sqrt[3]{x+y}');
  assert.equal(all(result.draft.root, 'deg')[0].textContent, '3');
  assert.equal(all(result.draft.root, 'e')[0].textContent, 'x+y');
  assert.equal(all(result.draft.root, 'degHide')[0].getAttributeNS(OMML_NS, 'val'), '0');
});
check('bare structural commands enter the first useful placeholder', () => {
  for (const [source, structure, role] of [
    ['\\frac', 'f', 'numerator'], ['\\sqrt', 'rad', 'base'], ['\\root', 'rad', 'degree'],
    ['\\sum', 'nary', 'lowerLimit'], ['\\int', 'nary', 'lowerLimit'], ['\\prod', 'nary', 'lowerLimit'],
    ['\\matrix', 'm', 'matrixCell'], ['\\sin', 'func', 'argument'], ['\\hat', 'acc', 'expression'],
    ['x^', 'sSup', 'superscript'], ['a/', 'f', 'denominator'],
  ]) {
    const result = expand(source);
    assert.ok(all(result.draft.root, structure).length, source);
    assert.equal(focused(result).role, role, source);
    assert.equal(focused(result).value, '', source);
  }
});
check('native function names remain upright and accents retain their property', () => {
  const result = expand('\\exp{x}+\\hat{y}+\\bar{z}');
  assert.equal(all(result.draft.root, 'fName')[0].textContent, 'exp');
  assert.equal(all(all(result.draft.root, 'fName')[0], 'sty')[0].getAttributeNS(OMML_NS, 'val'), 'p');
  assert.equal(all(result.draft.root, 'chr')[0].getAttributeNS(OMML_NS, 'val'), '̂');
  assert.equal(all(result.draft.root, 'pos')[0].getAttributeNS(OMML_NS, 'val'), 'top');
});
check('surrounding text and text after the caret are preserved', () => {
  const result = expand('prefix x^2TAIL', 'prefix x^2'.length);
  assert.equal(fields(result.draft)[0].value, 'prefix ');
  assert.equal(focused(result).value, 'TAIL');
  assert.equal(result.selectionStart, 0);
  assert.equal(all(result.draft.root, 'sup')[0].textContent, '2');
});
check('only the active leaf changes in an imported nested equation', () => {
  const original = `<m:oMath xmlns:m="${OMML_NS}" xmlns:ext="urn:retained"><m:f><m:num><m:r><m:t>x^2</m:t></m:r></m:num><m:den><ext:opaque ext:value="keep">untouched</ext:opaque><m:r><m:t>z</m:t></m:r></m:den></m:f><m:r><m:t>neighbour</m:t></m:r></m:oMath>`;
  const draft = parseOmml(original), target = fields(draft)[0];
  const result = expandOmmlShortcut(draft, target.id, target.value.length);
  assert.equal(focused(result).role, 'numerator', 'An outer point stays in the same imported argument');
  assert.deepEqual(canonicalXml(all(result.draft.root, 'den')[0]), canonicalXml(all(draft.root, 'den')[0]));
  assert.deepEqual(canonicalXml(all(result.draft.root, 'opaque', 'urn:retained')[0]), canonicalXml(all(draft.root, 'opaque', 'urn:retained')[0]));
  assert.equal(fields(result.draft).at(-1).value, 'neighbour');
  assert.deepEqual(canonicalXml(serializeOmml(draft)), canonicalXml(original));
});
check('generated runs inherit authored math and Word character properties', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}" xmlns:w="${WORD_NS}"><m:r><m:rPr><m:sty m:val="b"/></m:rPr><w:rPr><w:color w:val="123456"/><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>\\frac{a}{b}</m:t></m:r></m:oMath>`);
  const before = serializeOmml(draft), target = fields(draft)[0], result = expandOmmlShortcut(draft, target.id, target.value.length);
  const sourceWord = canonicalXml(all(draft.root, 'rPr', WORD_NS)[0]);
  for (const run of all(result.draft.root, 'r')) {
    assert.deepEqual(canonicalXml(all(run, 'rPr', WORD_NS)[0]), sourceWord);
    assert.equal(all(run, 'sty')[0].getAttributeNS(OMML_NS, 'val'), 'b');
  }
  assert.equal(serializeOmml(draft), before);
});
check('function styling retains opaque property and text metadata from its source run', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}" xmlns:ext="urn:retained"><m:r ext:run="keep"><m:rPr ext:props="keep"><m:sty m:val="b"/><ext:opaque ext:value="keep"/></m:rPr><m:t ext:text="keep">\\sin{x}</m:t></m:r></m:oMath>`);
  const target = fields(draft)[0], result = expandOmmlShortcut(draft, target.id, target.value.length);
  for (const run of all(result.draft.root, 'r')) {
    assert.equal(run.getAttributeNS('urn:retained', 'run'), 'keep');
    assert.equal(all(run, 'rPr')[0].getAttributeNS('urn:retained', 'props'), 'keep');
    assert.equal(all(run, 'opaque', 'urn:retained')[0].getAttributeNS('urn:retained', 'value'), 'keep');
    assert.equal(all(run, 't')[0].getAttributeNS('urn:retained', 'text'), 'keep');
  }
  assert.equal(all(all(result.draft.root, 'fName')[0], 'sty')[0].getAttributeNS(OMML_NS, 'val'), 'p');
});
check('generated nodes do not shadow prefixes used by retained QName attributes', () => {
  const draft = parseOmml(`<oMath xmlns="${OMML_NS}" xmlns:m="urn:retained" xmlns:ext="urn:metadata"><r ext:reference="m:Value"><rPr><ext:opaque ext:reference="m:Value"/></rPr><t>x^2</t></r></oMath>`);
  const result = expandOmmlShortcut(draft, fields(draft)[0].id, 3);
  const roundTrip = parseOmml(serializeOmml(result.draft));
  for (const run of all(roundTrip.root, 'r')) {
    assert.equal(run.lookupNamespaceURI('m'), 'urn:retained');
    assert.equal(run.getAttributeNS('urn:metadata', 'reference'), 'm:Value');
    assert.equal(all(run, 'opaque', 'urn:metadata')[0].lookupNamespaceURI('m'), 'urn:retained');
  }
});
check('typed markup remains escaped mathematical text', () => {
  const result = expand('x^2+<script>');
  assert.ok(result);
  assert.equal(all(result.draft.root, 'script', null).length, 0);
  assert.ok(serializeOmml(result.draft).includes('&lt;'));
});
check('symbol correction preserves manual breaks; structural splitting rejects them', () => {
  const source = value => parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:r><m:rPr><m:brk m:alnAt="1"/></m:rPr><m:t>${value}</m:t></m:r></m:oMath>`);
  const symbol = source('\\alpha'), field = fields(symbol)[0];
  assert.equal(all(expandOmmlShortcut(symbol, field.id, field.value.length).draft.root, 'brk').length, 1);
  const fraction = source('a/b'), before = serializeOmml(fraction);
  assert.throws(() => expandOmmlShortcut(fraction, fields(fraction)[0].id, 3), /manual break/);
  assert.equal(serializeOmml(fraction), before);
});
check('unknown run children are never dropped to make a shortcut fit', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}" xmlns:ext="urn:retained"><m:r><ext:opaque>keep</ext:opaque><m:t>x^2</m:t></m:r></m:oMath>`), before = serializeOmml(draft);
  assert.throws(() => expandOmmlShortcut(draft, fields(draft)[0].id, 3), /safely/);
  assert.equal(serializeOmml(draft), before);
});
check('linear fragment size and depth are bounded without changing its text', () => {
  assert.equal(expand('x'.repeat(2048) + '^2'), null);
  assert.equal(expand('{'.repeat(30) + 'x^2' + '}'.repeat(30)), null);
});
check('navigation can leave a completed imported fraction without modifying operands', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>`);
  const result = leaveOmmlStructure(draft, fields(draft)[1].id);
  assert.equal(focused(result).role, 'expression');
  assert.equal(focused(result).value, '');
  assert.deepEqual(canonicalXml(all(result.draft.root, 'f')[0]), canonicalXml(all(draft.root, 'f')[0]));
  const left = leaveOmmlStructure(draft, fields(draft)[0].id, -1);
  assert.equal(fields(left.draft)[0].id, left.fieldId);
});
check('navigation reuses an existing neighbour rather than adding empty runs', () => {
  const result = expand('x^2TAIL', 3), exponent = fields(result.draft).find(field => field.role === 'superscript');
  const exit = leaveOmmlStructure(result.draft, exponent.id);
  assert.strictEqual(exit.draft, result.draft);
  assert.equal(focused(exit).value, 'TAIL');
  assert.equal(exit.selectionStart, 0);
});
check('navigation creates an insertion point between adjacent structures', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f><m:rad><m:radPr><m:degHide/></m:radPr><m:deg><m:r><m:t>hidden</m:t></m:r></m:deg><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>`);
  const result = leaveOmmlStructure(draft, fields(draft).find(field => field.value === 'b').id);
  assert.equal(focused(result).role, 'expression');
  assert.equal(focused(result).value, '');
  assert.deepEqual(ommlInputFields(result.draft).map(field => field.value), ['a', 'b', '', 'x']);
  assert.deepEqual(canonicalXml(all(result.draft.root, 'rad')[0]), canonicalXml(all(draft.root, 'rad')[0]));
  const left = leaveOmmlStructure(draft, fields(draft).find(field => field.value === 'x').id, -1);
  assert.equal(focused(left).role, 'expression');
  assert.deepEqual(ommlInputFields(left.draft).map(field => field.value), ['a', 'b', '', 'x']);
});
check('leaving a nested fraction keeps insertion inside its parent argument', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:f><m:num><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:num><m:den><m:r><m:t>c</m:t></m:r></m:den></m:f></m:oMath>`);
  const result = leaveOmmlStructure(draft, fields(draft).find(field => field.value === 'b').id);
  assert.equal(focused(result).role, 'numerator');
  const changed = setOmmlField(result.draft, result.fieldId, '+d');
  assert.equal(all(changed.root, 'num')[0].textContent, 'ab+d');
  assert.equal(all(changed.root, 'den').at(-1).textContent, 'c');
});
check('input navigation skips a hidden root index and restores it when shown', () => {
  for (const hidden of ['<m:degHide/>', '<m:degHide m:val="1"/>', '<m:degHide m:val="true"/>']) {
    const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:rad><m:radPr>${hidden}</m:radPr><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>`);
    assert.deepEqual(fields(draft).map(field => field.value), ['3', 'x'], 'The hidden index remains available in the lossless model');
    assert.deepEqual(ommlInputFields(draft).map(field => field.value), ['x']);
    assert.strictEqual(ommlInputFields(draft), ommlInputFields(draft), 'One immutable draft reuses its navigation list');
    const shown = setOmmlProperty(draft, ommlInputFields(draft)[0].id, 'degHide', '0');
    assert.deepEqual(ommlInputFields(shown).map(field => field.value), ['3', 'x']);
    assert.deepEqual(ommlInputFields(draft).map(field => field.value), ['x'], 'The earlier draft stays unchanged for undo');
  }
});
check('n-ary hidden limits and invisible phantom content are not keyboard stops', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:nary><m:naryPr><m:subHide/><m:supHide m:val="1"/></m:naryPr><m:sub><m:r><m:t>lower</m:t></m:r></m:sub><m:sup><m:r><m:t>upper</m:t></m:r></m:sup><m:e><m:r><m:t>operand</m:t></m:r></m:e></m:nary><m:phant><m:phantPr><m:show m:val="false"/></m:phantPr><m:e><m:r><m:t>hidden</m:t></m:r></m:e></m:phant><m:phant><m:e><m:r><m:t>visible</m:t></m:r></m:e></m:phant></m:oMath>`);
  assert.deepEqual(ommlInputFields(draft).map(field => field.value), ['operand', 'visible']);
  assert.deepEqual(fields(draft).map(field => field.value), ['lower', 'upper', 'operand', 'hidden', 'visible']);
  const lower = setOmmlProperty(draft, ommlInputFields(draft)[0].id, 'subHide', '0');
  assert.deepEqual(ommlInputFields(lower).map(field => field.value), ['lower', 'operand', 'visible']);
});
check('simplified projections keep every visible parameter reachable', () => {
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}">${Array.from({ length: 1100 }, (_, index) => `<m:r><m:t>${index}</m:t></m:r>`).join('')}</m:oMath>`);
  assert.equal(ommlPreview(draft, fields(draft)[0].id).simplified, true);
  assert.equal(ommlInputFields(draft).length, 1100);
  assert.equal(ommlInputFields(draft).at(-1).value, '1099');
});
const navigationFixture = () => parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:r><m:t/></m:r><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f><m:rad><m:radPr><m:degHide/></m:radPr><m:deg/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>`);
check('materializing another leaf removes only navigation-created runs', () => {
  const source = navigationFixture(), before = serializeOmml(source);
  const projected = leaveOmmlStructure(source, fields(source).find(field => field.value === 'b').id);
  const numerator = fields(projected.draft).find(field => field.value === 'a');
  const prepared = materializeOmmlNavigation(projected.draft, numerator.id);
  assert.equal(serializeOmml(prepared.draft), before, 'Merely visited empty runs are not materialized');
  assert.equal(prepared.fieldId, fields(source).find(field => field.value === 'a').id);
  const edited = setOmmlField(prepared.draft, prepared.fieldId, 'c');
  assert.deepEqual(canonicalXml(serializeOmml(edited)), canonicalXml(serializeOmml(setOmmlField(source, prepared.fieldId, 'c'))));
  assert.equal(fields(edited)[0].value, '', 'The imported empty run is retained');
  assert.equal(serializeOmml(source), before);
  assert.deepEqual(ommlInputFields(projected.draft).map(field => field.value), ['', 'a', 'b', '', 'x'], 'The earlier projection is still immutable');
});
check('materialization remaps shifted paths through multiple navigation insertions', () => {
  const source = navigationFixture();
  const first = leaveOmmlStructure(source, fields(source).find(field => field.value === 'b').id);
  const second = leaveOmmlStructure(first.draft, fields(first.draft).find(field => field.value === 'x').id);
  const prepared = materializeOmmlNavigation(second.draft, fields(second.draft).find(field => field.value === 'x').id);
  assert.equal(prepared.fieldId, fields(source).find(field => field.value === 'x').id);
  assert.equal(serializeOmml(prepared.draft), serializeOmml(source));
});
check('materializing input keeps its active temporary slot and drops the others', () => {
  const source = navigationFixture();
  const first = leaveOmmlStructure(source, fields(source).find(field => field.value === 'b').id);
  const second = leaveOmmlStructure(first.draft, fields(first.draft).find(field => field.value === 'x').id);
  const prepared = materializeOmmlNavigation(second.draft, second.fieldId, true);
  assert.deepEqual(ommlInputFields(prepared.draft).map(field => field.value), ['', 'a', 'b', 'x', '']);
  assert.equal(focused(prepared).value, '');
  const edited = setOmmlField(prepared.draft, prepared.fieldId, '+c');
  assert.deepEqual(ommlInputFields(edited).map(field => field.value), ['', 'a', 'b', 'x', '+c']);
  const after = materializeOmmlNavigation(edited, prepared.fieldId, false);
  assert.strictEqual(after.draft, edited, 'An actual typed run is no longer transient');
});
check('property materialization removes the active slot but identifies its exact outer structure', () => {
  const source = parseOmml(`<m:oMath xmlns:m="${OMML_NS}"><m:f><m:num><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:num><m:den><m:r><m:t>c</m:t></m:r></m:den></m:f></m:oMath>`);
  const projected = leaveOmmlStructure(source, fields(source).find(field => field.value === 'b').id);
  const prepared = materializeOmmlNavigation(projected.draft, projected.fieldId, false);
  assert.equal(serializeOmml(prepared.draft), serializeOmml(source));
  assert.equal(prepared.structureId, '0');
  const edited = setOmmlProperty(prepared.draft, prepared.structureId, 'type', 'noBar');
  assert.equal(all(all(edited.root, 'f')[0], 'fPr')[0].firstChild.getAttributeNS(OMML_NS, 'val'), 'noBar');
  assert.deepEqual(canonicalXml(all(edited.root, 'f')[1]), canonicalXml(all(source.root, 'f')[1]), 'The inner fraction was not selected by a fallback leaf');
});
check('materialization reuses an untouched source and refuses a modified transient marker', () => {
  const source = navigationFixture(), id = fields(source).find(field => field.value === 'a').id;
  assert.strictEqual(materializeOmmlNavigation(source, id).draft, source);
  const projected = leaveOmmlStructure(source, fields(source).find(field => field.value === 'b').id);
  const transient = all(projected.draft.root, 't').find(leaf => leaf.parentNode.parentNode === projected.draft.root
    && leaf.parentNode.previousSibling?.localName === 'f');
  transient.textContent = 'unexpected external edit';
  assert.throws(() => materializeOmmlNavigation(projected.draft, projected.fieldId, false), /modified/,
    'Unexpected data is never deleted by cleanup');
});

console.log(`${passed} shortcut checks passed; ${failures.length} failed.`);
if (failures.length) process.exitCode = 1;
