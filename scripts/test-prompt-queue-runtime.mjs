import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import guidance from '../runtime/agents/guidance.cjs';
import http from '../runtime/agents/http.cjs';

const target = { projectId: 'canvas-original', nodeId: 'node', runId: 'run', versionKey: 'version-original' };
const file = { resourceRevision: 'file-resource', name: 'notes.txt', revision: 'a'.repeat(64) };
const request = { target, requestId: 'attempt-1', nativeRunId: 'native-run',
  prompt: '', files: [file] };

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'thoughtdag-guidance-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('file-only guidance is verified, admitted once and queryable after host recreation', async t => {
  const directory = await temporaryDirectory(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let entered;
  const nativeEntry = new Promise(resolve => { entered = resolve; });
  let nativeCalls = 0;
  let activities = 0;
  const service = guidance.createGuidanceService(directory, async address => {
    assert.deepEqual(address, { canvasId: target.projectId, namespace: 'scope', nodeId: target.nodeId,
      attachmentId: file.resourceRevision, name: file.name, op: 'read', knownRevision: file.revision });
    return { revision: file.revision, path: 'managed/notes.txt' };
  }, nativeId => {
    assert.equal(nativeId, request.nativeRunId);
    return {
      guidanceScope: (_run, received) => {
        assert.deepEqual(received, target);
        return { canvasId: target.projectId, namespace: 'scope' };
      },
      prepareGuidance: (_run, received, id, prompt, files) => {
        assert.deepEqual(received, target);
        assert.equal(id, request.requestId);
        assert.equal(prompt, '');
        assert.deepEqual(files, [{ name: file.name, path: 'managed/notes.txt' }]);
        return async () => { nativeCalls++; entered(); await gate; return () => { activities++; }; };
      },
    };
  });
  const first = service.dispatch(request);
  await nativeEntry;
  const duplicate = await service.dispatch(request);
  release();
  assert.equal(duplicate.outcome, 'unknown');
  assert.equal(nativeCalls, 1);
  const restarted = guidance.createGuidanceService(directory, () => assert.fail(), () => assert.fail());
  const receipt = await first;
  assert.deepEqual(await restarted.query(request), receipt);
  assert.equal(receipt.outcome, 'accepted');
  assert.equal(activities, 1);
  assert.deepEqual(await restarted.dispatch(request), receipt);
  assert.equal((await restarted.dispatch({ ...request, prompt: 'reused request with changed contents' })).reason, 'request-conflict');
  assert.equal((await restarted.query({ ...request, target: { ...target, projectId: 'another-canvas' } })).outcome, 'unknown');
  assert.equal((await restarted.query({ ...request, target: { ...target, versionKey: 'new-version' } })).outcome, 'unknown');
});

test('an unconfirmed native request stays unknown and cannot be replayed', async t => {
  const directory = await temporaryDirectory(t);
  let calls = 0;
  const service = guidance.createGuidanceService(directory, () => assert.fail(), () => ({
    guidanceScope: () => ({}),
    prepareGuidance: () => async () => { calls++; throw new Error('native connection dropped'); },
  }));
  const lost = { ...request, files: [], prompt: 'a later instruction' };
  await assert.rejects(service.dispatch(lost), /connection dropped/);
  assert.equal((await service.query(lost)).outcome, 'unknown');
  assert.equal((await service.dispatch(lost)).outcome, 'unknown');
  assert.equal(calls, 1);
});

test('the HTTP transport provides V1 capability and persists a definitive preflight rejection', async t => {
  const directory = await temporaryDirectory(t);
  const runtime = http.createAgentsHttp({ workspaceRoot: join(directory, 'workspaces') });
  const listener = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    if (!await runtime.handle(req, res, req.url, JSON.parse(Buffer.concat(parts)))) res.writeHead(404).end();
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const post = async (action, body) => (await fetch(`http://127.0.0.1:${listener.address().port}/agents/guidance/${action}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    assert.deepEqual(await post('capabilities', {}), { version: 1, managedAttachments: true });
    assert.equal((await post('receipt', request)).outcome, 'unknown');
    const rejected = await post('send', request);
    assert.equal(rejected.outcome, 'not-accepted');
    assert.equal(rejected.reason, 'run-unavailable');
    assert.deepEqual(await post('receipt', request), rejected);
  } finally {
    runtime.shutdown();
    await new Promise(resolve => listener.close(resolve));
  }
});
