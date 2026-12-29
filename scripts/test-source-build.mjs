import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { ensureDesktopReady, ensureSourceBuild, recordWebBuild, sourceKey } from './source-build.mjs';
import { desktopWhyFile } from './source-build-paths.cjs';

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
const launchDesktop = (options = {}) => ensureDesktopReady({ root, env, ...options });
const builds = () => read('builds.log').trim().split('\n').length;

try {
  // A shared document helper can import raw browser styles. Node builds must not
  // emit a second stylesheet that the next design check sees as authored CSS.
  const project = fileURLToPath(new URL('../', import.meta.url));
  for (const [script, name] of [['desktop:why', 'why.mjs'], ['cli:build', 'thoughtdag.mjs']]) {
    const dir = path.join(root, 'node bundles', name);
    const output = path.join(dir, name);
    const result = spawn.sync('npm', ['run', script, '--', '--outfile=' + output],
      { cwd: project, env, encoding: 'utf8', windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fs.readdirSync(dir), [name], script + ' must only emit the Node module');
    assert.ok(fs.statSync(output).size > 0);
  }
  console.log('PASS standalone desktop and CLI Node bundles without stray CSS');

  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'desktop'));
  write('package.json', JSON.stringify({ private: true, scripts: {
    build: 'node fixture-build.mjs web', 'desktop:why': 'node fixture-build.mjs why',
  } }));
  write('package-lock.json', JSON.stringify({ packages: { '': {} } }));
  write('node_modules/.package-lock.json', JSON.stringify({ packages: {} }));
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

  // Vite plugins affect the shipped UI even when their importer stays unchanged.
  for (const name of ['vite-rendering.ts', 'design-registry-vite.ts', 'source-build-vite.ts']) {
    write('scripts/' + name, 'export const revision = 1;');
    assert.equal((await prepare()).built, true, 'A new Vite plugin invalidates the cache');
    assert.equal((await prepare()).built, false);
    write('scripts/' + name, 'export const revision = 2;');
    assert.equal((await prepare()).built, true, 'A changed Vite plugin invalidates the cache');
  }

  // The settings reader embeds both root READMEs and their local artwork.
  for (const name of ['README.md', 'README_ZH.md', 'docs/hero-demo-en.gif', 'docs/hero-demo-zh.gif', 'docs/supporters/support-thoughtdag.svg']) {
    const before = sourceKey(root, {}, 'production', '/');
    write(name, 'updated');
    assert.notEqual(sourceKey(root, {}, 'production', '/'), before, name);
  }

  // This fixture has no Git metadata. Both edits and newly introduced source inputs must be detected.
  write('src/new.ts', 'export {}');
  assert.notEqual((await prepare()).key, first.key);
  let preparations = 0;
  const desktop = await launchDesktop({ onPrepare: () => preparations++ });
  assert.equal(desktop.built, true, 'First launch prepares a desktop build');
  assert.equal(preparations, 1);
  const previous = builds();
  const cache = path.join(root, 'node_modules/.cache/thoughtdag-source-build');
  // This tiny checkout has no desktop-only source yet. The web and desktop
  // keys can match, and receipt order depends on the temporary directory.
  const receipt = fs.readdirSync(cache).map(name => path.join(cache, name)).find(file => {
    if (!file.endsWith('.json')) return false;
    const record = JSON.parse(read(file));
    return record.key === desktop.key && !!record.why;
  });
  assert.ok(receipt);
  const legacy = JSON.parse(read(receipt));
  delete legacy.runtime;
  write(receipt, JSON.stringify(legacy));
  fs.unlinkSync(desktopWhyFile(root, env));
  assert.equal((await launchDesktop()).built, false, 'Migrate a matching legacy receipt after strict validation');
  assert.ok(JSON.parse(read(receipt)).runtime);
  assert.equal(read(desktopWhyFile(root, env)), 'alpha');
  write('src/value', 'bravo');
  write('runtime/appearance.css', 'changed');
  fs.renameSync(path.join(root, 'scripts'), path.join(root, 'scripts-unavailable'));
  const reused = await launchDesktop({ onPrepare: () => preparations++ });
  fs.renameSync(path.join(root, 'scripts-unavailable'), path.join(root, 'scripts'));
  assert.equal(reused.key, desktop.key, 'Daily launch reports the verified build key, not the edited checkout');
  assert.equal(reused.built, false);
  assert.equal(preparations, 1, 'Frontend edits do not enter the preparation path');
  assert.equal(builds(), previous);
  await assert.rejects(prepare({ desktop: true, verifyOnly: true }), /Preview output/);
  for (const target of ['web', 'why']) {
    write('fail-' + target, '');
    await assert.rejects(prepare({ desktop: true }), /failed/i);
    assert.equal(read(path.join(desktop.outDir, 'index.html')), 'alpha');
    assert.equal(read('desktop/why.mjs'), 'alpha');
    assert.equal((await launchDesktop()).key, desktop.key, 'A failed update leaves the prepared version usable');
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
  write('src/value', 'echo');
  const alternate = await launchDesktop({ env: { ...env, VITE_API_BASE: '/another-profile' } });
  assert.notEqual(alternate.outDir, desktop.outDir, 'Desktop profiles with different build settings must not overwrite each other');
  assert.equal(read('desktop/why.mjs'), 'echo');
  assert.equal((await launchDesktop()).built, false, 'Another profile preparing a new CLI does not invalidate this one');
  assert.equal(read(desktopWhyFile(root, env)), 'bravo');
  write(path.join(desktop.outDir, 'assets/bravo.js'), 'WRONG');
  assert.equal((await launchDesktop()).built, true, 'Daily launch detects equal-length asset corruption');
  assert.equal(read(path.join(desktop.outDir, 'index.html')), 'echo');
  assert.equal(read(desktopWhyFile(root, env)), 'echo');
  write(desktopWhyFile(root, env), 'WRONG');
  await launchDesktop({ onPrepare: () => preparations++ });
  assert.equal(preparations, 2);
  assert.equal(read(desktopWhyFile(root, env)), 'echo', 'Repair private CLI from the matching verified bundle');
  for (const file of ['server.mjs', 'runtime/nested/bridge.cjs', 'desktop/preload.js', '.env.production.local']) {
    write(file, 'VITE_API_BASE=/new');
    assert.equal((await launchDesktop()).built, true, 'Changed runtime must revalidate ' + file);
    assert.equal((await launchDesktop()).built, false);
  }
  assert.equal((await launchDesktop({ env: { ...env, THOUGHTDAG_DISK_STORAGE: env.THOUGHTDAG_DISK_STORAGE === '1' ? '0' : '1' } })).built,
    true, 'An alternate storage mode needs its own build');
  console.log('PASS stable desktop reuse, explicit preparation, integrity checking and runtime compatibility');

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

  // Run the real CLI in the fixture checkout. Preparing from a terminal and
  // launching from Electron must select the same profile even without .env.
  for (const file of ['scripts/source-build.mjs', 'scripts/source-build-paths.cjs', 'scripts/source-dependencies.mjs', 'runtime/storage-lock.cjs']) {
    fs.copyFileSync(new URL('../' + file, import.meta.url), path.join(root, file));
  }
  const terminal = { ...env };
  delete terminal.THOUGHTDAG_DISK_STORAGE;
  for (const mode of ['1', '0']) {
    if (mode === '0') write('.env.local', 'THOUGHTDAG_DISK_STORAGE=0\n');
    const shell = { ...env, THOUGHTDAG_DISK_STORAGE: mode };
    await prepare({ desktop: true, env: shell });
    const count = builds();
    const args = ['scripts/source-build.mjs', '--desktop'];
    await promisify(execFile)(process.execPath, args, { cwd: root, env: terminal, windowsHide: true });
    write('src/value', 'changed-' + mode);
    await promisify(execFile)(process.execPath, [...args, '--reuse-ready'], { cwd: root, env: shell, windowsHide: true });
    assert.equal(builds(), count, 'Preparation and launch agree on storage mode ' + mode);
  }
  console.log('PASS desktop CLI storage defaults and daily reuse after a source edit');
} finally {
  if (path.dirname(root) === temporaryRoot) fs.rmSync(root, { recursive: true, force: true });
}
