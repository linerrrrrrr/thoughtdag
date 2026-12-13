import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/office-document-preview.ts';
    export * from './src/lib/office-preview-navigation.ts';
  ` },
  bundle: true, platform: 'node', format: 'esm', write: false, loader: { '.css': 'text' },
  define: { 'import.meta.env': '{}' },
});
const { normalizeOfficePreviewText, locateOfficePreviewHighlight, loadOfficePreview, officePreviewAttachment } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

let pageReads = 0;
const pages = [
  ['First page heading ', 'Unmarked repeated passage ', 'inter', '\u00ad', 'national fi', 'le.'],
  ['Second page before ', 'repeated ', 'passage', ' after second ', 'cross-page '],
  ['highlight continues here. ', 'Third page suffix.'],
];
const document = { numPages: pages.length, getPage: async page => {
  pageReads++;
  return { getTextContent: async () => ({ items: pages[page - 1].map(str => ({ str })) }) };
} };
assert.equal(normalizeOfficePreviewText('ﬁle inter\u00adnational\n字 段'), 'fileinternational字段');
const second = await locateOfficePreviewHighlight(document, {
  text: 'repeated passage', fraction: .1, prefix: 'before ', suffix: ' after second',
});
assert.equal(second.page, 2, 'Source context chooses the correct repeated passage even when its fraction changed');
assert.equal(await locateOfficePreviewHighlight(document, { text: 'repeated passage', fraction: 0 }), undefined,
  'A fraction alone cannot select an ambiguous repeated excerpt');
const first = await locateOfficePreviewHighlight(document, { text: 'repeated passage', fraction: 1, prefix: 'Unmarked ' });
assert.equal(first.page, 1);
assert.equal(pageReads, 3, 'Repeated jumps reuse text indexing without painting offscreen pages');
const duplicatedContext = { numPages: 2, getPage: async () => ({
  getTextContent: async () => ({ items: [{ str: 'identical before repeated passage identical after' }] }),
}) };
for (const fraction of [0, .5, 1]) {
  assert.equal(await locateOfficePreviewHighlight(duplicatedContext, { text: 'repeated passage', fraction,
    prefix: 'identical before ', suffix: ' identical after' }), undefined,
  'Identical excerpts and surrounding context remain ambiguous regardless of the saved fraction');
}
const split = await locateOfficePreviewHighlight(document, { text: 'cross-page highlight continues here.', fraction: .7 });
assert.deepEqual(split, { page: 2, text: 'cross-page', occurrence: 0 });
assert.equal(await locateOfficePreviewHighlight(document, { text: 'missing passage', fraction: .5 }), undefined);
const cancelled = new AbortController();
cancelled.abort();
await assert.rejects(locateOfficePreviewHighlight(document, { text: 'page', fraction: 0 }, cancelled.signal), { name: 'AbortError' });

const access = { id: 'preview-session', clientToken: 'private-preview-token' };
const originalFetch = globalThis.fetch;
const original = { id: 'document', name: 'Styled.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  content: 'original-docx', size: 123, contentInVault: true, contentVaultId: 'original-vault', nodeFileRevision: 'working-file',
  documentHighlights: [{ id: 'mark', text: 'passage', fraction: .5, color: '#ffff00' }] };
const requests = [];
let release;
let invalid = false;
let revisionHeader = 'matching';
globalThis.fetch = async (url, options) => {
  requests.push({ url, options });
  if (requests.length === 1) await new Promise(resolve => { release = resolve; });
  const revision = new URL(url, 'http://fixture.test').searchParams.get('revision');
  return new Response(invalid ? '<html>not a PDF</html>' : '%PDF-1.7\nfixture\n%%EOF', { headers: {
    'content-type': 'application/pdf',
    ...(revisionHeader === 'missing' ? {} : { 'x-document-revision': revisionHeader === 'matching' ? revision : '0'.repeat(64) }),
  } });
};
try {
  const source = { access, revision: 'a'.repeat(64) };
  const interrupted = new AbortController();
  const abandoned = loadOfficePreview(source, interrupted.signal);
  const retained = loadOfficePreview(source);
  interrupted.abort();
  await assert.rejects(abandoned, { name: 'AbortError' });
  release();
  const bytes = await retained;
  assert.equal(requests.length, 1, 'One host cancelling must not repeat or cancel another host’s conversion');
  assert.equal(requests[0].options.method, undefined, 'Reading a projection is a GET, not a save');
  assert.equal(requests[0].options.headers.authorization, 'Bearer private-preview-token');
  assert.ok(requests[0].url.endsWith(`/preview?revision=${source.revision}`));
  assert.ok(!requests[0].url.includes(access.clientToken), 'Capabilities belong in the header, never a URL');
  const cached = await loadOfficePreview(source);
  assert.notEqual(cached.buffer, bytes.buffer, 'Each PDF consumer owns its transferable bytes');
  const projection = officePreviewAttachment(original, source.revision, bytes);
  assert.equal(projection.id, 'office-preview:document');
  assert.equal(projection.type, 'application/pdf');
  assert.equal(projection.documentFrozen, true);
  assert.equal(projection.pdfFileRevision, source.revision);
  for (const key of ['contentInVault', 'contentVaultId', 'nodeFileRevision', 'documentHighlights', 'editedDocxRevision']) {
    assert.equal(projection[key], undefined, 'A projection cannot inherit canonical persistence or highlight-write identity');
  }
  assert.equal(original.content, 'original-docx');
  invalid = true;
  await assert.rejects(loadOfficePreview({ access, revision: 'b'.repeat(64) }), error => error.code === 'invalid-preview');
  invalid = false;
  await loadOfficePreview({ access, revision: 'b'.repeat(64) });
  assert.equal(requests.length, 3, 'Failed projections are retryable and do not poison the revision cache');
  for (const header of ['missing', 'mismatched']) {
    revisionHeader = header;
    await assert.rejects(loadOfficePreview({ access, revision: 'c'.repeat(64) }), error => error.code === 'invalid-preview-revision',
      'The PDF must identify the requested source revision before entering its cache');
  }
  revisionHeader = 'matching';
  await loadOfficePreview({ access, revision: 'c'.repeat(64) });
  assert.equal(requests.length, 6, 'A rejected revision header remains retryable');
  await assert.rejects(loadOfficePreview({ access, revision: '../other' }), error => error.code === 'invalid-revision');
  const local = { ...access, native: true, embeddedOrigin: 'http://127.0.0.1:32000' };
  let started, localReads = 0;
  const fetching = new Promise(resolve => { started = resolve; });
  globalThis.fetch = async (_url, { signal }) => {
    localReads++;
    started();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const active = new AbortController(), queued = new AbortController();
  const busy = loadOfficePreview({ access: local, revision: 'd'.repeat(64) }, active.signal);
  await fetching;
  const stale = loadOfficePreview({ access: local, revision: 'e'.repeat(64) }, queued.signal);
  queued.abort();
  await assert.rejects(stale, { name: 'AbortError' });
  active.abort();
  await assert.rejects(busy, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(localReads, 1, 'Abandoning the last local reader cancels queued conversions before reading a file');
} finally { globalThis.fetch = originalFetch; }
console.log('PASS immutable office preview transport, read-only projection identity, bounded shared caching and PDF passage navigation');
