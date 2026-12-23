import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, truncate, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { createLocalFiles, nativePath } = require('../runtime/local-files.cjs');
const compiled = await build({ entryPoints: ['src/lib/local-target.ts'], bundle: true, format: 'esm', platform: 'node', write: false });
const { localTargetOf, localFileHref, safeMarkdownUrl, basenameOf } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

// Simulate host failures and process lifetimes without launching a user's apps.
function hostRuntime(platform, filesystem = {}) {
  const calls = [], timers = new Map();
  const state = { launch: 'running', code: 0, stderr: '', error: new Error('Shell unavailable') };
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../runtime/local-files.cjs', import.meta.url), 'utf8'), {
    module, Buffer, TextDecoder, process: { platform, env: { SystemRoot: 'C:\\Windows' } },
    setTimeout(callback, ms) { const id = {}; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    require: name => name === 'node:path' ? (platform === 'win32' ? path.win32 : path.posix)
      : name === 'node:fs/promises' ? { stat: async () => ({ isDirectory: () => false, isFile: () => true, size: 8 }), ...filesystem }
        : name === 'node:child_process' ? {
          spawn(command, args, options) {
            if (state.launch === 'throw') throw state.error;
            const call = { command, args: Array.from(args), options };
            calls.push(call);
            const child = new EventEmitter();
            child.stderr = new EventEmitter();
            child.stderr.destroy = () => { call.stderrClosed = true; };
            child.stderr.unref = () => { call.stderrUnreferenced = true; };
            child.unref = () => { call.unreferenced = true; };
            child.kill = () => { call.killed = true; };
            queueMicrotask(() => {
              if (state.launch === 'error') return child.emit('error', state.error);
              child.emit('spawn');
              if (state.stderr) child.stderr.emit('data', Buffer.from(state.stderr));
              if (state.launch === 'exit') { child.emit('exit', state.code); child.emit('close', state.code); }
            });
            return child;
          },
        } : name.startsWith('./') ? require(fileURLToPath(new URL('../runtime/' + name.slice(2), import.meta.url))) : require(name),
  });
  return { ...module.exports, calls, state, timers };
}

async function settled(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve('unsettled'), 100); })]);
  } finally { clearTimeout(timer); }
}

assert.deepEqual(localTargetOf('C:\\work\\file.ts:12:4'), { path: 'C:/work/file.ts', line: 12, column: 4 });
assert.deepEqual(localTargetOf('/C:/work/中文 文件.ts#L8'), { path: 'C:/work/中文 文件.ts', line: 8 });
assert.deepEqual(localTargetOf('file:///D:/work/file.ts#L9C3'), { path: 'D:/work/file.ts', line: 9, column: 3 });
assert.deepEqual(localTargetOf('./src/../hello.ts:3', 'D:\\work\\app'), { path: 'D:/work/app/hello.ts', line: 3 });
assert.deepEqual(localTargetOf('../hello.ts#L4-L9', '/home/work/app'), { path: '/home/work/hello.ts', line: 4 });
assert.equal(basenameOf('C:\\work\\hello.ts'), 'hello.ts');
for (const value of ['https://example.com/a.ts', 'mailto:a@b.test', '//server/share', 'file://server/share', 'javascript:alert(1)', 'data:text/html,a', '\\\\server\\share', 'C:/x\u0000']) assert.equal(localTargetOf(value), null, value);
assert.equal(localTargetOf('src/file.ts'), null);
assert.equal(safeMarkdownUrl('javascript:alert(1)'), '');
assert.equal(safeMarkdownUrl('command:anything'), '');
for (const target of [{ path: 'C:/work/中文 文件.pdf' }, { path: '/tmp/100% #done?.txt', line: 12, column: 4 }, { path: '~/docs/a.pdf' }]) {
  assert.deepEqual(localTargetOf(localFileHref(target)), target);
}
assert.match(localFileHref({ path: 'C:/work/a.zip' }), /^file:\/\/\/C:\//);
console.log('PASS local references preserve cwd, Windows paths, Unicode, and source locations; unsafe schemes rejected');

const dir = await mkdtemp(path.join(tmpdir(), 'td-local-files-'));
try {
  const source = path.join(dir, 'sample.ps1');
  const image = path.join(dir, 'sample.png');
  const archive = path.join(dir, '中文 文件.zip');
  const pdf = path.join(dir, 'ascii.pdf');
  await writeFile(source, 'one\ntwo\nthree\n');
  await writeFile(image, Buffer.from([137, 80, 78, 71, 0, 255]));
  await writeFile(archive, Buffer.from([80, 75, 3, 4, 0]));
  await writeFile(pdf, '%PDF-1.4\nASCII-only document');
  const launched = [], revealed = [];
  const files = createLocalFiles({ shell: { openPath: async p => { launched.push(p); return ''; }, showItemInFolder: p => revealed.push(p) } });
  assert.deepEqual(await files.read(source), { ok: true, text: 'one\ntwo\nthree\n', truncated: false });
  assert.equal((await files.read(image)).reason, 'not-text');
  assert.equal((await files.read(path.join(dir, 'missing'))).reason, 'missing');
  await files.open(source);
  assert.equal(launched.length, 0, 'script link cannot execute');
  assert.deepEqual(revealed, [source]);
  await files.open(image);
  assert.deepEqual(launched, [image]);
  assert.equal((await files.read(pdf)).reason, 'not-text');
  assert.equal((await files.read(archive)).reason, 'not-text');
  await files.open(pdf);
  await files.open(archive);
  assert.deepEqual(launched, [image, pdf, archive]);
  assert.deepEqual(revealed, [source], 'Archives and documents use their viewer; scripts are only revealed');
  assert.match(await files.image(image), /^data:image\/png;base64,/);
  await writeFile(source, 'x'.repeat(1024 * 1024 + 10));
  assert.equal((await files.read(source)).text.length, 1024 * 1024);
  assert.equal((await files.read(source)).truncated, true);
  const html = path.join(dir, '图解 #1.HTML');
  const documentText = '<!doctype html><!--' + 'x'.repeat(1024 * 1024) + '--><h1 id="A1-06">最后一页</h1>';
  await writeFile(html, documentText);
  assert.equal((await files.read(html)).truncated, true, 'Reading HTML as source keeps the text limit');
  assert.equal((await files.read(source, 'html')).truncated, true, 'Other extensions cannot opt into the larger budget');
  assert.deepEqual(await files.read(html, 'html'), { ok: true, text: documentText, truncated: false });
  await files.open(html);
  assert.equal(revealed.at(-1), html, 'A document preview does not grant shell execution');
  await truncate(html, 64 * 1024 * 1024 + 1);
  const excerpt = await files.read(html, 'html');
  assert.equal(excerpt.truncated, true);
  assert.equal(excerpt.text.length, 1024 * 1024);
  for (const value of ['relative/path', '//server/share', '\\\\server\\share', 'file:///tmp/x', 'C:/x\u0000']) assert.equal(nativePath(value), null, value);
  console.log('PASS bounded text preview, binary fallback, missing files, and executable-file reveal');
  const request = async (origin, method = 'POST', type = 'application/json') => {
    let status, result;
    const handled = await files.handle({ method, headers: { origin, host: 'localhost:3001', 'content-type': type } }, { writeHead(code) { status = code; }, end(body) { result = JSON.parse(body); } }, '/local/read', { path: source });
    return { handled, status, result };
  };
  assert.equal((await request('https://evil.example')).status, 403);
  assert.equal((await request('http://localhost:5173')).status, 200);
  assert.equal((await request('http://localhost:5173', 'GET')).status, 405);
  assert.equal((await request('http://localhost:5173', 'POST', 'text/plain')).status, 405);
  console.log('PASS file HTTP endpoints require JSON POST from a trusted origin');

  const folder = 'C:\\work\\中文 [a], & files';
  const host = hostRuntime('win32', { stat: async p => ({ isDirectory: () => [folder, 'C:\\'].includes(p) }) });
  const windows = host.createLocalFiles();
  // Explorer is deliberately left running: handoff must not wait for a window
  // to close. Quotes surround only the native path, including comma-only names.
  for (const file of ['C:\\work\\中文 [a], & $(test) `quoted` file.zip', 'C:\\work\\a,b.pdf', 'C:\\work\\a=b.pdf']) {
    for (const action of ['open', 'reveal']) {
      const result = await settled(windows[action](file));
      assert.notEqual(result, 'unsettled', `${action} must resolve after handing the file to the shell`);
      assert.equal(result.ok, true);
      const call = host.calls.at(-1);
      assert.equal(call.command, 'C:\\Windows\\explorer.exe');
      assert.deepEqual(call.args, [action === 'reveal' ? `/select,"${file}"` : `"${file}"`]);
      assert.equal(call.options.windowsVerbatimArguments, true, 'Explorer parses commas itself; do not re-quote the entire switch');
      assert.equal(call.options.shell, false);
      assert.equal(call.options.windowsHide, false);
      assert.equal(call.options.detached, true);
      assert.equal(call.unreferenced, true);
    }
  }
  for (const directory of [folder, 'C:\\']) {
    for (const action of ['open', 'reveal']) {
      assert.equal((await settled(windows[action](directory))).ok, true);
      assert.deepEqual(host.calls.at(-1).args, [`"${directory}"`]);
    }
  }
  const callCount = host.calls.length;
  assert.equal((await windows.reveal('C:\\bad"name.pdf')).reason, 'invalid');
  assert.equal(host.calls.length, callCount, 'An illegal quote cannot become an Explorer argument');
  await windows.open('C:\\work\\unsafe.ps1');
  assert.deepEqual(host.calls.at(-1).args, ['/select,"C:\\work\\unsafe.ps1"'], 'Script files remain reveal-only');
  const document = 'C:\\work\\提纲 [final], & $(echo).docx';
  assert.equal(await host.openCanvasFile(document, 'choose'), true);
  assert.equal(host.calls.at(-1).command, 'C:\\Windows\\System32\\OpenWith.exe');
  assert.deepEqual(host.calls.at(-1).args, ['"' + document + '"']);
  assert.equal(await host.openCanvasFile(document, 'default'), true);
  assert.equal(host.calls.at(-1).command, 'C:\\Windows\\explorer.exe');
  const beforeUnsafe = host.calls.length;
  for (const kind of ['choose', 'default', 'custom']) {
    for (const ext of ['exe', 'cmd', 'ps1', 'lnk', 'vbs', 'js', 'unknown']) {
      assert.equal(await host.openCanvasFile(document + '.' + ext, kind), false);
    }
  }
  assert.equal(await host.openCanvasFile(document, 'custom'), false);
  assert.equal(host.calls.length, beforeUnsafe);
  host.state.launch = 'exit';
  for (const folder of [true, false]) {
    assert.equal(await host.trashCanvasItem(document, folder), true);
    const call = host.calls.at(-1);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.env.THOUGHTDAG_TRASH_ITEM, document);
    assert.ok(!call.args.join(' ').includes(document));
    assert.match(call.args.at(-1), /SendToRecycleBin/);
    assert.match(call.args.at(-1), folder ? /DeleteDirectory/ : /DeleteFile/);
  }
  host.state.code = 1;
  assert.equal(await host.trashCanvasItem(document, false), false);
  console.log('PASS managed files use the system picker and trash service with literal paths, rejecting unsafe extensions and custom commands');
  for (const failure of ['error', 'throw']) {
    host.state.launch = failure;
    for (const action of ['open', 'reveal']) {
      const result = await windows[action]('C:\\work\\file.pdf');
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'error');
      assert.equal(result.message, 'Shell unavailable');
    }
  }
  console.log('PASS Windows hands literal paths to visible Explorer without waiting for it to exit; failures remain visible');

  for (const value of ['No application is associated with this file', new Error('No application is associated with this file')]) {
    const failing = createLocalFiles({ shell: {
      openPath: async () => { if (value instanceof Error) throw value; return value; },
      showItemInFolder: () => { throw new Error('File manager unavailable'); },
    } });
    for (const [action, file] of [['open', pdf], ['open', dir], ['reveal', dir]]) {
      const result = await failing[action](file);
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'error');
      assert.equal(result.message, 'No application is associated with this file');
    }
    assert.equal((await failing.reveal(pdf)).message, 'File manager unavailable');
  }
  for (const [code, reason] of [['ENOENT', 'missing'], ['ENOTDIR', 'missing'], ['EACCES', 'permission'], ['EPERM', 'permission'], ['EIO', 'error']]) {
    const error = Object.assign(new Error(`file error ${code}`), { code });
    const inaccessible = hostRuntime('linux', { stat: async () => { throw error; } }).createLocalFiles();
    for (const action of ['open', 'reveal', 'read']) {
      const result = await inaccessible[action]('/work/file.pdf');
      assert.equal(result.reason, reason);
      assert.equal(result.message, error.message);
    }
    const raced = hostRuntime('linux', { open: async () => { throw error; } }).createLocalFiles();
    assert.equal((await raced.read('/work/source.txt')).reason, reason, 'A file can disappear or lose access between stat and open');
  }
  console.log('PASS native shell errors, filesystem permissions, and read races return structured failures');

  for (const platform of ['linux', 'darwin']) {
    const unix = hostRuntime(platform);
    const local = unix.createLocalFiles();
    unix.state.launch = 'exit';
    for (const action of ['open', 'reveal']) assert.equal((await local[action]('/work/中文 & file.pdf')).ok, true);
    unix.state.code = 3;
    unix.state.stderr = 'No handler is available';
    const rejected = await local.open('/work/中文 & file.pdf');
    assert.equal(rejected.reason, 'error');
    assert.match(rejected.message, /No handler is available/);
    unix.state.launch = 'running';
    const waiting = local.reveal('/work/中文 & file.pdf');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(unix.timers.size, 1);
    const timeout = [...unix.timers.values()][0];
    assert.ok(timeout.ms > 0 && timeout.ms <= 10000, 'Shell handoff has a bounded wait');
    timeout.callback();
    const result = await waiting;
    assert.equal(result.reason, 'timeout');
    assert.equal(unix.calls.at(-1).unreferenced, true);
    assert.equal(unix.calls.at(-1).stderrUnreferenced, true);
    assert.ok(!unix.calls.at(-1).stderrClosed, 'Keep draining stderr so a live viewer cannot receive SIGPIPE');
    assert.ok(!unix.calls.at(-1).killed, 'A slow viewer must not be terminated with its launcher');
    assert.equal(unix.timers.size, 0);
  }
  console.log('PASS Unix launcher failures and timeouts complete without killing a viewer');
} finally {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(tmpdir()));
  assert.ok(path.basename(dir).startsWith('td-local-files-'));
  await rm(dir, { recursive: true, force: true });
}
