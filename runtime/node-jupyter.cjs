'use strict';

// Keep authentication and kernel connections on the local host. The canvas
// persists connection identifiers only, never server credentials.
const { randomUUID } = require('node:crypto');

function failure(status, message, reason) { return Object.assign(new Error(message), { status, reason }); }

function serverError(connection, error) {
  if (error.reason) return error;
  const status = error.response?.status;
  const auth = status === 401 || status === 403;
  return failure(auth ? status : 502, connection.redact(error.message || 'Cannot reach the notebook server.'), auth ? 'auth' : 'offline');
}

function checkState(state) {
  if (state === 'dead') throw failure(404, 'The selected kernel has stopped.', 'missing');
  if (state === 'busy') throw failure(409, 'The selected kernel is busy. Wait until it is idle.', 'busy');
  if (state !== 'idle') throw failure(409, 'The selected kernel is not ready. Try again shortly.', 'not-ready');
}

function serverAddress(baseUrl, suppliedToken) {
  if (typeof baseUrl !== 'string' || baseUrl.length > 8192) throw failure(400, 'Enter a server URL.');
  let url;
  try { url = new URL(baseUrl); } catch { throw failure(400, 'Invalid server URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw failure(400, 'Use an HTTP or HTTPS server URL without embedded credentials.');
  }
  const token = suppliedToken || url.searchParams.get('token') || '';
  if (typeof token !== 'string' || token.length > 8192 || /[\r\n\0]/.test(token)) throw failure(400, 'Invalid server token.');
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/(?:lab|tree)\/?$/, '/');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return { baseUrl: url.href, token };
}

function bounded(promise, milliseconds, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(failure(504, message)), milliseconds);
    timer.unref?.();
  })]).finally(() => clearTimeout(timer));
}

function createJupyterRuntime({ services: suppliedServices, requestTimeoutMs = 15000, maxConnections = 8 } = {}) {
  const connections = new Map();
  const lateFutures = new Map();
  let closed = false;
  const services = () => suppliedServices || require('@jupyterlab/services');
  const get = id => {
    const connection = connections.get(id);
    if (!connection) throw failure(404, 'This server connection has expired. Connect to the server again.', 'expired');
    return connection;
  };
  const publicKernel = (connection, model) => {
    const entry = connection.kernels.get(model.id);
    return { id: model.id, name: model.name, state: model.execution_state || 'unknown',
      ...(connection.paths.has(model.id) && { path: connection.paths.get(model.id) }),
      connections: model.connections, owned: connection.owned.has(model.id), kernelGeneration: entry?.generation || 1 };
  };
  async function list(connectionId) {
    const connection = get(connectionId);
    const api = services();
    try {
      // Listing kernels must work with a token lacking session or spec access.
      const optional = read => bounded(Promise.resolve().then(read), Math.min(requestTimeoutMs, 1500),
        'Optional notebook metadata unavailable.').catch(() => undefined);
      const models = await api.KernelAPI.listRunning(connection.settings);
      const [specs, sessions] = await Promise.all([
        optional(() => api.KernelSpecAPI.getSpecs(connection.settings)),
        models.length ? optional(() => api.SessionAPI.listRunning(connection.settings)) : [],
      ]);
      get(connectionId);
      connection.paths.clear();
      for (const session of sessions || []) {
        const path = session.path || session.name;
        if (session.kernel?.id && typeof path === 'string' && path) connection.paths.set(session.kernel.id, connection.redact(path));
      }
      return { connectionId, baseUrl: connection.baseUrl,
        kernelspecs: Object.values(specs?.kernelspecs || {}).filter(Boolean).map(spec => ({
          name: spec.name, displayName: spec.display_name, language: spec.language,
        })), kernels: models.map(model => publicKernel(connection, model)) };
    } catch (error) { throw serverError(connection, error); }
  }
  async function connect({ baseUrl, token }) {
    if (closed) throw failure(503, 'The execution host is closing.');
    const address = serverAddress(baseUrl, token);
    const existing = [...connections.values()].find(connection => connection.baseUrl === address.baseUrl && connection.settings.token === address.token);
    if (existing) return list(existing.id);
    if (connections.size >= maxConnections) throw failure(429, 'Too many server connections. Disconnect an unused server first.');
    const api = services();
    const id = randomUUID();
    const redact = value => {
      const text = String(value).replace(/([?&]token=)[^\s&#]+/gi, '$1[redacted]');
      return address.token ? text.split(address.token).join('[redacted]') : text;
    };
    const DefaultWebSocket = api.ServerConnection.makeSettings().WebSocket;
    // The Node transport supports headers. Keep the token out of WebSocket
    // URLs, proxy access logs, and error messages as well as canvas documents.
    class AuthenticatedWebSocket extends DefaultWebSocket {
      constructor(url, protocols) {
        super(url, protocols, { headers: address.token ? { Authorization: `token ${address.token}` } : {},
          followRedirects: false, handshakeTimeout: requestTimeoutMs, maxPayload: 8 * 1024 * 1024 });
      }
    }
    // Authorization headers do not follow redirects to a different endpoint.
    // A timeout bounds every REST request without timing out kernel execution.
    const settings = api.ServerConnection.makeSettings({ baseUrl: address.baseUrl, token: address.token,
      WebSocket: AuthenticatedWebSocket, appendToken: false,
      init: { cache: 'no-store', credentials: 'omit', redirect: 'error' },
      fetch: async (input, init) => {
        const response = await fetch(input, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
        if (response.ok) return response;
        // The upstream client logs server tracebacks. Error replies are not
        // code output, so expose a redacted message without a remote traceback.
        const value = await response.json().catch(() => ({}));
        return new Response(JSON.stringify({ message: redact(value.message || `Server returned ${response.status}.`) }),
          { status: response.status, statusText: response.statusText, headers: { 'content-type': 'application/json' } });
      },
    });
    connections.set(id, { id, baseUrl: address.baseUrl, settings, redact, kernels: new Map(), owned: new Set(), paths: new Map(), mutations: 0 });
    try { return await list(id); }
    catch (error) { connections.delete(id); throw error; }
  }
  function remember(connection, kernel) {
    const entry = { kernel, generation: connection.kernels.get(kernel.id)?.generation || 1, restarting: false };
    // A manually started kernel may reject its initial info before the caller
    // requests an attach. The caller still sees the actual handshake result.
    void kernel.info.then(() => { entry.initialized = true; }, () => {});
    connection.kernels.set(kernel.id, entry);
    kernel.statusChanged.connect((_, state) => {
      if ((state === 'restarting' || state === 'autorestarting') && !entry.restarting) {
        entry.generation++;
        entry.restarting = true;
      } else if (state === 'idle') entry.restarting = false;
    });
    return entry;
  }
  async function verifyPython(connection, entry, fresh) {
    const { kernel } = entry;
    // The client sends kernel_info on the first socket open. Its info promise
    // caches that reply forever, so subsequent attaches need a fresh probe.
    const probe = async () => {
      if (fresh || !entry.initialized) return kernel.info;
      if (kernel.connectionStatus === 'disconnected') await kernel.reconnect();
      return (await kernel.requestKernelInfo())?.content;
    };
    if (!entry.checking) {
      let disposed;
      const stopped = new Promise(resolve => { disposed = () => resolve(undefined); });
      kernel.disposed.connect(disposed);
      entry.checking = bounded(Promise.race([probe(), stopped]), requestTimeoutMs, 'The selected kernel did not respond.')
        .finally(() => { kernel.disposed.disconnect(disposed); entry.checking = undefined; });
    }
    let info;
    try { info = await entry.checking; }
    catch {
      get(connection.id);
      const connected = kernel.connectionStatus === 'connected';
      // Drop unanswered probes and stop background socket retries. Never
      // abandon a submitted request or an explicit restart to clean a probe.
      if (!entry.executing && !entry.restarting) kernel.dispose();
      if (!connected) throw failure(502, 'Cannot connect to the selected kernel.', 'offline');
      throw failure(504, 'The selected kernel did not respond.', 'not-ready');
    }
    get(connection.id);
    if (kernel.connectionStatus !== 'connected') throw failure(502, 'The selected kernel is disconnected.', 'offline');
    checkState(kernel.status);
    if (info?.status !== 'ok' || !info.language_info?.name) throw failure(409, 'The kernel did not report its language.', 'not-ready');
    if (String(info.language_info.name).toLowerCase() !== 'python') throw failure(409, 'Select a Python kernel.', 'language');
    entry.verified = true;
  }
  async function attach(connectionId, kernelId, verify = false) {
    const connection = get(connectionId);
    if (typeof kernelId !== 'string' || !kernelId || kernelId.length > 512 || kernelId === '.' || kernelId === '..') {
      throw failure(400, 'Select an existing kernel.', 'missing');
    }
    let entry = connection.kernels.get(kernelId);
    let model;
    let fresh = false;
    if (verify || !entry || entry.kernel.isDisposed) {
      const api = services();
      try { model = await api.KernelAPI.getKernelModel(kernelId, connection.settings); }
      catch (error) { throw serverError(connection, error); }
      get(connectionId);
      if (model?.id !== kernelId) throw failure(404, 'The selected kernel is no longer available.', 'missing');
      entry = connection.kernels.get(kernelId);
      // A newly created kernel may remain "starting" until its first
      // kernel_info request. Only the ID returned by our POST gets this grace.
      const starting = model.execution_state === 'starting' && connection.owned.has(kernelId) && !entry?.verified;
      if (verify && !starting && model.execution_state && model.execution_state !== 'unknown') checkState(model.execution_state);
      if (!entry || entry.kernel.isDisposed) {
        entry = remember(connection, new api.KernelConnection({ model, serverSettings: connection.settings, handleComms: false }));
        fresh = true;
      }
    }
    if (verify) await verifyPython(connection, entry, fresh);
    return { connection, entry, model };
  }
  async function kernelAttach({ connectionId, kernelId }) {
    const { connection, entry, model } = await attach(connectionId, kernelId, true);
    return { kernel: publicKernel(connection, { ...model, execution_state: entry.kernel.status }) };
  }
  async function start({ connectionId, kernelName, path }) {
    const connection = get(connectionId);
    if (typeof kernelName !== 'string' || !kernelName || kernelName.length > 512) throw failure(400, 'Select a kernel specification.');
    if (path !== undefined && (typeof path !== 'string' || path.length > 4096 || path.includes('\0'))) throw failure(400, 'Invalid server working directory.');
    const api = services();
    let model;
    connection.mutations++;
    try { model = await api.KernelAPI.startNew({ name: kernelName, ...(path !== undefined && path !== '' && { path }) }, connection.settings); }
    catch (error) { throw serverError(connection, error); }
    finally { connection.mutations--; }
    get(connectionId);
    connection.owned.add(model.id);
    remember(connection, new api.KernelConnection({ model, serverSettings: connection.settings, handleComms: false }));
    return { kernel: publicKernel(connection, model) };
  }
  async function restart({ connectionId, kernelId }) {
    const connection = get(connectionId);
    connection.mutations++;
    try {
      const { entry } = await attach(connectionId, kernelId);
      const before = entry.generation;
      await bounded(entry.kernel.restart(), requestTimeoutMs * 2, 'Kernel restart was requested but is not yet confirmed.');
      const reply = await bounded(entry.kernel.requestKernelInfo(), requestTimeoutMs, 'The restarted kernel has not become ready.');
      if (reply?.content?.status !== 'ok' || entry.kernel.connectionStatus !== 'connected') {
        throw failure(409, 'The restart could not be confirmed.', 'not-ready');
      }
      if (entry.generation === before) entry.generation++;
      // A renewed token can give the same kernel a second client. Retire
      // futures on the old channel only after the restart is confirmed.
      for (const other of connections.values()) {
        if (other === connection || other.baseUrl !== connection.baseUrl) continue;
        const old = other.kernels.get(kernelId);
        if (old) { old.generation++; old.kernel.dispose(); }
      }
      return { kernel: publicKernel(connection, { ...entry.kernel.model, execution_state: entry.kernel.status }) };
    } finally { connection.mutations--; }
  }
  async function interrupt({ connectionId, kernelId }) {
    const { entry } = await attach(connectionId, kernelId);
    await entry.kernel.interrupt();
  }
  async function execute(environment, source, handlers) {
    // Managed notebooks have a private client and their own startup checks.
    const external = environment.type === 'jupyter';
    const { connection, entry } = await attach(environment.connectionId, environment.kernelId, external);
    const { kernel } = entry;
    if (!external) await bounded(kernel.info, requestTimeoutMs, 'The kernel did not become ready. No code was submitted.');
    if (kernel.connectionStatus !== 'connected') throw failure(409, 'The kernel is disconnected. No code was submitted.', 'offline');
    checkState(kernel.status);
    const identity = { type: 'jupyter', connectionId: connection.id, baseUrl: connection.baseUrl,
      kernelId: kernel.id, kernelName: kernel.name, kernelGeneration: entry.generation, shared: true,
      owned: connection.owned.has(kernel.id) };
    handlers.onStart(identity);
    // The official future matches replies and IOPub messages by parent msg_id
    // and resolves only after reply + idle; do not reimplement that protocol.
    const future = kernel.requestExecute({ code: source, silent: false, store_history: true,
      user_expressions: {}, allow_stdin: false, stop_on_error: true }, false);
    entry.executing = true;
    handlers.onMessageId?.(future.msg.header.msg_id);
    const connectionChanged = (_, state) => handlers.onConnection(state);
    kernel.connectionStatusChanged.connect(connectionChanged);
    future.onIOPub = message => handlers.onOutput(message);
    // allow_stdin=false makes input() fail visibly instead of hanging forever.
    future.onStdin = () => handlers.onWarning('Interactive input is not supported by this execution surface.');
    try {
      const reply = await future.done;
      const content = reply.content;
      return { status: content.status === 'ok' ? 'success' : 'error', exitCode: content.status === 'ok' ? 0 : 1,
        error: content.status === 'ok' ? undefined : content.evalue || content.status,
        executionCount: content.execution_count, environment: identity };
    } catch (error) {
      return { status: kernel.status === 'dead' ? 'error' : 'unknown', exitCode: null,
        error: connection.redact(error.message || 'The execution result could not be confirmed.'), environment: identity };
    } finally {
      entry.executing = false;
      kernel.connectionStatusChanged.disconnect(connectionChanged);
      // Retain the official future briefly for late background-thread output.
      // Output remains associated with the original run, never the next run.
      while (lateFutures.size >= 64) {
        const [old, retained] = lateFutures.entries().next().value;
        clearTimeout(retained.timer);
        old.dispose();
        lateFutures.delete(old);
      }
      if (closed || !connections.has(connection.id)) future.dispose();
      else {
        const timer = setTimeout(() => { future.dispose(); lateFutures.delete(future); }, 60000);
        timer.unref?.();
        lateFutures.set(future, { timer, connection });
      }
    }
  }
  function disconnect(connectionId) {
    const connection = get(connectionId);
    if (!closed && (connection.mutations || [...connection.kernels.values()].some(entry => entry.executing))) {
      throw failure(409, 'Finish or resolve active runs before disconnecting this server.', 'active');
    }
    connections.delete(connectionId);
    for (const [future, retained] of lateFutures) if (retained.connection === connection) {
      clearTimeout(retained.timer);
      future.dispose();
      lateFutures.delete(future);
    }
    // Disposing a client never shuts down an attached external kernel.
    for (const { kernel } of connection.kernels.values()) kernel.dispose();
    return { disconnected: true };
  }
  async function close() {
    closed = true;
    for (const id of connections.keys()) disconnect(id);
  }
  return { connect, list, kernelAttach, disconnect, start, restart, interrupt, execute, close,
    sanitize: message => [...connections.values()].reduce((text, connection) => connection.redact(text), String(message || 'Execution operation failed.')),
    key: environment => JSON.stringify(['jupyter', get(environment.connectionId).baseUrl, environment.kernelId]),
    connections: () => [...connections.values()].map(({ id, baseUrl }) => ({ id, baseUrl })) };
}

module.exports = { createJupyterRuntime, serverAddress };
