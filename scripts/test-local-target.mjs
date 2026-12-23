import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['src/lib/local-target.ts'], bundle: true, format: 'esm', platform: 'node', write: false });
const { localTargetOf, localFileHref, localPathHref, rehypeLocalFiles, safeMarkdownUrl } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

// File URLs pass through the Markdown sanitizer rewrite before the link
// component resolves them. That boundary must not decode a filename twice.
for (const target of [
  { path: 'C:/work/100%20report.pdf' },
  { path: 'C:/work/100%25report.pdf' },
  { path: 'D:/画布/指数预测论文/02-中文 文件.pdf' },
  { path: 'D:/Canvas Files/图解#1.html', hash: '#A1-06' },
  { path: '/tmp/step.htm', hash: '#/details:2' },
  { path: '/tmp/page.html#chapter' },
  { path: '/tmp/notes#L12' },
  { path: '/tmp/snapshot:12' },
  { path: '/tmp/100%20report.ts', line: 9, column: 3 },
  { path: '~/资料/100%20report.pdf' },
]) {
  const href = localFileHref(target);
  const tree = { type: 'root', children: [
    { type: 'element', tagName: 'a', properties: { href }, children: [] },
    { type: 'element', tagName: 'img', properties: { src: href }, children: [] },
  ] };
  assert.deepEqual(localTargetOf(href), target, 'A file URL preserves literal filename characters');
  rehypeLocalFiles()(tree);
  for (const element of tree.children) {
    const url = element.properties.href ?? element.properties.src;
    assert.deepEqual(localTargetOf(safeMarkdownUrl(url)), target, 'Sanitizer-safe links preserve the exact native target');
  }
}
console.log('PASS local Markdown rewrite preserves percent escapes and literal location-like filenames');

assert.deepEqual(localTargetOf('指数预测论文/02-%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6.pdf', 'D:\\画布\\a%20b'), {
  path: 'D:/画布/a%20b/指数预测论文/02-中文 文件.pdf',
});
assert.deepEqual(localTargetOf('../report.pdf', '/tmp/folder#L12/work'), { path: '/tmp/folder#L12/report.pdf' });
assert.deepEqual(localTargetOf('./report.pdf', '~/folder%25'), { path: '~/folder%25/report.pdf' });
assert.deepEqual(localTargetOf('src/file.ts#L12C4', 'C:/work/app'), { path: 'C:/work/app/src/file.ts', line: 12, column: 4 });
assert.deepEqual(localTargetOf('C:\\work\\file.ts:12:4'), { path: 'C:/work/file.ts', line: 12, column: 4 });
assert.deepEqual(localTargetOf('file:///C:/work/file.ts#L8-L12'), { path: 'C:/work/file.ts', line: 8 });
assert.deepEqual(localTargetOf('D:/Canvas Files/配置图解.html#A1-06'), { path: 'D:/Canvas Files/配置图解.html', hash: '#A1-06' });
assert.deepEqual(localTargetOf('./配置图解.HTM#步骤 2', 'D:/work'), { path: 'D:/work/配置图解.HTM', hash: '#%E6%AD%A5%E9%AA%A4%202' });
assert.deepEqual(localTargetOf('file:///D:/work/doc.html#L8C2'), { path: 'D:/work/doc.html', line: 8, column: 2 });
assert.deepEqual(localTargetOf('doc.html%23A1-06', '/tmp'), { path: '/tmp/doc.html#A1-06' });
assert.equal(localTargetOf('doc.html#%00', '/tmp'), null);
assert.deepEqual(localTargetOf('/tmp/notes%23L12'), { path: '/tmp/notes#L12' });
assert.deepEqual(localTargetOf('/tmp/snapshot%3A12'), { path: '/tmp/snapshot:12' });
assert.deepEqual(localTargetOf(localPathHref('src/100%20report.ts'), 'C:/work/a%20b'), { path: 'C:/work/a%20b/src/100%20report.ts' });
assert.deepEqual(localTargetOf(localPathHref('C:\\资料\\100%20report.pdf')), { path: 'C:/资料/100%20report.pdf' });
assert.deepEqual(localTargetOf(localPathHref('notes#L12'), '/tmp'), { path: '/tmp/notes#L12' });
assert.deepEqual(localTargetOf(localPathHref('snapshot:12'), '/tmp'), { path: '/tmp/snapshot:12' });
console.log('PASS relative URLs resolve against literal native working directories; only unescaped suffixes select source lines');

for (const url of [
  'https://example.com/file.pdf', 'mailto:a@example.com', 'javascript:alert(1)', 'data:text/html,a',
  '//server/share', '\\\\server\\share', 'file://server/share', '/tmp/%00file', '%2F%2Fserver/share',
]) assert.equal(localTargetOf(url, 'C:/work'), null, url);
assert.equal(localTargetOf('src/file.ts'), null);
assert.equal(localTargetOf('file.pdf', '\\\\server\\share'), null);
assert.equal(safeMarkdownUrl('javascript:alert(1)'), '');
assert.equal(safeMarkdownUrl('command:anything'), '');
console.log('PASS local URL normalization preserves protocol, control-character and network-share boundaries');
