// Real DOCX packages and the shared ruler projection, without a native editor
// transport double pretending to provide document geometry.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';

const dom = new JSDOM();
globalThis.DOMParser = dom.window.DOMParser;
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { createOfficeHighlightIndex } from './src/lib/office-document-highlights.ts';
    export { draftDocxHighlights, subscribeDocxHighlights } from './src/lib/docx-highlight-drafts.ts';
    export { liveDocxRulerData } from './src/lib/docx-ruler-data.ts';
    export { overviewRulerMarks } from './src/lib/overview-ruler.ts';
  ` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
});
const { createOfficeHighlightIndex, draftDocxHighlights, subscribeDocxHighlights, liveDocxRulerData, overviewRulerMarks } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const snapshot = async (first, second) => {
  const zip = new JSZip();
  const run = (text, color) => `<w:r>${color ? `<w:rPr><w:highlight w:val="${color}"/></w:rPr>` : ''}<w:t>${text}</w:t></w:r>`;
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>
    <w:p w14:paraId="00000001">${run('Repeated passage', first)}</w:p>
    <w:p w14:paraId="00000002">${run('Repeated passage', second)}</w:p>
    <w:p w14:paraId="00000003"><w:pPr><w:shd w:fill="FFFF00"/></w:pPr>${run('Paragraph fill is not a highlight')}</w:p>
    </w:body></w:document>`);
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  return { draftRevision: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('base64') };
};
const plain = await snapshot();
const marked = await snapshot('yellow', 'cyan');
const recolored = await snapshot('green', 'cyan');
const removed = await snapshot(undefined, 'cyan');
const samples = Object.fromEntries(Object.entries({ plain, marked, recolored, removed })
  .map(([key, value]) => [key, { ...value, baseRevision: plain.draftRevision }]));

try {
  const result = await (async () => {
    const check = (condition, message) => { assert.ok(condition, message); checks.push(message); };
    const checks = [];
    let file = { id: 'office-file', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      name: 'office.docx', content: samples.plain.content, documentHighlights: [] };
    const initial = JSON.stringify(file);
    let publications = 0;
    const stop = subscribeDocxHighlights(() => publications++);
    const index = createOfficeHighlightIndex(file);
    const data = () => ({ stepKind: 'file', question: '', response: '', attachments: [file] });
    const ticks = () => overviewRulerMarks(liveDocxRulerData(data()));

    await index.read(samples.marked, () => true);
    const original = ticks();
    check(original.length === 2 && new Set(original.map(mark => mark.id)).size === 2,
      'Native draft highlighting produces two independent ruler handles for repeated passages');
    check(original[0].color === '#ffff00' && original[1].color === '#00ffff',
      'Word highlight colors reach the shared overview model');
    check(JSON.stringify(file) === initial, 'Indexing a service draft never mutates the canonical attachment');
    const quiet = publications;
    await index.read(samples.marked, () => true);
    check(publications === quiet, 'The same immutable snapshot does not notify the canvas again');

    await index.read(samples.recolored, () => true);
    check(ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join() && ticks()[0].color === '#00ff00',
      'Recoloring preserves both ruler handle identities');
    await index.read(samples.removed, () => true);
    check(ticks().length === 1 && ticks()[0].id === original[1].id,
      'Erasing one repeated passage removes only its own overview handle');
    await index.read(samples.marked, () => true);
    check(ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join(),
      'Undo restores a removed highlight with its original handle');

    const sameIdOtherProject = { ...file };
    const previous = file;
    file = { ...file, name: 'renamed.docx' };
    index.setAttachment(file);
    check(draftDocxHighlights(previous) === undefined && draftDocxHighlights(file)?.length === 2
      && draftDocxHighlights(sameIdOtherProject) === undefined,
      'Metadata updates transfer the overlay without leaking to another project or clone');
    let current = true;
    const stale = index.read(samples.removed, () => current);
    current = false;
    await stale;
    check(ticks().length === 2, 'An invalidated asynchronous snapshot cannot replace the current ruler index');

    const committed = { ...file, content: samples.marked.content, documentHighlights: index.marks() };
    index.saved(committed, samples.marked.draftRevision);
    file = committed;
    check(draftDocxHighlights(previous) === undefined && draftDocxHighlights(file) === undefined
      && ticks().map(mark => mark.id).join() === original.map(mark => mark.id).join(),
      'Explicit save moves the same handles into canonical metadata and removes the draft overlay');
    await index.read({ ...samples.plain, baseRevision: samples.marked.draftRevision }, () => true);
    check(draftDocxHighlights(file)?.length === 0 && ticks().length === 0,
      'Removing every native highlight overrides a nonempty saved index');
    index.dispose();
    check(draftDocxHighlights(file) === undefined && ticks().length === 2,
      'Disposing the draft projection restores canonical overview metadata');
    stop();
    return checks;
  })();
  for (const message of result) console.log('PASS', message);
} finally {
  delete globalThis.DOMParser;
  dom.window.close();
}
