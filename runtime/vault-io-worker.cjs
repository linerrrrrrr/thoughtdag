'use strict';

// Keep the large legacy base64 record compatible with existing backups and
// hosts, but perform its conversion and database access off the HTTP thread.
const fs = require('node:fs/promises');
const { parentPort, workerData } = require('node:worker_threads');
const { fileRecords } = require('./merge-legacy-storage.cjs');
const { failure } = require('./storage-library.cjs');
const { createBrowserStorage, localStorageContext, withLibrary } = require('./browser-storage.cjs');

const { dataRoot, useDatabase, operation, namespace, key, file, body, host } = workerData;
const io = localStorageContext(dataRoot);
const MAX_FILE = 192 * 1024 * 1024;

async function withRecords(action) {
  return withLibrary(dataRoot, io, useDatabase, async (library, database) => {
    const state = await library.active();
    if (state.namespace !== namespace) throw failure(409, 'Reconnect to the shared project storage');
    return action(database?.records ?? fileRecords(io, namespace));
  }, true);
}

async function writeVaultFile() {
  const bytes = await fs.readFile(file);
  if (!bytes.length || bytes.length > MAX_FILE) throw failure(400, 'Invalid document size');
  const value = JSON.stringify({ format: 1, value: bytes.toString('base64'), special: [] });
  await withRecords(async records => {
    if (await records.get('kv', key) !== null) throw failure(409, 'Attachment already exists');
    await records.set('kv', key, value);
  });
  return { ok: true };
}

async function readVaultFile() {
  const raw = await withRecords(records => records.get('kv', key));
  if (raw === null) throw failure(404, 'Stored document is missing');
  let record;
  try { record = JSON.parse(raw); } catch { throw failure(400, 'Invalid stored document'); }
  const content = record?.value;
  if (record?.format !== 1 || typeof content !== 'string' || !content ||
      !Array.isArray(record.special) || record.special.length || content.length % 4 ||
      content.length > Math.ceil(MAX_FILE / 3) * 4) throw failure(400, 'Invalid stored document');
  const output = await fs.open(file, 'wx', 0o600);
  let size = 0;
  try {
    // Decode bounded multiples of four. Re-encoding rejects malformed data
    // rather than silently serving a damaged document.
    const step = 1024 * 1024;
    for (let offset = 0; offset < content.length; offset += step) {
      const part = content.slice(offset, offset + step);
      const bytes = Buffer.from(part, 'base64');
      if (bytes.toString('base64') !== part) throw failure(400, 'Invalid stored document');
      size += bytes.length;
      if (size > MAX_FILE) throw failure(400, 'Invalid document size');
      await output.writeFile(bytes);
    }
  } finally { await output.close(); }
  return { size };
}

async function ensureVaultFile() {
  const handler = createBrowserStorage({ dataRoot, database: useDatabase, inlineVaultEnsure: true });
  const req = { method: 'POST', url: '/__thoughtdag_storage', body,
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host, origin: body.origin, 'content-type': 'application/json', 'x-thoughtdag-storage': '1' } };
  return new Promise((resolve, reject) => {
    const res = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(payload) { resolve({ status: this.status, headers: this.headers, payload }); },
    };
    Promise.resolve(handler(req, res, () => reject(new Error('Unexpected storage route')))).catch(reject);
  });
}

Promise.resolve().then(() => {
  if (operation === 'put') return writeVaultFile();
  if (operation === 'get') return readVaultFile();
  if (operation === 'ensure') return ensureVaultFile();
  throw failure(400, 'Invalid vault operation');
}).then(result => parentPort.postMessage({ result }), error => {
  parentPort.postMessage({ error: { status: error.status ?? 500, message: error.message } });
});
