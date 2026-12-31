// Exercise the public demo CLI, with two disposable projects and no live profile.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { initializeProjectDatabase, localStorageContext, withLibrary } from '../runtime/browser-storage.cjs';
import { encodeStoredValue } from '../src/lib/disk-storage.ts';
import { contentHeightKey } from '../src/lib/node-content-height.ts';
import { launchDemoBrowser } from './canvas-demo/verify.mjs';

const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, 'td-preview-'));
const env = { ...process.env, THOUGHTDAG_DISK_STORAGE: '1' };
for (const key of ['THOUGHTDAG_HOME', 'THOUGHTDAG_DEMO_PORT', 'THOUGHTDAG_DEMO_RESUME']) delete env[key];
const cli = 'scripts/canvas-demo/render.mjs';
const comparison = 'scripts/canvas-demo/scrollbars.json';
const run = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args], {
  env, windowsHide: true,
})).stdout);

async function checkout(name) {
  const project = join(root, name);
  for (const file of ['runtime/project-storage.cjs', 'src/lib/overview-canvases.ts']) {
    const target = join(project, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, 'throw Error("Do not execute the source project")');
  }
  await initializeProjectDatabase(join(project, 'local-data/data'));
  return ['--source-project', project, '--fallback', 'conversation', comparison];
}

async function checkScrollEdges(url) {
  const browser = await launchDemoBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('status').hidden);
    const frame = page.frames().find(f => f.url().endsWith('/canvas.html'));
    const targets = ['.conversation-split-answer', '.branch-log'].map(s => '[data-id="walk"] ' + s);
    const options = page.locator('#options button');
    const hover = async (i, offset, expected) => {
      const box = await frame.locator(targets[i]).first().boundingBox();
      await page.mouse.move(box.x + box.width - (offset ?? box.width / 2), box.y + box.height / 2);
      const result = await frame.evaluate(async selectors => {
        await new Promise(requestAnimationFrame);
        return selectors.map(selector => {
          const el = document.querySelector(selector);
          if (el.scrollHeight <= el.clientHeight) throw Error('Expected a scrollable sample');
          return getComputedStyle(el).getPropertyValue('--node-scroll-thumb').trim() !== 'transparent';
        });
      }, targets);
      assert.deepEqual(result, expected, targets[i] + ' at ' + (offset ?? 'center'));
    };
    assert.equal(await options.last().getAttribute('aria-pressed'), 'true');
    await hover(0, undefined, [false, false]);
    await hover(0, 22, [true, false]);
    await options.first().click();
    await hover(1, undefined, [true, true]);
    await options.last().click();
    for (const i of [0, 1]) {
      await hover(i, undefined, [false, false]);
      const top = await frame.locator(targets[i]).first().evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, top > 0 ? -80 : 80);
      await frame.waitForFunction(([selector, before]) => document.querySelector(selector).scrollTop !== before, [targets[i], top]);
      await hover(i, 26, [false, false]);
      await hover(i, 22, [i === 0, i === 1]);
      await hover(i, -3, [false, false]);
    }
    await options.nth(1).click();
    await hover(0, undefined, [true, false]);
    await hover(1, undefined, [false, true]);
    await hover(1, 22, [false, true]);
    assert.equal(await frame.locator('[data-demo-scrollbar]').count(), 0);
    console.log('PASS edge preview reveals only the nearest scroller and returns to independent product hover');
  } finally {
    await browser.close();
  }
}

let server;
try {
  const selected = await checkout('selected'), other = await checkout('other');
  const preflight = await run(...selected, '--inspect');
  assert.equal(preflight.storage, 'sqlite');
  assert.equal(preflight.source, 'fallback');
  await assert.rejects(run('--source-project', selected[1], '--require-saved', '--inspect'), /没有示例清单/);
  server = spawn(process.execPath, [cli, ...selected, '--live'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: server.stdout });
  const url = await new Promise((resolve, reject) => {
    lines.on('line', line => { if (line.startsWith('http://127.0.0.1:')) resolve(line); });
    server.once('error', reject);
    server.once('exit', code => reject(new Error('Preview exited before startup: ' + code)));
  });
  const verify = args => run(...args, '--verify', url);
  const { rendered } = await verify(selected);
  assert.equal(rendered.width, 800);
  assert.ok(Math.abs(rendered.height - 494.42719) < 0.001);
  assert.equal(rendered.childWidth, rendered.width);
  assert.equal(rendered.sideWidth, 320);
  await assert.rejects(verify(other), /不一致/);
  console.log('PASS live preview measures default cards and rejects a different project with the same empty list');
  await checkScrollEdges(url);

  const id = randomUUID(), dataRoot = join(selected[1], 'local-data/data');
  const data = { question: 'private-' + id, response: 'test', responses: ['test'], responseIndex: 0, attachments: [],
    highlights: [], detailLevel: 'full', isEditing: false, isCollapsed: false, tokenCount: 1 };
  data.contentHeightIntent = { content: contentHeightKey(data), height: 332 };
  const node = { id, type: 'thought', position: { x: 110, y: 215 }, width: 716, height: 332, data };
  const scene = { graph: { nodes: [node], edges: [] }, center: { x: 468, y: 381, zoom: 0.75 } };
  await withLibrary(dataRoot, localStorageContext(dataRoot), true, async (_, db) => {
    await db.records.set('kv', 'thoughtdag:overview-canvas:v1:' + id, encodeStoredValue(scene));
    await db.records.set('kv', 'thoughtdag:overview-canvases:v1', encodeStoredValue({ items: [{ id, name: id }] }));
  });
  const modified = async () => (await stat(join(dataRoot, 'thoughtdag.sqlite'), { bigint: true })).mtimeNs;
  const before = await modified();
  const saved = await verify(selected);
  assert.equal(saved.source, 'overview');
  assert.equal(saved.rendered.view, 'saved');
  assert.equal(saved.rendered.zoom, scene.center.zoom);
  assert.equal(saved.rendered.measuredNodes, 1);
  assert.ok(!JSON.stringify(saved).includes(id));
  assert.equal(await modified(), before);
  console.log('PASS saved scene replaces the fallback, keeps the original view and dimensions, and stays read-only');
} finally {
  if (server?.pid && server.exitCode == null && !server.signalCode) {
    const closed = once(server, 'exit');
    server.kill();
    await closed;
  }
  assert.equal(dirname(await realpath(root)), parent);
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
