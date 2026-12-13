// Offline peers: inspect the arguments the real adapters send without
// launching any agent binary or using an account.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';

const require = createRequire(import.meta.url);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'agent-workspace-'));
const canvas = path.join(scratch, 'Canvas');
const cwd = path.join(canvas, '.thoughtdag', 'work');
const extra = path.join(scratch, 'Shared 资料');
const request = { cwd, prompt: 'question', managedFileDirs: [canvas], additionalDirectories: [extra], permissionMode: 'ask' };
const launches = [];

function spawn(bin, args, { cwd, env }) {
  assert.ok(bin === 'pi' || bin === 'claude');
  launches.push({ bin, args, cwd, env });
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => proc.emit('exit', 0);
  const reply = response => proc.stdout.write(JSON.stringify(response) + '\n');
  proc.stdin.on('data', chunk => {
    const message = JSON.parse(chunk.toString());
    if (bin === 'pi') {
      reply({ type: 'response', id: message.id, success: true, data: {} });
      if (message.type === 'prompt') {
        assert.equal(message.message, request.prompt);
        reply({ type: 'agent_end' });
      }
    } else {
      assert.equal(message.message.content[0].text, request.prompt);
      proc.exitCode = 0;
      reply({ type: 'result', subtype: 'success', result: 'ok' });
    }
  });
  return proc;
}

async function turn(runtime, overrides = {}) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error('Offline turn did not complete')), 3000);
  try {
    await runtime.run({ ...request, ...overrides }, ({ event }) => {
      if (event.type === 'run_error') reject(new Error(event.message));
      if (event.type === 'run_end') resolve(event.how);
    });
    assert.equal(await promise, 'end');
    assert.equal(launches.at(-1).cwd, cwd);
    return launches.at(-1);
  } finally { clearTimeout(timer); }
}

let pi, claude;
try {
  await mkdir(cwd, { recursive: true });
  await mkdir(extra);
  const where = require('../runtime/agents/where.cjs');
  mock.method(os, 'homedir', () => scratch);
  mock.method(where, 'createLocator', bin => async () => ({ path: bin }));
  mock.method(where, 'childEnv', () => ({}));
  mock.method(childProcess, 'spawn', spawn);
  pi = require('../runtime/agents/pi.cjs').createPiRuntime();
  claude = require('../runtime/agents/claude.cjs').createClaudeRuntime();

  const guarded = await turn(pi);
  assert.ok(guarded.args.includes('-e'));
  assert.equal(guarded.env.TD_CANVAS_PERMISSION_MODE, 'ask');
  assert.deepEqual(JSON.parse(guarded.env.TD_CANVAS_FILE_DIRS), [canvas, extra]);
  assert.ok(guarded.args.at(-1).includes(JSON.stringify(extra)));
  await turn(pi);
  assert.equal(launches.length, 1, 'same Pi scope reuses a process');
  const removed = await turn(pi, { additionalDirectories: [] });
  assert.equal(launches.length, 2, 'removing a workspace retires its permission scope');
  assert.deepEqual(JSON.parse(removed.env.TD_CANVAS_FILE_DIRS), [canvas]);
  assert.ok(!removed.args.at(-1).includes(JSON.stringify(extra)));
  const native = await turn(pi, { permissionMode: 'native' });
  assert.ok(!native.args.includes('-e'));
  assert.ok(native.args.at(-1).includes(JSON.stringify(extra)));
  assert.deepEqual(JSON.parse(native.env.TD_CANVAS_FILE_DIRS), []);

  for (const [permissionMode, expected] of [['ask', 'default'], ['auto', 'auto'], ['allow', 'bypassPermissions'], ['native', null]]) {
    const { args } = await turn(claude, { permissionMode });
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--add-dir'), [canvas, extra]);
    assert.equal(args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : null, expected);
  }
  assert.ok(!(await turn(claude, { additionalDirectories: [] })).args.includes(extra));
  console.log('PASS shared canvas directories, isolated agent permissions, Pi process reuse and directory removal');
} finally {
  pi?.shutdown();
  claude?.shutdown();
  mock.restoreAll();
  await rm(scratch, { recursive: true, force: true });
}
