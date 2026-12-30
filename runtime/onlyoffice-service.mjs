import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import storageLock from './storage-lock.cjs';

const PREFIX = '/api/office';
const FORMATS = {
  docx: { type: 'word', main: 'word/document.xml', root: 'document', schema: 'wordprocessingml', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { type: 'cell', main: 'xl/workbook.xml', root: 'workbook', schema: 'spreadsheetml', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pptx: { type: 'slide', main: 'ppt/presentation.xml', root: 'presentation', schema: 'presentationml', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
};

function officeType(name) {
  if (typeof name !== 'string' || name.length > 255 || /[\x00-\x1f/\\]/.test(name)) return undefined;
  return /\.(docx|xlsx|pptx)$/i.exec(name)?.[1].toLowerCase();
}
const ID = /^[a-f0-9]{32}$/;
const REVISION = /^[a-f0-9]{64}$/;
const CAPABILITY = /^[a-f0-9]{64}$/;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
// The host polls an open editor every 1.5–5 s. Allow background timer
// throttling before treating a clean local session as idle under pressure.
const LOCAL_IDLE_MS = 5 * 60 * 1000;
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

function limits(env) {
  return {
    maxBytes: integer(env.ONLYOFFICE_MAX_FILE_MB, 64, 1, 192) * 1024 * 1024,
    quotaBytes: integer(env.ONLYOFFICE_DRAFT_QUOTA_MB, 2048, 1, 102400) * 1024 * 1024,
    maxSessions: integer(env.ONLYOFFICE_MAX_SESSIONS, 256, 1, 4096),
    retentionMs: integer(env.ONLYOFFICE_CLEAN_RETENTION_DAYS, 30, 1, 3650) * 86400000,
  };
}

function configuration(env, embeddedOrigin) {
  // An unavailable packaged runtime must not discover a server from inherited
  // environment variables, send a document to it, or select a different editor.
  if (embeddedOrigin !== undefined) {
    try {
      const url = new URL(embeddedOrigin);
      if (url.origin === embeddedOrigin && url.protocol === 'http:' && LOCAL_HOST.test(url.host) && url.port && url.port !== '0') {
        return { configured: true, embeddedOrigin, ...limits(env) };
      }
    } catch { /* No external service fallback. */ }
    return { configured: true, reason: 'embedded_unavailable' };
  }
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
      ...limits(env),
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

// Inspect the ZIP directory and inflate only the identity-bearing parts with
// hard output limits. Never trust the extension, callback filetype, or MIME in
// isolation. All three must describe the same OOXML package.
function xmlAttribute(tag, name) {
  for (const match of tag.matchAll(/\s+([\w:.-]+)\s*=\s*(["'])([^"'<>]*)\2/g)) {
    if (match[1] === name) return match[3];
  }
}

function matchesOfficeType(parts, format) {
  const types = parts.get('[Content_Types].xml'), relationships = parts.get('_rels/.rels'), main = parts.get(format.main);
  if (!types || !relationships || !main) return false;
  const overrides = [...types.matchAll(/<(?:[\w.-]+:)?Override\s[^<>]*>/g)]
    .map(match => match[0]).filter(tag => xmlAttribute(tag, 'PartName') === '/' + format.main);
  if (overrides.length !== 1 || xmlAttribute(overrides[0], 'ContentType') !== format.mime + '.main+xml') return false;
  const targets = [...relationships.matchAll(/<(?:[\w.-]+:)?Relationship\s[^<>]*>/g)]
    .map(match => match[0]).filter(tag => xmlAttribute(tag, 'Type')?.endsWith('/officeDocument'));
  if (targets.length !== 1 || xmlAttribute(targets[0], 'TargetMode') === 'External'
    || xmlAttribute(targets[0], 'Target')?.replace(/^\/?/, '') !== format.main) return false;
  const start = /^\s*(?:<\?xml\s[^<>]*\?>\s*)?<(?:([\w.-]+):)?([\w.-]+)\s[^<>]*>/.exec(main);
  if (!start || start[2] !== format.root) return false;
  const namespace = xmlAttribute(start[0], start[1] ? 'xmlns:' + start[1] : 'xmlns');
  return namespace === `http://schemas.openxmlformats.org/${format.schema}/2006/main`
    || namespace === `http://purl.oclc.org/ooxml/${format.schema}/main`;
}

export function validateOfficePackage(bytes, fileType, maxBytes = 64 * 1024 * 1024) {
  if (!Object.hasOwn(FORMATS, fileType)) throw fail(400, 'invalid_document_type');
  const format = FORMATS[fileType], invalid = () => fail(400, 'invalid_' + fileType);
  if (!Buffer.isBuffer(bytes) || bytes.length < 22 || bytes.length > maxBytes) throw invalid();
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw invalid();
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12);
  const directoryStart = bytes.readUInt32LE(end + 16);
  let at = directoryStart, total = 0;
  if (!count || count > 10000 || count !== bytes.readUInt16LE(end + 8) || at + directorySize !== end) throw invalid();
  const required = new Map(), names = new Set();
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) throw invalid();
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10);
    const compressed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28), extraLength = bytes.readUInt16LE(at + 30), commentLength = bytes.readUInt16LE(at + 32);
    const offset = bytes.readUInt32LE(at + 42), next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end || flags & 1 || ![0, 8].includes(method) || bytes.readUInt16LE(at + 34)) throw invalid();
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (!name || names.has(name) || /[\x00\\]/.test(name) || name.startsWith('/') || name.split('/').includes('..')) throw invalid();
    names.add(name);
    total += size;
    if (total > 512 * 1024 * 1024 || offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw invalid();
    const localNameLength = bytes.readUInt16LE(offset + 26), start = offset + 30 + localNameLength + bytes.readUInt16LE(offset + 28);
    if (start + compressed > directoryStart || bytes.readUInt16LE(offset + 8) !== method
      || bytes.subarray(offset + 30, offset + 30 + localNameLength).toString('utf8') !== name) throw invalid();
    if (['[Content_Types].xml', '_rels/.rels', format.main].includes(name)) {
      const limit = name === format.main ? 32 * 1024 * 1024 : 1024 * 1024;
      if (size > limit) throw invalid();
      let data;
      try {
        data = method === 0 ? bytes.subarray(start, start + compressed)
          : inflateRawSync(bytes.subarray(start, start + compressed), { maxOutputLength: limit });
      } catch { throw invalid(); }
      if (data.length !== size || crc32(data) !== bytes.readUInt32LE(at + 16)) throw invalid();
      const xml = data.toString(data[0] === 0xff && data[1] === 0xfe ? 'utf16le' : 'utf8');
      if (/<!DOCTYPE|<!\[CDATA\[/i.test(xml) && name !== format.main) throw invalid();
      required.set(name, xml.replace(/<!--[\s\S]*?-->/g, ''));
    }
    at = next;
  }
  if (at !== end || !matchesOfficeType(required, format)) throw invalid();
  return bytes;
}

export function validateOfficeDocx(bytes, maxBytes) {
  return validateOfficePackage(bytes, 'docx', maxBytes);
}

function decodeContent(content, maxBytes, fileType) {
  if (typeof content !== 'string' || content.length > Math.ceil(maxBytes / 3) * 4 || content.length % 4 || /[^A-Za-z0-9+/=]/.test(content)) throw fail(400, 'invalid_' + fileType);
  const bytes = Buffer.from(content, 'base64');
  if (bytes.toString('base64') !== content) throw fail(400, 'invalid_' + fileType);
  return validateOfficePackage(bytes, fileType, maxBytes);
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
  if (scope.fileId !== undefined) {
    if (typeof scope.fileId !== 'string' || !scope.fileId || scope.fileId.length > 512) throw fail(400, 'invalid_document_identity');
    return hash(JSON.stringify([parts[0], parts[1], scope.fileId]));
  }
  return hash(JSON.stringify(parts));
}

/** The control API stays on the app's loopback listener. Only the external
 * service transport needs an ingress for signed callbacks and scoped source
 * downloads. The embedded transport exchanges bytes with the app directly. */
export function createOnlyOfficeHost({ dataRoot, nativeOrigin, nativeConvert, verifyServer, protectLiveEditors = false,
  env = process.env, fetchImpl = fetch, now = Date.now,
  saveTimeoutMs = 30000, previewTimeoutMs = 60000 } = {}) {
  if (!path.isAbsolute(dataRoot || '')) throw new Error('An absolute document data root is required');
  const native = nativeOrigin !== undefined;
  const embeddedOrigin = native && typeof nativeConvert !== 'function' ? '' : nativeOrigin;
  const root = path.join(dataRoot, 'office-sessions'), options = configuration(env, embeddedOrigin);
  const editors = new Map();
  const embedded = Boolean(options.embeddedOrigin);
  const localActivity = new Map();
  const pending = new Map(), saveFlights = new Map(), callbackQueues = new Map(), previewFlights = new Map();
  const shutdown = new AbortController();
  let ingress, startup, startupError, stopped = false;
  const sessionDir = id => path.join(root, id);
  const metadataFile = id => path.join(sessionDir(id), 'session.json');
  const slotFile = (scope, mode) => path.join(root, `${scope}-${mode}.json`);
  const revisionFile = (session, revision) => path.join(sessionDir(session.id), `${revision}.${session.fileType}`);
  const previewFile = (id, revision) => path.join(sessionDir(id), `${revision}.pdf`);
  const previewActive = id => [...previewFlights.keys()].some(key => key.startsWith(id + ':'));
  const locked = async action => { await directory(root); return storageLock.withStorageLock(root, action); };
  function track(session) {
    if (session.mode === 'edit') editors.set(session.scope, {
      id: session.id, name: session.name, hasDraft: session.baseRevision !== session.draftRevision,
    });
  }
  const persist = async session => {
    await atomicWrite(metadataFile(session.id), JSON.stringify(session));
    if (editors.get(session.scope)?.id === session.id) track(session);
  };

  async function sessionById(id) {
    if (!ID.test(id || '')) throw fail(404, 'session_missing');
    let session;
    try {
      if (!(await fs.lstat(sessionDir(id))).isDirectory()) throw fail(500, 'invalid_storage');
      session = JSON.parse((await readFile(metadataFile(id), 2 * 1024 * 1024)).toString('utf8'));
    } catch (error) { if (error.code === 'ENOENT') throw fail(404, 'session_missing'); throw error; }
    if (!session || session.version !== 1 || session.id !== id || !CAPABILITY.test(session.clientToken) || !CAPABILITY.test(session.fileToken)
      || !CAPABILITY.test(session.callbackToken) || !REVISION.test(session.baseRevision) || !REVISION.test(session.draftRevision)
      || !REVISION.test(session.initialRevision) || !REVISION.test(session.scope) || !/^[\w.-]{1,128}$/.test(session.key)
      || (session.previewOnly !== undefined && typeof session.previewOnly !== 'boolean')
      || (session.topicBody !== undefined && (session.topicBody !== true || session.mode !== 'edit' || session.fileType !== 'docx'))
      || !officeType(session.name) || (session.fileType ?? 'docx') !== officeType(session.name)
      || (session.embedded !== undefined && typeof session.embedded !== 'boolean')
      || (session.previewOnly && (session.mode !== 'view' || session.baseRevision !== session.draftRevision))
      || !['edit', 'view'].includes(session.mode) || !session.revisions || !session.revisions[session.draftRevision]
      || !session.revisions[session.baseRevision] || Object.keys(session.revisions).some(key => !REVISION.test(key))) {
      throw fail(500, 'invalid_storage');
    }
    // Before fileType was recorded all v1 snapshots were DOCX.
    session.fileType ??= 'docx';
    return session;
  }

  // Recheck ownership after taking the storage lock: the local host may
  // have adopted a service session while a request was awaiting its body.
  async function ownedSession(id, allowClosed = false) {
    const session = await sessionById(id);
    if (session.finalized && !allowClosed) throw fail(409, 'session_closed');
    if (!!session.embedded !== embedded) throw fail(409, 'session_replaced');
    return session;
  }

  async function removeCleanSession(session) {
    if (session.baseRevision !== session.draftRevision || previewActive(session.id)) return false;
    // A newer canonical revision may already own the slot. Removing an older
    // disposable projection must not remove that newer source's locator.
    const slot = slotFile(session.scope, session.previewOnly ? 'preview' : session.mode);
    try {
      const selected = JSON.parse((await readFile(slot, 1024)).toString('utf8'));
      if (selected.id === session.id) await fs.rm(slot, { force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.rm(sessionDir(session.id), { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
    localActivity.delete(session.id);
    if (editors.get(session.scope)?.id === session.id) editors.delete(session.scope);
    return true;
  }

  async function quota(extra, { newSession = false, preview = false, replacing, writing } = {}) {
    let count = 0, size = 0, previewSize = 0;
    const previews = [], disposable = [], removed = new Set();
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      let session;
      try { session = await sessionById(entry.name); }
      catch (error) {
        // A damaged record is not a disposable session. Charge its files to
        // the quota but leave them available for independent recovery.
        if (error.code !== 'session_missing' && error.code !== 'invalid_storage' && !(error instanceof SyntaxError)) throw error;
      }
      const clean = session && session.id !== writing && session.draftRevision === session.baseRevision
        && !(protectLiveEditors && session.id !== replacing && editors.get(session.scope)?.id === session.id)
        && !pending.has(session.id) && !saveFlights.has(session.id) && !previewActive(session.id);
      // Local frames have no server close callback. Preserve active editors and
      // all uncommitted drafts, including across app crashes. A clean reader or
      // an editor from a previous launch can be rebuilt from its attachment.
      const local = clean && embedded && session.embedded;
      const lastUse = local ? localActivity.get(session.id) : undefined;
      const retiredTopic = clean && session.topicBody && (session.finalized || session.id === replacing);
      if (retiredTopic || (clean && (session.closed || local) && now() - Math.max(session.touchedAt, lastUse || 0) > options.retentionMs)) {
        await removeCleanSession(session);
        continue;
      }
      count++;
      const entrySize = { session, bytes: 0, pdfBytes: 0 };
      // A process can stop between writing a source and its metadata. Keep
      // those bytes counted without making every later session unavailable.
      for (const item of await fs.readdir(sessionDir(entry.name), { withFileTypes: true })) {
        if (!item.isFile() || !/^[a-f0-9]{64}\.(docx|xlsx|pptx|pdf)$/.test(item.name)) continue;
        const file = path.join(sessionDir(entry.name), item.name), stat = await fs.lstat(file);
        size += stat.size;
        entrySize.bytes += stat.size;
        if (item.name.endsWith('.pdf')) {
          previewSize += stat.size; entrySize.pdfBytes += stat.size;
          previews.push({ file, sessionId: entry.name, size: stat.size, time: stat.mtimeMs });
        }
      }
      const idle = lastUse === undefined || now() - lastUse > LOCAL_IDLE_MS;
      if (clean && (session.previewOnly || session.finalized || (local && (session.mode === 'view' || session.id === replacing || idle)))) {
        disposable.push(entrySize);
      }
    }
    // Prefer disposable projections before clean local sessions. Remote
    // edit/view sessions still require a verified close callback.
    for (const candidate of disposable.sort((a, b) =>
      Number(!!b.session.previewOnly) - Number(!!a.session.previewOnly) || a.session.touchedAt - b.session.touchedAt)) {
      if ((!newSession || count < options.maxSessions) && size + extra <= options.quotaBytes) break;
      if (!await removeCleanSession(candidate.session)) continue;
      removed.add(candidate.session.id);
      count--; size -= candidate.bytes; previewSize -= candidate.pdfBytes;
    }
    // Reading copies are disposable. They must never consume the space needed
    // to acknowledge a user's save. Keep a separate, bounded PDF budget.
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
      try {
        await quota(bytes.length, { writing: session.id });
      } catch (error) {
        if (!embedded || error.code !== 'draft_storage_full') throw error;
        // Spare reading copies can be larger than the new draft. Discard
        // these first, always retaining the current draft until publication.
        await pruneReadingRevisions(session, 0);
        await quota(bytes.length, { writing: session.id });
      }
      await atomicWrite(revisionFile(session, revision), bytes);
      session.revisions[revision] = { size: bytes.length, createdAt: now(), issued: false };
    }
    return revision;
  }

  async function pruneReadingRevisions(session, keep = 2) {
    const protectedRevisions = new Set([session.baseRevision, session.initialRevision, session.draftRevision,
      session.explicitSaveRevision, pending.get(session.id)?.revision, saveFlights.get(session.id)?.revision]);
    const candidates = Object.entries(session.revisions).reverse().filter(([revision, detail]) =>
      !detail.issued && !protectedRevisions.has(revision) && !previewFlights.has(`${session.id}:${revision}`))
      .sort((left, right) => right[1].createdAt - left[1].createdAt);
    // Reading/indexing is frequent and reconstructible; exporting, explicitly
    // saving and retaining a recovery snapshot pin their exact bytes instead.
    // Keep two previous unissued revisions for a just-switched reading host.
    const expired = candidates.slice(keep);
    if (!expired.length) return;
    for (const [revision] of expired) delete session.revisions[revision];
    // Remove reachability atomically before deleting derived data. A crash may
    // leave unreferenced bytes, but never metadata claiming a deleted snapshot.
    await persist(session);
    for (const [revision] of expired) {
      await fs.rm(revisionFile(session, revision), { force: true });
      await fs.rm(previewFile(session.id, revision), { force: true });
    }
  }

  function commitBase(session, revision) {
    if (embedded && session.baseRevision !== revision) {
      // Committed versions live in the application's version history. Once
      // superseded they no longer need to pin a second, full-size cache copy.
      const previous = session.revisions[session.baseRevision];
      if (previous?.issuedFor) {
        previous.issued = false;
        delete previous.issuedFor;
      }
      session.initialRevision = revision;
    }
    session.baseRevision = revision;
  }

  function status(session) {
    return { id: session.id, baseRevision: session.baseRevision, draftRevision: session.draftRevision,
      recoveredDraft: session.draftRevision !== session.baseRevision, hasDraft: session.draftRevision !== session.baseRevision,
      lastSavedAt: session.lastSavedAt ?? null, ...(session.explicitSaveRevision && { explicitSaveRevision: session.explicitSaveRevision }),
      ...(session.error && { error: session.error }) };
  }

  async function snapshot(id, revision, issue = true, onSelected) {
    return locked(async () => {
      const session = await ownedSession(id);
      const selected = revision || session.draftRevision;
      if (!REVISION.test(selected) || !session.revisions[selected]) throw fail(404, 'snapshot_missing');
      if (embedded && issue && session.mode === 'edit') {
        await requireCurrentEditor(session);
        if (selected !== session.draftRevision) throw fail(409, 'draft_revision_mismatch');
      }
      onSelected?.(selected);
      const bytes = await readFile(revisionFile(session, selected), options.maxBytes);
      if (hash(bytes) !== selected) throw fail(500, 'invalid_storage');
      if (issue && (!embedded || session.mode === 'edit')) {
        session.revisions[selected].issued = true;
        if (embedded) session.revisions[selected].issuedFor = session.baseRevision;
        session.touchedAt = now();
        await persist(session);
      }
      return { baseRevision: session.baseRevision, draftRevision: selected, content: bytes.toString('base64') };
    });
  }

  function configurationFor(session, lang) {
    const fileUrl = embedded ? '' : new URL(`office/files/${session.id}/${session.fileToken}/${session.initialRevision}`, options.callbackUrl).href;
    const callbackUrl = embedded ? '' : new URL(`office/callback/${session.id}/${session.callbackToken}`, options.callbackUrl).href;
    const editable = session.mode === 'edit';
    const config = {
      documentType: FORMATS[session.fileType].type, type: 'desktop', width: '100%', height: '100%',
      document: { fileType: session.fileType, key: session.key, title: session.name, url: fileUrl,
        permissions: { edit: editable, review: editable, comment: editable, fillForms: editable, download: true, print: true } },
      editorConfig: { mode: session.mode, lang: /^zh(?:-|$)/i.test(lang || '') ? 'zh-CN' : 'en', ...(callbackUrl && { callbackUrl }),
        user: { id: `td-${session.scope.slice(0, 24)}`, name: 'ThoughtDAG' },
        customization: { uiTheme: 'theme-system', autosave: true, forcesave: editable, compactHeader: true, compactToolbar: !editable, toolbarHideFileName: true,
          layout: { leftMenu: { mode: false }, rightMenu: { mode: false } } } },
    };
    return { ...config, token: embedded ? '' : sign(config, options.secret, now(), 7 * 86400) };
  }

  function sourceDocument(body) {
    const fileType = officeType(body?.name);
    if (!fileType) throw fail(400, 'invalid_document_name');
    const bytes = decodeContent(body.content, options.maxBytes, fileType), sourceRevision = hash(bytes);
    if (body.baseRevision !== undefined && body.baseRevision !== sourceRevision) throw fail(409, 'source_revision_mismatch');
    return { bytes, sourceRevision };
  }

  function remoteSession(session, lang) {
    track(session);
    if (embedded && !session.previewOnly) localActivity.set(session.id, now());
    return { ...status(session), clientToken: session.clientToken,
      ...(embedded ? { embeddedOrigin, apiUrl: '', native: true } : { apiUrl: new URL('web-apps/apps/api/documents/api.js', options.publicUrl).href }),
      config: configurationFor(session, lang) };
  }

  function recoveryFailure(session, code) {
    track(session);
    // The loopback create endpoint already owns this document scope. Return
    // only the session capability needed to export or explicitly fork it;
    // conflicting source bytes never gain silent write/replace authority.
    return Object.assign(fail(409, code), { recovery: {
      id: session.id, clientToken: session.clientToken, baseRevision: session.baseRevision,
      draftRevision: session.draftRevision, recoveredDraft: session.draftRevision !== session.baseRevision,
    } });
  }

  async function freshSession(scope, mode, body, bytes, sourceRevision, replacing, saved) {
    await quota(bytes.length + (saved?.length ?? 0), { newSession: true, replacing });
    const id = random(16);
    const previewOnly = body.previewOnly === true;
    const session = { version: 1, id, scope, name: body.name, fileType: officeType(body.name), mode, ...(previewOnly && { previewOnly: true }),
      ...(body.topicBody === true && { topicBody: true }),
      ...(embedded && { embedded: true }),
      key: `td-${id}-${random(8)}`, clientToken: random(32), fileToken: random(32), callbackToken: random(32),
      baseRevision: sourceRevision, draftRevision: sourceRevision, initialRevision: sourceRevision,
      revisions: { [sourceRevision]: { size: bytes.length, createdAt: now(), issued: false } },
      createdAt: now(), touchedAt: now(), closed: previewOnly };
    await directory(sessionDir(id));
    try {
      await atomicWrite(revisionFile(session, sourceRevision), bytes);
      // An in-editor revision starts as a draft of the last user save. Keep
      // both immutable packages before switching the editor's slot.
      if (saved) {
        session.baseRevision = hash(saved);
        session.revisions[session.baseRevision] = { size: saved.length, createdAt: now(), issued: false };
        await atomicWrite(revisionFile(session, session.baseRevision), saved);
      }
      await persist(session);
      await atomicWrite(slotFile(scope, previewOnly ? 'preview' : mode), JSON.stringify({ id }));
      if (replacing) localActivity.delete(replacing);
    } catch (error) {
      // No configuration for this unpublished key has escaped to an editor.
      await fs.rm(sessionDir(id), { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return session;
  }

  async function sessionAt(scope, slot) {
    try {
      const record = JSON.parse((await readFile(slotFile(scope, slot), 1024)).toString('utf8'));
      const session = await sessionById(record.id);
      if (session.scope !== scope) {
        // Finish a file-identity upgrade interrupted between publishing the
        // locator and moving its v1 session. Never copy the user's draft.
        if (record.previousScope !== session.scope) throw fail(500, 'invalid_storage');
        session.scope = scope;
        await persist(session);
      }
      return session;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'session_missing') throw error;
    }
  }

  async function existingSession(body, scope) {
    const slot = body.previewOnly ? 'preview' : body.mode;
    const current = await sessionAt(scope, slot);
    if (current || body.documentId || !body.scope?.fileId || slot !== 'edit') return current;
    // v1 keyed drafts by the node that originally owned the attachment.
    // Keep those recoverable as the file acquires a shared identity.
    const previousScope = identity({ scope: { ...body.scope, fileId: undefined } });
    const previous = await sessionAt(previousScope, slot);
    if (!previous || previous.finalized || previous.fileType !== officeType(body.name)) return;
    await atomicWrite(slotFile(scope, slot), JSON.stringify({ id: previous.id, previousScope }));
    const migrated = await sessionAt(scope, slot);
    editors.delete(previousScope);
    await fs.rm(slotFile(previousScope, slot), { force: true });
    return migrated;
  }

  async function createSession(body) {
    const identityKey = identity(body), { bytes, sourceRevision } = sourceDocument(body);
    // A topic owns its only canonical package in the canvas. Never reuse or
    // collect an attachment slot, even if it has the same user-supplied IDs.
    if (body.topicBody !== undefined && (body.topicBody !== true || body.mode !== 'edit'
      || officeType(body.name) !== 'docx' || body.documentId || body.scope?.fileId)) throw fail(400, 'invalid_document_mode');
    const scope = body.topicBody ? hash('topic-body:' + identityKey) : identityKey;
    if (!['edit', 'view'].includes(body.mode)) throw fail(400, 'invalid_document_mode');
    if (body.previewOnly !== undefined && (typeof body.previewOnly !== 'boolean' || (body.previewOnly && body.mode !== 'view'))) {
      throw fail(400, 'invalid_document_mode');
    }
    const open = () => locked(async () => {
      let session = await existingSession(body, scope), replacing;
      if (session && (session.scope !== scope || session.mode !== body.mode || !!session.previewOnly !== !!body.previewOnly
        || !!session.topicBody !== !!body.topicBody)) {
        throw fail(500, 'invalid_storage');
      }
      if (session?.topicBody && session.finalized) {
        await removeCleanSession(session);
        session = undefined;
      }
      if (session?.finalized || (session && !!session.embedded !== embedded
        && (session.mode === 'view' || (protectLiveEditors && session.baseRevision === session.draftRevision)))) {
        replacing = session.id;
        session = undefined;
      }
      if (session && session.fileType !== officeType(body.name)) throw fail(409, 'document_type_changed');
      if (session?.embedded && !embedded) throw fail(409, 'embedded_session');
      if (session && embedded && !session.embedded) {
        // Adopt previously persisted drafts without granting the old service
        // download, write or automatic commit rights to the new local session.
        session.embedded = true;
        session.key = `td-${session.id}-${random(8)}`;
        session.clientToken = random(32);
        session.fileToken = random(32);
        session.callbackToken = random(32);
        // The attachment may already contain the previous service's last
        // issued draft if an update interrupted acknowledgement.
        const draft = session.revisions[session.draftRevision];
        if (draft.issued) draft.issuedFor = session.baseRevision;
        delete session.explicitSaveRevision;
        delete session.error;
        await persist(session);
      }
      if (session && session.baseRevision !== sourceRevision) {
        // An acknowledgement can be retried after the app committed successfully
        // but its response was lost. Only an issued immutable snapshot qualifies.
        if (session.previewOnly) {
          await removeCleanSession(session);
          session = undefined;
        } else if (session.mode === 'edit' && session.revisions[sourceRevision]?.issued
          && (!embedded || session.revisions[sourceRevision].issuedFor === session.baseRevision)) {
          commitBase(session, sourceRevision);
        } else if (session.mode === 'edit' && session.draftRevision !== session.baseRevision) {
          throw recoveryFailure(session, 'source_changed_with_draft');
        } else if (!embedded && session.mode === 'edit' && !session.closed) {
          throw recoveryFailure(session, 'document_session_closing');
        } else {
          replacing = session.id;
          session = undefined;
        }
      }
      if (!session) {
        session = await freshSession(scope, body.mode, body, bytes, sourceRevision, replacing);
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

  async function requireCurrentEditor(session) {
    if (session.mode !== 'edit') throw fail(403, 'read_only_session');
    try {
      const slot = JSON.parse((await readFile(slotFile(session.scope, session.mode), 1024)).toString('utf8'));
      if (slot.id !== session.id) throw fail(409, 'session_replaced');
    } catch (error) {
      if (error.code === 'ENOENT') throw fail(409, 'session_replaced');
      throw error;
    }
  }

  async function storeDraft(id, fileType, body) {
    if (typeof body?.expectedDraftRevision !== 'string' || !REVISION.test(body.expectedDraftRevision)) {
      throw fail(400, 'invalid_revision');
    }
    const bytes = decodeContent(body.content, options.maxBytes, fileType);
    return locked(async () => {
      const current = await ownedSession(id);
      await requireCurrentEditor(current);
      if (body.expectedDraftRevision !== current.draftRevision) throw fail(409, 'draft_revision_mismatch');
      current.draftRevision = await writeRevision(current, bytes);
      current.touchedAt = current.lastSavedAt = now();
      await persist(current);
      return status(current);
    });
  }

  async function convertNative(id, body, response) {
    const { action, revision, binary, media } = body || {};
    if (!['open', 'pdf', 'export'].includes(action) || typeof revision !== 'string' || !REVISION.test(revision)) {
      throw fail(400, 'invalid_native_operation');
    }
    if (action !== 'export' && (binary !== undefined || media !== undefined)) throw fail(400, 'invalid_native_input');
    const { format, bytes } = await locked(async () => {
      const session = await ownedSession(id);
      if (body.topicPreview && (action !== 'export' || !session.topicBody || session.fileType !== 'docx')) {
        throw fail(400, 'invalid_native_operation');
      }
      if (action === 'export') {
        await requireCurrentEditor(session);
        if (revision !== session.draftRevision) throw fail(409, 'draft_revision_mismatch');
      }
      if (!session.revisions[revision]) throw fail(404, 'snapshot_missing');
      const bytes = await readFile(revisionFile(session, revision), options.maxBytes);
      if (hash(bytes) !== revision) throw fail(500, 'invalid_storage');
      return { format: session.fileType, bytes };
    });
    // A conversion is a projection. Only /draft may publish a new revision,
    // and it checks the same expected draft again after the converter returns.
    // Each native PDF request owns its conversion. Remote /preview readers
    // share a revision flight and must not be cancelled by one disconnect.
    const controller = action === 'pdf' || body.topicPreview ? new AbortController() : undefined;
    if (controller) {
      if (response.destroyed) return;
      response.once('close', () => {
        if (!response.writableEnded) controller.abort();
      });
    }
    const result = await nativeConvert({ action, format, bytes, binary, media, signal: controller?.signal });
    if (action === 'export') {
      const exported = decodeContent(result?.content, options.maxBytes, format);
      // A speculative projection has no revision, storage or save authority.
      // Use only the exact package produced by this authenticated export.
      if (body.topicPreview && !response.destroyed) {
        const preview = await nativeConvert({ action: 'pdf', format, bytes: exported, signal: controller.signal });
        return { content: result.content, preview: preview.content };
      }
    }
    return result;
  }

  async function closeEditor(session, body) {
    const { expectedBaseRevision, expectedDraftRevision, discard } = body || {};
    if (typeof discard !== 'boolean' || typeof expectedBaseRevision !== 'string' || !REVISION.test(expectedBaseRevision)
      || typeof expectedDraftRevision !== 'string' || !REVISION.test(expectedDraftRevision)) throw fail(400, 'invalid_close');
    return locked(async () => {
      const current = await ownedSession(session.id, true);
      if (!equalSecret(current.clientToken, session.clientToken)) throw fail(403, 'invalid_session_token');
      if (current.finalized) {
        // A lost HTTP response can be retried even after a subsequent open.
        if (discard !== current.finalized.discard || expectedBaseRevision !== current.baseRevision
          || expectedDraftRevision !== current.finalized.draftRevision) throw fail(409, 'session_closed');
        if (current.topicBody) await removeCleanSession(current);
        return { closed: true };
      }
      await requireCurrentEditor(current);
      if (pending.has(current.id) || saveFlights.has(current.id)) throw fail(409, 'office_busy');
      if (current.topicBody && previewActive(current.id)) throw fail(409, 'office_busy');
      if (current.baseRevision !== expectedBaseRevision) throw fail(409, 'source_revision_mismatch');
      if (current.draftRevision !== expectedDraftRevision) throw fail(409, 'draft_revision_mismatch');
      if (!discard && current.draftRevision !== current.baseRevision) throw fail(409, 'unsaved_draft');

      // Publish revocation, draft removal and slot retirement in one metadata
      // rename. An in-flight callback must re-check this key under the lock.
      const obsolete = Object.keys(current.revisions).filter(revision => revision !== current.baseRevision);
      current.finalized = { discard, draftRevision: current.draftRevision };
      current.closed = true;
      current.key = `td-${current.id}-${random(8)}`;
      current.callbackToken = random(32);
      current.fileToken = random(32);
      current.draftRevision = current.initialRevision = current.baseRevision;
      current.revisions = { [current.baseRevision]: current.revisions[current.baseRevision] };
      delete current.explicitSaveRevision;
      delete current.error;
      current.touchedAt = now();
      await persist(current);
      editors.delete(current.scope);
      localActivity.delete(current.id);
      if (current.topicBody) {
        await removeCleanSession(current);
        return { closed: true };
      }
      // Failure to collect unreachable bytes must not make a successful,
      // irreversible discard look like a recoverable close failure.
      for (const revision of obsolete) {
        await fs.rm(revisionFile(current, revision), { force: true }).catch(() => {});
        await fs.rm(previewFile(current.id, revision), { force: true }).catch(() => {});
      }
      return { closed: true };
    });
  }

  async function reopenSession(id, body) {
    const { bytes, sourceRevision } = sourceDocument(body);
    if (body.previewOnly) throw fail(400, 'invalid_document_mode');
    return locked(async () => {
      const previous = await ownedSession(id);
      await requireCurrentEditor(previous);
      if (previous.fileType !== officeType(body.name)) throw fail(409, 'document_type_changed');
      if ((embedded || body.expectedBaseRevision !== undefined) && body.expectedBaseRevision !== previous.baseRevision) throw fail(409, 'source_revision_mismatch');
      if ((embedded || body.expectedDraftRevision !== undefined) && body.expectedDraftRevision !== previous.draftRevision) {
        throw fail(409, 'draft_revision_mismatch');
      }
      // Explicitly choosing the current canonical file creates a separate
      // session. The former session and its key remain valid for exporting a
      // retained draft and for late final callbacks; neither can move this slot.
      let saved;
      if (body.asDraft === true) {
        if (body.expectedBaseRevision !== previous.baseRevision || body.expectedDraftRevision !== previous.draftRevision) {
          throw fail(409, 'draft_revision_mismatch');
        }
        if (sourceRevision !== previous.baseRevision) {
          saved = await readFile(revisionFile(previous, previous.baseRevision), options.maxBytes);
          if (hash(saved) !== previous.baseRevision) throw fail(500, 'invalid_storage');
        }
      }
      const session = await freshSession(previous.scope, previous.mode, body, bytes, sourceRevision, id, saved);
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

  async function download(raw, kind, signal = AbortSignal.timeout(30000)) {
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
    if (kind !== 'pdf') return validateOfficePackage(bytes, kind, options.maxBytes);
    if (bytes.length < 12 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw fail(502, 'invalid_preview');
    return bytes;
  }

  async function convertPreview(id, revision) {
    const session = await locked(async () => {
      const current = await ownedSession(id);
      if (!REVISION.test(revision || '') || !current.revisions[revision]) throw fail(404, 'snapshot_missing');
      if (current.previewOnly) { current.touchedAt = now(); await persist(current); }
      return current;
    });
    // Never convert a moving session key or acknowledge a draft as a side
    // effect of reading. Both the input capability and cache name pin bytes.
    const source = await readFile(revisionFile(session, revision), options.maxBytes);
    if (hash(source) !== revision) throw fail(500, 'invalid_storage');
    const file = previewFile(id, revision);
    try {
      const cached = await readFile(file, options.maxBytes);
      if (cached.length >= 12 && cached.subarray(0, 5).toString('ascii') === '%PDF-') return cached;
      await fs.rm(file, { force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(previewTimeoutMs)]);
    const key = `td-pdf-${id}-${revision}`;
    const command = { async: true, filetype: session.fileType, outputtype: 'pdf', key,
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
      try { await quota(bytes.length, { preview: true }); }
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
    if (current.embedded || current.finalized || !equalSecret(capability, current.callbackToken) || body.key !== current.key) throw fail(403, 'invalid_callback_session');
    if (current.previewOnly) throw fail(403, 'preview_only_session');
    if ([2, 6].includes(body.status) && current.mode !== 'edit') throw fail(403, 'read_only_session');
    if (body.filetype !== undefined && body.filetype !== current.fileType) throw fail(400, 'invalid_' + current.fileType);
    const bytes = [2, 6].includes(body.status) ? await download(body.url, current.fileType) : null;
    let savedRevision;
    await locked(async () => {
      const session = await sessionById(id);
      if (session.finalized || session.key !== body.key) throw fail(409, 'stale_callback');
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
        if (session.embedded || session.finalized || !equalSecret(file[2], session.fileToken) || !session.revisions[file[3]]) throw fail(403, 'invalid_file_token');
        const bytes = await readFile(revisionFile(session, file[3]), options.maxBytes);
        if (hash(bytes) !== file[3]) throw fail(500, 'invalid_storage');
        res.writeHead(200, { 'content-type': FORMATS[session.fileType].mime, 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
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
        if (embedded) return;
        ingress = createServer(ingressHandle);
        ingress.requestTimeout = 35000;
        ingress.headersTimeout = 10000;
        await new Promise((resolve, reject) => {
          ingress.once('error', reject);
          ingress.listen(options.callbackPort, options.callbackHost, resolve);
        });
      } catch { startupError = embedded ? 'embedded_unavailable' : 'callback_listener_unavailable'; }
    })();
    return startup;
  }

  async function verifyOwner() {
    if (embedded || !verifyServer) return;
    try { if (await verifyServer()) return; } catch { /* Do not disclose CLI output. */ }
    throw fail(503, 'document_service_unavailable');
  }

  async function health() {
    if (!options.configured) return { configured: false, available: false };
    if (options.reason || startupError) return { configured: true, available: false, reason: options.reason || startupError };
    if (stopped) return { configured: true, available: false, reason: 'document_service_stopped' };
    if (embedded) return { configured: true, available: true };
    try {
      await verifyOwner();
      const response = await fetchImpl(new URL('healthcheck', options.internalUrl), { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const text = await response.text();
      if (!response.ok || text.trim() !== 'true') throw new Error('unavailable');
      return { configured: true, available: true };
    } catch { return { configured: true, available: false, reason: 'document_service_unavailable' }; }
  }

  async function saveOperation(id, markRevision) {
    const session = await ownedSession(id);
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
      // The static editor frame receives bytes from its parent. It never
      // controls host sessions directly, even though both origins are local.
      if (embedded && req.headers.origin && (req.headers.origin === embeddedOrigin
        || (env.THOUGHTDAG_PACKAGED_HOME && req.headers.origin !== `http://${req.headers.host}`))) throw fail(403, 'forbidden');
      await start();
      if (url.pathname === PREFIX + '/health' && req.method === 'GET') { send(res, 200, await health()); return; }
      // Asset origin only. This read never allocates an editor or a document.
      if (url.pathname === PREFIX + '/topic-engine' && req.method === 'GET') {
        send(res, 200, { origin: embedded && !startupError && !stopped ? embeddedOrigin : null });
        return;
      }
      if (!options.configured || options.reason || startupError || stopped) throw fail(503, options.reason || startupError || 'document_service_not_configured');
      if (url.pathname === PREFIX + '/sessions' && req.method === 'POST') {
        const body = await jsonBody(req, Math.ceil(options.maxBytes * 4 / 3) + 16384);
        await verifyOwner();
        send(res, 200, await createSession(body));
        return;
      }
      const route = new RegExp(`^${PREFIX}/sessions/([a-f0-9]{32})/(status|document|preview|save|draft|ack|reopen|native|close)$`).exec(url.pathname);
      if (!route) throw fail(404, 'not_found');
      const action = route[2];
      if (embedded ? ['preview', 'save'].includes(action) : action === 'draft') throw fail(404, 'not_found');
      if (action === 'native' && !native) throw fail(404, 'not_found');
      const load = () => ownedSession(route[1], action === 'close');
      const session = embedded ? await locked(load) : await load();
      if (!equalSecret(req.headers.authorization, `Bearer ${session.clientToken}`)) throw fail(403, 'invalid_session_token');
      if (embedded && !session.previewOnly) localActivity.set(session.id, now());
      if (action === 'status' && req.method === 'GET') { send(res, 200, status(session)); return; }
      if (action === 'close' && req.method === 'POST') {
        send(res, 200, await closeEditor(session, await jsonBody(req, 16384)));
        return;
      }
      if (action === 'native' && req.method === 'POST') {
        const body = await jsonBody(req, Math.ceil(options.maxBytes * 4 / 3) + 16384);
        send(res, 200, await convertNative(session.id, body, res));
        return;
      }
      if (action === 'document' && req.method === 'GET') {
        if (url.searchParams.has('purpose') && url.searchParams.get('purpose') !== 'reading') throw fail(400, 'invalid_snapshot_purpose');
        const revision = url.searchParams.get('revision') || undefined;
        const issue = url.searchParams.get('purpose') !== 'reading' && (!embedded || !!revision);
        send(res, 200, await snapshot(session.id, revision, issue));
        return;
      }
      if (action === 'draft' && req.method === 'POST') {
        if (session.mode !== 'edit') throw fail(403, 'read_only_session');
        const body = await jsonBody(req, Math.ceil(options.maxBytes * 4 / 3) + 16384);
        send(res, 200, await storeDraft(session.id, session.fileType, body));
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
        await verifyOwner();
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
          const current = await ownedSession(session.id);
          if (current.mode !== 'edit') throw fail(403, 'read_only_session');
          if (embedded) await requireCurrentEditor(current);
          if (typeof body?.revision !== 'string' || !REVISION.test(body.revision) || !current.revisions[body.revision]?.issued) throw fail(409, 'snapshot_not_issued');
          if (body.revision !== current.baseRevision && (
            ((embedded || body.baseRevision !== undefined) && body.baseRevision !== current.baseRevision)
            || (embedded && current.revisions[body.revision].issuedFor !== current.baseRevision)
          )) throw fail(409, 'source_revision_mismatch');
          commitBase(current, body.revision);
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

  async function recoverPending() {
    if (!options.configured || options.reason || startupError) return;
    await locked(async () => {
      for (const file of await fs.readdir(root)) {
        const match = /^([a-f0-9]{64})-edit\.json$/.exec(file);
        if (!match) continue;
        // Only the selected editing slot may block a switch. Earlier forks
        // retained for export must never become active sessions on restart.
        const session = await sessionAt(match[1], 'edit').catch(() => undefined);
        if (session?.mode === 'edit' && !session.finalized && session.draftRevision !== session.baseRevision) track(session);
      }
    });
  }

  async function dropViews() {
    return locked(async () => {
      for (const file of await fs.readdir(root)) {
        const match = /^([a-f0-9]{64})-(preview|view)\.json$/.exec(file);
        if (!match) continue;
        const session = await sessionAt(match[1], match[2]);
        if (session?.mode === 'view' && !!session.embedded === embedded) await removeCleanSession(session);
      }
    });
  }

  return { handle, start, close, health, dropViews, recoverPending, editors: () => [...editors.values()], ingressAddress: () => ingress?.address() || null };
}

/** One process-wide mode for every canvas. An inactive server is never given
 * a document or a callback listener. A settings query may probe its health. */
export function createOfficeRuntime({ dataRoot, nativeOrigin, nativeConvert,
  env = process.env, getServerEnv, defaultMode = 'local', ...options } = {}) {
  if (!path.isAbsolute(dataRoot || '')) throw new Error('An absolute document data root is required');
  const valid = mode => mode === 'local' || mode === 'server';
  if (!valid(defaultMode)) throw fail(400, 'invalid_mode');
  const file = path.join(dataRoot, 'office-mode.json');
  const create = async (mode, active = true) => {
    if (mode === 'local' && nativeOrigin === undefined) return undefined;
    const { verifyServer, ...service } = mode === 'server' && getServerEnv ? await getServerEnv({ active }) : {};
    return createOnlyOfficeHost({ dataRoot, env: { ...env, ...service }, verifyServer, ...options, protectLiveEditors: true,
      ...(mode === 'local' && { nativeOrigin, nativeConvert }) });
  };
  let mode = defaultMode, active, startup, changing, deploying, stopped = false, requests = 0, damaged = false;
  const unavailable = { configured: false, available: false };
  const invalid = { configured: true, available: false, reason: 'invalid_mode_configuration' };

  async function initialize() {
    try {
      const saved = JSON.parse((await readFile(file, 1024)).toString('utf8'));
      if (saved?.version !== 1 || !valid(saved.mode)) throw fail(500, 'invalid_mode_configuration');
      mode = saved.mode;
    } catch (error) {
      // Corrupt settings must never silently select a different transport.
      if (error.code !== 'ENOENT') { damaged = true; return; }
    }
    active = await create(mode);
    await active?.start();
    await active?.recoverPending();
  }
  const start = () => startup ??= initialize();

  async function runtime() {
    await start();
    const probe = async target => (target === mode && !damaged ? active : await create(target, false))?.health() ?? unavailable;
    const [local, server] = await Promise.all([probe('local'), probe('server')]);
    return { mode, local, server, editors: active?.editors() ?? [], ...(damaged && { reason: invalid.reason }) };
  }

  let onDrained;
  async function transition(target) {
    // The last close can immediately start a read-only page conversion.
    // Hold the mode lock while outstanding requests settle, then recheck
    // for an editor that may have registered during session creation.
    if (requests) {
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(fail(409, 'office_busy')), 12000);
          onDrained = () => { clearTimeout(timer); resolve(); };
        });
      } finally { onDrained = undefined; }
      if (stopped) throw fail(409, 'office_busy');
      if (active?.editors().length) throw fail(409, 'office_editors_open');
    }
    const candidate = await create(target);
    try {
      await candidate?.start();
      if (!(await candidate?.health())?.available) throw fail(503, 'mode_unavailable');
      await directory(dataRoot);
      await atomicWrite(file, JSON.stringify({ version: 1, mode: target }));
    } catch (error) {
      await candidate?.close();
      throw error;
    }
    const previous = active;
    active = candidate;
    mode = target;
    damaged = false;
    await previous?.close();
    // Disposable read-only projections have no write authority. An I/O error
    // collecting them does not undo the published mode or affect edit slots.
    await previous?.dropViews().catch(() => {});
    return runtime();
  }

  async function setMode(target) {
    if (!valid(target)) throw fail(400, 'invalid_mode');
    await start();
    if (stopped || changing || deploying) throw fail(409, 'office_busy');
    if (!damaged && target === mode) return runtime();
    if (active?.editors().length) throw fail(409, 'office_editors_open');
    changing = transition(target);
    try { return await changing; }
    finally { changing = undefined; }
  }

  // The deployment manager cannot change the transport or interrupt an
  // active server. Starting an already selected, stopped instance is safe.
  function runDeployment(action, job) {
    if (!startup || stopped || changing || deploying) throw fail(409, 'office_busy');
    if (mode !== 'local' && action !== 'start') throw fail(409, 'switch_to_local');
    deploying = Promise.resolve().then(job).finally(() => { deploying = undefined; });
    return deploying;
  }

  async function handle(req, res, next = () => { res.writeHead(404); res.end(); }) {
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { return next(); }
    if (!url.pathname.startsWith(PREFIX + '/')) return next();
    try {
      const origin = req.headers.origin;
      if (!permitted(req) || (origin && (origin === nativeOrigin
        || (env.THOUGHTDAG_PACKAGED_HOME && origin !== `http://${req.headers.host}`)))) throw fail(403, 'forbidden');
      await start();
      if (stopped) throw fail(503, 'document_service_stopped');
      if (url.pathname === PREFIX + '/runtime') {
        if (req.method === 'GET') send(res, 200, await runtime());
        else if (req.method === 'POST') send(res, 200, await setMode((await jsonBody(req, 1024))?.mode));
        else throw fail(405, 'method_not_allowed');
        return;
      }
      if (url.pathname === PREFIX + '/health' && req.method === 'GET') {
        send(res, 200, damaged ? invalid : (await active?.health() ?? unavailable));
        return;
      }
      if (changing) throw fail(409, 'office_busy');
      if (!active) throw fail(503, damaged ? invalid.reason : 'document_service_not_configured');
      // Track both POST operations (including unregistered opens) and GET
      // projections. Closing a host mid-conversion would abort its callback.
      requests++;
      try { await active.handle(req, res, next); }
      finally { if (--requests === 0) onDrained?.(); }
    } catch (error) { send(res, error.status || 500, { error: error.code || 'document_service_failed' }); }
  }

  async function close() {
    stopped = true;
    await startup;
    await changing?.catch(() => {});
    await active?.close();
  }

  return { handle, start, close, runtime, setMode, runDeployment, ingressAddress: () => active?.ingressAddress() ?? null };
}
