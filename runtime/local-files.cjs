'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const MAX_TEXT = 1024 * 1024;
const MAX_HTML = 64 * 1024 * 1024;
const LAUNCH_TIMEOUT = 10000;
const { viewableExtensions, canvasTextExtensions } = require('./local-file-types.json');
const VIEWABLE = new Set(viewableExtensions);
const CANVAS_VIEWABLE = new Set([...viewableExtensions, ...canvasTextExtensions]);
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const viewable = p => VIEWABLE.has(path.extname(p).slice(1).toLowerCase());
const canvasViewable = p => CANVAS_VIEWABLE.has(path.extname(p).slice(1).toLowerCase());

function failure(error, reason = 'error') {
  const message = typeof error === 'string' ? error : error?.message;
  return { ok: false, reason, ...(message ? { message: String(message).slice(0, 1024) } : {}) };
}

function fileFailure(error) {
  return failure(error, ['ENOENT', 'ENOTDIR'].includes(error?.code) ? 'missing'
    : ['EACCES', 'EPERM'].includes(error?.code) ? 'permission' : 'error');
}

function nativePath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\x00-\x1f]/.test(raw)) return null;
  let value = raw.replace(/\\/g, '/');
  if (value.startsWith('//')) return null;
  if (process.platform === 'win32' && value.includes('"')) return null;
  if (process.platform === 'win32' && /^\/[a-z]:\//i.test(value)) value = value.slice(1);
  if (value.startsWith('~/')) value = path.join(os.homedir(), value.slice(2));
  return path.isAbsolute(value) ? path.normalize(value) : null;
}

function launch(command, args) {
  return new Promise((resolve) => {
    let child, timer, stderr = '', settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try { child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], shell: false }); }
    catch (error) { finish(failure(error)); return; }
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(0, 1024); });
    child.once('error', error => finish(failure(error)));
    child.once('close', (code, signal) => finish(code === 0 ? { ok: true }
      : failure(stderr.trim() || `${path.basename(command)} exited with ${signal || code}.`)));
    timer = setTimeout(() => {
      // Some launchers wait for the viewer. Stop waiting without killing a
      // document the person may already be reading.
      child.stderr?.unref?.();
      child.unref();
      finish(failure('The system file launcher did not complete in time.', 'timeout'));
    }, LAUNCH_TIMEOUT);
  });
}

function launchWindows(p, select, chooseApp = false) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const program = chooseApp ? path.join(root, 'System32', 'OpenWith.exe') : path.join(root, 'explorer.exe');
  // Explorer parses commas itself. Quote the path, not the /select switch;
  // nativePath rejects quotes and no command shell interprets the argument.
  const argument = `${select ? '/select,' : ''}"${p}"`;
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(program, [argument], {
        shell: false, windowsVerbatimArguments: true, detached: true, windowsHide: false, stdio: 'ignore',
      });
    } catch (error) { resolve(failure(error)); return; }
    child.once('error', error => resolve(failure(error)));
    // This acknowledges a shell handoff, not that a window became visible.
    // Explorer may reuse a window or live until the person closes it.
    child.once('spawn', () => { child.unref(); resolve({ ok: true }); });
  });
}

// Only the managed tree can call these helpers, after checking the canvas
// boundary and file identity. They are deliberately absent from /local/*.
async function openCanvasFile(file, app) {
  const p = nativePath(file);
  if (!p || !canvasViewable(p)) return false;
  if (app === 'choose') return process.platform === 'win32' && (await launchWindows(p, false, true)).ok;
  if (app !== 'default') return false;
  const result = process.platform === 'win32' ? await launchWindows(p, false)
    : process.platform === 'darwin' ? await launch('/usr/bin/open', [p]) : await launch('xdg-open', [p]);
  return result.ok;
}

// Ask the platform to recycle the item. Never fall back to unlink/rm on a
// volume without a trash service. The filename is always data, never code.
async function trashCanvasItem(file, folder) {
  const p = nativePath(file);
  if (!p) return false;
  let command, args, env;
  if (process.platform === 'win32') {
    command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    env = { ...process.env, THOUGHTDAG_TRASH_ITEM: p };
    const method = folder ? 'DeleteDirectory' : 'DeleteFile';
    args = ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; " +
      "[Microsoft.VisualBasic.FileIO.FileSystem]::" + method +
      "($env:THOUGHTDAG_TRASH_ITEM, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException')"];
  } else if (process.platform === 'darwin') {
    command = '/usr/bin/osascript';
    args = ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', p];
  } else {
    command = 'gio';
    args = ['trash', '--', p];
  }
  return new Promise(resolve => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: 'ignore', env });
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
}

function createLocalFiles({ shell, allowRemoteOrigin = false } = {}) {
  async function inspect(raw) {
    const p = nativePath(raw);
    if (!p) return { ok: false, reason: 'invalid' };
    try { return { ok: true, path: p, stat: await fs.stat(p) }; }
    catch (error) { return fileFailure(error); }
  }
  async function activate(raw, reveal) {
    const file = await inspect(raw);
    if (!file.ok) return file;
    const { path: p, stat } = file;
    const directory = stat.isDirectory();
    // Source, scripts, shortcuts and unknown file types are never executed.
    reveal ||= !directory && !viewable(p);
    const select = reveal && !directory;
    try {
      let result;
      if (shell) {
        if (select) { await shell.showItemInFolder(p); result = { ok: true }; }
        else {
          const error = await shell.openPath(p);
          result = error ? failure(error) : { ok: true };
        }
      } else result = process.platform === 'win32' ? await launchWindows(p, select)
        : process.platform === 'darwin' ? await launch('/usr/bin/open', select ? ['-R', p] : [p])
          : await launch('xdg-open', [select ? path.dirname(p) : p]);
      return result.ok ? { ok: true, kind: directory ? 'dir' : 'file', opened: reveal ? 'finder' : 'viewer' } : result;
    } catch (error) { return failure(error); }
  }
  const open = raw => activate(raw, false);
  const reveal = raw => activate(raw, true);
  async function read(raw, format) {
    const file = await inspect(raw);
    if (!file.ok) return file;
    // Even an ASCII-only PDF must use its viewer, not the source-code preview.
    if (!file.stat.isFile() || viewable(file.path)) return { ok: false, reason: 'not-text' };
    let handle;
    try {
      handle = await fs.open(file.path, 'r');
      // Self-contained reports can include many screenshots. Only return a
      // runnable document when the entire file fits. Larger files and other
      // source previews keep the bounded text excerpt.
      const html = format === 'html' && /\.html?$/i.test(file.path) && file.stat.size <= MAX_HTML;
      const buffer = Buffer.alloc(html ? file.stat.size : Math.min(file.stat.size, MAX_TEXT));
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (!chunk.bytesRead) break;
        bytesRead += chunk.bytesRead;
      }
      if (html) {
        const end = await handle.stat();
        if (end.size !== file.stat.size || end.mtimeMs !== file.stat.mtimeMs) return failure('File changed while reading.');
      }
      const bytes = buffer.subarray(0, bytesRead);
      if (bytes.includes(0)) return { ok: false, reason: 'not-text' };
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: file.stat.size > bytesRead });
      return { ok: true, text, truncated: file.stat.size > bytesRead };
    } catch (error) { return error instanceof TypeError ? { ok: false, reason: 'not-text' } : fileFailure(error); }
    finally { await handle?.close().catch(() => {}); }
  }
  async function image(raw) {
    const file = await inspect(raw);
    if (!file.ok || !file.stat.isFile() || file.stat.size > 20 * 1024 * 1024) return null;
    const mime = IMAGE_MIME[path.extname(file.path).slice(1).toLowerCase()];
    if (!mime) return null;
    return `data:${mime};base64,${(await fs.readFile(file.path)).toString('base64')}`;
  }
  async function codexVisual(request) {
    return require('./codex-visual.cjs').readCodexVisual(request);
  }
  async function handle(req, res, sub, body) {
    if (!/^\/local\/(open|reveal|read|image|codex-visual)$/.test(sub)) return false;
    const send = (code, payload) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(payload)); return true; };
    // JSON POST plus an origin check blocks cross-site reads and launch requests.
    if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(405, { ok: false, reason: 'invalid' });
    const origin = req.headers.origin;
    if (origin) {
      let allowed = false;
      try {
        const url = new URL(origin), host = new URL(`http://${req.headers.host}`).hostname;
        const local = (name) => ['localhost', '127.0.0.1', '[::1]'].includes(name);
        allowed = /^https?:$/.test(url.protocol) && ((allowRemoteOrigin && url.host === req.headers.host) || (local(url.hostname) && local(host)));
      } catch { /* invalid origin */ }
      if (!allowed) return send(403, { ok: false, reason: 'forbidden' });
    }
    try {
      if (sub === '/local/codex-visual') return send(200, await codexVisual(body));
      return send(200, await ({ open, reveal, read, image })[sub.slice(7)](body?.path, body?.format));
    }
    catch (error) { return send(500, failure(error)); }
  }
  return { open, reveal, read, image, codexVisual, handle };
}
module.exports = { createLocalFiles, nativePath, canvasViewable, openCanvasFile, trashCanvasItem };
