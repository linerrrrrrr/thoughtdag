// Compare the same viewport traversal and first edit in an isolated product canvas.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { measureCanvasPanEdit } from './measure-canvas-pan-edit.mjs';
import { compareCanvasPerfReports, createCanvasPerfReport, MIN_CANVAS_PERF_RUNS } from './canvas-perf-report.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, output: { type: 'string' }, runs: { type: 'string' }, project: { type: 'string' },
} });
const projectRoot = resolve(values.project ?? root);
assert.ok(existsSync(join(projectRoot, 'vite.config.ts')), 'Expected a ThoughtDAG source checkout: ' + projectRoot);
const runs = Number(values.runs ?? MIN_CANVAS_PERF_RUNS);
assert.ok(Number.isSafeInteger(runs) && runs >= MIN_CANVAS_PERF_RUNS, 'Expected at least ' + MIN_CANVAS_PERF_RUNS + ' measured runs');
const recordedAt = new Date().toISOString();
const output = resolve(values.output ?? join(root, 'local-tests/canvas-perf', recordedAt.replaceAll(':', '-') + '.json'));
assert.ok(!existsSync(output), 'Report already exists. Choose a fresh --output path: ' + output);
const baselineText = values.baseline === undefined ? undefined : await readFile(values.baseline, 'utf8');
const baseline = baselineText === undefined ? undefined : JSON.parse(baselineText);
const viewport = { width: 1680, height: 1000 };
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath && existsSync(executablePath), 'Set CHROME_PATH to an installed Chromium browser.');

function revision() {
  const git = args => execFileSync('git', ['-c', 'safe.directory=' + projectRoot.replaceAll('\\', '/'), ...args],
    { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return { commit: git(['rev-parse', 'HEAD']), dirty: Boolean(git(['status', '--porcelain'])) };
  } catch {
    return null;
  }
}

async function measureRound(page) {
  let timer;
  try {
    // A blocked renderer can leave page.evaluate pending beyond Playwright's locator timeout.
    return await Promise.race([measureCanvasPanEdit(page), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Canvas measurement exceeded two minutes')), 120000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ root: projectRoot, cacheDir: 'node_modules/.vite-canvas-perf',
  logLevel: 'error', server: { hmr: false, watch: null, open: false,
    // A reference checkout may share this checkout's dependency directory.
    // Both runs must load the same fonts instead of measuring a fallback face.
    fs: { allow: [root, projectRoot] } } });
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN',
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [], writes = [];
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + url.pathname);
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    if (url.origin === origin && ['GET', 'HEAD'].includes(request.method())) return route.continue();
    return route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => { errors.push(error.message); console.error('Page error:', error.message); });
  await page.goto(origin, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 0, 'Expected fresh browser storage');

  const scenarioSource = await readFile(new URL('./measure-canvas-pan-edit.mjs', import.meta.url), 'utf8');
  const processors = cpus();
  const environment = { browserVersion: browser.version(), platform: process.platform + ' ' + release(),
    arch: process.arch, cpuModel: processors[0].model.trim(), logicalCpus: processors.length, viewport, appMode: 'vite-dev/headless',
    nodeVersion: process.version, playwrightVersion: createRequire(import.meta.url)('playwright-core/package.json').version,
    scenarioHash: createHash('sha256').update(scenarioSource.replaceAll('\r\n', '\n')).digest('hex') };
  const source = revision();
  console.log('Warming up canvas…');
  await measureRound(page);
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const sample = await measureRound(page);
    samples.push(sample);
    console.log('Run %d/%d | pan P95 %s ms | resume input %s ms', i + 1, runs,
      sample.panFrameP95Ms.toFixed(1), sample.resumeInputMs.toFixed(1));
  }
  assert.deepEqual(errors, [], 'Uncaught page errors');
  assert.deepEqual(writes, [], 'Editing and panning must not send a network write');
  const report = { ...createCanvasPerfReport(environment, samples), recordedAt, source };
  if (baseline !== undefined) {
    report.comparison = { baselineSha256: createHash('sha256').update(baselineText).digest('hex'),
      ...compareCanvasPerfReports(baseline, report) };
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log('Report:', output);
  console.table(report.summary);
  if (report.comparison) {
    const comparison = report.comparison;
    console.table(comparison.metrics);
    console.log('Comparison:', comparison.status);
    if (comparison.status !== 'pass') process.exitCode = comparison.status === 'regression' ? 1 : 2;
  }
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
