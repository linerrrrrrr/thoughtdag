import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import storageLock from './storage-lock.cjs';

const PREFIX = '/api/office';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ID = /^[a-f0-9]{32}$/;
const REVISION = /^[a-f0-9]{64}$/;
const CAPABILITY = /^[a-f0-9]{64}$/;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const random = length => randomBytes(length).toString('hex');
const fail = (status, code) => Object.assign(new Error(code), { status, code });

function equalSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sign(payload, secret, now, lifetime = 3600) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + lifetime })).toString('base64url');
  const value = `${head}.${body}`;
  return `${value}.${createHmac('sha256', secret).update(value).digest('base64url')}`;
}

function verify(token, secret, now) {
  if (typeof token !== 'string' || token.length > 1024 * 1024) throw fail(403, 'invalid_callback_token');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw fail(403, 'invalid_callback_token');
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { throw fail(403, 'invalid_callback_token'); }
  const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (header?.alg !== 'HS256' || !equalSecret(expected, parts[2]) || !payload || typeof payload !== 'object' || Array.isArray(payload)
    || (payload.exp !== undefined && (!Number.isFinite(payload.exp) || payload.exp <= now / 1000))
    || (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || payload.nbf > now / 1000 + 30))) throw fail(403, 'invalid_callback_token');
  return payload;
}

function serviceUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw fail(503, 'invalid_configuration');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url;
}

function integer(value, fallback, min, max) {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw fail(503, 'invalid_configuration');
  return number;
}

function configuration(env) {
  const configured = ['ONLYOFFICE_URL', 'ONLYOFFICE_INTERNAL_URL', 'ONLYOFFICE_JWT_SECRET', 'ONLYOFFICE_CALLBACK_BASE_URL']
    .some(key => Boolean(env[key]));
  if (!configured) return { configured: false };
  try {
    if (typeof env.ONLYOFFICE_JWT_SECRET !== 'string' || env.ONLYOFFICE_JWT_SECRET.length < 32
      || !env.ONLYOFFICE_URL || !env.ONLYOFFICE_CALLBACK_BASE_URL) throw fail(503, 'invalid_configuration');
    return {
      configured: true,
      publicUrl: serviceUrl(env.ONLYOFFICE_URL),
      internalUrl: serviceUrl(env.ONLYOFFICE_INTERNAL_URL || env.ONLYOFFICE_URL),
      callbackUrl: serviceUrl(env.ONLYOFFICE_CALLBACK_BASE_URL),
      secret: env.ONLYOFFICE_JWT_SECRET,
      callbackHost: env.ONLYOFFICE_CALLBACK_HOST || '127.0.0.1',
      callbackPort: integer(env.ONLYOFFICE_CALLBACK_PORT, 3002, 0, 65535),
      maxBytes: integer(env.ONLYOFFICE_MAX_FILE_MB, 64, 1, 192) * 1024 * 1024,
      quotaBytes: integer(env.ONLYOFFICE_DRAFT_QUOTA_MB, 2048, 1, 102400) * 1024 * 1024,
      maxSessions: integer(env.ONLYOFFICE_MAX_SESSIONS, 256, 1, 4096),
      retentionMs: integer(env.ONLYOFFICE_CLEAN_RETENTION_DAYS, 30, 1, 3650) * 86400000,
    };
  } catch { return { configured: true, reason: 'invalid_configuration' }; }
}

function permitted(req) {
  if (!LOOPBACK.has(req.socket.remoteAddress) || req.headers['x-thoughtdag-office'] !== '1'
    || !LOCAL_HOST.test(String(req.headers.host || ''))) return false;
  if (!req.headers.origin) return true;
  try {
    const url = new URL(req.headers.origin);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === req.headers.origin && LOCAL_HOST.test(url.host);
  } catch { return false; }
}

function send(res, status, payload) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(payload));
}

async function jsonBody(req, limit) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail(415, 'json_required');
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > limit) throw fail(413, 'request_too_large');
    return req.body;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw fail(413, 'request_too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw fail(400, 'invalid_json'); }
}

// Inspect the ZIP directory and inflate only the two required XML parts with
// hard output limits. This rejects HTML/error responses and decompression bombs
// before a callback can become an exportable document.
export function validateOfficeDocx(bytes, maxBytes = 64 * 1024 * 1024) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22 || bytes.length > maxBytes) throw fail(400, 'invalid_docx');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw fail(400, 'invalid_docx');
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12);
  let at = bytes.readUInt32LE(end + 16), total = 0;
  if (!count || count > 10000 || count !== bytes.readUInt16LE(end + 8) || at + directorySize !== end) throw fail(400, 'invalid_docx');
  const required = new Map(), names = new Set();
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) throw fail(400, 'invalid_docx');
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10);
    const compressed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28), extraLength = bytes.readUInt16LE(at + 30), commentLength = bytes.readUInt16LE(at + 32);
    const offset = bytes.readUInt32LE(at + 42), next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end || flags & 1 || ![0, 8].includes(method) || bytes.readUInt16LE(at + 34)) throw fail(400, 'invalid_docx');
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (!name || names.has(name) || /[\x00\\]/.test(name) || name.startsWith('/') || name.split('/').includes('..')) throw fail(400, 'invalid_docx');
    names.add(name);
    total += size;
    if (total > 512 * 1024 * 1024 || offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw fail(400, 'invalid_docx');
    const localNameLength = bytes.readUInt16LE(offset + 26), start = offset + 30 + localNameLength + bytes.readUInt16LE(offset + 28);
    if (start + compressed > at || bytes.readUInt16LE(offset + 8) !== method
      || bytes.subarray(offset + 30, offset + 30 + localNameLength).toString('utf8') !== name) throw fail(400, 'invalid_docx');
    if (['[Content_Types].xml', 'word/document.xml'].includes(name)) {
      const limit = name === 'word/document.xml' ? 32 * 1024 * 1024 : 1024 * 1024;
      if (size > limit) throw fail(400, 'invalid_docx');
      let data;
      try {
        data = method === 0 ? bytes.subarray(start, start + compressed)
          : inflateRawSync(bytes.subarray(start, start + compressed), { maxOutputLength: limit });
      } catch { throw fail(400, 'invalid_docx'); }
      if (data.length !== size) throw fail(400, 'invalid_docx');
      required.set(name, data.toString('utf8'));
    }
    at = next;
  }
  if (at !== end || !required.get('[Content_Types].xml')?.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')
    || !/<(?:[\w.-]+:)?document[\s>]/.test(required.get('word/document.xml') || '')
    || !/(?:schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|purl\.oclc\.org\/ooxml\/wordprocessingml\/main)/.test(required.get('word/document.xml') || '')) throw fail(400, 'invalid_docx');
  return bytes;
}

function decodeContent(content, maxBytes) {
  if (typeof content !== 'string' || content.length > Math.ceil(maxBytes / 3) * 4 || content.length % 4 || /[^A-Za-z0-9+/=]/.test(content)) throw fail(400, 'invalid_docx');
  const bytes = Buffer.from(content, 'base64');
  if (bytes.toString('base64') !== content) throw fail(400, 'invalid_docx');
  return validateOfficeDocx(bytes, maxBytes);
}

async function directory(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(dir)).isDirectory()) throw fail(500, 'invalid_storage');
}

async function readFile(file, limit) {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw fail(500, 'invalid_storage');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || stat.ino !== before.ino || stat.dev !== before.dev) throw fail(500, 'invalid_storage');
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function atomicWrite(file, bytes) {
  const temporary = path.join(path.dirname(file), `.write-${random(16)}`);
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temporary, file);
  } finally {
    await handle?.close();
    await fs.rm(temporary, { force: true });
  }
}

function identity(body) {
  if (typeof body?.documentId === 'string' && body.documentId && body.documentId.length <= 4096) return hash(body.documentId);
  const scope = body?.scope;
  const parts = scope && [scope.namespace || '', scope.projectId, scope.nodeId, scope.attachmentId];
  if (!parts || !parts.every((part, index) => typeof part === 'string' && part.length <= 512 && (index === 0 || part.length > 0))) throw fail(400, 'invalid_document_identity');
  return hash(JSON.stringify(parts));
}

/** The control API stays on the app's loopback listener. The separate ingress
 * accepts only signed callbacks and capability-scoped source downloads, so a
 * container never needs network access to the process-capable application API. */
export function createOnlyOfficeHost({ dataRoot, env = process.env, fetchImpl = fetch, now = Date.now,
  saveTimeoutMs = 30000, previewTimeoutMs = 60000 } = {}) {
  if (!path.isAbsolute(dataRoot || '')) throw new Error('An absolute document data root is required');
  const root = path.join(dataRoot, 'office-sessions'), options = configuration(env);
  const pending = new Map(), saveFlights = new Map(), callbackQueues = new Map(), previewFlights = new Map();
  const shutdown = new AbortController();
  let ingress, startup, startupError, stopped = false;
  const sessionDir = id => path.join(root, id);
  const metadataFile = id => path.join(sessionDir(id), 'session.json');
  const slotFile = (scope, mode) => path.join(root, `${scope}-${mode}.json`);
  const revisionFile = (id, revision) => path.join(sessionDir(id), `${revision}.docx`);
  const previewFile = (id, revision) => path.join(sessionDir(id), `${revision}.pdf`);
  const previewActive = id => [...previewFlights.keys()].some(key => key.startsWith(id + ':'));
  const locked = async action => { await directory(root); return storageLock.withStorageLock(root, action); };
  const persist = session => atomicWrite(metadataFile(session.id), JSON.stringify(session));

  async function sessionById(id) {
    if (!ID.test(id || '')) throw fail(404, 'session_missing');
    let session;
    try {
      if (!(await fs.lstat(sessionDir(id))).isDirectory()) throw fail(500, 'invalid_storage');
      session = JSON.parse((await readFile(metadataFile(id), 2 * 1024 * 1024)).toString('utf8'));
    } catch (error) { if (error.code === 'ENOENT') throw fail(404, 'session_missing'); throw error; }
    if (session.version !== 1 || session.id !== id || !CAPABILITY.test(session.clientToken) || !CAPABILITY.test(session.fileToken)
      || !CAPABILITY.test(session.callbackToken) || !REVISION.test(session.baseRevision) || !REVISION.test(session.draftRevision)
      || !REVISION.test(session.initialRevision) || !REVISION.test(session.scope) || !/^[\w.-]{1,128}$/.test(session.key)
      || (session.previewOnly !== undefined && typeof session.previewOnly !== 'boolean')
      || (session.previewOnly && (session.mode !== 'view' || session.baseRevision !== session.draftRevision))
      || !['edit', 'view'].includes(session.mode) || !session.revisions || !session.revisions[session.draftRevision]) throw fail(500, 'invalid_storage');
    return session;
  }

  async function removePreviewSession(session) {
    if (!session.previewOnly || previewActive(session.id)) return false;
    // A newer canonical revision may already own the slot. Removing an older
    // disposable projection must not remove that newer source's locator.
    const slot = slotFile(session.scope, 'preview');
    try {
      const selected = JSON.parse((await readFile(slot, 1024)).toString('utf8'));
      if (selected.id === session.id) await fs.rm(slot, { force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.rm(sessionDir(session.id), { recursive: true, force: true });
    return true;
  }

  async function quota(extra, newSession = false, preview = false) {
    let count = 0, size = 0, previewSize = 0;
    const previews = [], disposable = [], removed = new Set();
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      let session;
      try { session = await sessionById(entry.name); }
      catch (error) { if (error.code !== 'session_missing') throw error; }
      if (session?.closed && session.draftRevision === session.baseRevision && now() - session.touchedAt > options.retentionMs
        && !pending.has(session.id) && !saveFlights.has(session.id) && !previewActive(session.id)) {
        if (session.previewOnly) await removePreviewSession(session);
        else await fs.rm(sessionDir(session.id), { recursive: true });
        continue;
      }
      count++;
      const entrySize = { session, bytes: 0, pdfBytes: 0 };
      // A process can stop between writing a source and its metadata. Keep
      // those bytes counted without making every later session unavailable.
      for (const item of await fs.readdir(sessionDir(entry.name), { withFileTypes: true })) {
        if (!item.isFile() || !/^[a-f0-9]{64}\.(docx|pdf)$/.test(item.name)) continue;
        const file = path.join(sessionDir(entry.name), item.name), stat = await fs.lstat(file);
        size += stat.size;
        entrySize.bytes += stat.size;
        if (item.name.endsWith('.pdf')) {
          previewSize += stat.size; entrySize.pdfBytes += stat.size;
          previews.push({ file, sessionId: entry.name, size: stat.size, time: stat.mtimeMs });
        }
      }
      if (session?.previewOnly && !previewActive(session.id)) disposable.push(entrySize);
    }
    // A PDF-only reader has no native frame that could send a close callback.
    // Its source is reproducible from the attachment and may yield space to
    // another reader or a real editing session. Native view/edit sessions are
    // never candidates for this quota eviction.
    for (const candidate of disposable.sort((a, b) => a.session.touchedAt - b.session.touchedAt)) {
      if ((!newSession || count < options.maxSessions) && size + extra <= options.quotaBytes) break;
      if (!await removePreviewSession(candidate.session)) continue;
      removed.add(candidate.session.id);
      count--; size -= candidate.bytes; previewSize -= candidate.pdfBytes;
    }
    // Reading copies are disposable. They must never consume the space needed
    // to acknowledge a user's DOCX save. Keep a separate, bounded PDF budget.
    const previewBudget = Math.min(options.quotaBytes / 4, 256 * 1024 * 1024);
    for (const cached of previews.sort((a, b) => a.time - b.time)) {
      if (removed.has(cached.sessionId)) continue;
      if (size + extra <= options.quotaBytes && (!preview || previewSize + extra <= previewBudget)) break;
      await fs.rm(cached.file, { force: true });
      size -= cached.size; previewSize -= cached.size;
    }
    if (preview && previewSize + extra > previewBudget) throw fail(507, 'preview_storage_full');
    if ((newSession && count >= options.maxSessions) || size + extra > options.quotaBytes) throw fail(507, 'draft_storage_full');
  }

  async function writeRevision(session, bytes) {
    const revision = hash(bytes);
    if (!session.revisions[revision]) {
      await pruneReadingRevisions(session);
      await quota(bytes.length);
      await atomicWrite(revisionFile(session.id, revision), bytes);
      session.revisions[revision] = { size: bytes.length, createdAt: now(), issued: false };
    }
    return revision;
  }

  async function pruneReadingRevisions(session) {
    const protectedRevisions = new Set([session.baseRevision, session.initialRevision, session.draftRevision,
      session.explicitSaveRevision, pending.get(session.id)?.revision, saveFlights.get(session.id)?.revision]);
    const candidates = Object.entries(session.revisions).reverse().filter(([revision, detail]) =>
      !detail.issued && !protectedRevisions.has(revision) && !previewFlights.has(`${session.id}:${revision}`))
      .sort((left, right) => right[1].createdAt - left[1].createdAt);
    // Reading/indexing is frequent and reconstructible; exporting, explicitly
    // saving and retaining a recovery snapshot pin their exact bytes instead.
    // Keep two previous unissued revisions for a just-switched reading host.
    const expired = candidates.slice(2);
    if (!expired.length) return;
    for (const [revision] of expired) delete session.revisions[revision];
    // Remove reachability atomically before deleting derived data. A crash may
    // leave unreferenced bytes, but never metadata claiming a deleted snapshot.
    await persist(session);
    for (const [revision] of expired) {
      await fs.rm(revisionFile(session.id, revision), { force: true });
      await fs.rm(previewFile(session.id, revision), { force: true });
    }
  }

  function status(session) {
    return { id: session.id, baseRevision: session.baseRevision, draftRevision: session.draftRevision,
      recoveredDraft: session.draftRevision !== session.baseRevision, hasDraft: session.draftRevision !== session.baseRevision,
      lastSavedAt: session.lastSavedAt ?? null, ...(session.explicitSaveRevision && { explicitSaveRevision: session.explicitSaveRevision }),
      ...(session.error && { error: session.error }) };
  }

  async function snapshot(id, revision, issue = true, onSelected) {
    return locked(async () => {
      const session = await sessionById(id);
      const selected = revision || session.draftRevision;
      if (!REVISION.test(selected) || !session.revisions[selected]) throw fail(404, 'snapshot_missing');
      onSelected?.(selected);
      const bytes = await readFile(revisionFile(id, selected), options.maxBytes);
      if (hash(bytes) !== selected) throw fail(500, 'invalid_storage');
      if (issue) { session.revisions[selected].issued = true; session.touchedAt = now(); await persist(session); }
      return { baseRevision: session.baseRevision, draftRevision: selected, content: bytes.toString('base64') };
    });
  }

  function configurationFor(session, lang) {
    const fileUrl = new URL(`office/files/${session.id}/${session.fileToken}/${session.initialRevision}`, options.callbackUrl).href;
    const callbackUrl = new URL(`office/callback/${session.id}/${session.callbackToken}`, options.callbackUrl).href;
    const editable = session.mode === 'edit';
    const config = {
      documentType: 'word', type: 'desktop', width: '100%', height: '100%',
      document: { fileType: 'docx', key: session.key, title: session.name, url: fileUrl,
        permissions: { edit: editable, review: editable, comment: editable, fillForms: editable, download: true, print: true } },
      editorConfig: { mode: session.mode, lang: /^zh(?:-|$)/i.test(lang || '') ? 'zh-CN' : 'en', callbackUrl,
        user: { id: `td-${session.scope.slice(0, 24)}`, name: 'ThoughtDAG' },
        customization: { autosave: true, forcesave: editable, compactToolbar: false } },
    };
    return { ...config, token: sign(config, options.secret, now(), 7 * 86400) };
  }

  function sourceDocument(body) {
    const bytes = decodeContent(body?.content, options.maxBytes), sourceRevision = hash(bytes);
    if (body.baseRevision !== undefined && body.baseRevision !== sourceRevision) throw fail(409, 'source_revision_mismatch');
    if (typeof body.name !== 'string' || body.name.length > 255 || !/\.docx$/i.test(body.name) || /[\x00-\x1f/\\]/.test(body.name)) throw fail(400, 'invalid_document_name');
    return { bytes, sourceRevision };
  }

  function remoteSession(session, lang) {
    return { ...status(session), clientToken: session.clientToken,
      apiUrl: new URL('web-apps/apps/api/documents/api.js', options.publicUrl).href,
      config: configurationFor(session, lang) };
  }

  function recoveryFailure(session, code) {
    // The loopback create endpoint already owns this document scope. Return
    // only the session capability needed to export or explicitly fork it;
    // conflicting source bytes never gain silent write/replace authority.
    return Object.assign(fail(409, code), { recovery: {
      id: session.id, clientToken: session.clientToken, baseRevision: session.baseRevision,
      draftRevision: session.draftRevision, recoveredDraft: session.draftRevision !== session.baseRevision,
    } });
  }

  async function freshSession(scope, mode, body, bytes, sourceRevision) {
    await quota(bytes.length, true);
    const id = random(16);
    const previewOnly = body.previewOnly === true;
    const session = { version: 1, id, scope, name: body.name, mode, ...(previewOnly && { previewOnly: true }),
      key: `td-${id}-${random(8)}`, clientToken: random(32), fileToken: random(32), callbackToken: random(32),
      baseRevision: sourceRevision, draftRevision: sourceRevision, initialRevision: sourceRevision,
      revisions: { [sourceRevision]: { size: bytes.length, createdAt: now(), issued: false } },
      createdAt: now(), touchedAt: now(), closed: previewOnly };
    await directory(sessionDir(id));
    try {
      await atomicWrite(revisionFile(id, sourceRevision), bytes);
      await persist(session);
      await atomicWrite(slotFile(scope, previewOnly ? 'preview' : mode), JSON.stringify({ id }));
    } catch (error) {
      // No configuration for this unpublished key has escaped to an editor.
      await fs.rm(sessionDir(id), { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return session;
  }

  async function createSession(body) {
    const scope = identity(body), { bytes, sourceRevision } = sourceDocument(body);
    if (!['edit', 'view'].includes(body.mode)) throw fail(400, 'invalid_document_mode');
    if (body.previewOnly !== undefined && (typeof body.previewOnly !== 'boolean' || (body.previewOnly && body.mode !== 'view'))) {
      throw fail(400, 'invalid_document_mode');
    }
    const open = () => locked(async () => {
      let session;
      try {
        const slot = JSON.parse((await readFile(slotFile(scope, body.previewOnly ? 'preview' : body.mode), 1024)).toString('utf8'));
        session = await sessionById(slot.id);
      } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'session_missing') throw error; }
      if (session && session.baseRevision !== sourceRevision) {
        // An acknowledgement can be retried after the app committed successfully
        // but its response was lost. Only an issued immutable snapshot qualifies.
        if (session.previewOnly) {
          await removePreviewSession(session);
          session = undefined;
        } else if (session.mode === 'edit' && session.revisions[sourceRevision]?.issued) {
          session.baseRevision = sourceRevision;
        } else if (session.mode === 'edit' && session.draftRevision !== session.baseRevision) {
          throw recoveryFailure(session, 'source_changed_with_draft');
        } else if (session.mode === 'edit' && !session.closed) {
          throw recoveryFailure(session, 'document_session_closing');
        } else session = undefined;
      }
      if (!session) {
        session = await freshSession(scope, body.mode, body, bytes, sourceRevision);
      } else {
        if (session.closed && !session.previewOnly) {
          session.key = `td-${session.id}-${random(8)}`;
          session.initialRevision = session.draftRevision;
          session.closed = false;
        }
        session.name = body.name;
        session.touchedAt = now();
        await persist(session);
      }
      return remoteSession(session, body.lang);
    });
    // A clean native frame may have just been destroyed to load a changed
    // canonical file. Its authenticated close callback must finish first; a
    // late final save can still reveal a draft and must not be orphaned.
    const deadline = Date.now() + 15000;
    for (;;) {
      try { return await open(); }
      catch (error) {
        if (error.code !== 'document_session_closing' || Date.now() >= deadline || stopped) throw error;
        await delay(100);
      }
    }
  }

  async function reopenSession(id, body) {
    const { bytes, sourceRevision } = sourceDocument(body);
    return locked(async () => {
      const previous = await sessionById(id);
      if (previous.mode !== 'edit') throw fail(403, 'read_only_session');
      const slot = JSON.parse((await readFile(slotFile(previous.scope, previous.mode), 1024)).toString('utf8'));
      if (slot.id !== id) throw fail(409, 'session_replaced');
      if (body.expectedBaseRevision !== undefined && body.expectedBaseRevision !== previous.baseRevision) throw fail(409, 'source_revision_mismatch');
      // Explicitly choosing the current canonical file creates a separate
      // session. The former session and its key remain valid for exporting a
      // retained draft and for late final callbacks; neither can move this slot.
      const session = await freshSession(previous.scope, previous.mode, body, bytes, sourceRevision);
      return remoteSession(session, body.lang);
    });
  }

  function downloadUrl(raw) {
    let url;
    try { url = new URL(raw); } catch { throw fail(400, 'invalid_download_url'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw fail(400, 'invalid_download_url');
    for (const base of [options.publicUrl, options.internalUrl]) {
      if (url.origin === base.origin && url.pathname.startsWith(base.pathname)) {
        const target = new URL(url.pathname.slice(base.pathname.length) + url.search, options.internalUrl);
        if (target.origin === options.internalUrl.origin && target.pathname.startsWith(options.internalUrl.pathname)) return target;
      }
    }
    throw fail(400, 'invalid_download_url');
  }

  async function download(raw, kind = 'docx', signal = AbortSignal.timeout(30000)) {
    const response = await fetchImpl(downloadUrl(raw), { redirect: 'error', signal });
    if (!response.ok || Number(response.headers.get('content-length')) > options.maxBytes) throw fail(502, 'document_download_failed');
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body || []) {
      length += chunk.length;
      if (length > options.maxBytes) throw fail(413, 'document_too_large');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (kind === 'docx') return validateOfficeDocx(bytes, options.maxBytes);
    if (bytes.length < 12 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw fail(502, 'invalid_preview');
    return bytes;
  }

  async function convertPreview(id, revision) {
    const session = await locked(async () => {
      const current = await sessionById(id);
      if (!REVISION.test(revision || '') || !current.revisions[revision]) throw fail(404, 'snapshot_missing');
      if (current.previewOnly) { current.touchedAt = now(); await persist(current); }
      return current;
    });
    // Never convert a moving session key or acknowledge a draft as a side
    // effect of reading. Both the input capability and cache name pin bytes.
    const source = await readFile(revisionFile(id, revision), options.maxBytes);
    if (hash(source) !== revision) throw fail(500, 'invalid_storage');
    const file = previewFile(id, revision);
    try {
      const cached = await readFile(file, options.maxBytes);
      if (cached.length >= 12 && cached.subarray(0, 5).toString('ascii') === '%PDF-') return cached;
      await fs.rm(file, { force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(previewTimeoutMs)]);
    const key = `td-pdf-${id}-${revision}`;
    const command = { async: true, filetype: 'docx', outputtype: 'pdf', key,
      title: session.name, url: new URL(`office/files/${id}/${session.fileToken}/${revision}`, options.callbackUrl).href };
    const target = new URL('converter', options.internalUrl);
    target.searchParams.set('shardkey', key);
    const body = JSON.stringify({ ...command, token: sign(command, options.secret, now()) });
    let bytes;
    try {
      for (;;) {
        const response = await fetchImpl(target, { method: 'POST', redirect: 'error', signal,
          headers: { 'content-type': 'application/json', accept: 'application/json' }, body });
        if (!response.ok) throw fail(502, 'preview_conversion_failed');
        const answer = await response.json();
        if (!answer || typeof answer !== 'object' || (answer.error !== undefined && answer.error !== 0)) throw fail(502, 'preview_conversion_failed');
        if (answer.endConvert === true) {
          if (typeof answer.fileUrl !== 'string' || (answer.fileType !== undefined && answer.fileType !== 'pdf')) throw fail(502, 'invalid_preview');
          bytes = await download(answer.fileUrl, 'pdf', signal);
          break;
        }
        if (answer.endConvert !== false) throw fail(502, 'invalid_preview');
        await delay(500, undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted) throw fail(504, 'preview_conversion_timeout');
      throw error;
    }
    await locked(async () => {
      // A full draft store still permits reading a freshly converted copy.
      try { await quota(bytes.length, false, true); }
      catch (error) { if (error.status === 507) return; throw error; }
      await atomicWrite(file, bytes);
    });
    return bytes;
  }

  function preview(id, revision) {
    const key = `${id}:${revision}`;
    if (previewFlights.has(key)) return previewFlights.get(key);
    const task = convertPreview(id, revision).finally(() => { if (previewFlights.get(key) === task) previewFlights.delete(key); });
    previewFlights.set(key, task);
    return task;
  }

  function authenticatedCallback(req, body) {
    const header = req.headers.authorization;
    const token = typeof body?.token === 'string' ? body.token : typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    const claims = verify(token, options.secret, now());
    const signed = claims.payload && typeof claims.payload === 'object' ? claims.payload : claims;
    if (typeof signed.key !== 'string' || ![1, 2, 3, 4, 6, 7].includes(signed.status)) throw fail(403, 'invalid_callback_token');
    for (const key of ['key', 'status', 'url', 'filetype', 'forcesavetype', 'userdata']) {
      if (body[key] !== undefined && JSON.stringify(body[key]) !== JSON.stringify(signed[key])) throw fail(403, 'unsigned_callback_fields');
    }
    return signed;
  }

  async function processCallback(id, capability, body) {
    const current = await sessionById(id);
    if (!equalSecret(capability, current.callbackToken) || body.key !== current.key) throw fail(403, 'invalid_callback_session');
    if (current.previewOnly) throw fail(403, 'preview_only_session');
    if ([2, 6].includes(body.status) && current.mode !== 'edit') throw fail(403, 'read_only_session');
    if (body.filetype !== undefined && body.filetype !== 'docx') throw fail(400, 'invalid_docx');
    const bytes = [2, 6].includes(body.status) ? await download(body.url) : null;
    let savedRevision;
    await locked(async () => {
      const session = await sessionById(id);
      if (session.key !== body.key) throw fail(409, 'stale_callback');
      if (bytes) {
        session.draftRevision = await writeRevision(session, bytes);
        session.lastSavedAt = now();
        delete session.error;
        savedRevision = session.draftRevision;
        // Only the editor's explicit Save command authorizes a host commit.
        // Timer, shutdown and host snapshot callbacks remain recoverable drafts.
        if (body.status === 6 && body.forcesavetype === 1) session.explicitSaveRevision = savedRevision;
      }
      if ([3, 7].includes(body.status)) session.error = 'document_save_failed';
      session.closed = [2, 4].includes(body.status);
      session.touchedAt = now();
      await persist(session);
    });
    const waiting = pending.get(id);
    if (waiting && body.userdata === waiting.requestId) {
      if (savedRevision) { waiting.revision = savedRevision; waiting.resolve(savedRevision); }
      else if ([3, 7].includes(body.status)) waiting.reject(fail(502, 'document_save_failed'));
    }
  }

  async function ingressHandle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const file = /^\/office\/files\/([a-f0-9]{32})\/([a-f0-9]{64})\/([a-f0-9]{64})$/.exec(url.pathname);
      const callback = /^\/office\/callback\/([a-f0-9]{32})\/([a-f0-9]{64})$/.exec(url.pathname);
      if (file && req.method === 'GET') {
        const session = await sessionById(file[1]);
        if (!equalSecret(file[2], session.fileToken) || !session.revisions[file[3]]) throw fail(403, 'invalid_file_token');
        const bytes = await readFile(revisionFile(session.id, file[3]), options.maxBytes);
        if (hash(bytes) !== file[3]) throw fail(500, 'invalid_storage');
        res.writeHead(200, { 'content-type': MIME, 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(bytes);
        return;
      }
      if (callback && req.method === 'POST') {
        const body = authenticatedCallback(req, await jsonBody(req, 1024 * 1024));
        const previous = callbackQueues.get(callback[1]) || Promise.resolve();
        const queued = previous.catch(() => {}).then(() => processCallback(callback[1], callback[2], body));
        callbackQueues.set(callback[1], queued);
        try { await queued; }
        finally { if (callbackQueues.get(callback[1]) === queued) callbackQueues.delete(callback[1]); }
        send(res, 200, { error: 0 });
        return;
      }
      send(res, 404, { error: 1 });
    } catch (error) { send(res, error.status || 500, { error: 1, code: error.code || 'callback_failed' }); }
  }

  async function start() {
    if (startup) return startup;
    startup = (async () => {
      if (!options.configured || options.reason || stopped) return;
      try {
        await directory(root);
        ingress = createServer(ingressHandle);
        ingress.requestTimeout = 35000;
        ingress.headersTimeout = 10000;
        await new Promise((resolve, reject) => {
          ingress.once('error', reject);
          ingress.listen(options.callbackPort, options.callbackHost, resolve);
        });
      } catch { startupError = 'callback_listener_unavailable'; }
    })();
    return startup;
  }

  async function health() {
    if (!options.configured) return { configured: false, available: false };
    if (options.reason || startupError) return { configured: true, available: false, reason: options.reason || startupError };
    try {
      const response = await fetchImpl(new URL('healthcheck', options.internalUrl), { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const text = await response.text();
      if (!response.ok || text.trim() !== 'true') throw new Error('unavailable');
      return { configured: true, available: true };
    } catch { return { configured: true, available: false, reason: 'document_service_unavailable' }; }
  }

  async function saveOperation(id, markRevision) {
    const session = await sessionById(id);
    if (session.mode !== 'edit') throw fail(403, 'read_only_session');
    const requestId = random(16);
    let timer, resolve, reject;
    const completion = new Promise((yes, no) => { resolve = yes; reject = no; });
    // Attach the rejection handler before starting the command HTTP request.
    completion.catch(() => {});
    const waiting = { requestId, resolve, reject };
    pending.set(id, waiting);
    waiting.result = (async () => {
      try {
        timer = setTimeout(() => reject(fail(504, 'document_save_timeout')), saveTimeoutMs);
        const command = { c: 'forcesave', key: session.key, userdata: requestId, operation: 'command' };
        const target = new URL('command', options.internalUrl);
        target.searchParams.set('shardkey', session.key);
        const response = await fetchImpl(target, {
          method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...command, token: sign(command, options.secret, now()) }),
          signal: AbortSignal.timeout(Math.min(saveTimeoutMs, 15000)),
        });
        if (!response.ok) throw fail(502, 'document_service_unavailable');
        const answer = await response.json();
        if (answer.key !== undefined && answer.key !== session.key) throw fail(502, 'invalid_command_response');
        if (answer.error === 4) {
          // An earlier manual/autosave callback may still be downloading.
          await callbackQueues.get(id)?.catch(() => {});
          return await snapshot(id, undefined, false, markRevision);
        }
        if (answer.error !== 0) throw fail(502, 'document_save_failed');
        const revision = await completion;
        markRevision(revision);
        return await snapshot(id, revision, false);
      } finally {
        clearTimeout(timer);
        if (pending.get(id) === waiting) pending.delete(id);
      }
    })();
    return waiting.result;
  }

  function save(id, issue = true) {
    let flight = saveFlights.get(id);
    if (!flight) {
      flight = { readers: 0, revision: undefined, promise: undefined };
      saveFlights.set(id, flight);
      flight.promise = saveOperation(id, revision => { flight.revision = revision; });
    }
    flight.readers++;
    // Retain the assembled revision until every caller has read it and an
    // explicit caller has acquired acknowledgement authority. A later callback
    // may otherwise prune it between assembly and the second storage lock.
    return flight.promise.then(assembled => issue ? snapshot(id, assembled.draftRevision) : assembled)
      .finally(() => {
        flight.readers--;
        if (!flight.readers && saveFlights.get(id) === flight) saveFlights.delete(id);
      });
  }

  async function handle(req, res, next = () => { res.writeHead(404); res.end(); }) {
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { return next(); }
    if (!url.pathname.startsWith(PREFIX + '/')) return next();
    try {
      if (!permitted(req)) throw fail(403, 'forbidden');
      await start();
      if (url.pathname === PREFIX + '/health' && req.method === 'GET') { send(res, 200, await health()); return; }
      if (!options.configured || options.reason || startupError || stopped) throw fail(503, options.reason || startupError || 'document_service_not_configured');
      if (url.pathname === PREFIX + '/sessions' && req.method === 'POST') {
        const body = await jsonBody(req, Math.ceil(options.maxBytes * 4 / 3) + 16384);
        send(res, 200, await createSession(body));
        return;
      }
      const route = new RegExp(`^${PREFIX}/sessions/([a-f0-9]{32})/(status|document|preview|save|ack|reopen)$`).exec(url.pathname);
      if (!route) throw fail(404, 'not_found');
      const session = await sessionById(route[1]);
      if (!equalSecret(req.headers.authorization, `Bearer ${session.clientToken}`)) throw fail(403, 'invalid_session_token');
      const action = route[2];
      if (action === 'status' && req.method === 'GET') { send(res, 200, status(session)); return; }
      if (action === 'document' && req.method === 'GET') {
        if (url.searchParams.has('purpose') && url.searchParams.get('purpose') !== 'reading') throw fail(400, 'invalid_snapshot_purpose');
        send(res, 200, await snapshot(session.id, url.searchParams.get('revision') || undefined, url.searchParams.get('purpose') !== 'reading'));
        return;
      }
      if (action === 'preview' && req.method === 'GET') {
        const revision = url.searchParams.get('revision');
        if (!REVISION.test(revision || '')) throw fail(400, 'invalid_revision');
        const bytes = await preview(session.id, revision);
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': bytes.length,
          'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'x-document-revision': revision,
          'access-control-expose-headers': 'x-document-revision' });
        res.end(bytes);
        return;
      }
      if (action === 'reopen' && req.method === 'POST') {
        const body = await jsonBody(req, Math.ceil(options.maxBytes * 4 / 3) + 16384);
        send(res, 200, await reopenSession(session.id, body));
        return;
      }
      if (action === 'save' && req.method === 'POST') {
        const body = await jsonBody(req, 16384);
        if (!body || typeof body !== 'object' || Array.isArray(body)
          || (body.purpose !== undefined && body.purpose !== 'reading')) throw fail(400, 'invalid_snapshot_purpose');
        // Coalesced reading and explicit-save callers share assembly, but only
        // an explicit caller receives acknowledgement/retention authority.
        const result = await save(session.id, body.purpose !== 'reading');
        send(res, 200, result);
        return;
      }
      if (action === 'ack' && req.method === 'POST') {
        const body = await jsonBody(req, 16384);
        const result = await locked(async () => {
          const current = await sessionById(session.id);
          if (current.mode !== 'edit') throw fail(403, 'read_only_session');
          if (!REVISION.test(body?.revision || '') || !current.revisions[body.revision]?.issued) throw fail(409, 'snapshot_not_issued');
          if (body.baseRevision !== undefined && body.baseRevision !== current.baseRevision && body.revision !== current.baseRevision) throw fail(409, 'source_revision_mismatch');
          current.baseRevision = body.revision;
          if (current.explicitSaveRevision === body.revision) delete current.explicitSaveRevision;
          current.touchedAt = now();
          await persist(current);
          return status(current);
        });
        send(res, 200, result);
        return;
      }
      throw fail(405, 'method_not_allowed');
    } catch (error) { send(res, error.status || 500, { error: error.code || 'document_service_failed', ...(error.recovery && { recovery: error.recovery }) }); }
  }

  async function close() {
    stopped = true;
    shutdown.abort();
    for (const item of pending.values()) item.reject(fail(503, 'document_service_stopped'));
    if (ingress?.listening) {
      const closed = new Promise(resolve => ingress.close(resolve));
      ingress.closeAllConnections();
      await closed;
    }
  }

  return { handle, start, close, ingressAddress: () => ingress?.address() || null };
}
