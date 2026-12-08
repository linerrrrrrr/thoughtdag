'use strict';

// Keep authentication and kernel connections on the local host. The canvas
// persists connection identifiers only, never server credentials.
const { randomUUID } = require('node:crypto');

function failure(status, message) { return Object.assign(new Error(message), { status }); }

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
    if (!connection) throw failure(404, 'This server connection has expired. Connect to the server again.');
    return connection;
  };
  const publicKernel = (connection, model) => {
    const entry = connection.kernels.get(model.id);
    return { id: model.id, name: model.name, state: entry?.kernel.status || model.execution_state || 'unknown',
      connections: model.connections, owned: connection.owned.has(model.id), kernelGeneration: entry?.generation || 1 };
  };
  async function list(connectionId) {
    const connection = get(connectionId);
    const api = services();
    try {
      const [specs, models] = await Promise.all([
        api.KernelSpecAPI.getSpecs(connection.settings), api.KernelAPI.listRunning(connection.settings),
      ]);
      return { connectionId, baseUrl: connection.baseUrl,
        kernelspecs: Object.values(specs.kernelspecs || {}).filter(Boolean).map(spec => ({
          name: spec.name, displayName: spec.display_name, language: spec.language,
        })), kernels: models.map(model => publicKernel(connection, model)) };
    } catch (error) { throw failure(502, connection.redact(error.message || 'Cannot read server kernels.')); }
  }
  async function connect({ baseUrl, token }) {
    if (closed) throw failure(503, 'The execution host is closing.');
    const address = serverAddress(baseUrl, token);
    const existing = [...connections.values()].find(connection => connection.baseUrl === address.baseUrl && connection.settings.token === address.token);
    if (existing) return list(existing.id);
    if (connections.size >= maxConnections) throw failure(429, 'Too many server connections. Restart the local host to clear unused connections.');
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
    connections.set(id, { id, baseUrl: address.baseUrl, settings, redact, kernels: new Map(), owned: new Set() });
    try { return await list(id); }
    catch (error) { connections.delete(id); throw error; }
  }
  function remember(connection, kernel) {
    const entry = { kernel, generation: 1, restarting: false };
    connection.kernels.set(kernel.id, entry);
    kernel.statusChanged.connect((_, state) => {
      if ((state === 'restarting' || state === 'autorestarting') && !entry.restarting) {
        entry.generation++;
        entry.restarting = true;
      } else if (state === 'idle') entry.restarting = false;
    });
    return entry;
  }
  async function attach(connectionId, kernelId) {
    const connection = get(connectionId);
    if (typeof kernelId !== 'string' || !kernelId || kernelId.length > 512) throw failure(400, 'Select an existing kernel.');
    let entry = connection.kernels.get(kernelId);
    if (!entry || entry.kernel.isDisposed) {
      const api = services();
      const model = await api.KernelAPI.getKernelModel(kernelId, connection.settings);
      if (!model) throw failure(404, 'The selected kernel is no longer available.');
      entry = remember(connection, new api.KernelConnection({ model, serverSettings: connection.settings, handleComms: false }));
    }
    return { connection, entry };
  }
  async function start({ connectionId, kernelName, path }) {
    const connection = get(connectionId);
    if (typeof kernelName !== 'string' || !kernelName || kernelName.length > 512) throw failure(400, 'Select a kernel specification.');
    if (path !== undefined && (typeof path !== 'string' || path.length > 4096 || path.includes('\0'))) throw failure(400, 'Invalid server working directory.');
    const api = services();
    const model = await api.KernelAPI.startNew({ name: kernelName, ...(path !== undefined && path !== '' && { path }) }, connection.settings);
    connection.owned.add(model.id);
    remember(connection, new api.KernelConnection({ model, serverSettings: connection.settings, handleComms: false }));
    return { kernel: publicKernel(connection, model) };
  }
  async function restart({ connectionId, kernelId }) {
    const { connection, entry } = await attach(connectionId, kernelId);
    const before = entry.generation;
    await bounded(entry.kernel.restart(), requestTimeoutMs * 2, 'Kernel restart was requested but is not yet confirmed.');
    await bounded(entry.kernel.requestKernelInfo(), requestTimeoutMs, 'The restarted kernel has not become ready.');
    if (entry.generation === before) entry.generation++;
    return { kernel: publicKernel(connection, entry.kernel.model) };
  }
  async function interrupt({ connectionId, kernelId }) {
    const { entry } = await attach(connectionId, kernelId);
    await entry.kernel.interrupt();
  }
  async function execute(environment, source, handlers) {
    const { connection, entry } = await attach(environment.connectionId, environment.kernelId);
    const { kernel } = entry;
    await bounded(kernel.info, requestTimeoutMs, 'The kernel did not become ready. No code was submitted.');
    if (kernel.connectionStatus !== 'connected') throw failure(409, 'The kernel is disconnected. No code was submitted.');
    if (kernel.status !== 'idle') throw failure(409, 'The selected kernel is busy or restarting. Wait until it is idle.');
    const identity = { type: 'jupyter', connectionId: connection.id, baseUrl: connection.baseUrl,
      kernelId: kernel.id, kernelName: kernel.name, kernelGeneration: entry.generation, shared: true,
      owned: connection.owned.has(kernel.id) };
    handlers.onStart(identity);
    // The official future matches replies and IOPub messages by parent msg_id
    // and resolves only after reply + idle; do not reimplement that protocol.
    const future = kernel.requestExecute({ code: source, silent: false, store_history: true,
      user_expressions: {}, allow_stdin: false, stop_on_error: true }, false);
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
      kernel.connectionStatusChanged.disconnect(connectionChanged);
      // Retain the official future briefly for late background-thread output.
      // Output remains associated with the original run, never the next run.
      while (lateFutures.size >= 64) {
        const [old, oldTimer] = lateFutures.entries().next().value;
        clearTimeout(oldTimer);
        old.dispose();
        lateFutures.delete(old);
      }
      const timer = setTimeout(() => { future.dispose(); lateFutures.delete(future); }, 60000);
      timer.unref?.();
      lateFutures.set(future, timer);
    }
  }
  async function close() {
    closed = true;
    for (const [future, timer] of lateFutures) { clearTimeout(timer); future.dispose(); }
    lateFutures.clear();
    for (const connection of connections.values()) for (const { kernel } of connection.kernels.values()) kernel.dispose();
    connections.clear();
    // Disposing a client never shuts down an attached external kernel.
  }
  return { connect, list, start, restart, interrupt, execute, close,
    sanitize: message => [...connections.values()].reduce((text, connection) => connection.redact(text), String(message || 'Execution operation failed.')),
    key: environment => JSON.stringify(['jupyter', get(environment.connectionId).baseUrl, environment.kernelId]),
    connections: () => [...connections.values()].map(({ id, baseUrl }) => ({ id, baseUrl })) };
}

module.exports = { createJupyterRuntime, serverAddress };
