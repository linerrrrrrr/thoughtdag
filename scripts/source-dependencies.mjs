// This module has to run even when the checkout has no installed packages.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import storageLock from '../runtime/storage-lock.cjs';

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readInstalled(file) {
  try { return read(file); }
  catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

// npm marks native build tools as optional so other platforms can skip them.
// An install with --omit=optional can leave *all* variants out of the local lock.
function nativeBuildTool(key, entry) {
  if (!entry.os?.includes(process.platform) || !entry.cpu?.includes(process.arch)) return false;
  if (!/^node_modules\/(?:@esbuild\/|@rollup\/rollup-|@tailwindcss\/oxide-|lightningcss-)/.test(key)) return false;
  if (process.platform === 'linux' && entry.libc) {
    const libc = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl';
    return entry.libc.includes(libc);
  }
  return true;
}

function mismatch(root, expected) {
  const modules = path.join(root, 'node_modules');
  const installed = readInstalled(path.join(modules, '.package-lock.json'))?.packages;
  if (!installed) return 'node_modules/.package-lock.json';
  for (const [key, entry] of Object.entries(expected)) {
    if (!key) continue;
    const local = installed[key];
    if (!local && entry.optional && !nativeBuildTool(key, entry)) continue;
    if (!local || local.version !== entry.version || local.integrity !== entry.integrity ||
        (!entry.integrity && local.resolved !== entry.resolved) ||
        !fs.existsSync(path.join(root, key, 'package.json'))) return key;
  }
  // npm install --package-lock-only can refresh the hidden lock without
  // changing the packages. Check direct versions on disk as well.
  for (const name of Object.keys({ ...expected[''].dependencies, ...expected[''].devDependencies })) {
    const key = 'node_modules/' + name;
    const entry = expected[key];
    if (!entry || (entry.version && readInstalled(path.join(root, key, 'package.json'))?.version !== entry.version)) return key;
    for (const command of Object.keys(entry.bin ?? {})) {
      const bin = command + (process.platform === 'win32' ? '.cmd' : '');
      if (!fs.existsSync(path.join(modules, '.bin', bin))) return 'node_modules/.bin/' + bin;
    }
  }
}

// Called inside the checkout's build lock, before computing the build key.
export function ensureDependencies(root, env = process.env) {
  const manifest = read(path.join(root, 'package.json'));
  const expected = read(path.join(root, 'package-lock.json')).packages;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (!isDeepStrictEqual(manifest[field] ?? {}, expected[''][field] ?? {})) {
      throw new Error('package.json and package-lock.json disagree on ' + field +
        ' in ' + root + '. Run npm install to update the lockfile.');
    }
  }
  const reason = mismatch(root, expected);
  if (!reason) return false;
  console.error('Restoring source dependencies in ' + root + ' (' + reason + ')');
  // Force npm to inspect the installed tree instead of trusting stale metadata.
  fs.rmSync(path.join(root, 'node_modules', '.package-lock.json'), { force: true });
  const args = ['install', '--no-save', '--include=dev', '--include=optional', '--prefer-offline', '--no-audit', '--no-fund'];
  // npm.cmd needs a shell on Windows. Only constant arguments enter the command.
  const result = process.platform === 'win32'
    ? spawnSync('npm ' + args.join(' '), { shell: true, cwd: root, env, stdio: 'inherit', windowsHide: true })
    : spawnSync('npm', args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  const remaining = result.status === 0 ? mismatch(root, expected) : reason;
  if (remaining) throw new Error('Could not restore ' + remaining + ' in ' + root +
    '. Check the npm output above and retry npm install in that directory.');
  return true;
}

// The desktop host must be installed before its executable is in use.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = process.cwd();
  await storageLock.withStorageLock(path.join(root, 'node_modules', '.cache', 'thoughtdag-source-build'),
    () => ensureDependencies(root));
}
