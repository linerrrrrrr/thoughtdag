'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const guidanceCapabilities = { version: 1, managedAttachments: true };
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const revision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identity = value => {
  if (!value || !['projectId', 'nodeId', 'runId', 'versionKey'].every(key => id(value[key]))) throw new Error('Invalid guidance run identity');
  return { projectId: value.projectId, nodeId: value.nodeId, runId: value.runId, versionKey: value.versionKey };
};
const hash = value => createHash('sha256').update(value).digest('hex');
const sameTarget = (a, b) => !!a && a.projectId === b.projectId && a.nodeId === b.nodeId && a.runId === b.runId && a.versionKey === b.versionKey;

function createGuidanceService(workspaceRoot, documentFile, activeCodex) {
  const journal = path.join(workspaceRoot, '.guidance-receipts');
  const receiptPath = requestId => path.join(journal, hash(requestId) + '.json');
  const result = (requestId, target, outcome, extra) => ({ version: 1, requestId, target, outcome, ...extra });
  const requestIdOf = value => {
    if (!id(value)) throw new Error('Invalid guidance request identifier');
    return value;
  };
  async function read(requestId) {
    try { return JSON.parse(await fs.readFile(receiptPath(requestId), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }
  async function writeNew(filename, record) {
    const handle = await fs.open(filename, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); }
    finally { await handle.close(); }
  }
  async function replace(requestId, record) {
    const temporary = path.join(journal, randomUUID() + '.tmp');
    try {
      await writeNew(temporary, record);
      await fs.rename(temporary, receiptPath(requestId));
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  }
  return {
    async query(request) {
      const requestId = requestIdOf(request?.requestId), target = identity(request?.target);
      const record = await read(requestId);
      return sameTarget(record?.receipt.target, target) ? record.receipt : result(requestId, target, 'unknown');
    },
    async dispatch(request) {
      const requestId = requestIdOf(request?.requestId), target = identity(request?.target);
      const prompt = typeof request.prompt === 'string' ? request.prompt : '';
      const files = request.files;
      const reject = reason => result(requestId, target, 'not-accepted', { reason });
      if (!id(request.nativeRunId) || !Array.isArray(files) || files.length > 64 || (!prompt.trim() && !files.length)
        || files.some(file => !id(file?.resourceRevision) || !id(file.name) || !revision(file.revision))) {
        return reject('invalid-input');
      }
      const digest = hash(JSON.stringify([target, request.nativeRunId, prompt, files.map(file => [file.resourceRevision, file.name, file.revision])]));
      const unknown = result(requestId, target, 'unknown');
      const existing = record => !record ? unknown : record.digest === digest ? record.receipt : reject('request-conflict');
      const prior = await read(requestId);
      if (prior) return existing(prior);
      await fs.mkdir(journal, { recursive: true, mode: 0o700 });
      try { await writeNew(receiptPath(requestId), { digest, receipt: unknown }); }
      catch (error) { if (error.code === 'EEXIST') return existing(await read(requestId)); throw error; }

      // All preflight work is deterministic and can reject before the
      // native call. After invoking it, failures leave the durable claim unknown.
      const runtime = activeCodex(request.nativeRunId);
      const scope = runtime?.guidanceScope(request.nativeRunId, target);
      let prepared;
      if (scope) {
        try {
          const resolved = await Promise.all(files.map(async file => {
            const found = await documentFile({ ...scope, nodeId: target.nodeId, attachmentId: file.resourceRevision,
              name: file.name, op: 'read', knownRevision: file.revision });
            if (found?.revision !== file.revision || typeof found.path !== 'string') throw new Error('Attachment revision changed');
            return { name: file.name, path: found.path };
          }));
          prepared = runtime.prepareGuidance(request.nativeRunId, target, requestId, prompt, resolved);
        } catch {
          const receipt = reject('attachment-unavailable');
          await replace(requestId, { digest, receipt });
          return receipt;
        }
      }
      if (!prepared) {
        const receipt = reject('run-unavailable');
        await replace(requestId, { digest, receipt });
        return receipt;
      }
      const publish = await prepared();
      const receipt = result(requestId, target, 'accepted', { receivedAt: new Date().toISOString() });
      await replace(requestId, { digest, receipt });
      publish();
      return receipt;
    },
  };
}

module.exports = { createGuidanceService, guidanceCapabilities, sameTarget };
