// Loopback only. Fixtures generate their own PDF and never invoke installed tools.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { createPdfExtractHandler } from '../runtime/pdf-extract.mjs';

const base64 = Buffer.from('synthetic input').toString('base64');
const empty = { text: '', numPages: 0 };
const noPages = () => ({ promise: Promise.resolve({ numPages: 0 }), async destroy() {} });

async function proxy(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-pdf-'));
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.post('/api/pdf-extract', createPdfExtractHandler({
    tempRoot: () => root, runPoppler: null, ...options,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  async function post(body, status = 200) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/pdf-extract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    assert.match(response.headers.get('Content-Type'), /^application\/json/);
    return response.json();
  }
  return { post, root };
}

test('missing input is rejected before opening a document or creating files', async t => {
  const opened = t.mock.fn(noPages);
  const { post, root } = await proxy(t, { openDocument: opened });
  for (const body of [{}, { base64: '' }, { base64: null }]) {
    assert.deepEqual(await post(body, 400), { error: 'Missing base64 field' });
  }
  assert.equal(opened.mock.callCount(), 0);
  assert.deepEqual(await readdir(root), []);
});

test('real multi-page text survives unavailable and explicitly disabled rendering', async t => {
  const pdf = await PDFDocument.create();
  for (const label of ['First page', 'Last page']) pdf.addPage([200, 150]).drawText(label, { x: 10, y: 90 });
  const input = Buffer.from(await pdf.save()).toString('base64');
  const text = { text: 'First page\n\nLast page', numPages: 2 };
  const unavailable = await proxy(t);
  for (const body of [{ base64: input }, { base64: input, renderImages: false }]) {
    assert.deepEqual(await unavailable.post(body), { ...text, imagesUnavailable: true });
  }
  const runPoppler = t.mock.fn();
  const available = await proxy(t, { runPoppler });
  assert.deepEqual(await available.post({ base64: input, renderImages: false }), text);
  assert.equal(runPoppler.mock.callCount(), 0);
  assert.deepEqual(await readdir(available.root), []);
});

test('unreadable pages keep their place, yield to other work, and release the task before rendering', async t => {
  const events = [];
  const openDocument = ({ data, verbosity }) => {
    events.push([Buffer.from(data).toString(), verbosity]);
    return {
      promise: Promise.resolve({
        numPages: 3,
        async getPage(n) {
          events.push('page ' + n);
          setImmediate(() => events.push('tick ' + n));
          if (n === 2) throw new Error('page failed');
          return {
            async getTextContent() { return { items: [{ str: 'Page' }, { str: String(n) }] }; },
            cleanup() { events.push('cleanup ' + n); },
          };
        },
      }),
      async destroy() {
        await new Promise(resolve => setImmediate(resolve));
        events.push('destroy');
      },
    };
  };
  const { post, root } = await proxy(t, { openDocument, runPoppler: async () => events.push('render') });
  assert.deepEqual(await post({ base64 }), { text: 'Page 1\n\n\n\nPage 3', numPages: 3 });
  assert.deepEqual(events, [['synthetic input', 0], 'page 1', 'cleanup 1', 'tick 1', 'page 2', 'tick 2',
    'page 3', 'cleanup 3', 'tick 3', 'destroy', 'render']);
  assert.deepEqual(await readdir(root), []);
});

test('rendering uses private directories, clamped DPI, and sorted matching image files only', async t => {
  const calls = [];
  async function runPoppler(command, args, options) {
    const [, , , input, prefix] = args;
    calls.push({ command, args, options, data: await readFile(input, 'utf8') });
    await writeFile(prefix + '-02.png', 'two');
    await writeFile(prefix + '-01.png', 'one');
    await writeFile(prefix + '-03.txt', 'ignored');
    await writeFile(path.join(path.dirname(prefix), 'other.png'), 'ignored');
  }
  const { post, root } = await proxy(t, { openDocument: noPages, runPoppler });
  const cases = [[undefined, 150], [0, 150], ['bad', 150], [-5, 72], ['111.8', 112], [301, 300]];
  await Promise.all(cases.map(async ([dpi, expected]) => {
    const content = Buffer.from('expected dpi: ' + expected).toString('base64');
    assert.deepEqual(await post({ base64: content, dpi }), { ...empty, images: ['b25l', 'dHdv'] });
  }));
  assert.equal(new Set(calls.map(c => c.args[3])).size, cases.length);
  for (const { command, args, options, data } of calls) {
    const dir = path.dirname(args[3]);
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^pdf-/);
    assert.equal(data, 'expected dpi: ' + args[2]);
    assert.equal(command, 'pdftoppm');
    assert.deepEqual(args, ['-png', '-r', args[2], path.join(dir, 'input.pdf'), path.join(dir, 'page')]);
    assert.deepEqual(options, { timeout: 60000, windowsHide: true });
  }
  assert.deepEqual(await readdir(root), []);
});

test('a rejected PDF still destroys the task and can return rendered pages', async t => {
  const destroy = t.mock.fn(async () => {});
  const { post, root } = await proxy(t, {
    openDocument: () => ({ promise: Promise.reject(new Error('invalid PDF')), destroy }),
    runPoppler: async (_, args) => writeFile(args[4] + '-1.png', 'one'),
  });
  assert.deepEqual(await post({ base64 }), { ...empty, images: ['b25l'] });
  assert.equal(destroy.mock.callCount(), 1);
  assert.deepEqual(await readdir(root), []);
});

test('renderer and file failures keep successful results and remove temporary files', async t => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 150]).drawText('Kept text', { x: 10, y: 90 });
  const input = Buffer.from(await pdf.save()).toString('base64');
  const text = { text: 'Kept text', numPages: 1 };
  for (const failure of ['process', 'read']) {
    const { post, root } = await proxy(t, {
      async runPoppler(_, args) {
        await writeFile(args[4] + '-1.png', 'one');
        if (failure === 'process') throw new Error('failed');
        await mkdir(args[4] + '-2.png');
      },
    });
    assert.deepEqual(await post({ base64: input }), failure === 'process' ? text : { ...text, images: ['b25l'] });
    assert.deepEqual(await readdir(root), []);
  }
});

test('a locked temporary directory does not replace a successful response with an error', async t => {
  let owned;
  const { post, root } = await proxy(t, {
    openDocument: noPages,
    async runPoppler(_, args) {
      owned = path.dirname(args[3]);
      await writeFile(args[4] + '-1.png', 'one');
    },
  });
  const original = fs.rm;
  const attempts = [];
  const cleanup = t.mock.method(fs, 'rm', async (dir, options) => {
    if (dir !== owned) return original(dir, options);
    attempts.push(options);
    throw new Error('directory in use');
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await post({ base64 }), { ...empty, images: ['b25l'] });
    assert.equal(path.dirname(owned), root);
    assert.deepEqual(attempts, [{ recursive: true, force: true }]);
    assert.deepEqual(await readdir(root), [path.basename(owned)]);
  } finally {
    cleanup.mock.restore();
    syncBuiltinESMExports();
  }
});

test('failure to allocate temporary storage is recoverable', async t => {
  const runPoppler = t.mock.fn();
  const { post } = await proxy(t, {
    openDocument: noPages, runPoppler, tempRoot() { throw new Error('unavailable'); },
  });
  assert.deepEqual(await post({ base64 }), empty);
  assert.equal(runPoppler.mock.callCount(), 0);
});

test('task disposal errors reach the client as a 500 and stop image rendering', async t => {
  const runPoppler = t.mock.fn();
  const { post, root } = await proxy(t, {
    openDocument: () => ({ ...noPages(), async destroy() { throw new Error('dispose failed'); } }),
    runPoppler,
  });
  assert.deepEqual(await post({ base64 }, 500), { error: 'dispose failed' });
  assert.equal(runPoppler.mock.callCount(), 0);
  assert.deepEqual(await readdir(root), []);
});
