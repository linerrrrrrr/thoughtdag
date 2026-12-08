import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureSourceBuild, recordWebBuild, sourceKey } from './source-build.mjs';

// Child processes resolve their cwd, including macOS temporary-directory aliases.
const temporaryRoot = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporaryRoot, 'thoughtdag-source-build-'));
const env = { ...process.env, npm_config_loglevel: 'silent' };
const helper = new URL('./source-build.mjs', import.meta.url);
const read = file => fs.readFileSync(path.resolve(root, file), 'utf8');
function write(file, text) {
  const target = path.resolve(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}
const prepare = (options = {}) => ensureSourceBuild({ root, env, ...options });
const builds = () => read('builds.log').trim().split('\n').length;

try {
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'desktop'));
  write('package.json', JSON.stringify({ private: true, scripts: {
    build: 'node fixture-build.mjs web', 'desktop:why': 'node fixture-build.mjs why',
  } }));
  write('fixture-build.mjs', `
    import fs from 'node:fs';
    import path from 'node:path';
    import { setTimeout } from 'node:timers/promises';
    const [target, ...args] = process.argv.slice(2);
    const value = fs.readFileSync('src/value', 'utf8');
    fs.appendFileSync('builds.log', target + '\\n');
    if (fs.existsSync('fail-' + target)) process.exit(1);
    if (fs.existsSync('slow')) await setTimeout(250);
    if (target === 'web') {
      const dir = args[args.indexOf('--outDir') + 1];
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), value);
      fs.writeFileSync(path.join(dir, 'assets', value + '.js'), value);
    } else {
      fs.writeFileSync(args.find(arg => arg.startsWith('--outfile=')).slice('--outfile='.length), value);
    }
  `);

  write('dist/index.html', 'orphaned build');
  write('src/value', 'alpha');
  const first = await prepare();
  assert.equal(first.built, true);
  assert.equal(read('dist/index.html'), 'alpha');
  assert.equal((await prepare()).built, false);
  assert.equal(builds(), 1);
  write('dist/assets/alpha.js', 'WRONG');
  assert.equal((await prepare()).built, true, 'Equal-length asset corruption must invalidate the cache');
  assert.equal(read('dist/assets/alpha.js'), 'alpha');
  fs.unlinkSync(path.join(root, 'dist/assets/alpha.js'));
  await prepare();
  assert.equal(read('dist/assets/alpha.js'), 'alpha');

  // Native DOCX transforms affect the shipped editor even when their importer
  // stays unchanged. Both a new transform and a later edit need a fresh build.
  for (const name of ['vite-docx-line-breaks.ts', 'vite-docx-capabilities.ts', 'vite-docx-equations.ts']) {
    write('scripts/' + name, 'export const revision = 1;');
    assert.equal((await prepare()).built, true, 'A new DOCX transform invalidates the cache');
    assert.equal((await prepare()).built, false);
    write('scripts/' + name, 'export const revision = 2;');
    assert.equal((await prepare()).built, true, 'A changed DOCX transform invalidates the cache');
  }

  // This fixture has no Git metadata. Both edits and newly introduced source inputs must be detected.
  write('src/new.ts', 'export {}');
  assert.notEqual((await prepare()).key, first.key);
  const desktop = await prepare({ desktop: true });
  write('src/value', 'bravo');
  for (const target of ['web', 'why']) {
    write('fail-' + target, '');
    await assert.rejects(prepare({ desktop: true }), /failed/i);
    assert.equal(read(path.join(desktop.outDir, 'index.html')), 'alpha');
    assert.equal(read('desktop/why.mjs'), 'alpha');
    fs.unlinkSync(path.join(root, 'fail-' + target));
  }

  write('prepare.mjs', `import { ensureSourceBuild } from ${JSON.stringify(helper.href)};
    await ensureSourceBuild({ root: process.cwd(), desktop: true });`);
  write('slow', '');
  const before = builds();
  const launch = () => promisify(execFile)(process.execPath, ['prepare.mjs'], { cwd: root, env, windowsHide: true });
  const concurrent = await Promise.allSettled([launch(), launch(), launch()]);
  for (const result of concurrent) if (result.status === 'rejected') throw result.reason;
  assert.equal(builds(), before + 2, 'Three processes must share one web and one why build');
  fs.unlinkSync(path.join(root, 'slow'));
  assert.equal(read(path.join(desktop.outDir, 'index.html')), 'bravo');
  assert.equal(read('desktop/why.mjs'), 'bravo');
  assert.equal(read('dist/index.html'), 'alpha', 'Desktop and web outputs must be isolated');
  await prepare({ desktop: true, onReady({ built, outDir, files }) {
    assert.equal(built, false);
    assert.equal(read(path.join(outDir, 'assets/alpha.js')), 'alpha', 'Open windows can still request old chunks');
    assert.deepEqual(files.map(file => path.normalize(file)).sort(), [path.join('assets', 'bravo.js'), 'index.html'],
      'The packaging manifest includes only the current build');
  } });
  const alternate = await prepare({ desktop: true, env: { ...env, VITE_API_BASE: '/another-profile' } });
  assert.notEqual(alternate.outDir, desktop.outDir, 'Desktop profiles with different build settings must not overwrite each other');

  const custom = { outDir: path.join(root, 'custom output'), mode: 'staging', base: '/embed/', verifyOnly: true };
  write(path.join(custom.outDir, 'index.html'), 'custom');
  const beforeVerify = builds();
  await assert.rejects(prepare(custom), /Preview output/);
  const key = sourceKey(root, env, custom.mode, custom.base);
  recordWebBuild(root, custom.outDir, key, ['index.html']);
  assert.equal((await prepare(custom)).built, false);
  await assert.rejects(prepare({ ...custom, base: '/' }), /Preview output/);
  write('src/value', 'delta');
  await assert.rejects(prepare(custom), /Preview output/);
  assert.equal(read(path.join(custom.outDir, 'index.html')), 'custom');
  assert.equal(builds(), beforeVerify, 'Verification never overwrites a custom build');
  console.log('PASS build freshness, failure recovery, concurrent launch, packaging manifest and custom preview');
} finally {
  if (path.dirname(root) === temporaryRoot) fs.rmSync(root, { recursive: true, force: true });
}
