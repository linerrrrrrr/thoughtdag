import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { createOfficeInteractionFixture } from './office-document-fixture.mjs';
import { pngPixels } from './png-pixels.mjs';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const reviewer = 'w:author="Reviewer" w:date="2026-01-01T00:00:00Z"';
// A synthetic 4 x 4 RGB checkerboard. Compare pixels after export, allowing PNG recompression.
const figure = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAHklEQVR4nGNQTX6tmvz66zzur/O4GVA4EAoihMIBAH9CGInzV3tzAAAAAElFTkSuQmCC', 'base64');

export async function createEmbeddedFixture() {
  const zip = await JSZip.loadAsync(await createOfficeInteractionFixture());
  const read = name => zip.file(name).async('string');
  const parts = { header: 'header1.xml', footer: 'footer1.xml', comments: 'comments.xml' };
  const types = await read('[Content_Types].xml');
  zip.file('[Content_Types].xml', types.replace('</Types>', `
    <Default Extension="png" ContentType="image/png"/>
    ${Object.entries(parts).map(([type, file]) =>
      `<Override PartName="/word/${file}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join('')}
  </Types>`));
  const rels = await read('word/_rels/document.xml.rels');
  zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', `
    ${Object.entries({ ...parts, image: 'media/checker.png' }).map(([type, file]) =>
      `<Relationship Id="r${type}" Type="${rel}/${type}" Target="${file}"/>`).join('')}
  </Relationships>`));
  zip.file('word/media/checker.png', figure);
  zip.file('word/header1.xml', `<w:hdr xmlns:w="${word}"><w:p><w:r><w:t>研究记录</w:t></w:r></w:p></w:hdr>`);
  zip.file('word/footer1.xml', `<w:ftr xmlns:w="${word}"><w:p><w:r><w:t>内部校样</w:t></w:r></w:p></w:ftr>`);
  zip.file('word/comments.xml', `<w:comments xmlns:w="${word}">
    <w:comment w:id="0" ${reviewer}><w:p><w:r><w:t>请核对数据来源。</w:t></w:r></w:p></w:comment>
  </w:comments>`);
  const styles = await read('word/styles.xml');
  zip.file('word/styles.xml', styles.replace('</w:styles>', `
    <w:style w:type="paragraph" w:styleId="Heading1">
      <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
      <w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
    </w:style>
  </w:styles>`));

  // Keep the existing first-page interaction targets and an ordinary final paragraph for Ctrl+End.
  const document = await read('word/document.xml');
  zip.file('word/document.xml', document
    .replace('<w:document ', `<w:document xmlns:r="${rel}" xmlns:a="${drawing}"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" `)
    .replace('<w:sectPr>', `
      <w:p><w:r><w:br w:type="page"/></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 实验记录</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>重点结论</w:t></w:r></w:p>
      <w:p><w:r><w:drawing><wp:inline>
        <wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="Checkerboard"/>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
          <pic:nvPicPr><pic:cNvPr id="0" name="checker.png"/><pic:cNvPicPr/></pic:nvPicPr>
          <pic:blipFill><a:blip r:embed="rimage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
          <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="381000" cy="381000"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
        </pic:pic></a:graphicData></a:graphic>
      </wp:inline></w:drawing></w:r></w:p>
      <w:p><w:commentRangeStart w:id="0"/><w:r><w:t>样本数量</w:t></w:r><w:commentRangeEnd w:id="0"/>
        <w:r><w:commentReference w:id="0"/></w:r></w:p>
      <w:p><w:del w:id="1" ${reviewer}><w:r><w:delText>初稿</w:delText></w:r></w:del>
        <w:ins w:id="2" ${reviewer}><w:r><w:t>修订稿</w:t></w:r></w:ins></w:p>
      <w:p><w:r><w:t>正文结束。</w:t></w:r></w:p>
      <w:sectPr><w:headerReference w:type="default" r:id="rheader"/><w:footerReference w:type="default" r:id="rfooter"/>`)
    .replace('<w:pgMar ', '<w:pgMar w:header="720" w:footer="720" w:gutter="0" '));
  zip.forEach((_, entry) => { entry.date = new Date('2026-01-01T00:00:00Z'); });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const elements = (node, name, ns = word) => Array.from(node.getElementsByTagNameNS(ns, name));
const first = (node, name, ns) => {
  const [element] = elements(node, name, ns);
  assert.ok(element, `Missing ${name} in ${node.nodeName}`);
  return element;
};
const attr = (node, name = 'val') => node.getAttributeNS(word, name);
const text = (node, ns = word) => elements(node, 't', ns).map(t => t.textContent).join('');

// Resolve references by type and current ID. Editors can renumber parts, styles and comments.
export async function assertEmbeddedFixture(buffer) {
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  async function xml(path) {
    const file = zip.file(path);
    assert.ok(file, `Missing DOCX part ${path}`);
    const parser = new DOMParser({ errorHandler: message => assert.fail(`${path}: ${message}`) });
    return parser.parseFromString(await file.async('string'), 'application/xml');
  }
  const body = first(await xml('word/document.xml'), 'body');
  const links = elements(await xml('word/_rels/document.xml.rels'), 'Relationship', packageRel);
  function target(type, ref, key = 'id') {
    const id = ref?.getAttributeNS(rel, key);
    const link = links.find(item => item.getAttribute('Type') === `${rel}/${type}`
      && (!ref || (id && item.getAttribute('Id') === id)));
    assert.ok(link, `Missing ${type} relationship ${id ?? ''}`);
    assert.notEqual(link.getAttribute('TargetMode'), 'External');
    return posix.resolve('/word', link.getAttribute('Target')).slice(1);
  }

  const fraction = first(first(body, 'oMath', math), 'f', math);
  assert.equal(text(first(fraction, 'num', math), math), 'α');
  assert.equal(text(first(fraction, 'den', math), math), 'b');
  const tables = elements(body, 'tbl');
  assert.deepEqual(tables.map(table => elements(table, 'tr').map(row =>
    elements(row, 'tc').map(cell => text(cell)))), [
    [['Fixed example'], ['A1', 'A2'], ['B1', 'B2']], [['C1', 'C2'], ['D1', 'D2']],
  ]);
  assert.equal(attr(first(first(tables[0], 'tc'), 'gridSpan')), '2');
  assert.ok(elements(body, 'br').some(br => attr(br, 'type') === 'page'), 'Missing manual page break');
  const heading = elements(body, 'p').find(p => text(p) === '第一章 实验记录');
  assert.ok(heading, 'Missing Chinese heading');
  const styleId = attr(first(heading, 'pStyle'));
  const style = elements(await xml(target('styles')), 'style').find(s => attr(s, 'styleId') === styleId);
  assert.ok(style, `Missing heading style ${styleId}`);
  assert.equal(attr(first(style, 'outlineLvl')), '0');
  assert.equal(attr(first(style, 'sz')), '32');
  const highlighted = elements(body, 'r').filter(run => elements(run, 'highlight').some(h => attr(h) === 'yellow'));
  assert.equal(highlighted.map(run => text(run)).join(''), '重点结论');
  const section = first(body, 'sectPr');
  for (const [type, expected] of [['header', '研究记录'], ['footer', '内部校样']]) {
    const reference = first(section, `${type}Reference`);
    assert.equal(text(await xml(target(type, reference))), expected);
  }

  const blip = first(first(body, 'drawing'), 'blip', drawing);
  const image = zip.file(target('image', blip, 'embed'));
  assert.ok(image, 'Missing embedded picture data');
  const actual = pngPixels(await image.async('nodebuffer')), expected = pngPixels(figure);
  assert.deepEqual([actual.width, actual.height], [expected.width, expected.height]);
  for (let y = 0; y < expected.height; y++) {
    for (let x = 0; x < expected.width; x++) assert.deepEqual(actual.color(x, y), expected.color(x, y));
  }

  const anchor = elements(body, 'p').find(p => text(p) === '样本数量');
  assert.ok(anchor, 'Missing annotated paragraph');
  const commentId = attr(first(anchor, 'commentReference'), 'id');
  assert.ok(commentId, 'Missing comment ID');
  for (const name of ['commentRangeStart', 'commentRangeEnd']) assert.equal(attr(first(anchor, name), 'id'), commentId);
  const comment = elements(await xml(target('comments')), 'comment').find(c => attr(c, 'id') === commentId);
  assert.ok(comment, 'Missing anchored comment');
  assert.equal(text(comment), '请核对数据来源。');
  assert.equal(first(first(body, 'del'), 'delText').textContent, '初稿');
  assert.equal(text(first(body, 'ins')), '修订稿');
  assert.ok(text(body).includes('正文结束。'), 'Missing final paragraph');
}
