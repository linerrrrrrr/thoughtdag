import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createOfficeDocumentFixture, inspectOfficeDocument } from './fixtures/office-document-fixture.mjs';

const origin = 'http://localhost:54321';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const docx = text => createOfficeDocumentFixture(text, '', { fraction: true, tables: true });
const original = await docx('原始内容');
const edited = await docx('本地草稿');
const newer = await docx('后续输入');
const source = bytes => ({ name: '公式与表格.docx', content: bytes.toString('base64'), lang: 'zh-CN' });
const draft = (bytes, expectedDraftRevision) => ({ content: bytes.toString('base64'), expectedDraftRevision });

async function fixture(t, overrides = {}, convert = async () => assert.fail('Unexpected conversion')) {
  const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-embedded-office-'));
  const env = {
    THOUGHTDAG_PACKAGED_HOME: root,
    ONLYOFFICE_URL: 'http://127.0.0.1:54322', ONLYOFFICE_CALLBACK_BASE_URL: 'http://127.0.0.1:54323',
    ONLYOFFICE_JWT_SECRET: 'inherited-configuration-must-be-ignored',
    ONLYOFFICE_CALLBACK_PORT: '0', ...overrides,
  };
  let host, clock = Date.now(), fetches = 0;
  const api = createServer((req, res) => host.handle(req, res));
  t.after(async () => {
    const closed = new Promise(resolve => api.close(resolve));
    api.closeAllConnections();
    await closed;
    await host?.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
    assert.equal(fetches, 0, 'The embedded host never contacts an external document or conversion service');
  });
  async function restart(nativeOrigin = origin) {
    await host?.close();
    host = createOnlyOfficeHost({ dataRoot: root, env, nativeOrigin, nativeConvert: convert, now: () => clock,
      fetchImpl: async () => { fetches++; throw new Error('Unexpected fetch'); } });
    await host.start();
    assert.equal(host.ingressAddress(), null, 'No callback or download listener');
  }
  await restart();
  await new Promise((resolve, reject) => {
    api.once('error', reject);
    api.listen(0, '127.0.0.1', resolve);
  });
  const apiOrigin = `http://127.0.0.1:${api.address().port}`;
  async function request(route, body, session, headers, signal) {
    const response = await fetch(apiOrigin + '/api/office/' + route, {
      method: body === undefined ? 'GET' : 'POST', signal,
      headers: { 'x-thoughtdag-office': '1', origin: apiOrigin,
        ...(session && { authorization: `Bearer ${session.clientToken}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, result: await response.json() };
  }
  const create = (bytes = original, extra = {}) =>
    request('sessions', { ...source(bytes), mode: 'edit', documentId: 'document', ...extra });
  const call = (session, action, body) => request(`sessions/${session.id}/${action}`, body, session);
  const metadataFile = session => path.join(root, 'office-sessions', session.id, 'session.json');
  const metadata = async session => JSON.parse(await readFile(metadataFile(session), 'utf8'));
  return { restart, request, create, call, metadata, metadataFile, advance(ms) { clock += ms; } };
}

test('disconnecting an unfinished PDF request cancels only that conversion and allows a retry', { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), cancelled = Promise.withResolvers();
  const signals = [];
  const { create, call, request, metadata } = await fixture(t, {}, async ({ action, signal }) => {
    assert.equal(action, 'pdf');
    signals.push(signal);
    if (signals.length === 1) {
      entered.resolve(signal);
      signal.addEventListener('abort', cancelled.resolve, { once: true });
      await cancelled.promise;
      signal.throwIfAborted();
    }
    return { content: 'JVBERi0=' };
  });
  const view = (await create(original, { mode: 'view', previewOnly: true })).result;
  const before = await metadata(view);
  const body = { action: 'pdf', revision: view.baseRevision };
  const client = new AbortController();
  const pending = request(`sessions/${view.id}/native`, body, view, undefined, client.signal);
  const first = await Promise.race([entered.promise, pending]);
  assert.ok(first instanceof AbortSignal && !first.aborted);
  client.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await cancelled.promise;
  assert.equal(first.aborted, true);
  assert.equal((await call(view, 'native', body)).status, 200);
  assert.equal(signals[1].aborted, false, 'Normal response completion must not cancel the conversion');
  assert.deepEqual(await metadata(view), before);
});

test('topic preparation only projects the current editor snapshot, without publishing it', async t => {
  const actions = [];
  const { request, create, call, metadata } = await fixture(t, {}, async ({ action, format, bytes }) => {
    actions.push(action);
    assert.equal(format, 'docx');
    assert.deepEqual(bytes, action === 'export' ? original : edited);
    return { content: action === 'export' ? source(edited).content : 'JVBERi0=' };
  });
  assert.deepEqual((await request('topic-engine')).result, { origin });
  assert.equal((await request('topic-engine', undefined, undefined, { origin })).status, 403);
  const scope = { projectId: 'canvas', nodeId: 'node', attachmentId: 'topic-body' };
  const session = (await create(original, { scope, documentId: undefined, topicBody: true })).result;
  const before = await metadata(session);
  const body = { action: 'export', revision: session.draftRevision, binary: 'AA==', media: {}, topicPreview: true };
  const ordinary = (await create()).result;
  assert.equal((await call(ordinary, 'native', body)).status, 400);
  assert.equal((await call(session, 'native', { ...body, revision: digest(edited) })).status, 409);
  assert.equal((await call({ ...session, clientToken: 'incorrect' }, 'native', body)).status, 403);
  assert.deepEqual((await call(session, 'native', body)).result, { content: source(edited).content, preview: 'JVBERi0=' });
  assert.deepEqual(actions, ['export', 'pdf']);
  assert.deepEqual(await metadata(session), before);
});

test('topic close deletes its own files and superseded sources without retiring an attachment with identical IDs', async t => {
  const { create, call, metadataFile } = await fixture(t);
  const source = { documentId: undefined, scope: { projectId: 'canvas', nodeId: 'node', attachmentId: 'topic-body' } };
  const topic = { ...source, topicBody: true };
  const ordinary = (await create(original, source)).result;
  const first = (await create(original, topic)).result;
  assert.notEqual(ordinary.id, first.id);
  const current = (await create(edited, topic)).result;
  assert.notEqual(current.id, first.id);
  await assert.rejects(readFile(metadataFile(first)), { code: 'ENOENT' });
  const { draftRevision } = (await call(current, 'draft', draft(newer, current.baseRevision))).result;
  const close = { discard: true, expectedDraftRevision: draftRevision, expectedBaseRevision: current.baseRevision };
  assert.equal((await call(current, 'close', { ...close, expectedDraftRevision: current.baseRevision })).status, 409);
  assert.equal((await call(current, 'close', close)).status, 200);
  await assert.rejects(readFile(metadataFile(current)), { code: 'ENOENT' });
  assert.equal((await call(ordinary, 'status')).status, 200);
  assert.equal((await create(original, source)).result.id, ordinary.id);
});

test('embedded host isolates the editor origin, ignores service settings and fails closed on unavailable assets', async t => {
  const { request, create, call, restart } = await fixture(t);
  assert.deepEqual((await request('health')).result, { configured: true, available: true });
  for (const value of [origin, 'http://127.0.0.1:1234', 'https://untrusted.example']) {
    assert.equal((await request('health', undefined, undefined, { origin: value })).status, 403);
  }
  const { result: session } = await create();
  assert.equal(session.native, true);
  assert.equal(session.embeddedOrigin, origin);
  assert.equal(session.apiUrl, '');
  assert.equal(session.config.token, '');
  assert.equal(session.config.documentType, 'word');
  assert.equal(session.config.document.fileType, 'docx');
  assert.equal(session.config.document.url, '');
  assert.equal(session.config.document.permissions.edit, true);
  assert.equal(session.config.editorConfig.callbackUrl, undefined);
  assert.equal(session.config.editorConfig.lang, 'zh-CN');
  assert.equal(session.config.editorConfig.mode, 'edit');
  assert.equal((await call(session, 'save', {})).status, 404);
  assert.equal((await call(session, 'preview?revision=' + session.baseRevision)).status, 404);
  assert.equal((await call({ ...session, clientToken: 'incorrect' }, 'draft', draft(edited, session.baseRevision))).status, 403);
  for (const invalid of ['', 'https://remote.example:443', 'http://127.0.0.1:4321/path', 'http://user@localhost:1111']) {
    await restart(invalid);
    assert.deepEqual((await request('health')).result, { configured: true, available: false, reason: 'embedded_unavailable' });
    assert.equal((await create()).status, 503);
  }
});

test('a read-only capability can fetch the exact DOCX but can never write, acknowledge or reopen it', async t => {
  const { create, call, metadata } = await fixture(t);
  const editor = (await create()).result;
  for (const previewOnly of [false, true]) {
    const view = (await create(original, { mode: 'view', previewOnly })).result;
    assert.notEqual(view.id, editor.id);
    assert.equal(view.config.document.permissions.edit, false);
    assert.equal(view.config.editorConfig.mode, 'view');
    assert.equal((await call(view, 'document?revision=' + view.baseRevision)).result.content, source(original).content);
    assert.equal((await metadata(view)).revisions[view.baseRevision].issued, false);
    assert.equal((await call(view, 'draft', draft(edited, view.baseRevision))).status, 403);
    assert.equal((await call(view, 'ack', { revision: view.baseRevision })).status, 403);
    assert.equal((await call(view, 'reopen', source(edited))).status, 403);
  }
});

test('CAS uploads preserve exact OOXML, recover drafts on restart and distinguish reading from explicit save', async t => {
  const { create, call, restart } = await fixture(t);
  const session = (await create()).result;
  const baseRevision = digest(original);
  assert.equal(session.baseRevision, baseRevision);
  assert.equal((await call(session, 'draft', { content: source(edited).content })).status, 400);
  assert.equal((await call(session, 'draft', draft(Buffer.from('invalid DOCX'), baseRevision))).status, 400);
  const contenders = await Promise.all([edited, newer].map(bytes => call(session, 'draft', draft(bytes, baseRevision))));
  assert.deepEqual(contenders.map(item => item.status).sort(), [200, 409]);
  assert.equal(contenders.find(item => item.status === 409).result.error, 'draft_revision_mismatch');
  const [winner, next] = contenders[0].status === 200 ? [edited, newer] : [newer, edited];
  const revision = digest(winner);
  await restart('http://127.0.0.1:32123');
  const reopened = (await create()).result;
  assert.equal(reopened.id, session.id);
  assert.equal(reopened.embeddedOrigin, 'http://127.0.0.1:32123');
  assert.equal(reopened.recoveredDraft, true);
  assert.equal(reopened.baseRevision, baseRevision);
  assert.equal(reopened.draftRevision, revision);
  for (const suffix of ['?purpose=reading', '?revision=' + revision + '&purpose=reading', '']) {
    const read = (await call(reopened, 'document' + suffix)).result;
    assert.equal(read.content, source(winner).content);
    assert.equal((await call(reopened, 'ack', { revision, baseRevision })).result.error, 'snapshot_not_issued');
  }
  const saved = (await call(reopened, 'document?revision=' + revision)).result;
  const inspected = await inspectOfficeDocument(Buffer.from(saved.content, 'base64'));
  assert.equal(inspected.structures.f, 1);
  assert.match(inspected.text, /本地草稿|后续输入/);
  assert.match(inspected.source, /<w:tbl>/);
  assert.equal((await call(reopened, 'draft', draft(next, revision))).status, 200);
  assert.equal((await call(reopened, 'document?revision=' + revision)).result.error, 'draft_revision_mismatch');
  assert.equal((await call(reopened, 'ack', { revision, baseRevision: '0'.repeat(64) })).status, 409);
  const ack = await call(reopened, 'ack', { revision, baseRevision });
  assert.equal(ack.result.baseRevision, revision);
  assert.equal(ack.result.draftRevision, digest(next), 'Typing during a save stays dirty');
  assert.equal(ack.result.hasDraft, true);
  assert.equal((await call(reopened, 'ack', { revision, baseRevision })).status, 200, 'Acknowledgement retry is idempotent');
  await call(reopened, 'document?revision=' + digest(next));
  await restart();
  const afterLostAck = (await create(next)).result;
  assert.equal(afterLostAck.hasDraft, false, 'The attachment advanced to exactly the issued snapshot before a crash');
  assert.equal(afterLostAck.baseRevision, digest(next));
  assert.equal((await call(afterLostAck, 'ack', { revision, baseRevision })).status, 409, 'An older receipt cannot roll back the base');
});

test('external changes require a fork and a stale editor can only export its retained draft', async t => {
  const { create, call, restart } = await fixture(t);
  const previous = (await create()).result;
  assert.equal((await call(previous, 'draft', draft(edited, previous.baseRevision))).status, 200);
  const conflict = await create(newer);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.result.error, 'source_changed_with_draft');
  const { recovery } = conflict.result;
  const reopen = { ...source(newer), expectedBaseRevision: recovery.baseRevision, expectedDraftRevision: recovery.draftRevision };
  assert.equal((await call(recovery, 'reopen', { ...reopen, expectedDraftRevision: undefined })).status, 409);
  assert.equal((await call(recovery, 'reopen', { ...reopen, expectedDraftRevision: recovery.baseRevision })).status, 409);
  assert.equal((await call(recovery, 'reopen', { ...reopen, previewOnly: true })).status, 400);
  const next = (await call(recovery, 'reopen', reopen)).result;
  assert.notEqual(next.id, previous.id);
  assert.equal(next.baseRevision, digest(newer));
  assert.equal((await call(previous, 'document?revision=' + recovery.draftRevision)).result.error, 'session_replaced');
  const retained = (await call(previous, 'document?purpose=reading&revision=' + recovery.draftRevision)).result;
  assert.equal(retained.content, source(edited).content);
  assert.equal((await call(previous, 'ack', { revision: recovery.draftRevision, baseRevision: recovery.baseRevision })).result.error, 'session_replaced');
  assert.equal((await call(previous, 'draft', draft(newer, recovery.draftRevision))).result.error, 'session_replaced');
  assert.equal((await call(previous, 'reopen', reopen)).result.error, 'session_replaced');
  await restart();
  assert.equal((await create(newer)).result.id, next.id);
  assert.equal((await call(previous, 'document?purpose=reading')).result.content, source(edited).content);
});

test('existing service drafts migrate in place and old capabilities cannot trigger a late save', async t => {
  const { create, call, restart, metadata, metadataFile } = await fixture(t);
  for (const committed of [false, true]) {
    const documentId = committed ? 'formerly-saved' : 'formerly-dirty';
    const previous = (await create(original, { documentId })).result;
    await call(previous, 'draft', draft(edited, previous.baseRevision));
    // Reproduce the on-disk v1 session recorded by a previous installation.
    const record = await metadata(previous);
    delete record.embedded;
    record.explicitSaveRevision = record.draftRevision;
    record.revisions[record.draftRevision].issued = committed;
    await writeFile(metadataFile(previous), JSON.stringify(record));
    await restart();
    const migrated = (await create(committed ? edited : original, { documentId })).result;
    assert.equal(migrated.id, previous.id);
    assert.equal(migrated.hasDraft, !committed);
    assert.equal(migrated.explicitSaveRevision, undefined);
    assert.equal((await call(migrated, 'document?purpose=reading')).result.content, source(edited).content);
    assert.equal((await call(previous, 'draft', draft(newer, digest(edited)))).status, 403);
    const adopted = await metadata(migrated);
    for (const field of ['key', 'clientToken', 'callbackToken', 'fileToken']) assert.notEqual(adopted[field], record[field]);
  }
});

test('quota reclaims redundant copies and inactive clean slots but protects drafts even after expiration', async t => {
  const { create, call, advance, restart } = await fixture(t, { ONLYOFFICE_MAX_SESSIONS: '1', ONLYOFFICE_CLEAN_RETENTION_DAYS: '1' });
  const view = (await create(original, { mode: 'view' })).result;
  const first = (await create()).result;
  assert.equal((await call(view, 'status')).status, 404);
  const changed = (await create(newer)).result;
  assert.notEqual(changed.id, first.id, 'Clean source changes require no remote close callback');
  assert.equal((await call(first, 'status')).status, 404);
  const second = () => create(original, { documentId: 'second' });
  assert.equal((await second()).status, 507, 'Protect active clean editors');
  advance(6 * 60000);
  assert.equal((await second()).status, 200, 'An idle clean editor can be reclaimed without restarting');
  await restart();
  const session = (await create()).result;
  assert.equal(session.baseRevision, digest(original));
  assert.equal((await call(session, 'draft', draft(edited, session.baseRevision))).status, 200);
  await restart();
  advance(2 * 86400000);
  assert.equal((await second()).status, 507);
  assert.equal((await call(session, 'document?purpose=reading')).result.content, source(edited).content);
});

test('a damaged metadata file cannot block another document or cause the damaged draft to be deleted', async t => {
  const { create, call, metadataFile } = await fixture(t);
  const first = (await create()).result;
  const revision = (await call(first, 'draft', draft(edited, first.baseRevision))).result.draftRevision;
  const file = metadataFile(first);
  await writeFile(file, '{');
  assert.equal((await call(first, 'status')).status, 500);
  const second = await create(original, { documentId: 'other' });
  assert.equal(second.status, 200);
  assert.equal((await call(second.result, 'draft', draft(newer, second.result.baseRevision))).status, 200);
  assert.deepEqual(await readFile(path.join(path.dirname(file), revision + '.docx')), edited);
});

test('confirmed application history does not accumulate unbounded duplicate session files', async t => {
  const { create, call, metadata } = await fixture(t);
  const session = (await create()).result;
  let baseRevision = session.baseRevision;
  for (let i = 0; i < 10; i++) {
    const bytes = await docx('保存 ' + i), revision = digest(bytes);
    assert.equal((await call(session, 'draft', draft(bytes, baseRevision))).status, 200);
    assert.equal((await call(session, 'document?revision=' + revision)).result.content, source(bytes).content);
    assert.equal((await call(session, 'ack', { revision, baseRevision })).result.hasDraft, false);
    baseRevision = revision;
  }
  assert.ok(Object.keys((await metadata(session)).revisions).length <= 4);
});

test('a small draft budget drops obsolete reading copies without removing the last durable draft on failure', async t => {
  const { create, call, metadata } = await fixture(t, { ONLYOFFICE_DRAFT_QUOTA_MB: '1' });
  const session = (await create()).result;
  const zip = await JSZip.loadAsync(edited);
  const xml = await zip.file('word/document.xml').async('string');
  const large = async (label, length) => {
    zip.file('word/document.xml', xml.replace('本地草稿', label.repeat(length)));
    return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  };
  let revision = session.baseRevision;
  for (const label of ['A', 'B', 'C', 'D', 'E', 'F']) {
    const bytes = await large(label, 370000);
    const update = await call(session, 'draft', draft(bytes, revision));
    assert.equal(update.status, 200);
    revision = update.result.draftRevision;
    assert.equal(revision, digest(bytes));
  }
  assert.ok(Object.keys((await metadata(session)).revisions).length <= 3);
  assert.equal((await call(session, 'draft', draft(await large('Z', 800000), revision))).status, 507);
  assert.equal((await call(session, 'document?purpose=reading')).result.draftRevision, revision);
});
