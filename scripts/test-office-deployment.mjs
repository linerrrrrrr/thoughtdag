// HTTP contract and container command transcripts. Never contacts a real
// daemon. If staged release assets exist, also builds their real OCI archive.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createOfficeDeployment } from '../runtime/office-deployment.mjs';
import { createOfficeRuntime } from '../runtime/onlyoffice-service.mjs';
import { image, offlineAvailable, prepareOfflineImage } from '../runtime/office-image.mjs';

const endpoint = 'npipe:////./pipe/dockerDesktopLinuxEngine';
const bundleDir = path.resolve('.office-runtime/office-server');
const fakeError = code => Object.assign(new Error(code), { code, public: true });
function engine() {
  const calls = [], volumes = new Map(), containers = new Map();
  const state = { calls, volumes, containers, healthy: true, mismatch: false, conflicts: 0, blocker: undefined };
  state.run = async (args, options = {}) => {
    calls.push(args);
    if (args[0] === 'context') return endpoint;
    assert.deepEqual(args.slice(0, 2), ['--host', endpoint]);
    const [command, action] = args.slice(2);
    const name = args.at(-1);
    const find = id => [...containers.values()].find(item => item.Id === id);
    const labels = () => Object.fromEntries(args.flatMap((value, i) => value === '--label' ? [args[i + 1].split('=')] : []));
    if (command === 'version') return 'linux/amd64';
    if (command === 'image') {
      if (action === 'pull') {
        assert.equal(name, image.repository + '@' + image.amd64.manifest);
        if (state.blocker) await state.blocker;
        return '';
      }
      if (action === 'load') {
        assert.ok((await stat(args[args.indexOf('--input') + 1])).size > 900000000);
        return '';
      }
      assert.equal(action, 'inspect');
      if (state.containerd) {
        if (name === image.amd64.config) throw fakeError('resource_missing');
        assert.equal(name, image.amd64.manifest);
        return JSON.stringify({ Id: image.amd64.manifest, Architecture: 'amd64', Os: 'linux' });
      }
      return JSON.stringify({ Id: state.mismatch ? 'wrong-image-id' : image.amd64.config, Architecture: 'amd64', Os: 'linux' });
    }
    if (action === 'inspect') {
      const resource = command === 'container' ? containers.get(name) : volumes.get(name);
      if (!resource) throw fakeError('resource_missing');
      return JSON.stringify(resource);
    }
    if (command === 'volume') {
      if (action === 'create') {
        assert.equal(volumes.has(name), false);
        volumes.set(name, { Name: name, Driver: 'local', Labels: labels() });
      } else {
        assert.equal(action, 'rm');
        assert.ok(volumes.delete(name));
      }
      return '';
    }
    assert.equal(command, 'container');
    if (action === 'create') {
      const id = randomBytes(32).toString('hex');
      const [host, port, target] = args[args.indexOf('--publish') + 1].split(':');
      assert.equal(host, '127.0.0.1');
      assert.equal(target, '80');
      assert.equal(name, state.containerd ? image.amd64.manifest : image.amd64.config);
      assert.equal(args[args.indexOf('--pull') + 1], 'never');
      assert.ok(args.includes('JWT_SECRET') && /^[a-f0-9]{64}$/.test(options.secret));
      assert.ok(!args.join(' ').includes(options.secret));
      const mounts = args.flatMap((item, i) => {
        if (item !== '--mount') return [];
        const [, source, dest] = args[i + 1].split(',');
        return [{ Type: 'volume', Name: source.slice(4), Destination: dest.slice(4) }];
      });
      const key = args[args.indexOf('--name') + 1];
      containers.set(key, {
        Id: id, Image: name, key, Config: { Labels: labels(), Env: ['JWT_SECRET=' + options.secret] },
        Mounts: mounts, State: { Running: false },
        HostConfig: { PortBindings: { '80/tcp': [{ HostIp: host, HostPort: port }] } },
      });
      return id;
    }
    const instance = find(name);
    assert.ok(instance, 'Container operation requires exact ID');
    if (action === 'rm') {
      assert.ok(!instance.State.Running);
      containers.delete(instance.key);
    } else if (action === 'stop') instance.State.Running = false;
    else {
      assert.ok(['start', 'restart'].includes(action));
      if (state.conflicts > 0) { state.conflicts--; throw fakeError('port_in_use'); }
      instance.State = { Running: true, Health: { Status: state.healthy ? 'healthy' : 'unhealthy' } };
    }
    return name;
  };
  return state;
}

async function fixture({ env = {}, mock = engine(), run = mock.run } = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'office-operator-'));
  const fetchImpl = async () => new Response('true');
  const deployment = createOfficeDeployment({ dataRoot, env, bundleDir, run, fetchImpl, readyTimeoutMs: 0 });
  const host = createOfficeRuntime({ dataRoot, env, getServerEnv: deployment.environment, fetchImpl,
    nativeOrigin: 'http://127.0.0.1:33351', nativeConvert: async () => assert.fail('converter not used') });
  await host.start();
  const handle = deployment.handle(host);
  const server = createServer((req, res) => handle(req, res, () => host.handle(req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const api = 'http://127.0.0.1:' + server.address().port;
  const request = async (data, headers = {}, suffix = 'deployment') => {
    const response = await fetch(api + '/api/office/' + suffix, { method: data ? 'POST' : 'GET',
      headers: { 'x-thoughtdag-office': '1', origin: api, 'content-type': 'application/json', ...headers },
      ...(data && { body: JSON.stringify(data) }) });
    return { status: response.status, body: await response.json() };
  };
  const operate = async action => {
    const queued = await request({ action, confirm: true });
    assert.equal(queued.status, 202, JSON.stringify(queued.body));
    await deployment.idle();
    return (await request()).body;
  };
  return { dataRoot, deployment, host, mock, request, operate, async close() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await host.close();
    await deployment.idle();
    await rm(dataRoot, { recursive: true, force: true });
  } };
}

const f = await fixture();
try {
  const { mock, request, operate, host } = f;
  await request(undefined, {}, 'health');
  await host.runtime();
  assert.equal(mock.calls.length, 0, 'Local editing does not inspect Docker');
  assert.equal((await request({ action: 'install', confirm: false })).status, 400);
  assert.equal((await request({ action: 'remove', confirm: true, id: 'foreign' })).status, 400);
  assert.equal((await request({ action: 'install', confirm: true }, { origin: 'http://localhost:3123' })).status, 403);
  assert.equal((await request(undefined, { 'x-thoughtdag-office': '' })).status, 403);
  assert.equal(mock.calls.length, 0);
  assert.equal((await request()).body.engine, 'ready');
  mock.mismatch = true;
  assert.equal((await operate('install')).error, 'image_mismatch');
  assert.equal(mock.volumes.size, 0);
  mock.mismatch = false;
  mock.conflicts = 1;
  let release;
  mock.blocker = new Promise(resolve => { release = resolve; });
  assert.equal((await request({ action: 'install', confirm: true })).status, 202);
  assert.equal((await request({ action: 'install', confirm: true })).status, 409);
  await assert.rejects(host.setMode('server'), /office_busy/);
  release();
  await f.deployment.idle();
  const installed = (await request()).body;
  assert.equal(installed.state, 'running', JSON.stringify(installed));
  assert.equal(installed.healthy, true);
  assert.equal(mock.volumes.size, 4);
  assert.equal(mock.containers.size, 1);
  const secret = (await f.deployment.environment()).ONLYOFFICE_JWT_SECRET;
  assert.ok(secret && !JSON.stringify([installed, mock.calls]).includes(secret));
  const before = mock.calls.length;
  await host.runtime();
  assert.equal(mock.calls.length, before, 'Passive local-mode settings never invoke the container engine');
  const managed = [...mock.containers.values()][0];
  managed.Config.Env = ['JWT_SECRET=other'];
  await assert.rejects(host.setMode('server'), /mode_unavailable/);
  assert.equal((await host.runtime()).mode, 'local');
  managed.Config.Env = ['JWT_SECRET=' + secret];
  assert.equal((await host.setMode('server')).mode, 'server');
  managed.State.Running = false;
  assert.equal((await request({ name: 'blocked.docx' }, {}, 'sessions')).body.error, 'document_service_unavailable');
  managed.State.Running = true;
  assert.equal((await request({ action: 'remove', confirm: true })).body.error, 'switch_to_local');
  assert.equal((await host.setMode('local')).mode, 'local');
  assert.equal((await operate('stop')).state, 'stopped');
  assert.equal((await operate('start')).state, 'running');
  assert.equal((await operate('restart')).healthy, true);

  const data = path.join(f.dataRoot, 'office-server', 'managed', 'state.json');
  const record = JSON.parse(await readFile(data, 'utf8'));
  const old = [...mock.containers.values()][0];
  record.current.version = '9.0.0';
  record.current.config = old.Image = 'sha256:' + '0'.repeat(64);
  await writeFile(data, JSON.stringify(record));
  mock.healthy = false;
  assert.equal((await operate('upgrade')).error, 'health_timeout');
  assert.equal(old.State.Running, true);
  assert.equal((await f.deployment.environment()).ONLYOFFICE_JWT_SECRET, secret);
  assert.equal(mock.volumes.size, 4);
  mock.healthy = true;
  assert.equal((await operate('upgrade')).healthy, true);
  assert.equal(old.State.Running, false);
  assert.notEqual((await f.deployment.environment()).ONLYOFFICE_JWT_SECRET, secret);
  const current = [...mock.containers.values()].at(-1);
  const originalLabels = current.Config.Labels;
  current.Config.Labels = {};
  assert.equal((await operate('remove')).state, 'conflict');
  assert.equal(mock.containers.size, 2);
  current.Config.Labels = originalLabels;
  const volume = mock.volumes.get(current.Mounts[1].Name);
  const labels = volume.Labels;
  volume.Labels = {};
  assert.equal((await operate('remove')).error, 'ownership_conflict');
  assert.equal(mock.containers.size, 2);
  volume.Labels = labels;
  assert.equal((await operate('remove')).state, 'absent');
  assert.equal(mock.containers.size + mock.volumes.size, 0);
  assert.deepEqual(await f.deployment.environment(), {});
  console.log('PASS protected deployment, pinned image, port conflict, lifecycle, upgrade rollback, safe removal (injected CLI)');
  mock.containerd = true;
  assert.equal((await operate('install')).healthy, true);
  assert.equal((await request()).body.updateAvailable, false);
  assert.equal((await operate('upgrade')).error, 'already_installed');
  assert.equal((await operate('remove')).state, 'absent');
  console.log('PASS containerd manifest identity, ownership and upgrade check');
  if (await offlineAvailable(bundleDir, 'amd64')) {
    assert.equal((await operate('offline')).healthy, true);
    assert.equal((await operate('remove')).state, 'absent');
    console.log('PASS amd64 offline release archive digest and import invocation (injected CLI)');
  }
} finally { await f.close(); }

const profile = await mkdtemp(path.join(tmpdir(), 'office-profile-'));
const desktop = await fixture({ env: { THOUGHTDAG_OFFICE_PROFILE: profile } });
try {
  const managed = path.join(profile, 'office-server', 'managed');
  const state = path.join(managed, 'state.json');
  const legacy = path.join(desktop.dataRoot, 'office-deployment');
  await desktop.host.runtime();
  await desktop.request();
  await assert.rejects(stat(path.dirname(managed)), { code: 'ENOENT' });
  assert.equal((await desktop.operate('install')).healthy, true);
  const record = await readFile(state, 'utf8');
  await assert.rejects(stat(legacy), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(profile, 'office-server', 'office-config.json')), { code: 'ENOENT' });
  assert.equal((await desktop.host.setMode('server')).mode, 'server');
  assert.equal(JSON.parse(await readFile(path.join(desktop.dataRoot, 'office-mode.json'), 'utf8')).mode, 'server');
  await desktop.host.setMode('local');
  await rename(managed, legacy);
  assert.equal((await desktop.request()).body.healthy, true);
  assert.equal((await desktop.operate('restart')).healthy, true);
  await assert.rejects(stat(state), { code: 'ENOENT' });
  await mkdir(managed);
  await writeFile(state, record);
  assert.equal((await desktop.request()).body.error, 'invalid_deployment');
  await assert.rejects(desktop.host.setMode('server'), /mode_unavailable/);
  assert.equal((await desktop.operate('remove')).error, 'invalid_deployment');
  assert.equal(desktop.mock.containers.size, 1);
  await rm(state);
  assert.equal((await desktop.operate('remove')).state, 'absent');
  assert.equal(desktop.mock.containers.size, 0);
  assert.equal((await desktop.operate('install')).healthy, true);
  assert.ok((await stat(state)).isFile());
  assert.equal((await desktop.operate('remove')).state, 'absent');
  console.log('PASS explicit install, profile layout, legacy lifecycle, conflict protection and reinstall');
} finally {
  await desktop.close();
  await rm(profile, { recursive: true, force: true });
}

for (const options of [
  { env: { ONLYOFFICE_URL: 'http://127.0.0.1:5000' }, field: 'external', value: true },
  { env: { DOCKER_HOST: 'ssh://remote' }, field: 'engine', value: 'unsupported' },
  { env: { DOCKER_CONTEXT: '--switch' }, field: 'engine', value: 'unsupported' },
  { run: async () => { throw fakeError('engine_missing'); }, field: 'engine', value: 'missing' },
]) {
  const test = await fixture(options);
  try {
    const result = (await test.request()).body;
    assert.equal(result[options.field], options.value);
    assert.equal(test.mock.calls.length, 0);
  } finally { await test.close(); }
}
console.log('PASS external settings, remote endpoint refusal and missing runtime (injected CLI)');

for (const architecture of ['amd64', 'arm64']) {
  if (!await offlineAvailable(bundleDir, architecture)) {
    console.log('SKIP offline archive verification without staged ' + architecture + ' extension');
    continue;
  }
  const tmp = await mkdtemp(path.join(tmpdir(), 'office-archive-'));
  try {
    const file = path.join(tmp, 'verified.tar');
    await prepareOfflineImage(bundleDir, architecture, file);
    const input = await open(file);
    try {
      const total = (await stat(file)).size;
      const files = new Map();
      let index = 0;
      while (index < total - 1024) {
        const block = Buffer.alloc(512);
        await input.read(block, 0, 512, index);
        const filename = block.toString('utf8', 0, 100).split('\0')[0];
        const size = parseInt(block.toString('ascii', 124, 135), 8);
        const crc = parseInt(block.toString('ascii', 148, 154), 8);
        block.fill(' ', 148, 156);
        assert.equal(block.reduce((sum, value) => sum + value, 0), crc);
        if (filename.endsWith('.json')) {
          const bytes = Buffer.alloc(size);
          await input.read(bytes, 0, size, index + 512);
          files.set(filename, JSON.parse(bytes));
        } else files.set(filename, size);
        index += 512 * (1 + Math.ceil(size / 512));
      }
      assert.equal(index + 1024, total);
      assert.deepEqual(files.get('manifest.json')[0].RepoTags, []);
      assert.equal(files.get('index.json').manifests[0].digest, image[architecture].manifest);
      assert.ok(files.get(files.get('manifest.json')[0].Config) > 0);
      assert.ok(files.get('manifest.json')[0].Layers.every(name => files.get(name) > 0));
      console.log('PASS ' + architecture + ' verified untagged OCI archive (' + total + ' bytes)');
    } finally { await input.close(); }
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
