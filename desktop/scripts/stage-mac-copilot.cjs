'use strict';

const { execFileSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

// Both Mac targets share the JavaScript payload. Select a single verified
// runtime for each .app before electron-builder walks its contents for signing.
function stageMacCopilot(modules, arch) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('Unsupported Mac architecture: ' + arch);
  const platform = 'darwin-' + arch;
  const name = '@microsoft/copilot-sdk-' + platform;
  const sdk = JSON.parse(readFileSync(path.join(modules, '@microsoft/copilot-sdk/package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(__dirname, '../../package-lock.json'), 'utf8'));
  const entry = lock.packages['node_modules/' + name];
  if (!entry?.integrity || entry.version !== sdk.version || sdk.optionalDependencies?.[name] !== entry.version) {
    throw new Error('The Copilot SDK host does not match the source lockfile: ' + platform);
  }
  const stage = mkdtempSync(path.join(tmpdir(), 'thoughtdag-copilot-'));
  try {
    const manifest = { name: 'thoughtdag-copilot-runtime', private: true, optionalDependencies: { [name]: entry.version } };
    const packages = { '': manifest, ['node_modules/' + name]: entry };
    writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest));
    writeFileSync(path.join(stage, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
    const args = ['ci', '--os=darwin', '--cpu=' + arch, '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund'];
    const npm = process.env.npm_execpath;
    execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, { cwd: stage, stdio: 'inherit' });
    const source = path.join(stage, 'node_modules', name);
    const host = path.join('prebuilds', platform, 'runtime.node');
    if (!statSync(path.join(source, host)).size) throw new Error('Missing Copilot host for ' + platform);
    for (const file of readdirSync(source, { recursive: true, withFileTypes: true })) {
      const relative = path.relative(source, path.join(file.parentPath, file.name));
      if (file.isSymbolicLink() || (relative.endsWith('.node') && relative !== host)) {
        throw new Error('Unexpected runtime file: ' + relative);
      }
    }
    cpSync(source, path.join(modules, name), { recursive: true });
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

module.exports = { stageMacCopilot };
