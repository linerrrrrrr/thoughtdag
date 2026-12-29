import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { ensureDependencies } from './source-dependencies.mjs';
import storageLock from '../runtime/storage-lock.cjs';
import paths from './source-build-paths.cjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sharedInputs = ['runtime', 'package.json', 'package-lock.json', 'node_modules/.package-lock.json'];
const envFiles = mode => ['.env', '.env.local', '.env.' + mode, '.env.' + mode + '.local'];
const webInputs = ['index.html', 'src', 'public', 'vendor/design-references',
  'README.md', 'README_ZH.md', 'docs/hero-demo-en.gif', 'docs/hero-demo-zh.gif', 'docs/supporters/support-thoughtdag.svg',
  'vite.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json', 'scripts/vite-rendering.ts',
  'scripts/design-registry-vite.ts',
  'scripts/source-build.mjs', 'scripts/source-build-paths.cjs', 'scripts/source-build-vite.ts'];

function filesIn(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesIn(full));
    else files.push(full);
  }
  return files;
}

function fingerprint(root, env, mode, base, inputs, runtimeOnly = false) {
  const hash = createHash('sha256');
  const variables = Object.keys(env).filter(name => name.startsWith('VITE_') || name === 'THOUGHTDAG_DISK_STORAGE').sort();
  hash.update(JSON.stringify([process.version, process.platform, mode, base, env.NODE_ENV || 'production',
    variables.map(name => [name, env[name]])]));
  for (const input of [...sharedInputs, ...envFiles(mode), ...inputs]) {
    const location = path.join(root, input);
    if (!fs.existsSync(location)) continue;
    const files = fs.statSync(location).isDirectory() ? filesIn(location).sort() : [location];
    for (const file of files) {
      if (runtimeOnly && input === 'runtime' && !/\.[cm]?js$/.test(file)) continue;
      hash.update(JSON.stringify([path.relative(root, file), digest(fs.readFileSync(file))]));
    }
  }
  return hash.digest('hex');
}

// The source shell and server run directly from the checkout. Reuse a UI
// only with the runtime it was prepared for, without scanning frontend code.
function desktopHostInputs(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return ['server.mjs', 'desktop/main.js', 'desktop/preload.js', 'desktop/waiting-preload.cjs',
    'desktop/waiting-popup.cjs', 'desktop/package.json', 'desktop/package-lock.json',
    ...Object.keys(pkg.dependencies ?? {}).map(name => 'node_modules/' + name + '/package.json')];
}

export function sourceKey(root, env, mode, base, desktop = false) {
  const inputs = [...webInputs,
    ...fs.readdirSync(path.join(root, 'scripts')).filter(name => name.startsWith('check-')).map(name => 'scripts/' + name)];
  if (desktop) inputs.push('cli/src', 'cli/package.json', ...desktopHostInputs(root));
  return fingerprint(root, env, mode, base, inputs);
}

function runNpm(root, env, args) {
  const spawn = createRequire(import.meta.url)('cross-spawn');
  const result = spawn.sync('npm', ['run', ...args], { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('npm run ' + args[0] + ' failed (' + (result.signal ?? result.status) + ')');
}

function publishFile(from, to) {
  try { fs.renameSync(from, to); }
  catch (error) {
    // Linked dependency caches may live on a different volume from the checkout.
    if (error.code !== 'EXDEV') throw error;
    const temporary = to + '.' + randomUUID();
    try {
      fs.copyFileSync(from, temporary);
      fs.renameSync(temporary, to);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
}

function readCurrent(receipt, matches, outDir, whyPath) {
  try {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (!matches(saved) || !/^[a-f0-9]{64}$/.test(saved.key) || !saved.files.some(([file]) => file === 'index.html')) return;
    if (whyPath && saved.why !== digest(fs.readFileSync(whyPath))) return;
    for (const [file, hash] of saved.files) {
      if (digest(fs.readFileSync(path.join(outDir, file))) !== hash) return;
    }
    return saved;
  } catch { /* First build, incomplete copy, or an externally replaced artifact. */ }
}

function buildCache(root) { return path.join(root, 'node_modules', '.cache', 'thoughtdag-source-build'); }
function receiptFor(root, outDir) { return path.join(buildCache(root), digest(path.resolve(outDir)) + '.json'); }

function replaceFile(file, contents) {
  const temporary = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temporary, contents);
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

// Capture the real Vite output, including intentional non-default builds.
// Store the receipt outside the web directory and never ship environment settings.
export function recordWebBuild(root, outDir, key, bundleFiles, publicDir) {
  const names = new Set(bundleFiles);
  if (publicDir && fs.existsSync(publicDir)) {
    for (const file of filesIn(publicDir)) names.add(path.relative(publicDir, file).split(path.sep).join('/'));
  }
  if (!names.has('index.html')) return;
  const files = Array.from(names, name => [name, digest(fs.readFileSync(path.join(outDir, name)))]);
  const receipt = receiptFor(root, outDir);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  replaceFile(receipt, JSON.stringify({ key, files }));
}

function buildResult(outDir, record, built) {
  return { outDir, key: record.key, built, files: record.files.map(([file]) => file) };
}

/** Daily source desktop launch only. Do not wait on another preparation's
 * lock when the previous successful build is still complete and compatible. */
export async function ensureDesktopReady({ root, env = process.env, onPrepare }) {
  const outDir = paths.desktopWebDir(root, env);
  const runtime = fingerprint(root, env, 'production', '/', desktopHostInputs(root), true);
  const record = readCurrent(receiptFor(root, outDir), saved => saved.runtime === runtime, outDir, paths.desktopWhyFile(root, env));
  if (record) return buildResult(outDir, record, false);
  onPrepare?.();
  return ensureSourceBuild({ root, env, desktop: true, syncDependencies: true });
}

/** Validate the exact checkout and outputs before a source consumer serves or packages them. */
export async function ensureSourceBuild({ root, env = process.env, desktop = false,
  outDir = desktop ? paths.desktopWebDir(root, env) : path.join(root, 'dist'), mode = 'production', base = '/', verifyOnly = false, onReady,
  syncDependencies = false, onBuild }) {
  const cache = buildCache(root);
  const receipt = receiptFor(root, outDir);
  const whyPath = desktop ? path.join(root, 'desktop', 'why.mjs') : undefined;
  return storageLock.withStorageLock(cache, async () => {
    if (syncDependencies && !verifyOnly) ensureDependencies(root, env);
    const profile = desktop && !verifyOnly && outDir === paths.desktopWebDir(root, env);
    // Capture this before building. The strict key also covers every runtime
    // input, so a mid-build host edit cannot bless an older UI as compatible.
    const runtime = profile ? fingerprint(root, env, mode, base, desktopHostInputs(root), true) : undefined;
    const key = sourceKey(root, env, mode, base, desktop);
    let record = readCurrent(receipt, saved => saved.key === key, outDir, whyPath);
    const built = !record;
    if (!record) {
      if (verifyOnly) throw new Error('Preview output is missing, outdated, or built with different settings: ' + outDir
        + '. Run npm run build with the matching --outDir, --mode and --base options.');
      onBuild?.();
      const stage = fs.mkdtempSync(path.join(cache, 'build-'));
      try {
        const web = path.join(stage, 'web');
        // Vite can exceed Node's default heap. Put caller options last so an explicit limit wins.
        const buildEnv = { ...env, NODE_OPTIONS: ['--max-old-space-size=8192', env.NODE_OPTIONS].filter(Boolean).join(' ') };
        runNpm(root, buildEnv, ['build', '--', '--mode', mode, '--base', base, '--outDir', web]);
        const why = path.join(stage, 'why.mjs');
        if (desktop) runNpm(root, env, ['desktop:why', '--', '--outfile=' + why]);
        if (key !== sourceKey(root, env, mode, base, desktop)) throw new Error('Source changed during the build. Retry with the updated checkout.');
        const files = filesIn(web).map(file => [path.relative(web, file), digest(fs.readFileSync(file))]);
        if (!files.some(([file]) => file === 'index.html')) throw new Error('Build produced no index.html');
        record = { key, files, why: desktop ? digest(fs.readFileSync(why)) : undefined };
        // A window already open can still import chunks from its previous entry point.
        // Switch HTML only after all of the new files have reached the serving directory.
        fs.mkdirSync(outDir, { recursive: true });
        for (const [file] of files) {
          if (file === 'index.html') continue;
          const target = path.join(outDir, file);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          publishFile(path.join(web, file), target);
        }
        if (desktop) publishFile(why, whyPath);
        publishFile(path.join(web, 'index.html'), path.join(outDir, 'index.html'));
      } finally {
        // mkdtemp creates a private child of this checkout's disposable build cache.
        if (path.dirname(stage) === cache) fs.rmSync(stage, { recursive: true, force: true });
      }
    }
    if (profile) {
      replaceFile(paths.desktopWhyFile(root, env), fs.readFileSync(whyPath));
      record.runtime = runtime;
    }
    if (built || profile) replaceFile(receipt, JSON.stringify(record));
    const result = buildResult(outDir, record, built);
    if (onReady) await onReady(result);
    return result;
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const desktop = process.argv.includes('--desktop');
  // A standalone preparation must use the same storage flavor as Electron.
  if (desktop) {
    let storage = process.env.THOUGHTDAG_DISK_STORAGE;
    for (const name of ['.env.local', '.env']) {
      if (storage !== undefined) break;
      const file = path.join(root, name);
      if (!fs.existsSync(file)) continue;
      storage = fs.readFileSync(file, 'utf8').match(/^[ \t]*THOUGHTDAG_DISK_STORAGE[ \t]*=(.*)$/m)?.[1].trim();
    }
    process.env.THOUGHTDAG_DISK_STORAGE = storage === undefined || storage === '1' ? '1' : '0';
  }
  const notifyBuild = () => {
    if (desktop && process.connected) process.send({ type: 'desktop-build', stage: 'building' });
  };
  if (desktop && process.argv.includes('--reuse-ready')) {
    await ensureDesktopReady({ root, onPrepare: notifyBuild });
  } else {
    const result = await ensureSourceBuild({ root, desktop, syncDependencies: desktop, onBuild: notifyBuild });
    if (desktop && !process.send) console.log(result.built ? 'Desktop build ready.' : 'Desktop build already up to date.');
  }
}
