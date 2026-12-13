// Build-only acquisition. The desktop host never downloads an engine or fonts.
// The signed-off archive and catalog must be reviewed again on every upgrade.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { digest } from '../runtime/embedded-office.mjs';
import { nativeCatalogDigest, readNativeCatalog } from '../runtime/native-office.mjs';

const cache = fileURLToPath(new URL('../node_modules/.cache/thoughtdag-office/', import.meta.url));
const engine = fileURLToPath(new URL('../.office-runtime/native/', import.meta.url));
const version = 'v10.0.0';
const archiveHash = '54979d04f1cdca56deb0c62e0356355a45f392cdb54f04f6b7e436b1f44c3605';
const licenseHash = '3a9b4b6ab698d668dcedcda1c2da598f4ca9789a0d8b4aefb90e00e2cb425040';
const fontsRevision = 'c9827059979023b434be339eaace098e8dbadf56';
const crtPackage = 'Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix';
const crtHash = '4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5';
const hashes = new Map();

async function source(name, url, hash) {
  const file = path.join(cache, 'archive', name);
  const cached = existsSync(file);
  let bytes;
  if (cached) bytes = readFileSync(file);
  else {
    const response = await fetch(url, { signal: AbortSignal.timeout(900_000) });
    if (!response.ok) throw new Error('Cannot download ' + name + ' (' + response.status + ')');
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (digest(bytes) !== hash) throw new Error('Unexpected SHA-256 for ' + name);
  if (!cached) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  return bytes;
}

function include(name, bytes) {
  const file = path.join(engine, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  hashes.set(name, digest(bytes));
}

// Keep verified runtime files across clean dependency installs. No network
// access or source archives are needed to package an already staged build.
async function verifiedEngine() {
  try {
    const catalog = await readNativeCatalog(engine);
    for (const [file, expected] of catalog) {
      if (digest(readFileSync(path.join(engine, file))) !== expected) return false;
    }
    console.log('Verified %d files for Desktop Editors %s (Windows x64) in %s', catalog.size, version, engine);
    return true;
  } catch { return false; }
}
if (await verifiedEngine()) process.exit(0);

const archive = await source('DesktopEditors-' + version + '-x64.zip',
  'https://github.com/ONLYOFFICE/DesktopEditors/releases/download/' + version + '/DesktopEditors_x64.zip', archiveHash);
const zip = await JSZip.loadAsync(archive);
for (const entry of Object.values(zip.files)) {
  if (entry.dir || !/^(converter|editors|fonts|dictionaries)\//.test(entry.name)) continue;
  if (entry.name !== entry.unsafeOriginalName || /[\\:]/.test(entry.name)) throw new Error('Unexpected archive entry');
  include(entry.name, await entry.async('nodebuffer'));
}
include('notices/DesktopEditors-LICENSE.txt', await source('DesktopEditors-' + version + '-LICENSE.txt',
  'https://raw.githubusercontent.com/ONLYOFFICE/DesktopEditors/' + version + '/LICENSE', licenseHash));

// x2t and its DLLs import the MSVC x64 runtime. A development machine
// can satisfy these imports from System32 and conceal a broken package.
// Extract only the release DLLs from the pinned VS 17.14 payload.
const crt = await JSZip.loadAsync(await source(crtPackage,
  'https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/' + crtHash + '/' + crtPackage,
  crtHash));
for (const name of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
  const entry = crt.file('Contents/VC/Redist/MSVC/14.44.35112/x64/Microsoft.VC143.CRT/' + name);
  if (!entry) throw new Error('Missing converter runtime library: ' + name);
  include('converter/' + name, await entry.async('nodebuffer'));
}

// Desktop Editors normally indexes the user's installed fonts. Use an
// independently pinned, redistributable font catalog for the offline iframe.
const fonts = path.join(cache, 'fonts');
mkdirSync(fonts, { recursive: true });
const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
  { cwd: fonts, windowsHide: true, encoding: 'utf8' });
if (!existsSync(path.join(fonts, '.git'))) {
  git('init', '--quiet');
  git('remote', 'add', 'origin', 'https://github.com/ranuts/document.git');
}
if (!existsSync(path.join(fonts, '.git/index')) || git('rev-parse', 'HEAD').trim() !== fontsRevision) {
  git('fetch', '--depth=1', '--filter=blob:none', 'origin', fontsRevision);
  git('sparse-checkout', 'set', '--no-cone', '/public/fonts/', '/public/sdkjs/common/AllFonts.js', '/docs/font-licenses.md', '/LICENSE');
  git('checkout', '--detach', fontsRevision);
}
const font = name => readFileSync(path.join(fonts, name));
include('editors/sdkjs/common/AllFonts.js', font('public/sdkjs/common/AllFonts.js'));
include('notices/font-licenses.md', font('docs/font-licenses.md'));
include('notices/font-catalog-LICENSE.txt', font('LICENSE'));
for (const slot of readdirSync(path.join(fonts, 'public/fonts'))) {
  if (!/^\d+$/.test(slot)) throw new Error('Invalid font slot');
  // Convert the web catalog's 32-byte wire prefix into the native font format.
  const bytes = font('public/fonts/' + slot);
  const key = [160,102,214,32,20,150,71,250,149,105,184,80,176,65,73,72];
  for (let i = 0; i < 32; i++) bytes[i] ^= key[i % key.length];
  include('editors/fonts/' + slot, bytes);
}

const manifest = JSON.stringify([...hashes.keys()].sort().map(name => [name, hashes.get(name)]));
if (digest(manifest) !== nativeCatalogDigest) throw new Error('Unverified native catalog: ' + digest(manifest));
writeFileSync(path.join(engine, 'catalog.json'), manifest);
console.log('Verified %d files for Desktop Editors %s (Windows x64) in %s', hashes.size, version, engine);
