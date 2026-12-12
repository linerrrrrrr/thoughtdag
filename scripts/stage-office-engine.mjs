// Reproducible local evaluation only. Do not put this candidate in release
// workflows until the upstream source, notices and font audit are complete.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogDigest, digest } from '../runtime/embedded-office.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cache = path.join(root, 'node_modules/.cache/thoughtdag-office');
const output = path.join(cache, 'engine');
const vendor = '9.3.0.133-24e34b4f401d86dfb31def637358e2fa/vendor';
const entries = new Map();

function checkout(name, repository, revision, patterns) {
  const cwd = path.join(cache, name);
  mkdirSync(cwd, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
    { cwd, windowsHide: true, encoding: 'utf8' });
  if (!existsSync(path.join(cwd, '.git'))) {
    git('init', '--quiet');
    git('remote', 'add', 'origin', 'https://github.com/' + repository + '.git');
  }
  if (!existsSync(path.join(cwd, '.git/index')) || git('rev-parse', 'HEAD').trim() !== revision) {
    git('fetch', '--depth=1', '--filter=blob:none', 'origin', revision);
    git('sparse-checkout', 'set', '--no-cone', ...patterns);
    git('checkout', '--detach', revision);
  }
  return cwd;
}

function include(from, name) {
  const bytes = readFileSync(from);
  entries.set(name, digest(bytes));
  const destination = path.join(output, name);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
}

function includeDirectory(directory, prefix = '') {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const name = prefix + item.name;
    const file = path.join(directory, item.name);
    if (item.isDirectory()) includeDirectory(file, name + '/');
    else if (item.isFile() && name !== 'sdkjs/common/AllFonts.js') include(file, name);
  }
}

const source = checkout('source', 'fernfei/OnlyofficePersonal', '7583158067fb0c9bdb312cbdc76d4f9fa32ef6c9',
  ['/LICENSE.txt', ...['sdkjs/common', 'sdkjs/word', 'web-apps/apps/api', 'web-apps/apps/common',
    'web-apps/apps/documenteditor/main', 'web-apps/vendor'].map(dir => '/' + vendor + '/' + dir + '/')]);
const fonts = checkout('fonts', 'ranuts/document', 'c9827059979023b434be339eaace098e8dbadf56',
  ['/public/fonts/', '/public/sdkjs/common/AllFonts.js', '/docs/font-licenses.md', '/LICENSE']);
includeDirectory(path.join(source, vendor));
includeDirectory(path.join(fonts, 'public/fonts'), 'fonts/');
include(path.join(fonts, 'public/sdkjs/common/AllFonts.js'), 'sdkjs/common/AllFonts.js');
include(path.join(source, 'LICENSE.txt'), 'notices/engine.txt');
include(path.join(fonts, 'LICENSE'), 'notices/catalog.txt');
include(path.join(fonts, 'docs/font-licenses.md'), 'notices/fonts.md');

const manifest = JSON.stringify([...entries.keys()].sort().map(name => [name, entries.get(name)]));
if (digest(manifest) !== catalogDigest) throw new Error('Unverified document engine catalog: ' + digest(manifest));
writeFileSync(path.join(output, 'catalog.json'), manifest);
console.log('Verified %d files in %s', entries.size, output);
