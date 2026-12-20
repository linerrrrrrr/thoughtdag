import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { image, offlineAvailable, prepareOfflineImage } from './office-image.mjs';
import storageLock from './storage-lock.cjs';
import officePaths from './office-paths.cjs';

const runFile = promisify(execFile);
const route = '/api/office/deployment';
const owner = 'org.thoughtdag.office.owner';
const label = 'org.thoughtdag.office.generation';
const operations = new Set(['install', 'offline', 'upgrade', 'start', 'stop', 'restart', 'remove']);
const fail = (code, status = 409) => Object.assign(new Error(code), { code, status, public: true });
const errorCode = error => error?.public ? error.code : 'deployment_failed';
const random = bytes => randomBytes(bytes).toString('hex');
// Classic image stores identify an image by its configuration digest.
// The containerd store uses the platform manifest digest instead.
const matchesPlatform = (platform, id) => id === platform.config || id === platform.manifest;
const serviceName = entry => 'thoughtdag-office-' + entry.generation;
const mounts = {
  data: '/var/www/onlyoffice/Data', cache: '/var/lib/onlyoffice',
  logs: '/var/log/onlyoffice', fonts: '/usr/share/fonts/truetype/custom',
};
const volumeNames = entry => Object.entries(mounts).map(([suffix, target]) => ({
  name: serviceName(entry) + '-' + suffix, target,
}));

async function dockerExecutable() {
  if (process.platform !== 'win32') return 'docker';
  // Windows also searches the current directory for a bare executable name.
  // A canvas or imported workspace must not be able to provide the CLI.
  const paths = (process.env.PATH || '').split(path.delimiter).map(value => value.replace(/^"|"$/g, ''));
  if (process.env.ProgramFiles) paths.unshift(path.join(process.env.ProgramFiles, 'Docker/Docker/resources/bin'));
  for (const folder of paths) {
    if (!/^[A-Za-z]:[\\/]/.test(folder) || path.resolve(folder).toLowerCase() === process.cwd().toLowerCase()) continue;
    const binary = path.join(folder, 'docker.exe');
    if ((await stat(binary).catch(() => undefined))?.isFile()) return binary;
  }
  throw fail('engine_missing');
}

async function runDocker(args, { timeout = 15000, secret } = {}) {
  const env = { ...process.env };
  delete env.DOCKER_CONTEXT;
  delete env.DOCKER_HOST;
  if (secret) env.JWT_SECRET = secret;
  try {
    const { stdout } = await runFile(await dockerExecutable(), args, {
      env, windowsHide: true, timeout, maxBuffer: 1024 * 1024, shell: false,
    });
    return stdout.trim();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'engine_missing') throw fail('engine_missing');
    if (/no such (?:container|volume|object|image)/i.test(error.stderr)) throw fail('resource_missing');
    if (/address already in use|port is already allocated|ports are not available/i.test(error.stderr)) throw fail('port_in_use');
    throw fail('engine_unavailable');
  }
}

async function localEngine(run, env) {
  // Resolve the active endpoint once. Pin every subsequent invocation to that
  // endpoint, even if another application changes Docker's current context.
  if (env.DOCKER_CONTEXT && !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(env.DOCKER_CONTEXT)) throw fail('engine_unsupported');
  const endpoint = env.DOCKER_HOST && !env.DOCKER_CONTEXT ? env.DOCKER_HOST :
    await run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', ...(env.DOCKER_CONTEXT ? [env.DOCKER_CONTEXT] : [])]);
  if (!/^unix:\/\/\/[^\r\n]+$/.test(endpoint) && !/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/.test(endpoint)) throw fail('engine_unsupported');
  const docker = (args, options) => run(['--host', endpoint, ...args], options);
  const system = await docker(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']);
  if (!['linux/amd64', 'linux/arm64'].includes(system)) throw fail('engine_unsupported');
  return { docker, architecture: system.split('/')[1] };
}

async function availablePort(host) {
  const socket = createServer();
  try {
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, host, resolve); });
    return socket.address().port;
  } finally {
    if (socket.listening) await new Promise(resolve => socket.close(resolve));
  }
}

function validEntry(value) {
  return value && typeof value === 'object' && /^[a-f0-9]{32}$/.test(value.generation)
    && /^[a-f0-9]{64}$/.test(value.secret) && /^sha256:[a-f0-9]{64}$/.test(value.config)
    && (value.id === undefined || /^[a-f0-9]{64}$/.test(value.id))
    && /^\d+(?:\.\d+){2,3}$/.test(value.version)
    && [value.port, value.callback].every(port => Number.isInteger(port) && port > 1024 && port <= 65535);
}

async function inspect(docker, kind, name) {
  try {
    const result = await docker([kind, 'inspect', '--format', '{{json .}}', name]);
    return JSON.parse(result);
  } catch (error) {
    if (error.code === 'resource_missing') return undefined;
    throw error;
  }
}

async function owned(docker, key, entry) {
  const container = await inspect(docker, 'container', serviceName(entry));
  const labels = container?.Config?.Labels;
  const mappings = container?.HostConfig?.PortBindings?.['80/tcp'];
  if (container && (labels?.[owner] !== key || labels?.[label] !== entry.generation
    || !/^[a-f0-9]{64}$/.test(container.Id) || (entry.id && container.Id !== entry.id)
    || container.Image !== entry.config || mappings?.length !== 1
    || mappings[0].HostIp !== '127.0.0.1' || mappings[0].HostPort !== String(entry.port)
    || !volumeNames(entry).every(({ name, target }) => container.Mounts?.some(item =>
      item.Type === 'volume' && item.Name === name && item.Destination === target)))) throw fail('ownership_conflict');
  return container;
}

async function ownedVolume(docker, key, entry, name) {
  const volume = await inspect(docker, 'volume', name);
  if (volume && (volume.Labels?.[owner] !== key || volume.Labels?.[label] !== entry.generation
    || volume.Driver !== 'local' || Object.keys(volume.Options ?? {}).length)) throw fail('ownership_conflict');
  return volume;
}

async function dispose(docker, key, entry) {
  if (!entry) return;
  const container = await owned(docker, key, entry);
  const volumes = volumeNames(entry);
  // Check the entire set before taking the first destructive action.
  for (const { name } of volumes) await ownedVolume(docker, key, entry, name);
  if (container) {
    if (container.State.Running) await docker(['container', 'stop', '--time', '300', container.Id], { timeout: 330000 });
    await docker(['container', 'rm', container.Id]);
  }
  for (const { name } of volumes) {
    if (await ownedVolume(docker, key, entry, name)) await docker(['volume', 'rm', name]);
  }
}

function reply(res, code, value) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}

async function requestAction(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail('json_required', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) throw fail('request_too_large', 413);
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw fail('invalid_action', 400); }
  if (!operations.has(body?.action) || body.confirm !== true || Object.keys(body).length !== 2) throw fail('invalid_action', 400);
  return body.action;
}

// Reads of the managed endpoint never spawn Docker. Detection and lifecycle
// operations are reachable only from the dedicated local settings endpoint.
export function createOfficeDeployment({ dataRoot, bundleDir, env = process.env,
  allowedOrigins = [], run = runDocker, fetchImpl = fetch, readyTimeoutMs = 600000 } = {}) {
  const profile = env.THOUGHTDAG_OFFICE_PROFILE ?? dataRoot;
  async function location() {
    try { return await officePaths.managedDirectory(dataRoot, profile); }
    catch { throw fail('invalid_deployment'); }
  }
  const external = ['ONLYOFFICE_URL', 'ONLYOFFICE_INTERNAL_URL', 'ONLYOFFICE_CALLBACK_BASE_URL', 'ONLYOFFICE_JWT_SECRET']
    .some(key => Boolean(env[key]));
  let action, lastError, job;
  async function readState(root) {
    const file = path.join(root, 'state.json');
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 16384) throw fail('invalid_deployment');
      const state = JSON.parse(await readFile(file, 'utf8'));
      if (state.version !== 1 || !/^[a-f0-9]{32}$/.test(state.owner)
        || [state.current, state.pending, state.retired].some(entry => entry !== undefined && !validEntry(entry))) throw fail('invalid_deployment');
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, owner: random(16) };
      throw fail('invalid_deployment');
    }
  }
  async function publish(root, state) {
    const temporary = path.join(root, random(16) + '.tmp');
    try {
      await writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, path.join(root, 'state.json'));
    } finally { await rm(temporary, { force: true }); }
  }
  async function environment({ active = false } = {}) {
    if (external) return {};
    let state;
    try { state = await readState(await location()); }
    catch { return { ONLYOFFICE_URL: 'invalid' }; }
    const entry = state.current;
    return entry ? {
      ONLYOFFICE_URL: 'http://127.0.0.1:' + entry.port,
      ONLYOFFICE_CALLBACK_BASE_URL: 'http://host.docker.internal:' + entry.callback,
      ONLYOFFICE_CALLBACK_PORT: String(entry.callback), ONLYOFFICE_CALLBACK_HOST: '0.0.0.0',
      ONLYOFFICE_JWT_SECRET: entry.secret,
      // Checking only a TCP port could trust an unrelated process that took
      // over a stopped container's port. Verify ownership before exposing the
      // app's SDK loader, callback URL or document bytes to a managed service.
      ...(active && { verifyServer: async () => {
        const { docker } = await localEngine(run, env);
        const container = await owned(docker, state.owner, entry);
        return !!(container?.State?.Running && container.State.Health?.Status === 'healthy'
          && container.Config.Env?.includes('JWT_SECRET=' + entry.secret));
      } }),
    } : {};
  }

  async function healthy(container, entry) {
    if (!container?.State?.Running || container.State.Health?.Status !== 'healthy') return false;
    try {
      const response = await fetchImpl('http://127.0.0.1:' + entry.port + '/healthcheck',
        { redirect: 'error', signal: AbortSignal.timeout(4000) });
      return response.ok && (await response.text()).trim() === 'true';
    } catch { return false; }
  }

  async function check() {
    const result = { version: image.version, external, engine: 'unavailable', state: 'absent', healthy: false, offline: false,
      ...(action && { action }), ...(lastError && { error: lastError }) };
    if (external) return result;
    try {
      const { docker, architecture } = await localEngine(run, env);
      result.engine = 'ready';
      result.offline = await offlineAvailable(bundleDir, architecture);
      const { current, owner: key, pending } = await readState(await location());
      if (pending && !action) result.error = 'deployment_interrupted';
      if (current) {
        result.version = current.version;
        result.updateAvailable = !matchesPlatform(image[architecture], current.config);
        const container = await owned(docker, key, current);
        if (!container) throw fail('resource_missing');
        result.state = container.State.Running ? 'running' : 'stopped';
        result.healthy = await healthy(container, current);
      }
    } catch (error) {
      const detail = errorCode(error);
      if (detail === 'engine_missing') result.engine = 'missing';
      else if (detail === 'engine_unsupported') result.engine = 'unsupported';
      else if (detail !== 'engine_unavailable') result.state = 'conflict';
      result.error = detail;
    }
    return result;
  }

  async function waitReady(docker, key, entry) {
    const deadline = Date.now() + readyTimeoutMs;
    do {
      const container = await owned(docker, key, entry);
      if (!container?.State?.Running) throw fail('startup_failed');
      if (await healthy(container, entry)) return;
      if (Date.now() >= deadline) break;
      await delay(3000);
    } while (Date.now() <= deadline);
    throw fail('health_timeout');
  }

  async function acquire(root, docker, architecture, offline) {
    const platform = image[architecture];
    if (offline) {
      if (!await offlineAvailable(bundleDir, architecture)) throw fail('offline_unavailable');
      const temporary = await mkdtemp(path.join(root, 'import-'));
      const archive = path.join(temporary, 'server.tar');
      try {
        await prepareOfflineImage(bundleDir, architecture, archive).catch(() => { throw fail('invalid_offline_package'); });
        await docker(['image', 'load', '--input', archive, '--quiet'], { timeout: 1800000 });
      } finally {
        await rm(archive, { force: true });
        await rm(temporary, { recursive: true, force: true });
      }
    } else {
      await docker(['image', 'pull', '--quiet', image.repository + '@' + platform.manifest], { timeout: 1800000 });
    }
    const installed = await inspect(docker, 'image', platform.config) ?? await inspect(docker, 'image', platform.manifest);
    if (!installed || !matchesPlatform(platform, installed.Id) || installed.Architecture !== architecture
      || installed.Os !== 'linux') throw fail('image_mismatch');
    return installed.Id;
  }

  async function launch(root, docker, state, entry) {
    const labels = ['--label', owner + '=' + state.owner, '--label', label + '=' + entry.generation];
    const bindings = [];
    if (await inspect(docker, 'container', serviceName(entry))) throw fail('ownership_conflict');
    for (const { name, target } of volumeNames(entry)) {
      if (await inspect(docker, 'volume', name)) throw fail('ownership_conflict');
      await docker(['volume', 'create', ...labels, name]);
      if (!await ownedVolume(docker, state.owner, entry, name)) throw fail('ownership_conflict');
      bindings.push('--mount', 'type=volume,src=' + name + ',dst=' + target);
    }
    // The entrypoint restarts its workers during first-run initialization.
    // Wait for its log-tail stage before exposing a new endpoint to the app.
    const health = 'pgrep -f "^tail -F /var/log/onlyoffice/" >/dev/null && [ "$(curl -fsS --max-time 4 http://127.0.0.1/healthcheck)" = true ]';
    const environment = ['JWT_SECRET', 'JWT_ENABLED=true', 'JWT_HEADER=Authorization', 'JWT_IN_BODY=true',
      'ALLOW_PRIVATE_IP_ADDRESS=true', 'ALLOW_META_IP_ADDRESS=false', 'EXAMPLE_ENABLED=false', 'WOPI_ENABLED=false', 'PLUGINS_ENABLED=false'];
    const id = await docker(['container', 'create', '--name', serviceName(entry), '--pull', 'never', ...labels, ...bindings,
      '--publish', '127.0.0.1:' + entry.port + ':80', '--add-host', 'host.docker.internal:host-gateway',
      '--restart', 'unless-stopped', '--stop-timeout', '300', '--shm-size', '256m',
      '--health-cmd', health, '--health-interval', '15s', '--health-timeout', '5s', '--health-start-period', '60s', '--health-retries', '40',
      ...environment.flatMap(item => ['--env', item]), entry.config], { secret: entry.secret, timeout: 120000 });
    if (!/^[a-f0-9]{64}$/.test(id)) throw fail('startup_failed');
    entry.id = id;
    await publish(root, state);
    if (!await owned(docker, state.owner, entry)) throw fail('ownership_conflict');
    await docker(['container', 'start', id], { timeout: 120000 });
    await waitReady(docker, state.owner, entry);
  }

  async function install(root, docker, architecture, state, offline) {
    const current = state.current;
    const config = await acquire(root, docker, architecture, offline);
    for (let attempt = 0; attempt < 3; attempt++) {
      const port = await availablePort('127.0.0.1');
      let callback;
      do { callback = await availablePort('0.0.0.0'); } while (callback === port);
      const entry = { generation: random(16), secret: random(32), port, callback,
        version: image.version, config };
      state.pending = entry;
      await publish(root, state);
      try {
        await launch(root, docker, state, entry);
        // Preserve the active generation and its volumes until the replacement
        // has passed both health checks and the settings write has succeeded.
        const next = { version: 1, owner: state.owner, current: entry, retired: current };
        await publish(root, next);
      } catch (error) {
        await dispose(docker, state.owner, entry);
        delete state.pending;
        await publish(root, state);
        if (error.code === 'port_in_use' && attempt < 2) continue;
        throw error;
      }
      if (current) {
        const old = await owned(docker, state.owner, current);
        if (old?.State.Running) await docker(['container', 'stop', '--time', '300', old.Id], { timeout: 330000 });
      }
      return;
    }
  }

  async function execute(request) {
    const root = await location();
    const { docker, architecture } = await localEngine(run, env);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await lstat(root)).isDirectory()) throw fail('invalid_deployment');
    return storageLock.withStorageLock(root, async () => {
      if (await location() !== root) throw fail('invalid_deployment');
      const state = await readState(root);
      const { owner: key, current, pending, retired } = state;
      if (pending) {
        await dispose(docker, key, pending);
        delete state.pending;
        await publish(root, state);
      }
      if (request === 'remove') {
        await dispose(docker, key, current);
        await dispose(docker, key, retired);
        await rm(path.join(root, 'state.json'), { force: true });
        return;
      }
      const container = current && await owned(docker, key, current);
      if (request === 'install' || request === 'offline' || request === 'upgrade') {
        if (request === 'upgrade' && !container) throw fail('resource_missing');
        if (current && request === 'install') throw fail('already_installed');
        if (current && matchesPlatform(image[architecture], current.config)) throw fail('already_installed');
        if (retired) {
          await dispose(docker, key, retired);
          delete state.retired;
          await publish(root, state);
        }
        await install(root, docker, architecture, state, request === 'offline');
        return;
      }
      if (!container) throw fail('resource_missing');
      if (request === 'stop') {
        if (container.State.Running) await docker(['container', 'stop', '--time', '300', container.Id], { timeout: 330000 });
        return;
      }
      if (request === 'restart') await docker(['container', 'restart', '--time', '300', container.Id], { timeout: 330000 });
      else if (!container.State.Running) await docker(['container', 'start', container.Id], { timeout: 120000 });
      await waitReady(docker, key, current);
    });
  }

  function handle(host) {
    return async function deployment(req, res, next) {
      if (req.url?.split('?', 1)[0] !== route) return next();
      try {
        const origin = req.headers.origin;
        const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
          || !loopback.test(req.headers.host || '') || req.headers['x-thoughtdag-office'] !== '1'
          || (!origin && req.method !== 'GET') || (origin && origin !== 'http://' + req.headers.host
            && (env.THOUGHTDAG_PACKAGED_HOME || !allowedOrigins.includes(origin)))) throw fail('forbidden', 403);
        if (req.method === 'GET') return reply(res, 200, await check());
        if (req.method !== 'POST') throw fail('method_not_allowed', 405);
        const request = await requestAction(req);
        if (external) throw fail('external_configuration');
        if (action) throw fail('office_busy');
        // Register the deployment synchronously with the global mode lock.
        // Long pulls must not hold a renderer HTTP request open.
        const running = host.runDeployment(request, () => execute(request));
        action = request;
        lastError = undefined;
        job = running.catch(error => { lastError = errorCode(error); })
          .finally(() => { job = undefined; action = undefined; });
        reply(res, 202, { action });
      } catch (error) {
        const detail = ['switch_to_local', 'office_busy'].includes(error.code) ? error.code : errorCode(error);
        reply(res, error.status ?? 500, { error: detail });
      }
    };
  }
  return { environment, handle, idle: async () => job };
}
