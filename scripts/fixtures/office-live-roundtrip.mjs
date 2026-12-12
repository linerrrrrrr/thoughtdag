// Real browser, real deployment and the production canvas file store.
// Each save must retain all earlier edits in the same working file.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import managed from '../../runtime/managed-documents.cjs';
import { validateOfficePackage } from '../../runtime/onlyoffice-service.mjs';
import { editNativeOrServer, finishEditor } from './office-dual-editor.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const contentParts = {
  docx: ['word/document.xml'], xlsx: ['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'], pptx: ['ppt/slides/slide1.xml'],
};
async function verify(format, bytes, markers) {
  validateOfficePackage(bytes, format);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const text = (await Promise.all(contentParts[format].map(file => zip.file(file)?.async('string'))))
    .join(' ').replace(/<[^>]+>/g, '');
  for (const marker of markers) assert.ok(text.includes(marker), 'Missing ' + marker + ' in ' + format + ' content');
  if (format === 'xlsx') {
    const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
    for (const [i] of markers.entries()) assert.ok(sheet.includes('r="' + 'ABC'[i] + '1"'), 'Missing expected cell');
  }
}

export async function roundtrip({ folder, origin, assets, request, report, serverOnly = false }) {
  const root = path.join(folder, 'workspaces');
  await mkdir(root, { recursive: true });
  const workspace = managed.createManagedDocuments(root);
  const namespace = randomUUID();
  const files = {};
  const formats = Object.keys(contentParts);
  for (const format of formats) {
    const name = 'Roundtrip.' + format;
    const key = { namespace, canvasId: 'suite', nodeId: 'node-' + format, attachmentId: 'file-' + format, name };
    const source = await readFile(path.join(assets, 'native-office/converter/empty/en-US/new.' + format));
    const state = await workspace({ ...key, op: 'ensure', base64: source.toString('base64') });
    assert.equal(state.revision, digest(source));
    assert.ok(state.officeFileId && state.relativePath);
    files[format] = { key, state, markers: [] };
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH
    || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: [
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ] });
  report.browser = browser.version();
  report.steps = [];
  report.externalRequests = 0;
  report.faults = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname) || !/^https?:$/.test(url.protocol)) return route.continue();
    report.externalRequests++;
    return route.abort();
  });
  let page;
  try {
    const rounds = serverOnly ? [['server', 'First001'], ['server', 'Second02']]
      : [['local', 'First001'], ['server', 'Second02'], ['local', 'Round003']];
    for (const [mode, marker] of rounds) {
      const runtime = await request('runtime');
      assert.equal(runtime.editors.length, 0);
      if (!report.steps.length) assert.equal(runtime.mode, 'local');
      if (runtime.mode !== mode) assert.equal((await request('runtime', { mode })).mode, mode);
      for (const format of formats) {
        const { key, state, markers } = files[format];
        const step = { mode, format, marker, relativePath: state.relativePath, id: state.officeFileId };
        report.steps.push(step);
        console.log('Opening', mode, format);
        const before = await workspace({ ...key, op: 'read' });
        const onDisk = await readFile(state.path);
        assert.equal(state.revision, before.revision);
        assert.equal(state.officeFileId, before.officeFileId);
        assert.equal(state.path, before.path);
        assert.equal(digest(onDisk), state.revision);
        await verify(format, onDisk, markers);
        step.before = before.revision;
        page = await context.newPage();
        page.on('pageerror', error => report.faults.push({ mode, format, error: error.name }));
        page.on('response', r => {
          if (r.status() >= 400) report.faults.push({ mode, format, status: r.status(), type: r.request().resourceType() });
        });
        await page.goto(origin);
        const remote = await page.evaluate(input => window.office.openOfficeDocument(input), {
          name: key.name, mode: 'edit', lang: 'zh-CN', content: before.base64,
          scope: { namespace, projectId: key.canvasId, nodeId: key.nodeId, attachmentId: key.attachmentId, fileId: state.officeFileId },
        });
        assert.equal(!!remote.native, mode === 'local');
        assert.equal(remote.baseRevision, before.revision);
        await assert.rejects(request('runtime', { mode: mode === 'local' ? 'server' : 'local' }), /office_editors_open/);
        step.switchBlocked = true;
        const { snapshot, events, timings } = await editNativeOrServer({ page, format, remote, marker, previous: markers });
        Object.assign(step, { events, timings });
        const content = Buffer.from(snapshot.content, 'base64');
        assert.equal(digest(await readFile(state.path)), before.revision, 'Unpublished snapshot changed the working file');
        markers.push(marker);
        await verify(format, content, markers);
        const saved = await workspace({ ...key, op: 'write', expectedRevision: before.revision, base64: snapshot.content });
        assert.equal(saved.revision, snapshot.draftRevision);
        assert.equal(saved.path, state.path);
        assert.equal(saved.officeFileId, state.officeFileId);
        assert.equal(digest(await readFile(state.path)), saved.revision);
        await finishEditor({ page, remote, snapshot });
        await page.close();
        page = undefined;
        step.after = saved.revision;
        step.verified = [...markers];
        files[format].state = saved;
        console.log('PASS', mode, format, markers.join(','));
      }
    }
    if (serverOnly) await request('runtime', { mode: 'local' });
    const runtime = await request('runtime');
    assert.equal(runtime.mode, 'local');
    assert.equal(runtime.editors.length, 0);
    for (const [format, { state, markers }] of Object.entries(files)) {
      await verify(format, await readFile(state.path), markers);
      assert.equal(markers.length, rounds.length);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(folder, 'failure.png'), timeout: 4000 }).catch(() => {});
      report.editor = await page.evaluate(() => {
        const active = window.activeOffice;
        if (!active) return;
        const { ready, pending, edits, sent, error } = active;
        return { ready, pending, edits, sent, error };
      }).catch(() => undefined);
    }
    throw error;
  } finally { await browser.close(); }
}
