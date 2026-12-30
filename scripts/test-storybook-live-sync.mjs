// Run the normal Storybook dev command against a private copy. No live project
// files or running Storybook processes are used by the edit probes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const started = Date.now();
const tempRoot = await fs.realpath(os.tmpdir());
const files = ['.storybook', 'workbench', 'src', 'scripts', 'runtime', 'public', 'vendor',
  // Workbench examples and the in-app README import these assets through Vite.
  'website/assets', 'README.md', 'README_ZH.md', 'docs/hero-demo-en.gif', 'docs/hero-demo-zh.gif',
  'docs/supporters/support-thoughtdag.svg',
  'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json',
  'DESIGN.md', 'index.html', 'vite.config.ts'];
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  chromium.executablePath(),
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const fixture = await fs.mkdtemp(path.join(tempRoot, 'thoughtdag-storybook-sync-'));

const listener = net.createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const origin = 'http://127.0.0.1:' + port;
let server, browser, log = '';

async function waitIndex(id, expected) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode) throw new Error('Storybook stopped before the index was ready.');
    // The HTTP listener may not be ready yet or may be rebuilding the index.
    const response = await fetch(origin + '/index.json', { signal: AbortSignal.timeout(4000) }).catch(() => null);
    const index = response?.ok ? await response.json().catch(() => null) : null;
    if (index?.entries && Object.hasOwn(index.entries, id) === expected) return;
    await delay(200);
  }
  assert.fail('Expected ' + id + ' to be ' + (expected ? 'present in' : 'absent from') + ' the live story index.');
}

async function probeFile(name) {
  const file = path.join(fixture, 'src/components/ui', name + '.tsx');
  await fs.writeFile(file, `export default function ${name}() { return <button>Fixture control</button>; }\n`, { flag: 'wx' });
  return file;
}

try {
  await Promise.all(files.map(f => fs.cp(path.join(root, f), path.join(fixture, f), { recursive: true })));
  // Package locations can be shared. Vite, Storybook and their temporary
  // caches must belong to the fixture so a running user workbench is isolated.
  const packages = path.join(root, 'node_modules'), dependencies = path.join(fixture, 'node_modules');
  await fs.mkdir(dependencies);
  const entries = await fs.readdir(packages, { withFileTypes: true });
  await Promise.all(entries.filter(e => (e.isDirectory() || e.isSymbolicLink()) && (e.name === '.bin' || !e.name.startsWith('.')))
    .map(e => fs.symlink(path.join(packages, e.name), path.join(dependencies, e.name), 'junction')));

  // Symlinked package assets resolve outside the private root. Allow only that
  // dependency directory in the copied config, leaving product permissions intact.
  const storybookConfig = path.join(fixture, '.storybook/main.ts');
  const configSource = await fs.readFile(storybookConfig, 'utf8');
  assert.ok(configSource.includes('export default config;'), 'The fixture must wrap the existing Storybook config.');
  await fs.writeFile(storybookConfig, configSource.replace('export default config;', `
const fixtureViteFinal = config.viteFinal;
config.viteFinal = async (viteConfig, options) => {
  const original = await fixtureViteFinal?.(viteConfig, options) ?? viteConfig;
  const { mergeConfig } = await import('vite');
  return mergeConfig(original, {
    server: { fs: { allow: ${JSON.stringify([fixture, await fs.realpath(packages)])} } },
  });
};
export default config;
`));

  const startupFile = await probeFile('WorkbenchStartupProbe');
  server = spawn('npm', ['run', 'storybook', '--', '--port', String(port), '--exact-port', '--ci'], {
    cwd: fixture, detached: process.platform !== 'win32', windowsHide: true,
    env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1', THOUGHTDAG_DISK_STORAGE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-16000); });
  await waitIndex('parts-canvas--node-context-menu', true);

  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 950 } });
  await context.route(url => /^https?:$/.test(url.protocol) && (url.origin !== origin || /^\/(?:api\/|__thoughtdag_)/.test(url.pathname)), route => route.abort());
  const [directory, menuPage, sourcePage, offlinePage] = await Promise.all(Array.from({ length: 4 }, () => context.newPage()));
  const openStory = (page, id) => page.goto(origin + '/?path=/story/' + id, { waitUntil: 'domcontentloaded' });
  const menuStory = 'parts-canvas--node-context-menu';
  const offlineUrl = origin + '/iframe.html?id=parts-content--offline-canvas&viewMode=story&wb-example=OfflineCanvas';
  await Promise.all([openStory(directory, 'component-directory--all'), openStory(menuPage, menuStory),
    openStory(sourcePage, menuStory), offlinePage.goto(offlineUrl, { waitUntil: 'domcontentloaded' })]);
  const preview = directory.frameLocator('#storybook-preview-iframe');
  const listing = preview.locator('[data-workbench-directory]');
  const link = id => listing.locator('a[href*="' + id + '"]');
  const card = menuPage.frameLocator('#storybook-preview-iframe');
  const sample = card.frameLocator('iframe.wb-product-frame');
  const rename = sample.locator('[data-node-context-menu] [data-rename-node]');
  await rename.waitFor({ timeout: 60000 });
  assert.doesNotMatch(await rename.innerText(), /live-edit/);
  await card.getByRole('button', { name: '选取预览中的部位' }).click();
  await sample.locator('[data-workbench-pick-surface]').waitFor();
  await rename.click({ force: true }); // The picking shield receives this click.
  await sample.locator('[data-workbench-pick-surface]').waitFor({ state: 'detached' });
  const readings = card.getByLabel('当前样式', { exact: true });
  await readings.waitFor();
  const picked = await card.locator('.wb-inspect-live > p').first().innerText();
  const source = sourcePage.frameLocator('#storybook-preview-iframe');
  await source.getByRole('button', { name: '源码', exact: true }).click();
  const evidence = source.locator('.wb-source-evidence').filter({ hasText: 'src/components/NodeContextMenu.tsx' }).first();
  await evidence.locator('summary').click();
  const snippet = evidence.locator('pre');
  await snippet.filter({ hasText: 'export default function NodeContextMenu' }).waitFor();
  const offlineRoot = offlinePage.frameLocator('[data-offline-example="canvas"]').locator('html[data-type-surface="offline-viewer"]');
  await offlineRoot.waitFor({ state: 'attached', timeout: 60000 });
  assert.equal(await offlineRoot.evaluate(el => getComputedStyle(el).getPropertyValue('--wb-live-probe')), '');
  // Once the inspectors are set up, change only product source on disk.
  assert.notEqual(await rename.evaluate(el => getComputedStyle(el).borderTopLeftRadius), '19px');
  await fs.appendFile(path.join(fixture, 'src/index.css'), [
    '', '[data-node-context-menu] [data-rename-node] { border-radius: 19px !important; }',
    'html[data-type-surface="offline-viewer"] { --wb-live-probe: units; }', '',
  ].join('\n'));
  try {
    await readings.locator('dd strong').filter({ hasText: /^19px$/ }).waitFor({ timeout: 30000 });
  } catch (error) {
    const part = await card.locator('.wb-inspect-live > p').first().innerText();
    const radius = await rename.evaluate(el => getComputedStyle(el).borderRadius);
    throw new Error('Stale style reading. Picked ' + picked + ', inspecting ' + part + ', product radius ' + radius + ', inspector ' + await readings.innerText(), { cause: error });
  }
  assert.equal(await rename.evaluate(el => getComputedStyle(el).borderTopLeftRadius), '19px');
  await offlinePage.waitForFunction(() => {
    const doc = document.querySelector('[data-offline-example="canvas"]')?.contentDocument;
    return !!doc?.documentElement && doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue('--wb-live-probe').trim() === 'units';
  }, null, { timeout: 45000 });
  const menuSource = path.join(fixture, 'src/components/NodeContextMenu.tsx');
  const original = await fs.readFile(menuSource, 'utf8');
  const token = "{t('ctx.rename')}";
  assert.ok(original.includes(token), 'The real menu must expose the rename label used by this probe.');
  const signature = 'export default function NodeContextMenu';
  await fs.writeFile(menuSource, original.replaceAll(token, token + ' live-edit').replace(signature, signature + ' /* live-source-probe */'));
  const textChecks = await Promise.allSettled([
    rename.filter({ hasText: 'live-edit' }).waitFor({ timeout: 30000 }),
    snippet.filter({ hasText: 'live-source-probe' }).waitFor({ timeout: 30000 }),
  ]);
  if (textChecks.some(r => r.status === 'rejected')) {
    console.error('Hot menu and evidence', { textChecks: textChecks.map(r => r.status),
      menu: await sample.locator('body').innerText({ timeout: 2000 }).catch(String),
      evidence: await evidence.innerText({ timeout: 2000 }).catch(String) });
  }

  const statusPage = await context.newPage();
  // Static HTML can be visible before its Vite client connects. Wait for the
  // innermost page's actual handshake so the one-shot reload broadcast reaches it.
  const statusHmrReady = statusPage.waitForEvent('console', {
    timeout: 60000,
    predicate: async message => {
      if (message.type() !== 'debug' || message.text() !== '[vite] connected.') return false;
      const value = message.args()[0];
      return !!value && await value.evaluate(() => location.pathname === '/runtime/status-pages/startup-error.html').catch(() => false);
    },
  });
  await Promise.all([openStory(statusPage, 'parts-workspace--desktop-startup-error'), statusHmrReady]);
  const status = statusPage.frameLocator('#storybook-preview-iframe').frameLocator('iframe.wb-product-frame')
    .frameLocator('iframe[title="桌面状态页"]').locator('body[data-type-surface="startup-error"] pre');
  await status.filter({ hasText: 'Check the terminal output.' }).waitFor({ timeout: 30000 });
  const statusFile = path.join(fixture, 'runtime/status-pages/startup-error.html');
  await fs.writeFile(statusFile, (await fs.readFile(statusFile, 'utf8')).replace('Check the terminal output.', 'Check the live terminal output.'));
  await status.filter({ hasText: 'Check the live terminal output.' }).waitFor({ timeout: 30000 });
  console.log('PASS existing desktop window reflects an edit to its product HTML');

  await waitIndex('parts-controls--workbench-startup-probe', true);
  await link('parts-controls--workbench-startup-probe').waitFor({ timeout: 30000 });
  await fs.unlink(startupFile);
  await waitIndex('parts-controls--workbench-startup-probe', false);
  await link('parts-controls--workbench-startup-probe').waitFor({ state: 'detached', timeout: 30000 });
  const added = await probeFile('WorkbenchAddedProbe');
  const addedId = 'parts-controls--workbench-added-probe', renamedId = 'parts-controls--workbench-renamed-probe';
  await waitIndex(addedId, true);
  await link(addedId).waitFor({ timeout: 30000 });
  const probePage = await context.newPage();
  await openStory(probePage, addedId);
  const notice = probePage.frameLocator('#storybook-preview-iframe').locator('[data-workbench-product-page-link]');
  await notice.getByRole('link', { name: /打开产品页面/ }).waitFor({ timeout: 30000 });
  await probePage.close();
  const moved = path.join(path.dirname(added), 'WorkbenchRenamedProbe.tsx');
  await fs.rename(added, moved);
  await waitIndex(renamedId, true);
  await waitIndex(addedId, false);
  await link(renamedId).waitFor({ timeout: 30000 });
  await link(addedId).waitFor({ state: 'detached', timeout: 30000 });
  await fs.unlink(moved);
  await waitIndex(renamedId, false);
  await link(renamedId).waitFor({ state: 'detached', timeout: 30000 });
  await openStory(directory, 'component-directory--all');
  await listing.waitFor({ timeout: 30000 });
  assert.equal(await listing.locator('a[href*="workbench-"][href*="-probe"]').count(), 0);
  console.log('PASS startup discovery, live additions, renames and removals update the index and directory, including a fresh visit');
  for (const check of textChecks) if (check.status === 'rejected') throw check.reason;
  console.log('PASS product menu, open style readings, source evidence and offline export update after CSS and TSX edits');
} catch (error) {
  if (log) console.error(log.replace(/\x1b\[[\d;]*m/g, '').split('\n').slice(-16).join('\n'));
  throw error;
} finally {
  await browser?.close();
  if (server?.pid && server.exitCode === null && !server.signalCode) {
    const closed = once(server, 'close');
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/t', '/f'], { windowsHide: true });
    else process.kill(-server.pid, 'SIGTERM');
    await closed;
  }
  if (path.dirname(await fs.realpath(fixture)) === tempRoot) {
    await fs.rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
console.log('Completed isolated Storybook check in ' + Math.round((Date.now() - started) / 1000) + ' s.');
