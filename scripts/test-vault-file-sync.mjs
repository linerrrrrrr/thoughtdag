// Exercise both new and older local hosts using synthetic documents and a
// private SQLite library. No user profile or canvas is opened by this test.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-vault-sync-'));
const previousMode = process.env.THOUGHTDAG_DISK_STORAGE;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const browser = await chromium.launch({ executablePath, headless: true });

try {
  for (const supportsVault of [true, false]) {
    const dataRoot = path.join(root, supportsVault ? 'new-host' : 'old-host');
    const server = await createTestServer({
      logLevel: 'error', server: { hmr: false, watch: null },
      plugins: [{ name: 'isolated-vault-storage', configureServer(vite) {
        vite.middlewares.use(createBrowserStorage({ dataRoot, database: true }));
      } }],
    });
    let context;
    try {
      await server.listen();
      const origin = new URL(server.resolvedUrls.local[0]).origin;
      context = await browser.newContext({ locale: 'en-US' });
      const requests = [];
      await context.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [] } });
        if (url.pathname === '/__thoughtdag_storage') {
          if (request.method() === 'GET' && !supportsVault) {
            return route.fulfill({ json: { service: 'thoughtdag-local-storage', version: 3 } });
          }
          if (request.method() === 'POST') requests.push(request.postDataJSON());
        }
        return route.continue();
      });
      const page = await context.newPage();
      await page.addInitScript(() => {
        localStorage.setItem('thoughtdag.seeded', 'yes');
        localStorage.setItem('thoughtdag.tutorialDone', '1');
      });
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId, null, { timeout: 30000 });
      const bytes = Buffer.alloc(65536, 42);
      const file = await page.evaluate(async base64 => {
        const disk = await import('/src/lib/disk-storage.ts');
        const { buildContentNode } = await import('/src/lib/content.ts');
        const { openNodeFile } = await import('/src/lib/node-files.ts');
        const { useProjects } = await import('/src/store/projects.ts');
        const attachment = { id: 'synthetic-pdf', name: 'synthetic.pdf', type: 'application/pdf',
          size: 65536, content: '', contentInVault: true };
        await disk.set('att-content:synthetic-pdf', base64);
        const node = buildContentNode('markdown', { x: 0, y: 0 });
        node.data.question = 'Synthetic file sync';
        node.data.attachments = [attachment];
        const store = window.__store.getState();
        store.setNodes([...store.nodes, node]);
        return openNodeFile(useProjects.getState().activeId, node.id, attachment);
      }, bytes.toString('base64'));
      assert.deepEqual(await readFile(file.path), bytes);
      const documentRequests = requests.filter(request => request.op === 'document' && request.request?.attachmentId === 'synthetic-pdf');
      if (supportsVault) {
        assert.ok(documentRequests.some(request => request.request.op === 'ensureVault' && request.request.vaultKey === 'att-content:synthetic-pdf'));
        assert.ok(!documentRequests.some(request => request.request.op === 'ensure'));
        assert.ok(!requests.some(request => request.op === 'get' && request.key === 'att-content:synthetic-pdf'));
      } else {
        assert.ok(documentRequests.some(request => request.request.op === 'ensure'), 'older hosts use the existing renderer transfer');
        assert.ok(requests.some(request => request.op === 'get' && request.key === 'att-content:synthetic-pdf'));
      }
    } finally {
      await context?.close();
      await server.close();
    }
  }
  console.log('PASS stored document synchronization and fallback to older local hosts');
} finally {
  await browser.close();
  if (previousMode === undefined) delete process.env.THOUGHTDAG_DISK_STORAGE;
  else process.env.THOUGHTDAG_DISK_STORAGE = previousMode;
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  await rm(root, { recursive: true, force: true });
}
