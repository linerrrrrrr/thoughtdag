import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { build } from 'esbuild';
import { createOfficeRuntime, createOnlyOfficeHost, validateOfficeDocx, validateOfficePackage } from '../runtime/onlyoffice-service.mjs';
import storageLock from '../runtime/storage-lock.cjs';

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

// Hold a snapshot before it obtains the storage lock, while authenticated
// callbacks remain free to advance the same session. This makes the otherwise
// timing-dependent assembly/issuance garbage-collection windows deterministic.
function deferSnapshotLock(dataRoot, ordinal) {
  const previous = storageLock.withStorageLock;
  let announce, release, calls = 0;
  const entered = new Promise(resolve => { announce = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const wrapper = async (root, action) => {
    if (root === path.join(dataRoot, 'office-sessions')
      && String(action).includes('const selected = revision || session.draftRevision') && ++calls === ordinal) {
      announce();
      await gate;
    }
    return previous(root, action);
  };
  storageLock.withStorageLock = wrapper;
  return {
    async entered() {
      let timer;
      try {
        await Promise.race([entered, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Snapshot did not reach its controlled storage delay')), 3000);
        })]);
      } finally { clearTimeout(timer); }
    },
    release,
    restore() { release(); storageLock.withStorageLock = previous; },
  };
}

async function fixture({ env: overrides = {}, saveTimeoutMs = 1200, runtime } = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'thoughtdag-office-'));
  const files = new Map(), commands = [], callbacks = [], registered = new Map(), conversions = [];
  let mode = 'manual', previewMode = 'ready', healthText = 'true', clock = Date.now();
  const engine = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthcheck') { res.end(healthText); return; }
    if (url.pathname === '/converter' && req.method === 'POST') {
      const request = await body(req), command = decoded(request.token);
      for (const key of ['async', 'key', 'filetype', 'outputtype', 'url', 'title']) assert.equal(request[key], command[key]);
      assert.equal(req.headers.accept, 'application/json');
      assert.equal(command.filetype, path.extname(command.title).slice(1).toLowerCase());
      assert.equal(command.outputtype, 'pdf');
      assert.equal(command.async, true);
      assert.equal(url.searchParams.get('shardkey'), command.key);
      const source = Buffer.from(await (await fetch(command.url)).arrayBuffer());
      assert.ok(command.key.endsWith(digest(source)), 'The converter key identifies the actual immutable input bytes');
      conversions.push({ ...command, source });
      res.setHeader('content-type', 'application/json');
      if (previewMode === 'error') { res.end(JSON.stringify({ error: -3 })); return; }
      if (previewMode === 'pending') { previewMode = 'ready'; res.end(JSON.stringify({ endConvert: false, percent: 30 })); return; }
      const file = `/files/${command.key}.pdf`;
      files.set(file, previewMode === 'invalid' ? '<html>not a PDF</html>' : `%PDF-1.7\n${digest(source)}\n%%EOF\n`);
      res.end(JSON.stringify({ endConvert: true, fileType: 'pdf',
        fileUrl: previewMode === 'external' ? 'https://untrusted.example/preview.pdf'
          : previewMode === 'redirect' ? engineUrl + '/redirect.docx' : engineUrl + file }));
      return;
    }
    if (url.pathname === '/command' && req.method === 'POST') {
      const request = await body(req), command = decoded(request.token);
      for (const key of ['c', 'key', 'userdata', 'operation']) assert.equal(request[key], command[key]);
      assert.equal(command.c, 'forcesave');
      assert.equal(command.operation, 'command');
      assert.equal(url.searchParams.get('shardkey'), command.key);
      commands.push(command);
      const filetype = registered.get(command.key).config.document.fileType;
      const payload = { key: command.key, status: mode === 'save-error' ? 7 : 6, filetype,
        forcesavetype: 0, userdata: command.userdata, url: engineUrl + '/files/current.' + filetype };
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
  const createHost = () => (runtime ? createOfficeRuntime : createOnlyOfficeHost)({ dataRoot, env, now: () => clock, saveTimeoutMs, ...runtime });
  let host = createHost();
  await host.start();
  const control = createServer((req, res) => host.handle(req, res));
  const api = await listen(control);
  async function request(route, { method = 'GET', data, token, headers = {} } = {}) {
    const response = await fetch(api + '/api/office' + route, { method,
      headers: { 'x-thoughtdag-office': '1', Origin: api, ...(data === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, result: response.headers.get('content-type') === 'application/pdf'
      ? Buffer.from(await response.arrayBuffer()) : await response.json(), headers: response.headers };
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
  return { dataRoot, api, engineUrl, ingressUrl, files, commands, callbacks, conversions, request, callback, create,
    setMode(value) { mode = value; }, setHealth(value) { healthText = value; }, advance(ms) { clock += ms; },
    setPreviewMode(value) { previewMode = value; },
    route(session, action, init = {}) { return request(`/sessions/${session.id}/${action}`, { token: session.clientToken, ...init }); },
    async restart() { await host.close(); host = createHost(); await host.start(); },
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
  assert.equal(session.config.editorConfig.customization.uiTheme, 'theme-system');
  assert.equal(session.config.editorConfig.customization.compactHeader, true);
  assert.equal(session.config.editorConfig.customization.compactToolbar, false);
  assert.equal(session.config.editorConfig.customization.toolbarHideFileName, true);
  assert.deepEqual(session.config.editorConfig.customization.layout, { leftMenu: { mode: false }, rightMenu: { mode: false } });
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
  assert.equal(view.config.editorConfig.customization.compactToolbar, true);
  assert.equal(view.config.editorConfig.customization.uiTheme, 'theme-system');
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

  const cardScope = { projectId: 'card', nodeId: 'source', attachmentId: 'card-one' };
  const base = (await example.create(original, { scope: cardScope })).result;
  const updateDraft = (remote, expected) => example.route(remote, 'reopen', { method: 'POST', data: {
    name: 'card.docx', content: edited.toString('base64'), lang: 'en', asDraft: true, ...expected,
  } });
  const prior = { expectedBaseRevision: digest(original), expectedDraftRevision: digest(original) };
  assert.equal((await updateDraft(base, {})).status, 409);
  assert.equal((await updateDraft(base, { ...prior, expectedDraftRevision: digest(newer) })).status, 409);
  const working = await updateDraft(base, prior);
  assert.equal(working.status, 200);
  assert.equal(working.result.baseRevision, digest(original));
  assert.equal(working.result.draftRevision, digest(edited));
  assert.equal(working.result.recoveredDraft, true);
  assert.ok(working.result.config.document.url.endsWith(digest(edited)));
  assert.equal((await updateDraft(base, prior)).status, 409);
  const savedCard = await example.route(working.result, 'document?revision=' + digest(original));
  assert.deepEqual(Buffer.from(savedCard.result.content, 'base64'), original);
  assert.equal((await example.create(original, { scope: cardScope })).result.id, working.result.id);
  assert.equal((await example.route(working.result, 'close', { method: 'POST', data: {
    ...prior, expectedDraftRevision: digest(edited), discard: true,
  } })).status, 200);
  assert.equal((await example.create(original, { scope: cardScope })).result.draftRevision, digest(original));
  pass('card replacement checks both revisions, preserves the saved baseline and discards only the new draft');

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

  const beforePreview = (await example.route(forked, 'status')).result;
  const commandCount = example.commands.length;
  assert.equal((await example.route(forked, 'preview')).status, 400);
  assert.equal((await example.route(forked, 'preview?revision=../file')).status, 400);
  assert.equal((await example.route(forked, `preview?revision=${digest(newer)}`, { token: 'invalid' })).status, 403);
  assert.equal((await example.route(forked, `preview?revision=${'0'.repeat(64)}`)).status, 404);
  example.setPreviewMode('pending');
  const copies = await Promise.all([1, 2].map(() => example.route(forked, `preview?revision=${digest(newer)}`)));
  for (const copy of copies) {
    assert.equal(copy.status, 200);
    assert.equal(copy.headers.get('x-document-revision'), digest(newer));
    assert.equal(copy.headers.get('access-control-expose-headers'), 'x-document-revision',
      'The separate localhost development origin must be able to verify the PDF revision');
    assert.equal(copy.headers.get('cache-control'), 'private, no-store');
    assert.ok(copy.result.toString().includes(digest(newer)));
  }
  assert.equal(example.conversions.length, 2, 'Concurrent readers share one async conversion and one polling sequence');
  assert.deepEqual(example.conversions[0].source, newer);
  assert.deepEqual((await example.route(forked, 'status')).result, beforePreview);
  assert.equal(example.commands.length, commandCount, 'A preview never force-saves or acknowledges an edit');
  const metadata = JSON.parse(await readFile(path.join(example.dataRoot, 'office-sessions', forked.id, 'session.json'), 'utf8'));
  assert.equal(metadata.revisions[digest(newer)].issued, false, 'Reading does not grant canonical commit authority');
  await example.restart();
  example.setPreviewMode('error');
  assert.equal((await example.route(forked, `preview?revision=${digest(newer)}`)).status, 200);
  assert.equal(example.conversions.length, 2, 'The exact PDF survives restart without calling an unavailable converter');
  pass('immutable authenticated PDF projections coalesce, cache across restarts, and never commit or save edits');

  for (const failure of ['external', 'invalid', 'error', 'redirect']) {
    const freshView = (await example.create(original, { mode: 'view', scope: { projectId: `preview-${failure}`, nodeId: 'n', attachmentId: 'a' } })).result;
    example.setPreviewMode(failure);
    assert.notEqual((await example.route(freshView, `preview?revision=${digest(original)}`)).status, 200, failure);
    example.setPreviewMode('ready');
    const retry = await example.route(freshView, `preview?revision=${digest(original)}`);
    assert.equal(retry.status, 200, `${failure} must not poison a subsequent retry`);
    assert.ok(retry.result.toString().includes(digest(original)));
  }
  example.setPreviewMode('ready');
  assert.equal((await example.route(recovery, `preview?revision=${digest(edited)}`)).status, 200);
  assert.equal((await example.route(recovery, 'status')).result.draftRevision, digest(lateBytes));
  pass('view sessions and retained revisions render; foreign URLs, redirects and non-PDF/error outputs never become cached pages');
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

const readers = await fixture({ env: { ONLYOFFICE_MAX_SESSIONS: '2', ONLYOFFICE_CLEAN_RETENTION_DAYS: '1' } });
try {
  assert.equal((await readers.create(original, { previewOnly: true })).status, 400, 'Disposable projections are never editing sessions');
  assert.equal((await readers.create(original, { mode: 'view', previewOnly: 'true' })).status, 400);
  const native = (await readers.create(original, { mode: 'view' })).result;
  let preview = (await readers.create(original, { mode: 'view', previewOnly: true })).result;
  assert.notEqual(preview.id, native.id, 'The PDF-only slot cannot share a native readonly frame session');
  let metadata = JSON.parse(await readFile(path.join(readers.dataRoot, 'office-sessions', preview.id, 'session.json'), 'utf8'));
  assert.equal(metadata.previewOnly, true);
  assert.equal(metadata.closed, true, 'A PDF-only reader does not wait for a nonexistent frame close callback');
  assert.equal((await readers.callback(preview, { key: preview.config.document.key, status: 1 })).status, 403,
    'An incidental native callback cannot turn a disposable projection into an active native session');
  for (let i = 0; i < 6; i++) {
    const previous = preview;
    const bytes = await document(`preview revision ${i}`);
    const created = await readers.create(bytes, { mode: 'view', previewOnly: true });
    assert.equal(created.status, 200, 'Replacing a canonical PDF projection must not consume another permanent session slot');
    preview = created.result;
    assert.notEqual(preview.id, previous.id);
    assert.equal((await readers.route(previous, 'status')).status, 404);
    assert.equal((await readers.route(native, 'status')).status, 200, 'Native readonly frames are never evicted as preview caches');
    assert.equal((await readers.route(preview, `preview?revision=${digest(bytes)}`)).status, 200);
  }
  await readers.restart();
  readers.advance(2 * 86400000);
  assert.equal((await readers.route(preview, `preview?revision=${preview.baseRevision}`)).status, 200);
  metadata = JSON.parse(await readFile(path.join(readers.dataRoot, 'office-sessions', preview.id, 'session.json'), 'utf8'));
  assert.ok(metadata.touchedAt > metadata.createdAt, 'Reading a cached PDF refreshes the disposable session access time');
  assert.equal(metadata.closed, true);
  const edit = await readers.create(original);
  assert.equal(edit.status, 200, 'A real editor may reclaim an idle PDF-only cache when session quota is full');
  assert.equal((await readers.route(preview, 'status')).status, 404);
  assert.equal((await readers.route(native, 'status')).status, 200);
  assert.equal((await readers.create(original, { mode: 'view' })).result.id, native.id);
  assert.equal((await readers.create(original, { mode: 'view', previewOnly: true })).status, 507,
    'Neither a real editing session nor a native readonly frame may be discarded to make a new preview');
} finally { await readers.close(); }
pass('PDF-only sessions have isolated slots, replace old revisions, renew on reads and yield quota without evicting native view/edit sessions');

const activePreview = await fixture({ env: { ONLYOFFICE_MAX_SESSIONS: '1' } });
try {
  const first = (await activePreview.create(original, { mode: 'view', previewOnly: true })).result;
  activePreview.setPreviewMode('pending');
  const painting = activePreview.route(first, `preview?revision=${digest(original)}`);
  const deadline = Date.now() + 2000;
  while (!activePreview.conversions.length && Date.now() < deadline) await pause(5);
  assert.equal(activePreview.conversions.length, 1);
  assert.equal((await activePreview.create(edited, { mode: 'view', previewOnly: true })).status, 507,
    'Quota pressure cannot remove a source while the converter is reading it');
  assert.equal((await activePreview.route(first, 'status')).status, 200);
  assert.equal((await painting).status, 200);
  assert.equal((await activePreview.create(edited, { mode: 'view', previewOnly: true })).status, 200);
  assert.equal((await activePreview.route(first, 'status')).status, 404);
} finally { await activePreview.close(); }
pass('in-flight PDF conversion protects its source until it completes, after which replacement can reclaim the slot');

const readingDrafts = await fixture();
try {
  const session = (await readingDrafts.create(original)).result;
  readingDrafts.setMode('auto');
  const revisions = [];
  let retained;
  for (let i = 0; i < 12; i++) {
    readingDrafts.advance(1);
    const bytes = await document(`reading draft ${i}`);
    readingDrafts.files.set('/files/current.docx', bytes);
    const assembled = await readingDrafts.route(session, 'save', { method: 'POST', data: { purpose: 'reading' } });
    assert.equal(assembled.status, 200);
    assert.equal(assembled.result.draftRevision, digest(bytes));
    revisions.push(digest(bytes));
    const ack = await readingDrafts.route(session, 'ack', { method: 'POST', data: { revision: digest(bytes), baseRevision: digest(original) } });
    assert.equal(ack.result.error, 'snapshot_not_issued', 'A reading snapshot cannot acknowledge itself as a canonical save');
    if (i === 1) {
      retained = (await readingDrafts.route(session, `document?revision=${digest(bytes)}`)).result;
    }
  }
  const metadata = JSON.parse(await readFile(path.join(readingDrafts.dataRoot, 'office-sessions', session.id, 'session.json'), 'utf8'));
  assert.ok(Object.keys(metadata.revisions).length <= 6, 'Repeated reading sync retains a bounded number of full DOCX drafts');
  assert.equal(metadata.baseRevision, digest(original));
  assert.equal(metadata.draftRevision, revisions.at(-1));
  assert.equal(metadata.revisions[revisions.at(-1)].issued, false);
  assert.equal(metadata.revisions[retained.draftRevision].issued, true);
  assert.equal((await readingDrafts.route(session, `document?revision=${revisions[0]}&purpose=reading`)).status, 404);
  assert.equal((await readingDrafts.route(session, `document?revision=${retained.draftRevision}&purpose=reading`)).status, 200,
    'Explicitly retained/exportable snapshots survive automatic reading garbage collection');
  await readingDrafts.restart();
  const current = await readingDrafts.route(session, `document?revision=${revisions.at(-1)}&purpose=reading`);
  assert.equal(current.status, 200);
  assert.equal((await readingDrafts.route(session, 'ack', { method: 'POST', data: { revision: current.result.draftRevision } })).status, 409);
  const explicit = await readingDrafts.route(session, `document?revision=${current.result.draftRevision}`);
  assert.equal((await readingDrafts.route(session, 'ack', { method: 'POST', data: { revision: explicit.result.draftRevision,
    baseRevision: explicit.result.baseRevision } })).status, 200);
} finally { await readingDrafts.close(); }
pass('automatic reading snapshots are bounded and unissued; canonical, current and explicitly retained revisions survive collection/restart');

for (const stage of ['assembly', 'issuance']) {
  const delayed = await fixture();
  const gate = deferSnapshotLock(delayed.dataRoot, stage === 'assembly' ? 1 : 2);
  let saving;
  try {
    const session = (await delayed.create(original)).result;
    const requested = await document(`snapshot waiting for ${stage}`), revision = digest(requested);
    const advanceDrafts = async label => {
      for (let i = 0; i < 6; i++) {
        delayed.advance(1);
        delayed.files.set('/files/current.docx', await document(`${label} ${i}`));
        assert.equal((await delayed.callback(session, { key: session.config.document.key, status: 6,
          filetype: 'docx', forcesavetype: 2, url: delayed.engineUrl + '/files/current.docx' })).status, 200);
      }
    };
    delayed.files.set('/files/current.docx', requested);
    delayed.setMode('auto');
    saving = delayed.route(session, 'save', {
      method: 'POST', data: stage === 'assembly' ? { purpose: 'reading' } : {},
    });
    await gate.entered();
    await advanceDrafts(`callbacks during ${stage}`);
    let metadata = JSON.parse(await readFile(path.join(delayed.dataRoot, 'office-sessions', session.id, 'session.json'), 'utf8'));
    assert.ok(metadata.revisions[revision], `The requested ${stage} revision stays reachable while snapshot delivery waits`);
    assert.equal(metadata.revisions[revision].issued, false, 'A temporary in-flight pin does not grant commit authority');
    gate.release();
    const saved = await saving;
    assert.equal(saved.status, 200);
    assert.equal(saved.result.draftRevision, revision);
    assert.deepEqual(Buffer.from(saved.result.content, 'base64'), requested);

    // Releasing the last caller must also release the shared flight. A fresh
    // request assembles new bytes rather than inheriting an obsolete result.
    const next = await document(`new assembly after ${stage}`);
    delayed.files.set('/files/current.docx', next);
    const nextReading = await delayed.route(session, 'save', { method: 'POST', data: { purpose: 'reading' } });
    assert.equal(nextReading.status, 200);
    assert.equal(nextReading.result.draftRevision, digest(next));
    assert.equal(delayed.commands.length, 2);
    await advanceDrafts(`callbacks after ${stage}`);
    metadata = JSON.parse(await readFile(path.join(delayed.dataRoot, 'office-sessions', session.id, 'session.json'), 'utf8'));
    if (stage === 'assembly') {
      assert.equal(metadata.revisions[revision], undefined, 'A completed reading snapshot releases its temporary retention pin');
    } else {
      assert.equal(metadata.revisions[revision].issued, true, 'A delivered explicit snapshot remains available for acknowledgement/export');
    }
    assert.equal(metadata.revisions[digest(next)], undefined, 'Later reading snapshots are also eligible for garbage collection');
  } finally { gate.restore(); await saving?.catch(() => {}); await delayed.close(); }
  pass(`snapshot ${stage} survives concurrent callback garbage collection and releases temporary pins after delivery`);
}

const mixedSave = await fixture();
try {
  const session = (await mixedSave.create(original)).result;
  mixedSave.files.set('/files/current.docx', edited);
  const reading = mixedSave.route(session, 'save', { method: 'POST', data: { purpose: 'reading' } });
  const committing = mixedSave.route(session, 'save', { method: 'POST', data: {} });
  for (let i = 0; i < 50 && mixedSave.commands.length === 0; i++) await pause(10);
  await pause(30);
  assert.equal(mixedSave.commands.length, 1);
  assert.equal((await mixedSave.callback(session, mixedSave.callbacks.at(-1))).status, 200);
  const [read, commit] = await Promise.all([reading, committing]);
  assert.equal(read.status, 200);
  assert.equal(commit.status, 200);
  assert.deepEqual(read.result, commit.result);
  assert.equal(commit.result.draftRevision, digest(edited));
  assert.equal((await mixedSave.route(session, 'ack', { method: 'POST', data: {
    revision: commit.result.draftRevision, baseRevision: commit.result.baseRevision,
  } })).status, 200);
} finally { await mixedSave.close(); }
pass('reading and explicit callers share document assembly without losing the explicit caller acknowledgement authority');

const bundle = await build({
  entryPoints: ['src/lib/office-blank.ts'], bundle: true, platform: 'node', format: 'esm',
  write: false, loader: { '.css': 'text' }, define: { 'import.meta.env': '{}' },
});
const { blankPackage } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const samples = { docx: { source: original, changed: edited, type: 'word',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } };
for (const format of ['xlsx', 'pptx']) {
  const source = Buffer.from(await (await blankPackage(format)).arrayBuffer());
  const zip = await JSZip.loadAsync(source);
  const spreadsheet = format === 'xlsx';
  const part = spreadsheet ? 'xl/worksheets/sheet1.xml' : 'ppt/slides/slide1.xml';
  const xml = await zip.file(part).async('string');
  zip.file(part, spreadsheet
    ? xml.replace('<sheetData/>', '<sheetData><row r="1"><c r="A1"><f>SUM(1,2)</f><v>3</v></c></row></sheetData>')
    : xml.replace('<p:cSld>', '<p:cSld name="汇报内容">'));
  const changed = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  samples[format] = { source, changed, type: spreadsheet ? 'cell' : 'slide', mime: spreadsheet
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
}

const post = data => ({ method: 'POST', data });
assert.throws(() => validateOfficePackage(null, 'zip'), /invalid_document_type/);
const decisions = (status, discard = false) => post({
  discard, expectedBaseRevision: status.baseRevision, expectedDraftRevision: status.draftRevision,
});
for (const [format, { source, changed, type, mime }] of Object.entries(samples)) {
  const test = await fixture();
  try {
    const name = '工作文件.' + format.toUpperCase();
    const alien = format === 'docx' ? samples.xlsx.source : original;
    assert.equal((await test.create(alien, { name })).result.error, 'invalid_' + format);
    const broken = await JSZip.loadAsync(source);
    const rels = await broken.file('_rels/.rels').async('string');
    broken.file('_rels/.rels', rels.replace(/Target="[^"]+"/, 'Target="other.xml"'));
    const wrongRoot = await broken.generateAsync({ type: 'nodebuffer' });
    assert.throws(() => validateOfficePackage(wrongRoot, format), new RegExp('invalid_' + format));
    const wrongCrc = Buffer.from(source);
    let central = wrongCrc.readUInt32LE(wrongCrc.length - 6);
    while (wrongCrc.readUInt32LE(central) === 0x02014b50) {
      wrongCrc[central + 16] ^= 1;
      central += 46 + wrongCrc.readUInt16LE(central + 28) + wrongCrc.readUInt16LE(central + 30) + wrongCrc.readUInt16LE(central + 32);
    }
    assert.throws(() => validateOfficePackage(wrongCrc, format), new RegExp('invalid_' + format));
    const opened = await test.create(source, { name });
    assert.equal(opened.status, 200, format);
    const doc = opened.result;
    const claims = decoded(doc.config.token);
    assert.equal(claims.documentType, type);
    assert.equal(claims.document.fileType, format);
    const originalFile = await fetch(claims.document.url);
    assert.equal(originalFile.headers.get('content-type'), mime);
    assert.deepEqual(Buffer.from(await originalFile.arrayBuffer()), source);
    assert.equal((await test.route(doc, 'preview?revision=' + digest(source))).status, 200);
    assert.equal(test.conversions.at(-1).filetype, format);
    assert.equal((await test.route(doc, 'native', post({}))).status, 404);
    const callback = { key: claims.document.key, status: 6, forcesavetype: 2, filetype: format,
      url: test.engineUrl + '/files/current.' + format };
    test.files.set('/files/current.' + format, alien);
    assert.equal((await test.callback(doc, callback)).result.code, 'invalid_' + format);
    test.files.set('/files/current.' + format, changed);
    assert.equal((await test.callback(doc, { ...callback, filetype: 'pdf' })).result.code, 'invalid_' + format);
    assert.equal((await test.route(doc, 'status')).result.hasDraft, false);

    const saving = test.route(doc, 'save', post({}));
    for (let i = 0; i < 50 && !test.commands.length; i++) await pause(10);
    assert.equal((await test.route(doc, 'close', decisions(doc, true))).result.error, 'office_busy');
    assert.equal((await test.callback(doc, test.callbacks.at(-1))).status, 200);
    const saved = (await saving).result;
    assert.equal(saved.draftRevision, digest(changed));
    assert.deepEqual(Buffer.from(saved.content, 'base64'), changed);
    assert.deepEqual(await readFile(path.join(test.dataRoot, 'office-sessions', doc.id, digest(changed) + '.' + format)), changed);
    const receipt = (await test.route(doc, 'ack', post({ revision: saved.draftRevision, baseRevision: saved.baseRevision }))).result;
    assert.equal(receipt.hasDraft, false);
    assert.equal((await test.route(doc, 'close', decisions(doc))).result.error, 'source_revision_mismatch');
    assert.equal((await test.route(doc, 'close', decisions(receipt))).result.closed, true);
    assert.equal((await test.callback(doc, { ...callback, status: 2 })).status, 403);
    assert.equal((await fetch(claims.document.url)).status, 403);
    await test.restart();
    const clean = (await test.create(changed, { name })).result;
    assert.notEqual(clean.id, doc.id);
    assert.equal(clean.recoveredDraft, false);
    test.files.set('/files/current.' + format, source);
    const timer = { ...callback, key: clean.config.document.key };
    assert.equal((await test.callback(clean, timer)).status, 200);
    const dirty = (await test.route(clean, 'status')).result;
    assert.equal((await test.route(clean, 'close', post({ discard: true }))).status, 400);
    assert.equal((await test.route(clean, 'close', decisions(clean, true))).result.error, 'draft_revision_mismatch');
    assert.equal((await test.route(clean, 'close', decisions(dirty))).result.error, 'unsaved_draft');
    assert.equal((await test.route(clean, 'status')).result.draftRevision, digest(source));
    assert.equal((await test.route(clean, 'close', decisions(dirty, true))).result.closed, true);
    assert.equal((await test.callback(clean, { ...timer, status: 2 })).status, 403);
    await test.restart();
    const reopened = (await test.create(changed, { name })).result;
    assert.equal(reopened.recoveredDraft, false);
    assert.equal(reopened.draftRevision, digest(changed));
    assert.equal((await test.route(clean, 'close', decisions(dirty, true))).result.closed, true);
    assert.equal((await test.route(clean, 'document?purpose=reading')).status, 409);
    assert.equal((await test.route(reopened, 'status')).status, 200);
  } finally { await test.close(); }
  pass(format + ' signed type, immutable preview, callback package validation, save, discard, retry, late callback and restart');
}

const nativeOrigin = 'http://127.0.0.1:33335';
const nativeCalls = [];
let pendingPreview;
const dual = await fixture({ runtime: {
  nativeOrigin, nativeConvert: async ({ action, format, bytes, binary, media }) => {
    nativeCalls.push({ action, format, bytes });
    if (action === 'pdf') await pendingPreview?.();
    if (action === 'export') {
      assert.equal(binary, 'YWJj');
      assert.deepEqual(media, {});
      return { content: samples[format].changed.toString('base64') };
    }
    return action === 'open' ? { content: 'YWJj', media: {} } : { content: 'JVBERi0xLjcK' };
  },
} });
try {
  const runtime = mode => dual.request('/runtime', mode ? post({ mode }) : undefined);
  const state = (await runtime()).result;
  assert.deepEqual(state, { mode: 'local', local: { configured: true, available: true },
    server: { configured: true, available: true }, editors: [] });
  assert.equal((await dual.request('/runtime', { ...post({ mode: 'server' }), headers: { origin: nativeOrigin } })).status, 403);
  assert.equal((await runtime('unsupported')).status, 400);
  const open = [];
  for (const [format, { source, changed }] of Object.entries(samples)) {
    const name = '本地.' + format;
    const scope = { namespace: 'fixture', projectId: 'project-' + format, fileId: 'shared', nodeId: 'one', attachmentId: 'first' };
    const session = (await dual.create(source, { name, scope })).result;
    assert.equal(session.native, true);
    assert.equal(session.embeddedOrigin, nativeOrigin);
    assert.equal(session.config.document.url, '');
    assert.equal(session.config.editorConfig.callbackUrl, undefined);
    const revision = digest(source);
    const perform = (action, input = {}) => dual.route(session, 'native', post({ action, revision, ...input }));
    assert.equal((await perform('open', { revision: '0'.repeat(64) })).status, 404);
    assert.equal((await perform('open')).result.content, 'YWJj');
    assert.deepEqual(nativeCalls.at(-1), { action: 'open', format, bytes: source });
    const exported = await perform('export', { binary: 'YWJj', media: {} });
    assert.equal(exported.result.content, changed.toString('base64'));
    assert.equal((await dual.route(session, 'status')).result.hasDraft, false);
    assert.equal((await dual.route(session, 'draft', post({ content: exported.result.content, expectedDraftRevision: revision }))).status, 200);
    assert.equal((await perform('export', { binary: 'YWJj', media: {} })).result.error, 'draft_revision_mismatch');
    const alias = (await dual.create(source, { name: '重命名.' + format, scope: { ...scope, nodeId: 'two', attachmentId: 'second' } })).result;
    assert.equal(alias.id, session.id);
    assert.equal(alias.draftRevision, digest(changed));
    open.push({ session: alias, scope, source, name });
    assert.equal((await runtime('server')).result.error, 'office_editors_open');
  }
  const { source, scope, name } = open[1];
  const view = (await dual.create(source, { name, scope, mode: 'view', previewOnly: true })).result;
  assert.equal((await dual.route(view, 'native', post({ action: 'pdf', revision: digest(source) }))).status, 200);
  assert.equal((await dual.route(view, 'native', post({ action: 'export', revision: digest(source) }))).status, 403);
  assert.equal((await dual.route(view, 'close', decisions(view, true))).status, 403);
  assert.equal((await runtime()).result.editors.length, 3);
  await dual.restart();
  assert.equal((await runtime('server')).result.error, 'office_editors_open');
  for (const { session } of open) {
    assert.equal((await dual.route(session, 'close', decisions(session, true))).result.closed, true);
    assert.equal((await dual.route(session, 'draft', post({ expectedDraftRevision: session.draftRevision, content: original.toString('base64') }))).status, 409);
  }
  dual.setHealth('false');
  assert.equal((await runtime('server')).result.error, 'mode_unavailable');
  assert.equal((await runtime()).result.mode, 'local');
  assert.equal((await dual.route(view, 'status')).status, 200);
  dual.setHealth('true');
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  pendingPreview = () => { enter(); return waiting; };
  const projection = dual.route(view, 'native', post({ action: 'pdf', revision: digest(source) }));
  await Promise.race([entered, pause(2000).then(() => { throw new Error('Preview never started'); })]);
  const switching = runtime('server');
  try {
    assert.equal(await Promise.race([switching.then(() => 'finished'), pause(100).then(() => 'waiting')]), 'waiting');
  } finally { release(); }
  assert.equal((await projection).status, 200);
  assert.equal((await switching).result.mode, 'server');
  pass('a read-only projection started on close drains before switching modes');
  assert.equal((await dual.route(view, 'status')).status, 404);
  await dual.restart();
  assert.equal((await runtime()).result.mode, 'server');
  const remote = (await dual.create(source, { name, scope })).result;
  assert.equal(remote.native, undefined);
  assert.equal(remote.draftRevision, digest(source));
  assert.equal((await runtime('local')).status, 409);
  assert.equal((await dual.route(remote, 'close', decisions(remote))).status, 200);
  const serverView = (await dual.create(source, { name, scope, mode: 'view', previewOnly: true })).result;
  dual.setPreviewMode('pending');
  const reading = dual.route(serverView, 'preview?revision=' + digest(source));
  for (let i = 0; !dual.conversions.length && i < 100; i++) await pause(10);
  assert.ok(dual.conversions.length);
  const back = runtime('local');
  assert.equal((await reading).status, 200);
  assert.equal((await back).result.mode, 'local');
  pass('switching back to local preserves the pending server PDF conversion');
  const local = (await dual.create(source, { name, scope })).result;
  assert.equal(local.native, true);
  assert.equal(local.hasDraft, false);
  assert.equal(local.draftRevision, digest(source));
} finally { await dual.close(); }
pass('local converter capability, three concurrent canvases, shared file identity, crash recovery and persistent all-or-nothing mode changes');

const migrate = await fixture();
try {
  const previous = (await migrate.create(original)).result;
  migrate.files.set('/files/current.docx', edited);
  const callback = { key: previous.config.document.key, status: 6, forcesavetype: 2, url: migrate.engineUrl + '/files/current.docx' };
  assert.equal((await migrate.callback(previous, callback)).status, 200);
  const scope = { namespace: 'fixture', projectId: 'project', nodeId: 'node', attachmentId: 'attachment', fileId: 'managed' };
  const first = (await migrate.create(original, { scope })).result;
  assert.equal(first.id, previous.id);
  const other = (await migrate.create(original, { scope: { ...scope, nodeId: 'new', attachmentId: 'alias' } })).result;
  assert.equal(other.id, previous.id);
  assert.equal(other.draftRevision, digest(edited));
  assert.equal((await migrate.route(other, 'close', decisions(other, true))).result.closed, true);
} finally { await migrate.close(); }
pass('v1 node-scoped draft remains reachable when shared file identity is first assigned');

console.log(`Completed ${passed} ONLYOFFICE backend contract groups. Engine layout/keyboard fidelity requires the real-service test.`);
