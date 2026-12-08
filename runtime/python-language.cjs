'use strict';

const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_DOCUMENTS = 32;

/** A bounded JSON-RPC transport. Source text is sent to the language server
 * as an open document, never written into the user's Python workspace. */
function createTransport({ cwd, pythonPath, timeoutMs, onDiagnostics }) {
  const child = spawn(process.execPath, [require.resolve('pyright/langserver.index.js'), '--stdio'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  let sequence = 0;
  let stopped = false;
  let bytes = Buffer.alloc(0);
  let failure;
  const pending = new Map();
  const configuration = {
    pythonPath,
    analysis: {
      diagnosticMode: 'openFilesOnly', typeCheckingMode: 'basic',
      autoSearchPaths: true, useLibraryCodeForTypes: true, autoImportCompletions: false,
      // Pyright also reads pyrightconfig.json / pyproject.toml in the root.
      // Its normal `typings` default and configured stubPath remain intact.
    },
  };

  function rejectAll(error) {
    failure = error;
    for (const request of pending.values()) request.finish(error);
    pending.clear();
  }
  function send(message) {
    if (stopped || failure) throw failure ?? new Error('The Python language service is closed.');
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }
  function notify(method, params) { send({ method, params }); }
  function request(method, params, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Request cancelled.'));
    if (stopped || failure) return Promise.reject(failure ?? new Error('The Python language service is closed.'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const finish = (error, result) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(result);
      };
      const abort = () => {
        try { notify('$/cancelRequest', { id }); } catch { /* already stopped */ }
        finish(signal.reason ?? new Error('Request cancelled.'));
      };
      const timer = setTimeout(() => finish(new Error('Python language service timed out.')), timeoutMs);
      pending.set(id, { finish });
      signal?.addEventListener('abort', abort, { once: true });
      try { send({ id, method, params }); } catch (error) { finish(error); }
    });
  }
  function receive(message) {
    if (message.method) {
      if (message.id !== undefined) {
        if (message.method === 'workspace/configuration') {
          const result = (message.params?.items ?? []).map(item => {
            if (item.section === 'python') return configuration;
            if (item.section === 'python.analysis') return configuration.analysis;
            if (item.section === 'pyright') return { disableOrganizeImports: true };
            return null;
          });
          send({ id: message.id, result });
        } else if (message.method === 'workspace/workspaceFolders') {
          send({ id: message.id, result: [{ uri: pathToFileURL(cwd).href, name: path.basename(cwd) }] });
        } else {
          // Registration/progress requests are optional client capabilities.
          send({ id: message.id, result: null });
        }
      } else if (message.method === 'textDocument/publishDiagnostics') onDiagnostics(message.params);
      return;
    }
    const entry = pending.get(message.id);
    if (entry) entry.finish(message.error ? new Error(message.error.message ?? 'Python language request failed.') : null, message.result);
  }
  child.stdout.on('data', chunk => {
    bytes = Buffer.concat([bytes, chunk]);
    if (bytes.length > MAX_MESSAGE) {
      rejectAll(new Error('Python language service exceeded its response limit.'));
      child.kill();
      return;
    }
    while (true) {
      const end = bytes.indexOf('\r\n\r\n');
      if (end === -1) return;
      const match = /(?:^|\r\n)content-length:\s*(\d+)/i.exec(bytes.subarray(0, end).toString('ascii'));
      const length = Number(match?.[1]);
      if (!match || !Number.isSafeInteger(length) || length > MAX_MESSAGE) {
        rejectAll(new Error('Invalid Python language service response.'));
        child.kill();
        return;
      }
      if (bytes.length < end + 4 + length) return;
      const body = bytes.subarray(end + 4, end + 4 + length);
      bytes = bytes.subarray(end + 4 + length);
      try { receive(JSON.parse(body.toString('utf8'))); }
      catch (error) { rejectAll(error); child.kill(); return; }
    }
  });
  // Drain server logs without mixing protocol output or code into app logs.
  child.stderr.on('data', () => {});
  child.stdin.on('error', error => rejectAll(error));
  child.once('error', rejectAll);
  const exited = new Promise(resolve => child.once('close', () => {
    rejectAll(new Error('Python language service stopped.'));
    resolve();
  }));
  const rootUri = pathToFileURL(cwd).href;
  const ready = request('initialize', {
    processId: process.pid, rootUri, rootPath: cwd,
    workspaceFolders: [{ uri: rootUri, name: path.basename(cwd) }],
    capabilities: {
      workspace: { configuration: true, workspaceFolders: true },
      textDocument: {
        publishDiagnostics: { versionSupport: true },
        completion: { completionItem: { snippetSupport: true, documentationFormat: ['plaintext'] } },
      },
    },
  }).then(() => notify('initialized', {}));
  // Requests await `ready`; suppress a spawn failure before the first await.
  ready.catch(error => { rejectAll(error); child.kill(); });

  async function close() {
    if (stopped) return;
    stopped = true;
    rejectAll(new Error('Python language service closed.'));
    child.stdin.destroy();
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 500);
    timer.unref?.();
    await exited;
    clearTimeout(timer);
  }
  return { ready, notify, request, close, get alive() { return !stopped && !failure; } };
}

function normalizeDiagnostics(items) {
  return (items ?? []).filter(item => item?.range && typeof item.message === 'string').slice(0, 300).map(item => ({
    message: item.message,
    line: item.range.start.line + 1, column: item.range.start.character + 1,
    endLine: item.range.end.line + 1, endColumn: item.range.end.character + 1,
    severity: item.severity === 1 ? 'error' : item.severity === 2 ? 'warning' : 'information',
    ...(item.code !== undefined && { code: String(item.code) }),
  }));
}

function createSession({ cwd, pythonPath, timeoutMs }) {
  const documents = new Map();
  let chain = Promise.resolve();
  let active = 0;
  let lastUsed = Date.now();
  const transport = createTransport({ cwd, pythonPath, timeoutMs, onDiagnostics(params) {
    const document = documents.get(params?.uri);
    if (!document || (params.version !== undefined && params.version !== document.version)) return;
    document.diagnostics = normalizeDiagnostics(params.diagnostics);
    document.diagnosedVersion = document.version;
    document.waiter?.finish(null, document.diagnostics);
  } });

  function waitForDiagnostics(document, signal) {
    if (document.diagnosedVersion === document.version) return Promise.resolve(document.diagnostics);
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Request cancelled.'));
    return new Promise((resolve, reject) => {
      const finish = (error, result) => {
        if (document.waiter?.finish !== finish) return;
        document.waiter = null;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(result);
      };
      const abort = () => finish(signal.reason ?? new Error('Request cancelled.'));
      const timer = setTimeout(() => finish(new Error('Python analysis timed out.')), timeoutMs);
      document.waiter = { finish };
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  function synchronize(source, documentId) {
    const key = createHash('sha256').update(documentId ?? 'draft').digest('hex').slice(0, 24);
    // Root-local virtual names preserve relative imports and project config.
    // No file or directory is created by this service.
    const uri = pathToFileURL(path.join(cwd, `.thoughtdag-editor-${key}.py`)).href;
    let document = documents.get(uri);
    if (!document) {
      if (documents.size >= MAX_DOCUMENTS) {
        const [oldUri, oldDocument] = documents.entries().next().value;
        oldDocument.waiter?.finish(new Error('Document was closed.'));
        transport.notify('textDocument/didClose', { textDocument: { uri: oldUri } });
        documents.delete(oldUri);
      }
      document = { version: 1, source, diagnostics: [], diagnosedVersion: 0, waiter: null };
      documents.set(uri, document);
      transport.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'python', version: 1, text: source } });
    } else if (source !== document.source) {
      document.version++;
      document.source = source;
      transport.notify('textDocument/didChange', {
        textDocument: { uri, version: document.version }, contentChanges: [{ text: source }],
      });
    }
    return { uri, document };
  }
  function run(request, method) {
    active++;
    lastUsed = Date.now();
    const task = chain.then(async () => {
      request.signal?.throwIfAborted();
      await transport.ready;
      const { uri, document } = synchronize(request.source, request.documentId);
      if (method === 'diagnose') {
        const diagnostics = await waitForDiagnostics(document, request.signal);
        return { provider: 'pyright', scope: 'local', diagnostics, defaultStubPath: path.join(cwd, 'typings') };
      }
      const result = await transport.request('textDocument/completion', {
        textDocument: { uri }, position: { line: request.line - 1, character: request.column - 1 },
        context: { triggerKind: 1 },
      }, request.signal);
      const items = (Array.isArray(result) ? result : result?.items ?? []).slice(0, 200).map(item => ({
        label: item.label, kind: item.kind, detail: item.detail,
        documentation: item.documentation, sortText: item.sortText, filterText: item.filterText,
        insertText: item.insertText, insertTextFormat: item.insertTextFormat,
        textEdit: item.textEdit, additionalTextEdits: item.additionalTextEdits,
      }));
      return { provider: 'pyright', items, isIncomplete: Boolean(result?.isIncomplete) };
    });
    chain = task.catch(() => {});
    return task.finally(() => { active--; lastUsed = Date.now(); });
  }
  return {
    run,
    async close() {
      for (const document of documents.values()) document.waiter?.finish(new Error('Python language service closed.'));
      documents.clear();
      await transport.close();
    },
    get active() { return active; },
    get lastUsed() { return lastUsed; },
    get alive() { return transport.alive; },
  };
}

/** Sessions are shared per local workspace and interpreter, bounded and
 * reclaimed when idle. A remote kernel does not make its packages local. */
function createPythonLanguageService({ timeoutMs = 15000, idleMs = 120000, maxSessions = 4 } = {}) {
  const sessions = new Map();
  let closed = false;
  function execute(request, method) {
    if (closed) return Promise.reject(new Error('Python language service is closed.'));
    if (typeof request.source !== 'string' || Buffer.byteLength(request.source) > 512 * 1024 || !path.isAbsolute(request.cwd ?? '')) {
      return Promise.reject(new Error('Invalid Python language document.'));
    }
    if (method === 'complete' && (!Number.isInteger(request.line) || request.line < 1 || !Number.isInteger(request.column) || request.column < 1)) {
      return Promise.reject(new Error('Invalid completion position.'));
    }
    const key = JSON.stringify([path.resolve(request.cwd), request.pythonPath ?? '']);
    let session = sessions.get(key);
    if (session && !session.alive) {
      sessions.delete(key);
      void session.close();
      session = undefined;
    }
    if (!session) {
      if (sessions.size >= maxSessions) {
        const oldest = [...sessions].filter(([, item]) => !item.active).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (!oldest) return Promise.reject(new Error('Python analysis is busy. Try again shortly.'));
        sessions.delete(oldest[0]);
        void oldest[1].close();
      }
      session = createSession({ cwd: request.cwd, pythonPath: request.pythonPath, timeoutMs });
      sessions.set(key, session);
    }
    return session.run(request, method);
  }
  const cleanup = setInterval(() => {
    for (const [key, session] of sessions) {
      if (!session.active && Date.now() - session.lastUsed > idleMs) {
        sessions.delete(key);
        void session.close();
      }
    }
  }, Math.min(idleMs, 30000));
  cleanup.unref?.();
  return {
    diagnose: request => execute(request, 'diagnose'),
    complete: request => execute(request, 'complete'),
    async close() {
      closed = true;
      clearInterval(cleanup);
      await Promise.all([...sessions.values()].map(session => session.close()));
      sessions.clear();
    },
  };
}

module.exports = { createPythonLanguageService };
