'use strict';

const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { locate } = require('./agents/where.cjs');

const WINDOWS = process.platform === 'win32';
const MAX_OUTPUT = 64 * 1024;
const result = (status, output = '', exitCode = null) => ({ status, output, exitCode });

async function pythonCommand(pythonPath) {
  if (pythonPath !== undefined && pythonPath !== '') {
    if (typeof pythonPath !== 'string' || !path.isAbsolute(pythonPath) || pythonPath.includes('\0') || pythonPath.length > 4096) {
      throw new Error('The Python interpreter must be an absolute executable path.');
    }
    const info = await fs.stat(pythonPath).catch(() => null);
    if (!info?.isFile()) throw new Error('The selected Python interpreter does not exist.');
    return { command: pythonPath, args: ['-X', 'utf8', '-u'] };
  }
  for (const name of WINDOWS ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    const { path: command } = await locate(WINDOWS ? name + '.exe' : name);
    if (command && !/\\Microsoft\\WindowsApps\\python3?\.exe$/i.test(command)) {
      return { command, args: [...(name === 'py' ? ['-3'] : []), '-X', 'utf8', '-u'] };
    }
  }
  throw new Error('Python 3 was not found. Install Python 3 and make it available on PATH.');
}

function shellCommand() {
  if (!WINDOWS) return { command: '/bin/sh', args: ['-s'] };
  const command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Read the submitted script as UTF-8 through stdin, outside command-line quoting and size limits.
  const script = [
    '$utf8 = New-Object System.Text.UTF8Encoding($false)',
    '[Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = $utf8',
    '$source = [Console]::In.ReadToEnd()',
    '. ([ScriptBlock]::Create($source))',
    'if (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }',
  ].join('; ');
  return { command, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script] };
}

function terminate(child) {
  if (!child.pid) return;
  const releasePipes = () => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  if (!WINDOWS) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
    releasePipes();
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return releasePipes();
  // taskkill traverses the descendants of the shell/interpreter before killing it.
  const command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  execFile(command, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }, error => {
    if (error && child.exitCode === null && child.signalCode === null) child.kill();
    releasePipes();
  });
}

function readRun(child, { source, marker, timeoutMs, signal, stop, onOutput }) {
  return new Promise(resolve => {
    let output = Buffer.alloc(0);
    let finished = false;
    const finish = (status, exitCode = null, terminateRun = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.stdout.off('data', collect);
      child.stderr.off('data', collect);
      child.off('error', fail);
      child.off('close', close);
      if (terminateRun) stop();
      onOutput?.(output.subarray(0, MAX_OUTPUT).toString('utf8'));
      resolve(result(status, output.subarray(0, MAX_OUTPUT).toString('utf8'), exitCode));
    };
    const collect = chunk => {
      const room = MAX_OUTPUT + (marker?.length ?? 0) + 2 - output.length;
      output = Buffer.concat([output, chunk.subarray(0, Math.max(room, 0))]);
      if (marker) {
        const end = output.indexOf(marker);
        if (end !== -1 && output.length >= end + marker.length + 2) {
          const code = output[end + marker.length] === 48 ? 0 : 1;
          output = output.subarray(0, end);
          return finish(code === 0 ? 'success' : 'error', code);
        }
      }
      if (chunk.length > room || output.length > MAX_OUTPUT + (marker ? marker.length + 1 : 0)) {
        output = output.subarray(0, MAX_OUTPUT);
        finish('truncated', null, true);
      }
      // A persistent cell's private reply marker must never reach a renderer.
      const control = marker ? output.indexOf(0) : -1;
      onOutput?.(output.subarray(0, control < 0 ? MAX_OUTPUT : control).toString('utf8'));
    };
    const abort = () => finish('cancelled', null, true);
    const fail = error => {
      output = Buffer.from(error.message);
      finish('error', null, true);
    };
    const close = code => finish(!marker && code === 0 ? 'success' : 'error', code);
    const timer = setTimeout(() => finish('timeout', null, true), timeoutMs);
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('close', close);
    child.once('error', fail);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (marker) child.stdin.write(source, 'utf8', error => { if (error) fail(error); });
    else child.stdin.end(source, 'utf8');
  });
}

// Recognize only the portable tree syntax. Pipelines, expansions, native flags
// and compound statements retain their normal shell interpretation.
function treeArguments(source) {
  const tokens = source.trim().match(/"[^"\n]*"|'[^'\n]*'|\S+/g);
  if (tokens?.[0] !== 'tree' || source.trim().includes('\n')) return null;
  let folder;
  let depth = Infinity;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '-L' && depth === Infinity && /^\d+$/.test(tokens[i + 1])) {
      depth = Number(tokens[++i]);
      continue;
    }
    if (folder !== undefined || /^-|^\/[af]$/i.test(token)) return null;
    if (/^'[^']*'$/.test(token) || /^"[^"$\x60]*"$/.test(token)) folder = token.slice(1, -1);
    else if (/^[^\s'"$|;&()<>*?!{}\x60~#[\]]+$/.test(token)) folder = token;
    else return null;
  }
  return { folder: folder ?? '.', depth };
}

async function directoryTree(cwd, { folder, depth }, signal) {
  const lines = [folder];
  let bytes = Buffer.byteLength(folder) + 1;
  let truncated = false;
  async function visit(dirPath, prefix, remaining) {
    if (remaining === 0) return;
    const entries = [];
    const dir = await fs.opendir(dirPath);
    for await (const entry of dir) {
      signal?.throwIfAborted();
      if (entries.length === 2048) { truncated = true; break; }
      entries.push(entry);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const [index, entry] of entries.entries()) {
      signal?.throwIfAborted();
      const last = index === entries.length - 1;
      const line = prefix + (last ? '└── ' : '├── ') + entry.name;
      bytes += Buffer.byteLength(line) + 1;
      if (lines.length >= 2048 || bytes > MAX_OUTPUT) { truncated = true; return; }
      lines.push(line);
      if (entry.isDirectory()) await visit(path.join(dirPath, entry.name), prefix + (last ? '    ' : '│   '), remaining - 1);
    }
  }
  const root = path.resolve(cwd, folder);
  if (depth === 0 && !(await fs.stat(root)).isDirectory()) throw new Error('Expected a directory.');
  await visit(root, '', depth);
  return result(truncated ? 'truncated' : 'success', lines.join('\n') + '\n', truncated ? null : 0);
}

function createNodeRunner({ timeoutMs = 30000 } = {}) {
  const children = new Map();
  const kernels = new Map();
  const queues = new Map();
  const generations = new Map();
  let closed = false;
  const launch = (command, args, cwd) => {
    const child = spawn(command, args, { cwd, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] });
    children.set(child, new Promise(resolve => child.once('close', () => { children.delete(child); resolve(); })));
    child.stdin.on('error', () => {}); // stdin may close first when a process exits.
    return child;
  };

  const sessionKey = request => JSON.stringify([request.canvasKey, request.pythonPath || '']);
  async function execute({ kind, source, cwd, canvasKey, signal, pythonPath, onStart, onOutput }) {
    if (closed || signal?.aborted) return result('cancelled', 'Run cancelled.');
    const tree = kind === 'cli' && treeArguments(source);
    if (tree) {
      onStart?.({ type: 'local', cwd });
      const deadline = AbortSignal.timeout(timeoutMs);
      try { return await directoryTree(cwd, tree, signal ? AbortSignal.any([signal, deadline]) : deadline); }
      catch (error) { return result(signal?.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : 'error', error.message); }
    }
    const notebook = kind === 'notebook-cell';
    const key = sessionKey({ canvasKey, pythonPath });
    try {
      let child = notebook && kernels.get(key);
      if (!child) {
        const { command, args } = kind === 'cli' ? shellCommand() : await pythonCommand(pythonPath);
        if (closed || signal?.aborted) return result('cancelled', 'Run cancelled.');
        if (notebook) {
          if (kernels.size >= 8) {
            // Never silently evict another canvas's variables to make room.
            return result('error', 'Eight local cell sessions are already open. Restart an unused session before opening another one.');
          }
          child = launch(command, [...args, path.join(__dirname, 'notebook-kernel.py')], cwd);
          const generation = (generations.get(key) || 0) + 1;
          generations.set(key, generation);
          child.runtimeEnvironment = { type: 'local', pythonPath: command, cwd, kernelGeneration: generation };
          kernels.set(key, child);
          child.once('close', () => { if (kernels.get(key) === child) kernels.delete(key); });
        } else {
          child = launch(command, kind === 'python' ? [...args, '-'] : args, cwd);
          child.runtimeEnvironment = { type: 'local', ...(kind === 'python' && { pythonPath: command }), cwd };
        }
      }
      onStart?.(child.runtimeEnvironment);
      const id = notebook && randomUUID();
      const completed = await readRun(child, { source: id ? JSON.stringify({ source, id }) + '\n' : source,
        marker: id ? Buffer.from('\0' + id + ':') : null, signal, timeoutMs, onOutput, stop: () => {
          if (notebook) kernels.delete(key);
          terminate(child);
        } });
      return { ...completed, environment: child.runtimeEnvironment };
    } catch (error) {
      return result('error', error.message);
    }
  }
  async function run(request) {
    if (request.kind !== 'notebook-cell') return execute(request);
    const key = sessionKey(request);
    const next = (queues.get(key) ?? Promise.resolve()).then(() => execute(request));
    queues.set(key, next);
    try { return await next; }
    finally { if (queues.get(key) === next) queues.delete(key); }
  }
  function reset(request) {
    const key = sessionKey(request);
    if (queues.has(key)) throw new Error('Interrupt the running cell before restarting its session.');
    const child = kernels.get(key);
    kernels.delete(key);
    if (child) terminate(child);
    return { kernelGeneration: (generations.get(key) || 0) + 1 };
  }
  async function close() {
    if (!closed) {
      closed = true;
      kernels.clear();
      for (const child of children.keys()) terminate(child);
    }
    await Promise.all(children.values());
  }
  return { run, close, reset };
}

module.exports = { createNodeRunner, pythonCommand, terminate };
