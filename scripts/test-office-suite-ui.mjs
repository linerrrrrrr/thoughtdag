// Exercise the product shell with the staged desktop SDK and native converter.
// Run after staging the Windows engine. No user canvas, model or container is used.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { startNativeOffice, nativeCatalogDigest } from '../runtime/native-office.mjs';
import managed from '../runtime/managed-documents.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { clickDocumentAction, openDocumentMenu } from './fixtures/node-header-actions.mjs';
import { revealCanvasFile } from './fixtures/canvas-files.mjs';
import { assertDocumentOutline, dropFixtureFiles } from './fixtures/original-file-browser.mjs';

const directory = path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native');
const output = path.resolve('local-tests/office-suite-ui');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'workspace-'));
const formats = ['docx', 'xlsx', 'pptx'];
const report = { platform: process.platform, arch: process.arch, node: process.version, nativeCatalogDigest,
  files: {}, timings: {}, errors: [], unexpectedRequests: [], blockedMenuRequests: 0 };
const timed = async (label, work) => {
  const started = performance.now();
  const result = await work();
  report.timings[label] = Math.round(performance.now() - started);
  console.log('PASS', label, report.timings[label], 'ms');
  return result;
};
let browser, page, server, assets, host;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';

const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
// New nodes schedule a camera move after 100 ms. Wait for a quiet interval
// longer than that delay before taking control of the viewport for a click.
async function waitForPlacement() {
  await page.waitForFunction(async () => {
    const viewport = document.querySelector('.react-flow__viewport');
    if (!viewport) return false;
    const transform = viewport.style.transform;
    await new Promise(resolve => setTimeout(resolve, 180));
    return viewport.isConnected && viewport.style.transform === transform;
  }, null, { timeout: 5000 });
}
async function center(id) {
  await page.evaluate(async id => {
    const { position } = window.__store.getState().nodes.find(n => n.id === id);
    await window.__rf.setViewport({ x: 145 - position.x, y: 110 - position.y, zoom: 1 }, { duration: 0 });
  }, id);
  await node(id).locator('[data-office-document]').waitFor();
}
async function open(id) {
  await center(id);
  await node(id).locator('[data-office-open]').click();
  await node(id).locator('[data-office-ready="true"]').waitFor();
  assert.equal(await node(id).locator('[data-office-dirty="true"]').count(), 0);
}
async function close(id) {
  await center(id);
  await clickDocumentAction(node(id), '[data-office-close]');
  await node(id).locator('[data-office-open]').waitFor();
}
async function download(id, source, format) {
  await center(id);
  const [file] = await Promise.all([page.waitForEvent('download'), clickDocumentAction(node(id), '[data-office-export]')]);
  assert.ok(file.suggestedFilename().endsWith('.' + format));
  const bytes = await readFile(await file.path());
  assert.deepEqual(bytes, source);
  await JSZip.loadAsync(bytes, { checkCRC32: true });
  return bytes;
}

async function typeInto(sample, format, text, reopen) {
  const iframe = page.locator(`[data-office-frame="${sample.attachment}"] > iframe`);
  const native = await iframe.elementHandle();
  const box = await iframe.boundingBox();
  // Hit the title text itself, including after the empty placeholder has been saved and reopened.
  await page.mouse.click(box.x + box.width * (format === 'pptx' ? .5 : .46), box.y + box.height * (format === 'pptx' ? .385 : .58));
  await page.keyboard.press(format === 'xlsx' ? 'Control+Home' : 'Control+End');
  await page.keyboard.type(text, { delay: 12 });
  if (format === 'xlsx') {
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
  }
  await node(sample.id).locator('[data-office-dirty="true"]').waitFor({ timeout: 6500 });
  if (reopen) {
    await page.evaluate(({ id, attachment }) => window.__ui.getState().setReaderNodeId(id, {
      attachmentId: attachment, editDocument: true,
    }), sample);
    const reader = page.locator('[data-reader-body] [data-office-ready="true"]');
    await reader.waitFor();
    const heading = page.locator('[data-reader-heading]');
    const previousWidth = await page.evaluate(() => {
      const ui = window.__ui.getState();
      ui.setReaderWidth(380);
      return ui.readerWidth;
    });
    await page.waitForFunction(() => document.querySelector('[data-reader-docked]')?.offsetWidth === 380);
    const divider = page.locator('[data-reader-resize]');
    const doc = format === 'docx' ? (await native.contentFrame()).childFrames()[0] : undefined;
    if (doc) {
      await doc.evaluate(() => window.editor.zoom(125));
      await doc.locator('#id_horscrollpanel').waitFor({ state: 'visible' });
    }
    await divider.dblclick();
    await page.waitForFunction(() => document.querySelector('[data-reader-docked]')?.offsetWidth > 1000);
    if (doc) {
      await doc.locator('#id_horscrollpanel').waitFor({ state: 'hidden' });
      assert.equal(await doc.evaluate(() => window.DE.getController('ViewTab')._state.zoomValue), 125, 'Keep document zoom');
      await doc.evaluate(() => window.focus());
      const dockWidth = () => page.locator('[data-reader-docked]').evaluate(el => el.offsetWidth);
      const fitted = await dockWidth();
      const edge = await divider.boundingBox();
      const x = edge.x + edge.width / 2;
      await page.mouse.move(x, 300);
      await page.mouse.down();
      await page.mouse.move(x - 48, 300, { steps: 4 });
      assert.ok(Math.abs(fitted - await dockWidth() - 64) < 2, 'A drag starts at the displayed fitted width');
      await page.keyboard.press('Escape');
      await page.locator('[data-reader-resize-overlay]').waitFor({ state: 'detached', timeout: 3000 });
      await page.mouse.up();
      assert.equal(await dockWidth(), fitted, 'Cancelling the drag restores the fitted width');
      await doc.evaluate(() => window.editor.zoom(100));
    }
    await divider.dblclick();
    await page.waitForFunction(() => document.querySelector('[data-reader-docked]')?.offsetWidth === 380);
    assert.ok(await native.evaluate(el => el.isConnected), 'Fitting retains the live editor');
    assert.equal(await reader.getAttribute('data-office-dirty'), 'true');
    assert.equal(await heading.locator('[data-office-overview]').count(), 0, 'Navigation belongs in the document menu');
    await assertControlLayout(heading, format + ' native editor at 380 px', {
      required: ['[data-office-read]', '[data-office-save]', '[data-reader-locate-source]', '[data-document-more]', '[data-material-reader-close]'],
      singleRow: 'button:not(.reader-heading-picker), .reader-heading-identity',
    });
    const menu = await openDocumentMenu(heading);
    await assertControlLayout(menu, format + ' native draft actions', {
      required: ['[data-document-freeze]', '[data-office-export-draft]', '[data-document-original]', '[data-office-settings-entry]', '[data-office-close]'],
    });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok(await heading.locator('[data-document-more]').evaluate(button => button === document.activeElement));
    await page.evaluate(width => window.__ui.getState().setReaderWidth(width), previousWidth);
    const expand = page.locator('[data-reader-expand]');
    const allowExpansion = format === 'xlsx' || format === 'pptx';
    assert.equal(await expand.count(), allowExpansion ? 1 : 0, format + ' reader window controls');
    if (allowExpansion) {
      await expand.click();
      await page.locator('[data-material-reader] [role="dialog"] [data-office-ready="true"]').waitFor();
      await page.locator('[data-reader-dock]').click();
      await page.locator('[data-reader-docked] [data-office-ready="true"]').waitFor();
    }
    await page.locator('[data-material-reader-close]').click();
    await node(sample.id).locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
    assert.ok(await native.evaluate(el => el.isConnected && el.parentElement.matches('[data-office-frame]')));
  }
}

try {
  server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-suite-ui',
    server: { hmr: false, watch: null, open: false }, plugins: [{
      name: 'native-suite-test', enforce: 'pre', configureServer(server) {
        server.middlewares.use((req, res, next) => req.url.startsWith('/api/office/') ? host.handle(req, res, next) : next());
      },
    }] });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  assets = await startNativeOffice(directory, origin);
  host = createOnlyOfficeHost({ dataRoot: root, nativeOrigin: assets.origin, nativeConvert: assets.convert,
    fetchImpl: () => assert.fail('Unexpected external Office transport') });
  await host.start();
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  page = await browser.newPage({ viewport: { width: 1512, height: 970 }, serviceWorkers: 'block' });
  page.on('pageerror', err => { report.errors.push(err.message); console.error(err.message); });
  page.on('response', response => {
    if (response.url().includes('/api/office/') && !response.ok()) {
      const error = 'HTTP ' + response.status() + ' ' + new URL(response.url()).pathname.split('/').at(-1);
      report.errors.push(error);
      console.error(error);
    }
  });
  if (process.env.OFFICE_UI_DEBUG) page.on('console', message => console.log(message.type(), message.text().slice(0, 220)));
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === assets.origin) return route.continue();
    if (url.href === 'https://api.github.com/repos/chenxiachan/thoughtdag' && route.request().method() === 'GET'
        && route.request().frame().url() === origin + '/') {
      report.blockedMenuRequests++;
      return route.abort();
    }
    if (url.origin === origin) {
      if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404, body: '' });
      if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/office/')) return route.continue();
      if (route.request().method() !== 'POST') return route.fulfill({ json: { models: [], providers: [], sessions: [] } });
    }
    report.unexpectedRequests.push(url.origin + url.pathname);
    return route.abort();
  });
  const managedFile = managed.createManagedDocuments(path.join(root, 'workspaces'));
  let failWrite;
  await page.exposeFunction('testOfficeManagedFile', async request => {
    if (request.op === 'write' && failWrite === request.attachmentId) {
      failWrite = undefined;
      throw new Error('Simulated unavailable canvas file');
    }
    return managedFile(request);
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = { managedDocument: request => window.testOfficeManagedFile(request) };
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__rf);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
  });
  const originals = {};
  for (const format of formats) {
    const sample = report.files[format] = await timed('create-' + format, async () => {
      await page.locator('[data-creation-trigger="document"]').click();
      await page.locator(`[data-create-office="${format}"]`).click();
      const ready = await page.waitForFunction(format => {
        const node = window.__store.getState().nodes.find(n => n.data.attachments?.[0]?.name.endsWith('.' + format));
        const file = node?.data.attachments[0];
        return file?.treePath && file.nodeFileRevision && { id: node.id, attachment: file.id, path: file.treePath };
      }, format);
      return ready.jsonValue();
    });
    const blob = await page.evaluate(async id => {
      const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
      return loadDocumentContent(window.__store.getState().nodes.find(n => n.id === id).data.attachments[0]);
    }, sample.id);
    originals[format] = Buffer.from(blob, 'base64');
    await page.evaluate(id => {
      const width = 1050, height = 800;
      // The enlarged fixtures must not cover one another's edges or commands.
      window.__store.setState(state => ({ nodes: state.nodes.map((n, index) => n.id === id
        ? { ...n, position: { x: index * (width + 350), y: 0 }, width, height, style: { ...n.style, width, height } } : n) }));
    }, sample.id);
    await waitForPlacement();
    await timed('open-' + format, () => open(sample.id));
    await timed('selection-outline-' + format, () => assertDocumentOutline(page, sample.id));
    await timed('edit-and-reopen-' + format, () => typeInto(sample, format, 'CanvasTest', true));
    await page.screenshot({ path: path.join(output, 'open-' + format + '.png') });
  }
  assert.equal(await page.locator('[data-office-frame] iframe').count(), 3);
  console.log('PASS three independent document frames survive menu actions and canvas moves');
  await timed('follow-system-theme', async () => {
    const editors = await Promise.all((await page.locator('[data-office-frame] > iframe').elementHandles())
      .map(async frame => (await frame.contentFrame()).childFrames()[0]));
    const previous = await page.evaluate(async () => {
      const { useAppearance } = await import('/src/lib/appearance.ts');
      const { lighting, setLighting } = useAppearance.getState();
      setLighting('system', { persist: false });
      return lighting;
    });
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.locator('html[data-theme="' + colorScheme + '"]').waitFor();
      for (const editor of editors) {
        await editor.locator('body.theme-type-' + colorScheme).waitFor({ state: 'attached', timeout: 4000 });
      }
      assert.equal(await page.locator('[data-office-ready="true"][data-office-dirty="true"]').count(), 3);
    }
    await page.evaluate(async lighting => {
      const { useAppearance } = await import('/src/lib/appearance.ts');
      useAppearance.getState().setLighting(lighting, { persist: false });
    }, previous);
  });

  for (const format of formats) {
    const sample = report.files[format];
    await timed('cancel-close-' + format, async () => {
      await center(sample.id);
      await clickDocumentAction(node(sample.id), '[data-office-close]');
      await page.locator('[data-office-cancel]').click();
      await node(sample.id).locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
    });
    await timed('failed-save-on-close-' + format, async () => {
      const diskPath = await page.evaluate(async id => {
        const { openNodeFile } = await import('/src/lib/node-files.ts');
        const file = window.__store.getState().nodes.find(n => n.id === id).data.attachments[0];
        return (await openNodeFile(window.__projects.getState().activeId, id, file)).path;
      }, sample.id);
      failWrite = sample.attachment;
      await clickDocumentAction(node(sample.id), '[data-office-close]');
      await page.locator('[data-office-confirm-save]').click();
      await node(sample.id).locator('[data-office-document][data-office-saving="false"] [role="alert"]').waitFor({ timeout: 8000 });
      assert.equal(failWrite, undefined);
      assert.equal(await node(sample.id).locator('[data-office-ready="true"][data-office-dirty="true"]').count(), 1);
      assert.deepEqual(await readFile(diskPath), originals[format]);
    });
    await timed('save-' + format, async () => {
      await node(sample.id).locator('[data-office-save]').click();
      await node(sample.id).locator('[data-office-ready="true"][data-office-dirty="false"]').waitFor({ timeout: 12000 });
      const saved = await page.evaluate(async id => {
        const { loadDocumentContent } = await import('/src/lib/attachment-vault.ts');
        const { openNodeFile } = await import('/src/lib/node-files.ts');
        const file = window.__store.getState().nodes.find(n => n.id === id).data.attachments[0];
        const disk = await openNodeFile(window.__projects.getState().activeId, id, file);
        return { content: await loadDocumentContent(file), path: disk.path, text: file.editedText };
      }, sample.id);
      assert.match(saved.text, /CanvasTest/i);
      const bytes = await readFile(saved.path);
      assert.deepEqual(bytes, Buffer.from(saved.content, 'base64'));
      const archive = await JSZip.loadAsync(bytes, { checkCRC32: true });
      const part = { docx: 'word/document.xml', xlsx: 'xl/sharedStrings.xml', pptx: 'ppt/slides/slide1.xml' }[format];
      assert.match(await archive.file(part).async('string'), /CanvasTest/i);
      originals[format] = bytes;
    });
    await timed('html-export-' + format, async () => {
      const result = await page.evaluate(async id => {
        const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
        const { canvasHtmlAssets } = await import('/src/lib/canvas-html-assets.ts');
        const selected = window.__store.getState().nodes.find(n => n.id === id);
        const content = await renderNodeReadingHtml(selected, canvasHtmlAssets(false));
        const doc = new DOMParser().parseFromString(content, 'text/html');
        return { pages: doc.querySelectorAll('[data-pdf-page] img[src^="data:image/"]').length,
          text: doc.body.textContent, frames: doc.querySelectorAll('iframe').length };
      }, sample.id);
      assert.ok(result.pages >= 1);
      assert.match(result.text, /CanvasTest/i);
      assert.equal(result.frames, 0);
    });
    await timed('export-' + format, async () => {
      const bytes = await download(sample.id, originals[format], format);
      await writeFile(path.join(root, 'copy.' + format), bytes);
    });
    await timed('close-' + format, () => close(sample.id));
    await timed('reopen-' + format, () => open(sample.id));
    await timed('discard-' + format, async () => {
      await typeInto(sample, format, 'DiscardThis', false);
      await clickDocumentAction(node(sample.id), '[data-office-close]');
      await page.locator('[data-office-discard]').click();
      await node(sample.id).locator('[data-office-open]').waitFor();
      await open(sample.id);
      await download(sample.id, originals[format], format);
    });
    await close(sample.id);
  }

  await page.evaluate(() => window.__rf.setViewport({ x: -10000, y: 300, zoom: 1 }, { duration: 0 }));
  await dropFixtureFiles(page, formats.map(format => path.join(root, 'copy.' + format)), 720, 320);
  // Batch drop moves the viewport to each newly placed file. Let all three
  // placements finish before positioning the viewport for the first editor.
  for (const format of formats) {
    const id = await page.waitForFunction(format => {
      const node = window.__store.getState().nodes.find(n => n.data.attachments?.[0]?.name === 'copy.' + format);
      return node?.data.attachments[0]?.nodeFileRevision && node.id;
    }, format).then(handle => handle.jsonValue());
    report.files[format].imported = id;
  }
  await waitForPlacement();
  for (const format of formats) {
    const id = report.files[format].imported;
    await timed('import-open-' + format, () => open(id));
    await download(id, originals[format], format);
    await close(id);
  }

  for (const format of formats) {
    const sample = report.files[format];
    await page.locator('[data-project-switcher] [data-canvas-files-entry]').click();
    const panel = page.locator('[data-canvas-files-panel]');
    const file = await revealCanvasFile(panel, sample.path);
    await file.click();
    await panel.locator('.canvas-files-add').click();
    const alias = await page.waitForFunction(sample => window.__store.getState().nodes.find(n =>
      n.id !== sample.id && n.data.attachments?.[0]?.officeFileId === sample.attachment)?.id, sample).then(handle => handle.jsonValue());
    sample.alias = alias;
    if (await panel.isVisible()) await page.keyboard.press('Escape');
    await waitForPlacement();
    await timed('alias-open-' + format, () => open(alias));
    await download(alias, originals[format], format);
    await close(alias);
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.unexpectedRequests, []);
  report.passed = true;
  console.log('PASS full app native suite menu, open, concurrent sessions, export, close, reopen, drop, re-reference');
} finally {
  await page?.screenshot({ path: path.join(output, 'end.png') }).catch(() => {});
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server?.close();
  await host?.close();
  await assets?.close();
  assert.equal(path.dirname(root), output);
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
