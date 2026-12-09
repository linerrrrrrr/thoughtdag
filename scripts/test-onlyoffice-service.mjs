import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { createOnlyOfficeHost, validateOfficeDocx } from '../runtime/onlyoffice-service.mjs';

const SECRET = 'test-only-office-key-never-used-outside-this-process-0123456789';
const digest = value => createHash('sha256').update(value).digest('hex');
function jwt(payload, algorithm = 'HS256') {
  const data = [Buffer.from(JSON.stringify({ alg: algorithm, typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url')].join('.');
  return `${data}.${createHmac('sha256', SECRET).update(data).digest('base64url')}`;
}
function decoded(token) {
  const [header, payload, signature] = token.split('.');
  assert.equal(signature, createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url'));
  assert.equal(JSON.parse(Buffer.from(header, 'base64url')).alg, 'HS256');
  return JSON.parse(Buffer.from(payload, 'base64url'));
}
async function document(text) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><w:r><w:t>${text}</w:t></w:r><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
async function listen(server, host = '127.0.0.1') {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  const done = new Promise(resolve => server.close(resolve));
  server.closeAllConnections();
  await done;
}
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture({ env: overrides = {}, saveTimeoutMs = 1200 } = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'thoughtdag-office-'));
  const files = new Map(), commands = [], callbacks = [], registered = new Map();
  let mode = 'manual', healthText = 'true', clock = Date.now();
  const engine = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthcheck') { res.end(healthText); return; }
    if (url.pathname === '/command' && req.method === 'POST') {
      const request = await body(req), command = decoded(request.token);
      for (const key of ['c', 'key', 'userdata', 'operation']) assert.equal(request[key], command[key]);
      assert.equal(command.c, 'forcesave');
      assert.equal(command.operation, 'command');
      assert.equal(url.searchParams.get('shardkey'), command.key);
      commands.push(command);
      const payload = { key: command.key, status: mode === 'save-error' ? 7 : 6, filetype: 'docx',
        forcesavetype: 0, userdata: command.userdata, url: engineUrl + '/files/current.docx' };
      callbacks.push(payload);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ key: command.key, error: mode === 'no-changes' ? 4 : 0 }));
      if (mode === 'auto' || mode === 'save-error') setTimeout(() => void callback(registered.get(command.key), payload), 10);
      return;
    }
    if (url.pathname === '/redirect.docx') { res.writeHead(302, { location: '/files/current.docx' }); res.end(); return; }
    if (files.has(url.pathname)) { res.end(files.get(url.pathname)); return; }
    res.writeHead(404); res.end();
  });
  const engineUrl = await listen(engine);
  const reserved = createServer();
  const ingressUrl = await listen(reserved);
  await close(reserved);
  const env = { ONLYOFFICE_URL: engineUrl, ONLYOFFICE_CALLBACK_BASE_URL: ingressUrl,
    ONLYOFFICE_CALLBACK_PORT: new URL(ingressUrl).port, ONLYOFFICE_JWT_SECRET: SECRET, ...overrides };
  let host = createOnlyOfficeHost({ dataRoot, env, now: () => clock, saveTimeoutMs });
  await host.start();
  const control = createServer((req, res) => host.handle(req, res));
  const api = await listen(control);
  async function request(route, { method = 'GET', data, token, headers = {} } = {}) {
    const response = await fetch(api + '/api/office' + route, { method,
      headers: { 'x-thoughtdag-office': '1', Origin: api, ...(data === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, result: await response.json() };
  }
  async function callback(session, payload, { headers = {}, raw } = {}) {
    const response = await fetch(session.config.editorConfig.callbackUrl, { method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt({ payload })}`, ...headers },
      body: JSON.stringify(raw ?? payload) });
    return { status: response.status, result: await response.json() };
  }
  async function create(bytes, extra = {}) {
    const result = await request('/sessions', { method: 'POST', data: {
      scope: { namespace: 'fixture', projectId: 'project', nodeId: 'node', attachmentId: 'attachment' },
      name: '公式.docx', content: bytes.toString('base64'), mode: 'edit', lang: 'zh-CN', ...extra,
    } });
    if (result.status === 200) registered.set(result.result.config.document.key, result.result);
    return result;
  }
  return { dataRoot, api, engineUrl, ingressUrl, files, commands, callbacks, request, callback, create,
    setMode(value) { mode = value; }, setHealth(value) { healthText = value; }, advance(ms) { clock += ms; },
    route(session, action, init = {}) { return request(`/sessions/${session.id}/${action}`, { token: session.clientToken, ...init }); },
    async restart() { await host.close(); host = createOnlyOfficeHost({ dataRoot, env, now: () => clock, saveTimeoutMs }); await host.start(); },
    async close() { await host.close(); await close(control); await close(engine); await rm(dataRoot, { recursive: true, force: true }); },
  };
}

const original = await document('original'), edited = await document('edited'), newer = await document('newer');
const example = await fixture();
let passed = 0;
function pass(message) { passed++; console.log(`PASS ${message}`); }
try {
  assert.deepEqual((await example.request('/health')).result, { configured: true, available: true });
  example.setHealth('false');
  assert.equal((await example.request('/health')).result.available, false);
  example.setHealth('true');
  for (const headers of [{ 'x-thoughtdag-office': '' }, { Origin: 'https://untrusted.example' }]) {
    assert.equal((await example.request('/health', { headers })).status, 403, JSON.stringify(headers));
  }
  const invalidHost = await new Promise((resolve, reject) => {
    const request = httpRequest(example.api + '/api/office/health', { headers: { Host: 'untrusted.example', 'x-thoughtdag-office': '1' } }, response => {
      response.resume(); response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject); request.end();
  });
  assert.equal(invalidHost, 403);
  assert.equal((await fetch(example.ingressUrl + '/api/office/health')).status, 404);
  pass('control requires local socket/Host/Origin and custom header; network ingress has no control API');

  const created = await example.create(original);
  assert.equal(created.status, 200);
  const session = created.result;
  const claims = decoded(session.config.token);
  assert.deepEqual(claims.document, session.config.document);
  assert.deepEqual(claims.editorConfig, session.config.editorConfig);
  assert.equal(session.config.document.permissions.edit, true);
  assert.equal(session.config.editorConfig.customization.forcesave, true);
  assert.equal(session.config.editorConfig.lang, 'zh-CN');
  assert.ok(!JSON.stringify(session).includes(SECRET));
  const source = await fetch(session.config.document.url);
  assert.deepEqual(Buffer.from(await source.arrayBuffer()), original);
  assert.equal(session.baseRevision, digest(original));
  assert.equal((await example.route(session, 'status', { token: 'invalid' })).status, 403);
  assert.equal((await fetch(session.config.document.url.replace(/\/([a-f0-9]{64})\//, '/' + '0'.repeat(64) + '/'))).status, 403);
  pass('config JWT is server-signed; scoped original DOCX URLs round-trip exact bytes without leaking the secret');

  for (const [bytes, extra, code] of [[Buffer.from('<html>Error</html>'), {}, 'invalid_docx'], [original, { baseRevision: '0'.repeat(64) }, 'source_revision_mismatch'], [original, { name: '../escape.docx' }, 'invalid_document_name']]) {
    assert.equal((await example.create(bytes, extra)).result.error, code);
  }
  assert.throws(() => validateOfficeDocx(Buffer.from('PK not a ZIP')), /invalid_docx/);
  const zipBomb = new JSZip();
  zipBomb.file('[Content_Types].xml', 'x'.repeat(1024 * 1024 + 1));
  zipBomb.file('word/document.xml', '<document/>');
  assert.throws(() => validateOfficeDocx(Buffer.from([])), /invalid_docx/);
  assert.throws(() => validateOfficeDocx(original, original.length - 1), /invalid_docx/);
  const compressedBomb = await zipBomb.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  assert.throws(() => validateOfficeDocx(compressedBomb), /invalid_docx/);
  pass('invalid ZIP/HTML, oversized XML, source hash mismatch, and document path injection are rejected');

  const view = (await example.create(original, { mode: 'view' })).result;
  assert.notEqual(view.id, session.id);
  assert.notEqual(view.config.document.key, session.config.document.key);
  assert.equal(view.config.document.permissions.edit, false);
  assert.equal((await example.route(view, 'save', { method: 'POST', data: {} })).status, 403);
  assert.equal((await example.callback(view, { key: view.config.document.key, status: 6, url: example.engineUrl + '/files/current.docx' })).status, 403);
  pass('read-only session has a distinct document key and cannot save or accept editable callbacks');

  const valid = { key: session.config.document.key, status: 6, filetype: 'docx', forcesavetype: 2, url: example.engineUrl + '/files/current.docx' };
  example.files.set('/files/current.docx', edited);
  for (const token of ['', jwt({ payload: valid }, 'none'), jwt({ payload: valid, exp: 1 }), session.config.token]) {
    assert.equal((await example.callback(session, valid, { headers: { Authorization: token ? `Bearer ${token}` : '' } })).status, 403);
  }
  assert.equal((await example.callback(session, valid, { raw: { ...valid, url: example.engineUrl + '/tampered.docx' } })).status, 403);
  for (const url of ['http://untrusted.example/steal', 'file:///etc/passwd', 'http://user:pass@127.0.0.1/secret']) {
    assert.equal((await example.callback(session, { ...valid, url })).result.code, 'invalid_download_url');
  }
  assert.notEqual((await example.callback(session, { ...valid, url: example.engineUrl + '/redirect.docx' })).status, 200);
  example.files.set('/html.docx', '<html>upstream failure</html>');
  assert.equal((await example.callback(session, { ...valid, url: example.engineUrl + '/html.docx' })).result.code, 'invalid_docx');
  assert.equal((await example.route(session, 'status')).result.draftRevision, digest(original));
  pass('callback JWT, signed field binding, server allowlist, redirects, and returned DOCX are validated before persistence');

  let settled = false;
  const save = example.route(session, 'save', { method: 'POST', data: {} }).then(result => { settled = true; return result; });
  const duplicate = example.route(session, 'save', { method: 'POST', data: {} });
  for (let i = 0; i < 50 && example.commands.length === 0; i++) await pause(10);
  assert.equal(example.commands.length, 1);
  await pause(30);
  assert.equal(settled, false, 'Command acknowledgement is not a successful document save');
  assert.equal((await example.callback(session, example.callbacks.at(-1))).status, 200);
  const saved = await save;
  assert.equal(saved.status, 200);
  assert.deepEqual((await duplicate).result, saved.result);
  assert.equal(saved.result.draftRevision, digest(edited));
  assert.deepEqual(Buffer.from(saved.result.content, 'base64'), edited);
  pass('explicit save waits for correlated callback and durable DOCX; concurrent save requests share one command');

  example.files.set('/files/current.docx', newer);
  assert.equal((await example.callback(session, valid)).status, 200);
  const exact = await example.route(session, `document?revision=${saved.result.draftRevision}`);
  assert.deepEqual(Buffer.from(exact.result.content, 'base64'), edited);
  const ack = await example.route(session, 'ack', { method: 'POST', data: { revision: saved.result.draftRevision, baseRevision: saved.result.baseRevision } });
  assert.equal(ack.result.baseRevision, digest(edited));
  assert.equal(ack.result.draftRevision, digest(newer));
  assert.equal(ack.result.hasDraft, true);
  assert.equal((await example.route(session, 'ack', { method: 'POST', data: { revision: '0'.repeat(64) } })).status, 409);
  pass('immutable saved snapshot survives later autosave; acknowledgement preserves newer uncommitted draft');

  const reopened = await example.create(edited);
  assert.equal(reopened.result.id, session.id);
  assert.equal(reopened.result.recoveredDraft, true);
  assert.equal(reopened.result.config.document.key, session.config.document.key);
  assert.equal((await example.create(await document('external change'))).result.error, 'source_changed_with_draft');
  await example.restart();
  const restored = await example.create(edited);
  assert.equal(restored.result.id, session.id);
  assert.equal(restored.result.clientToken, session.clientToken);
  assert.equal(restored.result.draftRevision, digest(newer));
  assert.equal(restored.result.recoveredDraft, true);
  pass('reopen/restart recover the same draft and editable key; external source changes cannot replace it');

  const native = { ...valid, forcesavetype: 1 };
  assert.equal((await example.callback(session, native)).status, 200);
  assert.equal((await example.route(session, 'status')).result.explicitSaveRevision, digest(newer));
  const latest = await example.route(session, `document?revision=${digest(newer)}`);
  const nativeAck = await example.route(session, 'ack', { method: 'POST', data: { revision: latest.result.draftRevision, baseRevision: latest.result.baseRevision } });
  assert.equal(nativeAck.result.hasDraft, false);
  assert.equal(nativeAck.result.explicitSaveRevision, undefined);
  example.files.set('/files/current.docx', edited);
  await example.callback(session, valid);
  assert.equal((await example.route(session, 'status')).result.explicitSaveRevision, undefined);
  pass('native Save is explicitly identified; timer callbacks never authorize canonical commits');

  const closed = { ...valid, status: 2 };
  assert.equal((await example.callback(session, closed)).status, 200);
  const nextSession = (await example.create(newer)).result;
  assert.equal(nextSession.id, session.id);
  assert.notEqual(nextSession.config.document.key, session.config.document.key);
  assert.ok(nextSession.config.document.url.endsWith(digest(edited)));
  assert.equal((await example.callback(session, closed)).result.code, 'invalid_callback_session');
  pass('closed engine key rotates on reopen using latest draft; stale callbacks cannot overwrite the new editing session');

  example.setMode('save-error');
  assert.equal((await example.route(nextSession, 'save', { method: 'POST', data: {} })).result.error, 'document_save_failed');
  example.setMode('manual');
  assert.equal((await example.route(nextSession, 'save', { method: 'POST', data: {} })).result.error, 'document_save_timeout');
  example.setMode('no-changes');
  assert.equal((await example.route(nextSession, 'save', { method: 'POST', data: {} })).result.draftRevision, digest(edited));
  pass('engine error/timeout never report success; no-change command returns the existing durable snapshot');

  const text = await readFile(path.join(example.dataRoot, 'office-sessions', session.id, 'session.json'), 'utf8');
  assert.equal(JSON.parse(text).baseRevision, digest(newer));
  pass('callbacks and save requests leave canonical baseline unchanged until explicit acknowledgement');

  const cleanScope = { projectId: 'clean-reload', nodeId: 'node', attachmentId: 'attachment' };
  const clean = (await example.create(original, { scope: cleanScope })).result;
  let cleanSettled = false;
  const replacing = example.create(edited, { scope: cleanScope }).then(result => { cleanSettled = true; return result; });
  await pause(25);
  assert.equal(cleanSettled, false);
  await example.callback(clean, { key: clean.config.document.key, status: 4 });
  const replaced = await replacing;
  assert.equal(replaced.status, 200);
  assert.notEqual(replaced.result.id, clean.id);
  assert.equal(replaced.result.baseRevision, digest(edited));
  const lateScope = { projectId: 'late-reload', nodeId: 'node', attachmentId: 'attachment' };
  const late = (await example.create(original, { scope: lateScope })).result;
  const conflicted = example.create(newer, { scope: lateScope });
  await pause(25);
  await example.callback(late, { ...valid, key: late.config.document.key, status: 2 });
  assert.equal((await conflicted).result.error, 'source_changed_with_draft');
  assert.equal((await example.route(late, 'status')).result.draftRevision, digest(edited));
  pass('clean source reload awaits final close callback; a late final edit becomes a retained conflict instead of an orphan');

  const bodyOnly = { key: replaced.result.config.document.key, status: 1 };
  assert.equal((await example.callback(replaced.result, bodyOnly, { headers: { Authorization: '' }, raw: { token: jwt(bodyOnly) } })).status, 200);
  pass('callback body-token transport is supported as well as signed Authorization payloads');

  const openingConflict = await example.create(newer, { scope: lateScope });
  assert.equal(openingConflict.status, 409);
  assert.deepEqual(openingConflict.result.recovery, { id: late.id, clientToken: late.clientToken,
    baseRevision: digest(original), draftRevision: digest(edited), recoveredDraft: true });
  assert.ok(!JSON.stringify(openingConflict.result).includes(SECRET));
  const recovery = openingConflict.result.recovery;
  const retained = await example.route(recovery, `document?revision=${recovery.draftRevision}`);
  assert.deepEqual(Buffer.from(retained.result.content, 'base64'), edited);
  const reopenBody = { name: 'current.docx', content: newer.toString('base64'), lang: 'en', expectedBaseRevision: recovery.baseRevision };
  assert.equal((await example.route(recovery, 'reopen', { method: 'POST', data: reopenBody, token: 'invalid' })).status, 403);
  assert.equal((await example.route(view, 'reopen', { method: 'POST', data: reopenBody })).status, 403);
  assert.equal((await example.route(recovery, 'reopen', { method: 'POST', data: { ...reopenBody, expectedBaseRevision: '0'.repeat(64) } })).status, 409);
  assert.equal((await example.route(recovery, 'reopen', { method: 'POST', data: { ...reopenBody, content: Buffer.from('not a docx').toString('base64') } })).status, 400);
  const contenders = await Promise.all([1, 2].map(() => example.route(recovery, 'reopen', { method: 'POST', data: reopenBody })));
  assert.deepEqual(contenders.map(result => result.status).sort(), [200, 409]);
  const forked = contenders.find(result => result.status === 200).result;
  assert.equal(contenders.find(result => result.status === 409).result.error, 'session_replaced');
  assert.notEqual(forked.id, late.id);
  assert.notEqual(forked.config.document.key, late.config.document.key);
  assert.equal(forked.baseRevision, digest(newer));
  assert.equal(forked.recoveredDraft, false);
  pass('initial open conflict grants scoped recovery; explicit reopen requires capability/source CAS and forks only once');

  const lateBytes = await document('late final callback after explicit fork');
  example.files.set('/files/current.docx', lateBytes);
  assert.equal((await example.callback(late, { ...valid, key: late.config.document.key, status: 2 })).status, 200);
  assert.equal((await example.route(recovery, 'status')).result.draftRevision, digest(lateBytes));
  assert.deepEqual(Buffer.from((await example.route(recovery, `document?revision=${digest(edited)}`)).result.content, 'base64'), edited);
  assert.equal((await example.route(forked, 'status')).result.draftRevision, digest(newer));
  assert.equal((await example.create(newer, { scope: lateScope })).result.id, forked.id);
  await example.restart();
  assert.equal((await example.create(newer, { scope: lateScope })).result.id, forked.id);
  assert.equal((await example.route(recovery, 'status')).result.draftRevision, digest(lateBytes));
  pass('old final callbacks and restart retain old snapshots without changing the new canonical session slot');
} finally { await example.close(); }

for (const [env, configured] of [[{ ONLYOFFICE_URL: '', ONLYOFFICE_CALLBACK_BASE_URL: '', ONLYOFFICE_JWT_SECRET: '' }, false], [{ ONLYOFFICE_JWT_SECRET: 'too-short' }, true]]) {
  const f = await fixture({ env });
  try {
    const health = (await f.request('/health')).result;
    assert.equal(health.configured, configured);
    assert.equal(health.available, false);
  } finally { await f.close(); }
}
pass('absent configuration is distinguishable from configured but invalid service');

const quota = await fixture({ env: { ONLYOFFICE_MAX_SESSIONS: '1', ONLYOFFICE_CLEAN_RETENTION_DAYS: '1' } });
try {
  const first = (await quota.create(original)).result;
  assert.equal((await quota.create(original, { scope: { projectId: 'p2', nodeId: 'n2', attachmentId: 'a2' } })).result.error, 'draft_storage_full');
  await quota.callback(first, { key: first.config.document.key, status: 4 });
  quota.advance(2 * 86400000);
  assert.equal((await quota.create(original, { scope: { projectId: 'p2', nodeId: 'n2', attachmentId: 'a2' } })).status, 200);
  assert.equal((await quota.route(first, 'status')).status, 404);
} finally { await quota.close(); }
pass('quota blocks new sessions and expiration removes only closed, fully acknowledged sessions');

console.log(`Completed ${passed} ONLYOFFICE backend contract groups. Engine layout/keyboard fidelity requires the real-service test.`);
