import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { ensureDependencies } from './source-dependencies.mjs';
import storageLock from '../runtime/storage-lock.cjs';
import paths from './source-build-paths.cjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const webInputs = ['index.html', 'src', 'public', 'runtime', 'vendor/design-references',
  'vite.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json', 'package.json', 'package-lock.json',
  'node_modules/.package-lock.json', 'scripts/vite-rendering.ts',
  'scripts/design-registry-vite.ts', 'scripts/edgeless-vite.ts',
  'integrations/edgeless/board.html', 'integrations/edgeless/board.js',
  'integrations/edgeless/package.json', 'integrations/edgeless/package-lock.json',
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

export function sourceKey(root, env, mode, base, desktop = false) {
  const hash = createHash('sha256');
  const variables = Object.keys(env).filter(name => name.startsWith('VITE_') || name === 'THOUGHTDAG_DISK_STORAGE').sort();
  hash.update(JSON.stringify([process.version, process.platform, mode, base, env.NODE_ENV || 'production',
    variables.map(name => [name, env[name]])]));
  const inputs = [...webInputs, '.env', '.env.local', '.env.' + mode, '.env.' + mode + '.local',
    ...fs.readdirSync(path.join(root, 'scripts')).filter(name => name.startsWith('check-')).map(name => 'scripts/' + name)];
  if (desktop) inputs.push('cli/src', 'cli/package.json');
  for (const input of inputs) {
    const location = path.join(root, input);
    if (!fs.existsSync(location)) continue;
    const files = fs.statSync(location).isDirectory() ? filesIn(location).sort() : [location];
    for (const file of files) hash.update(JSON.stringify([path.relative(root, file), digest(fs.readFileSync(file))]));
  }
  return hash.digest('hex');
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

function readCurrent(receipt, key, outDir, whyPath) {
  try {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (saved.key !== key || !saved.files.some(([file]) => file === 'index.html')) return;
    if (whyPath && saved.why !== digest(fs.readFileSync(whyPath))) return;
    for (const [file, hash] of saved.files) {
      if (digest(fs.readFileSync(path.join(outDir, file))) !== hash) return;
    }
    return saved;
  } catch { /* First build, incomplete copy, or an externally replaced artifact. */ }
}

function buildCache(root) { return path.join(root, 'node_modules', '.cache', 'thoughtdag-source-build'); }
function receiptFor(root, outDir) { return path.join(buildCache(root), digest(path.resolve(outDir)) + '.json'); }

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
  const temporary = receipt + '.' + randomUUID();
  fs.writeFileSync(temporary, JSON.stringify({ key, files }));
  fs.renameSync(temporary, receipt);
}

/** Validate the exact checkout and outputs before a source consumer serves or packages them. */
export async function ensureSourceBuild({ root, env = process.env, desktop = false,
  outDir = desktop ? paths.desktopWebDir(root, env) : path.join(root, 'dist'), mode = 'production', base = '/', verifyOnly = false, onReady,
  syncDependencies = false }) {
  const cache = buildCache(root);
  const receipt = receiptFor(root, outDir);
  const whyPath = desktop ? path.join(root, 'desktop', 'why.mjs') : undefined;
  return storageLock.withStorageLock(cache, async () => {
    if (syncDependencies && !verifyOnly) ensureDependencies(root, env);
    const key = sourceKey(root, env, mode, base, desktop);
    let record = readCurrent(receipt, key, outDir, whyPath);
    const built = !record;
    if (!record) {
      if (verifyOnly) throw new Error('Preview output is missing, outdated, or built with different settings: ' + outDir
        + '. Run npm run build with the matching --outDir, --mode and --base options.');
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
        const next = path.join(stage, 'receipt.json');
        fs.writeFileSync(next, JSON.stringify(record));
        fs.renameSync(next, receipt);
      } finally {
        // mkdtemp creates a private child of this checkout's disposable build cache.
        if (path.dirname(stage) === cache) fs.rmSync(stage, { recursive: true, force: true });
      }
    }
    const result = { outDir, key, built, files: record.files.map(([file]) => file) };
    if (onReady) await onReady(result);
    return result;
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const desktop = process.argv.includes('--desktop');
  await ensureSourceBuild({ root, desktop, syncDependencies: desktop });
}
