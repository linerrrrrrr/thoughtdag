import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureDependencies } from './source-dependencies.mjs';

// Use local archives so the real npm install path is exercised without a registry.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thoughtdag dependency test '));
const env = { ...process.env, npm_config_offline: 'true', npm_config_loglevel: 'error' };
const options = { cwd: root, env };
const helper = fileURLToPath(new URL('./source-dependencies.mjs', import.meta.url));
const npm = (...args) => process.env.npm_execpath
  ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], options)
  : execFileSync('npm', args, { ...options, shell: process.platform === 'win32' });
const write = (file, data) => fs.writeFileSync(path.join(root, file), JSON.stringify(data));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const moduleDir = path.join(root, 'node_modules/fixture');
const version = () => JSON.parse(read('node_modules/fixture/package.json')).version;
function release(v) {
  write('source/package.json', { name: 'fixture', version: v, bin: { fixture: 'cli.js' } });
  npm('pack', './source', '--ignore-scripts');
  write('package.json', { private: true, devDependencies: { fixture: 'file:fixture-' + v + '.tgz' } });
  npm('install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund');
}

try {
  fs.mkdirSync(path.join(root, 'source'));
  fs.writeFileSync(path.join(root, 'source/cli.js'), '#!/usr/bin/env node\n');
  release('1.0.0');
  const launch = () => promisify(execFile)(process.execPath, [helper], options);
  const results = await Promise.all([launch(), launch()]);
  assert.equal(results.filter(result => result.stderr.includes('Restoring source dependencies')).length, 1);
  assert.equal(version(), '1.0.0');
  assert.equal(ensureDependencies(root, { ...env, PATH: '' }), false);
  fs.rmSync(moduleDir, { recursive: true });
  assert.equal(ensureDependencies(root, env), true);
  assert.equal(version(), '1.0.0');
  const bin = path.join(root, 'node_modules/.bin', process.platform === 'win32' ? 'fixture.cmd' : 'fixture');
  fs.unlinkSync(bin);
  assert.equal(ensureDependencies(root, env), true);
  assert.ok(fs.existsSync(bin));
  fs.writeFileSync(path.join(moduleDir, 'package.json'), '{');
  assert.equal(ensureDependencies(root, env), true);
  assert.equal(version(), '1.0.0');
  release('2.0.0');
  const lock = read('package-lock.json');
  const archive = path.join(root, 'fixture-2.0.0.tgz');
  fs.renameSync(archive, archive + '.offline');
  await assert.rejects(promisify(execFile)(process.execPath, [helper], {
    cwd: root, env: { ...env, npm_config_cache: path.join(root, 'empty-cache') },
  }), /Could not restore/);
  fs.renameSync(archive + '.offline', archive);
  assert.equal(ensureDependencies(root, env), true);
  assert.equal(version(), '2.0.0');
  assert.equal(read('package-lock.json'), lock);
  assert.equal(ensureDependencies(root, env), false);

  // A native build dependency skipped by npm isn't listed in the hidden lock.
  const native = '@esbuild/' + process.platform + '-' + process.arch;
  write('source/package.json', { name: native, version: '1.0.0', os: [process.platform], cpu: [process.arch] });
  npm('pack', './source', '--ignore-scripts');
  write('package.json', { ...JSON.parse(read('package.json')), optionalDependencies: {
    [native]: 'file:' + native.slice(1).replace('/', '-') + '-1.0.0.tgz',
  } });
  npm('install', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund');
  const nativeFile = path.join(root, 'node_modules', native, 'package.json');
  assert.equal(fs.existsSync(nativeFile), false);
  assert.equal(ensureDependencies(root, env), true);
  assert.ok(fs.existsSync(nativeFile));
  assert.equal(ensureDependencies(root, env), false);
  write('package.json', { private: true });
  assert.throws(() => ensureDependencies(root, env), /disagree/);
  console.log('PASS source dependency bootstrap, concurrent launch, warm start, repair, upgrade and retry');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
