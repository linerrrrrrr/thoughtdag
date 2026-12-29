import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/office-document-preview.ts';
    export * from './src/lib/office-preview-navigation.ts';
    export * from './src/lib/office-reading.ts';
    export { internAttachment } from './src/lib/attachment-vault.ts';
  ` },
  bundle: true, platform: 'node', format: 'esm', write: false, loader: { '.css': 'text' },
  define: { 'import.meta.env': '{}' },
  plugins: [{ name: 'preview-fixture', setup(builder) {
    builder.onResolve({ filter: /^idb-keyval$/ }, () => ({ namespace: 'fixture', path: 'vault' }));
    builder.onResolve({ filter: /\/(i18n|managed-document-file)$/ }, args =>
      args.importer.endsWith('office-reading.ts') ? { namespace: 'fixture', path: 'browser' } : undefined);
    builder.onLoad({ namespace: 'fixture', filter: /.*/ }, ({ path }) => ({ contents: path === 'vault' ? `
      const db = new Map();
      export const get = async k => db.get(k), set = async (k,v) => db.set(k,v), del = async k => db.delete(k);
      export const keys = async () => [...db.keys()], update = async (k,f) => db.set(k,f(db.get(k)));
    ` : `
      export const browserNamespace = () => 'fixture';
      export const useI18n = { getState: () => ({ lang: 'zh' }) };
    ` }));
  } }],
});
const { normalizeOfficePreviewText, locateOfficePreviewHighlight, loadOfficePreview, officePreviewAttachment,
  internAttachment, loadOfficeReading, peekOfficeReading } =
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
  assert.equal(projection.pdfHighlightsIndexed, true, 'Rendered Office pages keep their ink without a second PDF import');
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

const input = { projectId: 'project', nodeId: 'node', attachment: { ...original, contentInVault: false } };
const stored = { ...input, attachment: await internAttachment(input.attachment) };
const read = (request, controller = new AbortController()) => loadOfficeReading(request, controller.signal);
const uploads = [], previews = [];
let unblock, entered, fail = false;
const firstPreview = new Promise(resolve => { entered = resolve; });
globalThis.fetch = async (url, options) => {
  if (options.method === 'POST') {
    const request = JSON.parse(options.body);
    uploads.push(request);
    assert.ok(request.previewOnly && request.mode === 'view');
    if (fail) return new Response('{}', { status: 503 });
    const revision = uploads.length.toString(16).padStart(64, '0');
    return Response.json({ id: revision, clientToken: 'fixture', apiUrl: '', baseRevision: revision, draftRevision: revision,
      recoveredDraft: false, config: { token: '', document: { key: revision, title: request.name, fileType: 'docx', url: '' },
        documentType: 'word', editorConfig: { mode: 'view' } } });
  }
  const revision = new URL(url, 'http://fixture.test').searchParams.get('revision');
  previews.push(revision);
  if (previews.length === 1) await new Promise(resolve => { unblock = resolve; entered(); });
  return new Response('%PDF-1.7\n' + revision, { headers: { 'content-type': 'application/pdf', 'x-document-revision': revision } });
};
try {
  const a = new AbortController(), b = new AbortController();
  const canvas = read(input, a), chapter = read(input, b);
  await firstPreview;
  a.abort();
  b.abort();
  await Promise.all([canvas, chapter].map(job => assert.rejects(job, { name: 'AbortError' })));
  const pending = read(stored), concurrent = read(stored);
  unblock();
  const paper = await pending;
  assert.equal(paper, await concurrent);
  assert.equal(paper, peekOfficeReading(stored));
  assert.equal(paper, await read(stored));
  assert.equal(peekOfficeReading({ ...stored, attachment: { ...stored.attachment, nodeFileRevision: 'changed' } }), undefined);
  assert.deepEqual([uploads.length, previews.length], [1, 1], 'Vault migration and reopening share one upload and conversion');

  const short = { ...input, nodeId: 'short' };
  const ready = await read(short);
  const moved = { ...short, attachment: await internAttachment(short.attachment) };
  assert.equal(peekOfficeReading(moved), ready, 'A verified write keeps a visible projection mounted');
  assert.equal(peekOfficeReading({ ...short, attachment: { ...moved.attachment } }), undefined,
    'A restored attachment has no proof of an inline handoff');
  assert.equal(await read(moved), ready);
  assert.equal(peekOfficeReading({ ...short, attachment: { ...moved.attachment } }), ready);

  const draft = { ...stored, source: { access, revision: 'c'.repeat(64) } };
  assert.equal(peekOfficeReading(draft), undefined);
  assert.equal((await read(draft)).pdfFileRevision, draft.source.revision);
  assert.equal(peekOfficeReading(stored), paper);
  const replacement = { ...input, attachment: { ...input.attachment, content: 'modified-docx' } };
  assert.equal(peekOfficeReading(replacement), undefined);
  const changed = await read(replacement);
  assert.notEqual(changed, paper);
  assert.notEqual((await read(stored)).pdfFileRevision, changed.pdfFileRevision, 'Vault handoff compares actual content');
  const saved = { ...stored, attachment: await internAttachment({ ...stored.attachment, editedDocxContent: 'new-revision' }) };
  assert.equal(peekOfficeReading(saved), undefined);
  await read(saved);
  assert.equal(uploads.at(-1).content, 'new-revision');
  for (const other of [{ ...saved, projectId: 'other' }, { ...saved, nodeId: 'elsewhere' }]) {
    assert.equal(peekOfficeReading(other), undefined);
    assert.notEqual(await read(other), peekOfficeReading(saved));
  }
  const retry = { ...input, nodeId: 'retry' };
  fail = true;
  await assert.rejects(read(retry), { status: 503 });
  assert.equal(peekOfficeReading(retry), undefined);
  fail = false;
  assert.ok(await read(retry));
  for (let i = 0; i < 8; i++) await read({ ...input, nodeId: 'entry-' + i });
  assert.equal(peekOfficeReading(retry), undefined, 'The saved projection cache evicts idle entries');
} finally { globalThis.fetch = originalFetch; }
console.log('PASS one saved-package preview across canvas, chapters and vault transfer, isolated revisions, retries and eviction');
