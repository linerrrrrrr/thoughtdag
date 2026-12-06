import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const source = '# Field notes\n\nA **Markdown** paragraph.\n';
const savedNode = {
  id: 'original-id', type: 'thought', position: { x: 32, y: 40 }, width: 480,
  data: { stepKind: 'note', detailLevel: 'full', question: source, displayName: 'Field notes', response: '', responses: [],
    responseIndex: 0, highlights: [], highlightMode: 'tag', tokenCount: 8, attachments: [],
    excludedAttachmentIds: [], includedAttachmentIds: [] },
};
const legacy = { nodes: [savedNode], edges: [], name: 'Markdown migration' };

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath, headless: true });
  const origin = server.resolvedUrls.local[0];
  const context = await browser.newContext();
  await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  const page = await context.newPage();
  await page.goto(new URL('design-system.html', origin).href);
  await page.evaluate(async graph => {
    const { set } = await import('/src/lib/disk-storage.ts');
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    const projects = ['original', 'unopened'].map(id => ({ id, name: id, createdAt: 1, updatedAt: 1 }));
    await set('thoughtdag:projects', { activeId: 'original', projects });
    for (const { id } of projects) {
      await set('thoughtdag:project:' + id, JSON.stringify({ state: graph, version: 1 }));
    }
  }, legacy);
  await page.goto(origin);
  const card = page.locator('.react-flow__node[data-id="original-id"] .material-markdown');
  await card.waitFor();
  const input = card.locator('[data-markdown-editor] textarea');
  for (const draft of ['An unsaved older draft', '']) {
    await page.evaluate(value => window.__ui.getState().setDraft('note:["original","original-id"]', value, true), draft);
    await card.locator('[data-markdown-edit-surface]').press('Enter');
    assert.equal(await input.inputValue(), draft);
    await input.press('Escape');
  }
  console.log('PASS legacy draft keys restore text and intentionally empty drafts');

  const edited = source + '\nSaved after upgrade.';
  await card.locator('[data-markdown-edit-surface]').press('Enter');
  await input.fill(edited);
  await card.locator('[data-editor-action="save"]').click();
  const saved = await page.evaluate(async () => {
    const { flushLocalSaves } = await import('/src/lib/persistence.ts');
    const { get } = await import('/src/lib/disk-storage.ts');
    await flushLocalSaves();
    const raw = await get('thoughtdag:project:original');
    return (typeof raw === 'string' ? JSON.parse(raw) : raw).state.nodes[0];
  });
  assert.equal(saved.data.stepKind, 'markdown');
  assert.equal(saved.data.question, edited);
  assert.equal(saved.id, savedNode.id);
  console.log('PASS saving an edited legacy node persists the canonical type on the original canvas');

  const migrated = await page.evaluate(async graph => {
    const { readStoredCanvas } = await import('/src/lib/canvas-library-files.ts');
    const { canvasLibraryPreview } = await import('/src/lib/canvas-library-preview.ts');
    const { importNativeCanvas, buildCanvasBackup, nodesToMarkdown } = await import('/src/lib/export.ts');
    const { instantiateParadigm } = await import('/src/lib/paradigm.ts');
    const stored = await readStoredCanvas('unopened');
    const original = window.__store.getState().nodes[0];
    const importFile = payload => importNativeCanvas(new File([JSON.stringify(payload)], 'old.thoughtdag.json'), { quiet: true });
    const legacyImport = await importFile(graph);
    const imported = window.__store.getState();
    const backup = await buildCanvasBackup({ id: null, name: graph.name }, imported);
    const currentImport = await importFile(backup);
    const roundTrip = window.__store.getState().nodes[0];
    return {
      legacyImport, currentImport, libraryKind: canvasLibraryPreview(stored.nodes, stored.edges).cards[0].kind,
      kinds: [original, stored.nodes[0], imported.nodes[0], backup.nodes[0], roundTrip,
        instantiateParadigm(graph.nodes, graph.edges).nodes[0]].map(n => n.data.stepKind),
      roundTrip, exportedText: nodesToMarkdown([roundTrip], 'Selection'),
      multiNodeText: nodesToMarkdown([{ ...roundTrip, data: { ...roundTrip.data, question: 'Last paragraph' } }, roundTrip], 'Selection'),
      withAttachment: nodesToMarkdown([{ ...roundTrip, data: { ...roundTrip.data, attachments: [{ name: 'source.pdf' }] } }], 'Selection'),
    };
  }, legacy);
  assert.equal(migrated.legacyImport, 'imported');
  assert.equal(migrated.currentImport, 'imported');
  assert.equal(migrated.libraryKind, 'material');
  assert.deepEqual(migrated.kinds, Array(6).fill('markdown'));
  assert.equal(migrated.roundTrip.id, savedNode.id);
  assert.deepEqual(migrated.roundTrip.position, savedNode.position);
  assert.equal(migrated.roundTrip.width, savedNode.width);
  assert.equal(migrated.roundTrip.data.question, source);
  assert.equal(migrated.roundTrip.data.displayName, savedNode.data.displayName);
  assert.ok(migrated.exportedText.endsWith(source), 'The Markdown export contains the original body');
  assert.doesNotMatch(migrated.exportedText, /## Q:|\(no response\)/);
  assert.ok(migrated.multiNodeText.includes('Last paragraph\n\n---\n\n' + source), 'The separator must not turn the preceding paragraph into a heading');
  assert.ok(migrated.withAttachment.includes(source) && migrated.withAttachment.endsWith('source.pdf'));
  console.log('PASS stored canvas, unopened library preview, legacy/current JSON round trip, Markdown export and paradigm');

  await page.locator('.react-flow__pane').evaluate((pane, body) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([body], 'source.md', { type: 'text/markdown' }));
    pane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: 450, clientY: 250 }));
  }, source);
  await page.waitForFunction(() => window.__store.getState().nodes.some(node =>
    node.data.stepKind === 'file' && node.data.attachments?.some(attachment => attachment.name === 'source.md')));
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.filter(node => node.data.stepKind === 'markdown').length), 1);
  console.log('PASS dropping a .md file keeps its filename and attachment on a separate file node');

  const viewer = await context.newPage();
  const payload = deflateRawSync(JSON.stringify(legacy)).toString('base64url');
  await viewer.goto(origin + '#view=' + payload);
  await viewer.locator('.react-flow__node[data-id="original-id"] .material-markdown').waitFor();
  assert.equal(await viewer.evaluate(() => window.__store.getState().nodes[0].data.question), source);
  console.log('PASS legacy read-only link opens the original Markdown node');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
