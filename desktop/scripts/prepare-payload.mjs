// Assemble the self-contained runtime the packaged app ships with:
// server.mjs + built dist + the server's OWN production node_modules.
// The root dependencies are dominated by frontend libraries (react,
// canvas, markdown) the server never imports — installing them all
// ballooned the payload to 220MB and dragged native .node binaries in
// (a notarization hazard). So the payload gets a minimal package.json
// holding exactly what server.mjs imports, and installs that.
import { execSync } from 'node:child_process';
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSourceBuild } from '../../scripts/source-build.mjs';

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(desktop);
const payload = path.join(desktop, 'payload');

// Server imports plus the shared runtime execution and language services.
const SERVER_DEPS = [
  'express',
  'cors',
  'jose',
  'proper-lockfile',
  'eventsource-parser',
  '@microsoft/copilot-sdk',
  'ai',
  'zod',
  'zhipu-ai-provider',
  '@ai-sdk/openai-compatible',
  '@ai-sdk/mcp',
  '@ai-sdk/openai',
  '@ai-sdk/anthropic',
  '@ai-sdk/google',
  '@ai-sdk/deepseek',
  'pdfjs-dist',
  '@jupyterlab/services',
  'pyright',
];

const rootPkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const dependencies = {};
for (const name of SERVER_DEPS) {
  const declared = rootPkg.dependencies?.[name];
  if (declared) {
    dependencies[name] = declared;
  } else {
    const installed = JSON.parse(
      readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'),
    );
    dependencies[name] = `^${installed.version}`;
  }
}

// The Windows and Linux installers target x64. Pin the SDK and its single
// matching host explicitly because the payload omits optional dependencies.
// Mac shares one payload for two builds. Attach the matching host in afterPack.
const sdkPlatform = process.platform === 'win32' ? 'win32-x64' : process.platform === 'linux' ? 'linux-x64' : null;
const sdkRuntime = sdkPlatform && '@microsoft/copilot-sdk-' + sdkPlatform;
if (sdkRuntime) dependencies[sdkRuntime] = dependencies['@microsoft/copilot-sdk'];

// An installed copy can start with browser storage. A local checkout's disk-only
// preference must not become a requirement for every installation it packages.
await ensureSourceBuild({
  root, env: { ...process.env, THOUGHTDAG_DISK_STORAGE: '0' }, desktop: true,
  outDir: path.join(root, 'node_modules', '.cache', 'thoughtdag-source-build', 'package', 'dist'),
  onReady({ outDir, files }) {
    rmSync(payload, { recursive: true, force: true });
    mkdirSync(payload, { recursive: true });
    for (const file of files) {
      const destination = path.join(payload, 'dist', file);
      mkdirSync(path.dirname(destination), { recursive: true });
      cpSync(path.join(outDir, file), destination);
    }
    cpSync(path.join(desktop, 'why.mjs'), path.join(payload, 'why.mjs'));
  },
});
cpSync(path.join(root, 'server.mjs'), path.join(payload, 'server.mjs'));
// Shared agent runtimes used by the main process and the local server.
cpSync(path.join(root, 'runtime'), path.join(payload, 'runtime'), { recursive: true });
// the one-command handoff files the app can install into agents
mkdirSync(path.join(payload, 'commands'), { recursive: true });
cpSync(path.join(root, '.agents', 'skills', 'thoughtdag-canvas'), path.join(payload, 'commands', 'thoughtdag-canvas'), { recursive: true });
cpSync(path.join(root, 'protocol', 'adapters', 'claude-code', 'thoughtdag.md'), path.join(payload, 'commands', 'claude-code-thoughtdag.md'));
cpSync(path.join(root, 'protocol', 'adapters', 'codex', 'skills', 'thoughtdag', 'SKILL.md'), path.join(payload, 'commands', 'codex-thoughtdag-SKILL.md'));
writeFileSync(
  path.join(payload, 'package.json'),
  JSON.stringify({ name: 'thoughtdag-server-payload', private: true, dependencies }, null, 2),
);

console.log('installing server dependencies…');
// --omit=optional keeps native optional deps out (fsevents, pdfjs's
// canvas backend) — text extraction works without them, and Resources
// must stay free of unsigned Mach-O binaries for notarization.
execSync('npm install --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund', {
  cwd: payload,
  stdio: 'inherit',
});

// codesign --strict rejects any symlink that leaves the bundle. npm's
// .bin shims are launchers the server never spawns — drop them — and
// absolute or dangling links (npm sometimes writes absolute ones) would
// point outside the .app, so they must not survive either. Plain fs
// walking, because this also runs on the Windows builder.
const sdkHost = sdkRuntime && path.join(payload, 'node_modules', sdkRuntime, 'prebuilds', sdkPlatform, 'runtime.node');
const pruneUnsafe = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name);
    if (e.name.endsWith('.node') && fp !== sdkHost) throw new Error('Native binary in desktop payload: ' + fp);
    if (e.isSymbolicLink()) {
      let ok = !path.isAbsolute(readlinkSync(fp));
      if (ok) { try { statSync(fp); } catch { ok = false; } }
      if (!ok) { rmSync(fp); console.log('pruned unsafe symlink:', fp); }
    } else if (e.isDirectory()) {
      if (e.name === '.bin') rmSync(fp, { recursive: true, force: true });
      else pruneUnsafe(fp);
    }
  }
};
pruneUnsafe(path.join(payload, 'node_modules'));
// Jupyter depends on Yjs. Its integration guide lists unrelated editors
// and demo URLs. Leave the full library and its standalone license in place.
const yjs = path.join(payload, 'node_modules', 'yjs');
if (statSync(path.join(yjs, 'LICENSE'), { throwIfNoEntry: false })?.isFile()) {
  rmSync(path.join(yjs, 'README.md'), { force: true });
}
console.log('payload ready:', payload);
