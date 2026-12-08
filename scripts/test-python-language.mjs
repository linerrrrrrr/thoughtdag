import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPythonLanguageService } = require('../runtime/python-language.cjs');
const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');

async function fixture(run) {
  const tmp = path.join(root, 'tmp');
  await fs.mkdir(tmp, { recursive: true });
  const cwd = await fs.mkdtemp(path.join(tmp, 'python-language-'));
  const service = createPythonLanguageService({ timeoutMs: 15000 });
  try { await run({ cwd, service }); }
  finally { await service.close(); await fs.rm(cwd, { recursive: true, force: true }); }
}

test('real static diagnostics, completion and version changes without executing or writing the draft', { timeout: 45000 }, async () => fixture(async ({ cwd, service }) => {
  const documentId = 'code-node';
  const source = 'from pathlib import Path\nPath("must-not-execute").write_text("unsafe")\nvalue: int = "wrong"\nprint(missing_name)\n';
  const result = await service.diagnose({ cwd, documentId, source });
  assert.equal(result.provider, 'pyright');
  assert.ok(result.diagnostics.some(item => item.code === 'reportAssignmentType' && item.line === 3));
  assert.ok(result.diagnostics.some(item => item.code === 'reportUndefinedVariable' && item.line === 4));
  assert.deepEqual(await fs.readdir(cwd), [], 'analysis must not write or execute user source');

  const corrected = await service.diagnose({ cwd, documentId, source: 'value: int = 3\nprint(value)\n' });
  assert.deepEqual(corrected.diagnostics, [], 'old diagnostics must clear for a newer source');

  const completed = await service.complete({ cwd, documentId, source: 'import math\nmath.sq', line: 2, column: 8 });
  assert.ok(completed.items.some(item => item.label === 'sqrt'), 'stdlib type stubs should drive completion');

  const syntax = await service.diagnose({ cwd, documentId, source: 'def broken(:\n    pass\n' });
  assert.ok(syntax.diagnostics.some(item => item.line === 1 && item.severity === 'error'));
}));

test('workspace type stubs and project stubPath participate in checks', { timeout: 45000 }, async () => fixture(async ({ cwd, service }) => {
  const stubs = path.join(cwd, 'custom-types', 'research_api');
  await fs.mkdir(stubs, { recursive: true });
  await fs.writeFile(path.join(stubs, '__init__.pyi'), 'def get_price(symbol: str) -> float: ...\n');
  await fs.writeFile(path.join(cwd, 'pyrightconfig.json'), JSON.stringify({ stubPath: './custom-types' }));
  const result = await service.diagnose({ cwd, documentId: 'with-stubs', source: 'from research_api import get_price\nprice: str = get_price("AAA")\nget_price(12)\n' });
  assert.ok(result.diagnostics.some(item => item.code === 'reportAssignmentType'));
  assert.ok(result.diagnostics.some(item => item.code === 'reportArgumentType'));
  assert.ok(!result.diagnostics.some(item => item.code === 'reportMissingImports'));
  const completion = await service.complete({ cwd, documentId: 'with-stubs', source: 'import research_api\nresearch_api.get_', line: 2, column: 18 });
  assert.ok(completion.items.some(item => item.label === 'get_price'));
  assert.deepEqual((await fs.readdir(cwd)).sort(), ['custom-types', 'pyrightconfig.json']);
}));

test('the selected interpreter controls environment imports', { timeout: 45000 }, async () => fixture(async ({ cwd, service }) => {
  const python = process.env.THOUGHTDAG_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const venv = path.join(cwd, '.chosen-runtime');
  await exec(python, ['-m', 'venv', '--without-pip', venv]);
  const pythonPath = path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const { stdout } = await exec(pythonPath, ['-c', 'import sysconfig; print(sysconfig.get_paths()["purelib"])']);
  const modulePath = path.join(stdout.trim(), 'thoughtdag_language_fixture.pyi');
  await fs.writeFile(modulePath, 'def answer() -> int: ...\n');
  const result = await service.diagnose({ cwd, pythonPath, source: 'from thoughtdag_language_fixture import answer\nvalue: str = answer()\n' });
  assert.ok(!result.diagnostics.some(item => item.code === 'reportMissingImports'));
  assert.ok(result.diagnostics.some(item => item.code === 'reportAssignmentType'), 'chosen interpreter site-packages must determine types');
}));

test('aborted and invalid requests do not poison a live service', { timeout: 45000 }, async () => fixture(async ({ cwd, service }) => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(service.diagnose({ cwd, source: 'broken(', signal: controller.signal }));
  await assert.rejects(service.complete({ cwd, source: 'x', line: 0, column: 1 }), /position/);
  const result = await service.diagnose({ cwd, source: 'print(1)\n' });
  assert.deepEqual(result.diagnostics, []);
}));
