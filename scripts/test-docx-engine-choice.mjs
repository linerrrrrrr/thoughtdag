import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

const parses = new Map();
globalThis.DOMParser = class extends DOMParser {
  parseFromString(xml, mime) {
    parses.set(xml, (parses.get(xml) ?? 0) + 1);
    return super.parseFromString(xml, mime);
  }
};
const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: "export * from './src/lib/docx-engine-choice.ts';" },
  bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { getDocxEngineChoice } = module.exports;
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const run = text => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = text => `<w:p>${run(text)}</w:p>`;
const body = content => `<w:document xmlns:w="${WORD}"><w:body>${content}</w:body></w:document>`;
const math = (prefix = 'm') => `<${prefix}:oMath xmlns:${prefix}="${MATH}"><${prefix}:r><${prefix}:t>x</${prefix}:t></${prefix}:r></${prefix}:oMath>`;
const header = content => `<w:hdr xmlns:w="${WORD}">${content}</w:hdr>`;
const relationships = content => `<Relationships xmlns="${REL}">${content}</Relationships>`;
const relationship = (target, kind = 'header', extra = '') => `<Relationship Id="rId1" Type="${TYPES}/${kind}" Target="${target}" ${extra}/>`;
const standard = { engine: 'standard', reason: 'default' };
const storyMath = { engine: 'legacy', reason: 'header-footer-equations' };
const cjk = { engine: 'legacy', reason: 'cjk-layout' };
async function fixture(parts = {}) {
  const archive = new JSZip();
  archive.file('word/document.xml', body(paragraph('English body')));
  for (const [name, content] of Object.entries(parts)) archive.file(name, content);
  return archive.generateAsync({ type: 'uint8array' });
}
async function check(name, parts, expected) {
  assert.deepEqual(await getDocxEngineChoice(await fixture(parts)), expected, name);
  console.log('PASS', name);
}

await check('plain documents keep the standard engine', {}, standard);
await check('body-only formulas keep the standard engine', { 'word/document.xml': body(`<w:p>${math()}</w:p>`) }, standard);
await check('CJK mixed text across formatted runs keeps the legacy decision', {
  'word/document.xml': body(`<w:p>${run('中文')}${run(' ')}${run('text')}</w:p>`),
}, cjk);
await check('CJK without an internal space keeps the previous standard decision', { 'word/document.xml': body(paragraph(' 中文 ')) }, standard);
await check('CJK in a header keeps the existing layout decision', { 'word/header1.xml': header(paragraph('日本語 text')) }, cjk);
await check('CJK in math alone does not change the previous text-layout condition', {
  'word/document.xml': body(`<w:p>${math().replace('>x<', '>中文 text<')}</w:p>`),
}, standard);
await check('a relationship-owned header formula selects legacy', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml')),
  'word/header1.xml': header(`<w:p>${math()}</w:p>`),
}, storyMath);
await check('OMML prefix aliases in a standard header remain editable', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml')),
  'word/header1.xml': header(`<w:p>${math('equation')}</w:p>`),
}, storyMath);
await check('custom relative part names do not change renderers', {
  'word/_rels/document.xml.rels': relationships(relationship('headers/equation.xml')),
  'word/headers/equation.xml': header(`<w:p>${math('equation')}</w:p>`),
}, standard);
await check('a standard absolute footer part and default OMML namespace are resolved', {
  'word/_rels/document.xml.rels': relationships(relationship('/word/footer1.xml', 'footer')),
  'word/footer1.xml': `<ftr xmlns="${WORD}"><p><oMathPara xmlns="${MATH}"><oMath><r><t>x</t></r></oMath></oMathPara></p></ftr>`,
}, storyMath);
await check('a custom absolute footer part keeps the standard engine', {
  'word/_rels/document.xml.rels': relationships(relationship('/custom/footer.xml', 'footer')),
  'custom/footer.xml': `<ftr xmlns="${WORD}"><p><oMathPara xmlns="${MATH}"><oMath><r><t>x</t></r></oMath></oMathPara></p></ftr>`,
}, standard);
await check('parent-relative custom targets and escaped part names keep the standard engine', {
  'word/_rels/document.xml.rels': relationships(relationship('../parts/footer%20math.xml', 'footer')),
  'parts/footer math.xml': header(math()),
}, standard);
await check('aliased package relationships cannot select an unsupported legacy writer', {
  'word/_rels/document.xml.rels': `<rels:Relationships xmlns:rels="${REL}">${relationship('header1.xml').replace('<Relationship', '<rels:Relationship')}</rels:Relationships>`,
  'word/header1.xml': header(math()),
}, standard);
await check('aliased relationship children also keep the standard engine', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml', 'header', `xmlns:rels="${REL}"`).replace('<Relationship', '<rels:Relationship')),
  'word/header1.xml': header(math()),
}, standard);
await check('strict relationship types unsupported by the legacy synchronizer keep the standard engine', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml').replace(TYPES, 'http://purl.oclc.org/ooxml/officeDocument/relationships')),
  'word/header1.xml': header(math()),
}, standard);
await check('URI decoding that disagrees with the native part locator keeps the standard engine', {
  'word/_rels/document.xml.rels': relationships(relationship('header%31.xml')),
  'word/header1.xml': header(math()),
}, standard);
await check('header/footer part kinds must match their relationship type', {
  'word/_rels/document.xml.rels': relationships(relationship('footer1.xml', 'header')),
  'word/footer1.xml': header(math()),
}, standard);
await check('unsupported story relationships do not override the original CJK layout decision', {
  'word/document.xml': body(paragraph('中文 text')),
  'word/_rels/document.xml.rels': relationships(relationship('headers/equation.xml')),
  'word/headers/equation.xml': header(math()),
}, cjk);
await check('unrelated parts do not change routing', { 'word/header1.xml': header(math()), 'word/footnotes.xml': header(math()) }, standard);
await check('external relationships do not read a similarly named local part', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml', 'header', 'TargetMode="External"')),
  'word/header1.xml': header(math()),
}, standard);
await check('external URLs and missing parts are ignored', {
  'word/_rels/document.xml.rels': relationships(relationship('https://example.invalid/header.xml') + relationship('missing.xml', 'footer')),
}, standard);
await check('unrelated relationship types do not become stories', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml', 'image')),
  'word/header1.xml': header(math()),
}, standard);
await check('a same-name node in a different namespace is not Office Math', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml')),
  'word/header1.xml': header(math().replace(MATH, 'urn:not-office-math')),
}, standard);
await check('escaped text and comments containing oMath are not formulas', {
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml')),
  'word/header1.xml': header(`${paragraph('&lt;m:oMath&gt;example&lt;/m:oMath&gt;')}<!-- ${math()} -->`),
}, standard);

const sharedHeader = header(`<w:p>${run('中文')}${math('equation')}</w:p>`);
const sharedFixture = await fixture({
  'word/_rels/document.xml.rels': relationships(relationship('header1.xml') + relationship('header1.xml', 'footer')),
  'word/header1.xml': sharedHeader,
});
let zipReads = 0;
const reads = new Map();
const load = JSZip.loadAsync;
JSZip.loadAsync = async (...args) => {
  zipReads++;
  const archive = await load.apply(JSZip, args);
  for (const part of Object.values(archive.files)) {
    const read = part.async.bind(part);
    part.async = (...input) => { reads.set(part.name, (reads.get(part.name) ?? 0) + 1); return read(...input); };
  }
  return archive;
};
parses.clear();
try {
  assert.deepEqual(await getDocxEngineChoice(sharedFixture), storyMath);
  assert.equal(zipReads, 1, 'The checks share one ZIP load');
  assert.equal(reads.get('word/header1.xml'), 1, 'A header shared by both checks and relationships is inflated once');
  assert.equal(parses.get(sharedHeader), 1, 'CJK and math checks reuse the same parsed header');
} finally { JSZip.loadAsync = load; }
console.log('PASS bounded startup work: one ZIP load, one read/parse per shared part, no live editor or viewport dependency');
