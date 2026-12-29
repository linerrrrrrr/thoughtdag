'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { createJupyterRuntime } = require('./node-jupyter.cjs');
const { pythonCommand, terminate } = require('./node-runner.cjs');

const failure = (notebookError, message) => Object.assign(new Error(message), { notebookError });

function startNotebookServer(command, args, cwd) {
  const child = spawn(command, [...args, path.join(__dirname, 'managed-notebook.py')], {
    // Let the server handle EOF and remove its private files even if the
    // Windows host exits abruptly. Keep the pipes and child handle referenced.
    cwd, windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  // Never copy server logs, URLs or credentials into an execution snapshot.
  child.stderr.resume();
  const exited = new Promise(resolve => child.once('close', resolve));
  const ready = new Promise((resolve, reject) => {
    const fail = () => reject(failure('startup', 'The local notebook server failed to start.'));
    child.once('error', fail);
    child.once('exit', fail);
    let text = '';
    const read = chunk => {
      text += chunk;
      if (text.length <= 16384 && !text.includes('\n')) return;
      child.stdout.off('data', read);
      child.stdout.resume();
      let info;
      try { info = JSON.parse(text.split('\n', 1)[0]); } catch { return fail(); }
      if (info.missing) {
        reject(failure('missing-components', 'Missing Python components: ' + info.missing.join(', ')));
        return;
      }
      if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || !info.token || !info.pythonPath) return fail();
      resolve(info);
    };
    child.stdout.setEncoding('utf8').on('data', read);
  });
  let stopping;
  function stop() {
    if (!stopping) {
      child.stdin.end();
      const timer = setTimeout(() => terminate(child), 6000);
      stopping = exited.finally(() => clearTimeout(timer));
    }
    return stopping;
  }
  return { child, ready, stop };
}

// The outer run service serializes work for each canvas + interpreter.
// Each server has its own client. Its credentials and handles never enter the
// public connection picker, run history or the user's canvas document.
function createManagedNotebooks({ notebookStartupMs = 45000, timeoutMs = 30000 } = {}) {
  const sessions = new Map();
  const generations = new Map();
  let closed = false;

  function dispose(session) {
    if (session.stopping) return session.stopping;
    session.stopping = Promise.all([session.stop(), session.client.close()]).finally(() => {
      if (sessions.get(session.key) === session) sessions.delete(session.key);
    });
    return session.stopping;
  }

  async function prepare(session, progress) {
    const { port, token, pythonPath } = await session.ready;
    if (session.stopping) throw failure('startup', 'Server startup was cancelled.');
    const { connectionId } = await session.client.connect({ baseUrl: 'http://127.0.0.1:' + port + '/', token });
    if (session.stopping) throw failure('startup', 'Server startup was cancelled.');
    progress('starting-kernel');
    const { kernel } = await session.client.start({ connectionId, kernelName: 'python3' });
    if (session.stopping) throw failure('startup', 'Server startup was cancelled.');
    session.environment = { connectionId, kernelId: kernel.id };
    session.pythonPath = pythonPath;
    progress('connecting-kernel');
  }

  async function execute(key, request, hooks) {
    const { cwd, source, signal } = request;
    let session = sessions.get(key);
    if (session?.stopping) { await session.stopping; session = undefined; }
    if (!session) {
      hooks.onPhase('starting-server');
      const { command, args } = await pythonCommand(request.environment.pythonPath).catch(error => {
        throw failure('interpreter', error.message);
      });
      if (closed || signal.aborted) return { status: 'cancelled', exitCode: null };
      if (sessions.size >= 8) throw failure('startup', 'Eight notebook servers are open. Restart an unused session before opening another one.');
      session = { key, ...startNotebookServer(command, args, cwd), client: createJupyterRuntime() };
      sessions.set(key, session);
    }
    let timer;
    let stop;
    const interrupted = new Promise((_, reject) => { stop = reject; });
    const abort = () => stop(failure('cancelled', 'Notebook execution cancelled.'));
    const serverError = () => session.generation
      ? failure('session-lost', 'The local notebook server stopped. Its variables are no longer available.')
      : failure('startup', 'The local notebook server failed to start.');
    const lost = () => stop(serverError());
    const startTimer = (ms, reason) => {
      clearTimeout(timer);
      timer = setTimeout(() => stop(reason), ms);
    };
    session.child.once('exit', lost);
    signal.addEventListener('abort', abort, { once: true });
    let identity;
    try {
      if (closed || signal.aborted) throw failure('cancelled', 'Notebook execution cancelled.');
      if (session.child.exitCode !== null || session.child.signalCode !== null) throw serverError();
      startTimer(notebookStartupMs, failure('startup', 'The notebook server or kernel did not become ready in time.'));
      if (!session.environment) await Promise.race([prepare(session, hooks.onPhase), interrupted]);
      const execution = session.client.execute(session.environment, source, {
        ...hooks,
        onStart(kernel) {
          if (session.stopping || signal.aborted || closed) throw failure('cancelled', 'Notebook execution cancelled.');
          if (!session.generation) {
            session.generation = (generations.get(key) || 0) + 1;
            generations.set(key, session.generation);
            session.kernelGeneration = kernel.kernelGeneration;
          }
          if (session.kernelGeneration !== kernel.kernelGeneration) throw failure('session-lost', 'The kernel was restarted and its variables were lost.');
          identity = { type: 'local', pythonPath: session.pythonPath, cwd, kernelGeneration: session.generation };
          hooks.onStart(identity);
          startTimer(timeoutMs, failure('timeout', 'Notebook execution timed out.'));
        },
        onOutput(message) {
          if (session.stopping) return;
          if (message.header.msg_type === 'error' && Array.isArray(message.content.traceback)) {
            message = { ...message, content: { ...message.content,
              traceback: message.content.traceback.map(line => stripVTControlCharacters(String(line))) } };
          }
          hooks.onOutput(message);
        },
      });
      const result = await Promise.race([execution, interrupted]);
      if (result.status === 'unknown') throw failure('session-lost', 'The managed execution result could not be confirmed.');
      return { ...result, environment: identity };
    } catch (error) {
      const reason = error.notebookError || (session.generation ? 'session-lost' : 'startup');
      const detail = session.client.sanitize(error.message);
      await dispose(session);
      if (reason === 'timeout' || reason === 'cancelled') return { status: reason, exitCode: null };
      throw failure(reason, detail);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      session.child.off('exit', lost);
    }
  }

  async function reset(key) {
    const session = sessions.get(key);
    if (session) await dispose(session);
    return { kernelGeneration: (generations.get(key) || 0) + 1 };
  }

  async function close() {
    closed = true;
    await Promise.all([...sessions.values()].map(dispose));
  }

  return { execute, reset, close };
}

module.exports = { createManagedNotebooks, startNotebookServer };
