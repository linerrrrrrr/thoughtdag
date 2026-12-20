// Explicitly invoked Windows x64 lab checks. The product's own management
// endpoint owns the service. Keep test files separate from application data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createOfficeDeployment } from '../runtime/office-deployment.mjs';
import officePaths from '../runtime/office-paths.cjs';
import { createOfficeRuntime } from '../runtime/onlyoffice-service.mjs';
import { startNativeOffice } from '../runtime/native-office.mjs';

const action = process.argv[2];
assert.ok(['check', 'offline', 'start', 'stop', 'restart', 'remove', 'roundtrip', 'server-only', 'probe'].includes(action));
const assets = process.env.THOUGHTDAG_OFFICE_LAB;
assert.ok(assets && path.isAbsolute(assets), 'Set THOUGHTDAG_OFFICE_LAB to an isolated fixture directory');
const root = path.join(assets, 'thoughtdag-live-test');
await mkdir(root, { recursive: true });
const folder = await mkdtemp(path.join(root, action + '-'));
const report = { action, date: new Date().toISOString(), platform: process.platform, node: process.version };
const started = performance.now();
const env = { THOUGHTDAG_PACKAGED_HOME: root };
const deployment = createOfficeDeployment({ dataRoot: root, bundleDir: path.join(assets, 'office-server'), env });
let native, runtime;
const staticFiles = new Map([['/', 'index.html'], ['/office.js', 'office.js']]);
const http = createServer(async (req, res) => {
  if (staticFiles.has(req.url)) {
    try {
      const data = await readFile(path.join(assets, 'page', staticFiles.get(req.url)));
      res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html' : 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch { res.writeHead(404); res.end(); }
    return;
  }
  if (!runtime) { res.writeHead(503); res.end(); return; }
  await deployment.handle(runtime)(req, res, () => runtime.handle(req, res));
});
await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + http.address().port;
async function request(route, body) {
  const response = await fetch(origin + '/api/office/' + route, {
    headers: { origin, 'content-type': 'application/json', 'x-thoughtdag-office': '1' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'HTTP ' + response.status), { status: response.status });
  return data;
}
try {
  if (['roundtrip', 'server-only', 'probe'].includes(action)) native = await startNativeOffice(path.join(assets, 'native-office'), origin);
  runtime = createOfficeRuntime({ dataRoot: native ? folder : root, getServerEnv: deployment.environment, env,
    nativeOrigin: native?.origin, nativeConvert: native?.convert });
  await runtime.start();
  report.before = await request('deployment');
  console.log('BEFORE', JSON.stringify(report.before));
  assert.equal(report.before.engine, 'ready');
  if (native) {
    assert.ok(report.before.healthy, 'Start the dedicated service first');
    if (action === 'probe') {
      report.local = (await request('runtime')).local;
      report.server = (await request('runtime', { mode: 'server' })).server;
      assert.ok(report.server.available);
      // Exercise the opposite direction as well. No session or signed URL
      // is needed to establish that the callback ingress answers.
      const state = JSON.parse(await readFile(path.join(await officePaths.managedDirectory(root), 'state.json'), 'utf8'));
      const { id, callback } = state.current;
      assert.match(id, /^[0-9a-f]{64}$/);
      const cli = path.resolve(process.env.ProgramFiles, 'Docker/Docker/resources/bin/docker.exe');
      const { stdout: probe } = await promisify(execFile)(cli, ['exec', id, 'curl', '-s', '--max-time', '7', '-o', '/dev/null',
        '-w', '%{http_code}', 'http://host.docker.internal:' + callback + '/'], { encoding: 'utf8', windowsHide: true, timeout: 12000 });
      report.returnPath = Number(probe);
      assert.equal(report.returnPath, 404);
      assert.equal((await request('runtime', { mode: 'local' })).mode, 'local');
    } else {
      const { roundtrip } = await import('./fixtures/office-live-roundtrip.mjs');
      await roundtrip({ folder, origin, assets, request, report, serverOnly: action === 'server-only' });
    }
  } else if (action !== 'check') {
    if (action === 'offline') {
      assert.equal(report.before.state, 'absent');
      assert.equal(report.before.offline, true);
    }
    await request('deployment', { action, confirm: true });
    await deployment.idle();
  }
  report.after = await request('deployment');
  assert.ok(!report.after.error, report.after.error);
  if (action !== 'check') {
    if (action === 'remove') assert.equal(report.after.state, 'absent');
    else if (action === 'stop') assert.equal(report.after.state, 'stopped');
    else assert.equal(report.after.healthy, true);
  }
  report.passed = true;
} catch (error) {
  report.passed = false;
  // Neither editor configurations nor callback URLs belong in test reports.
  report.error = String(error.message).split('\n')[0].replace(/https?:\/\/\S+/gi, '[url]').slice(0, 210);
  report.location = error.stack?.split('\n').filter(line => /^ +at /.test(line)).slice(0, 3).map(line => line.trim()).join(' ');
  process.exitCode = 1;
} finally {
  await runtime?.close();
  await native?.close();
  http.closeAllConnections();
  http.close();
  report.ms = Math.round(performance.now() - started);
  await writeFile(path.join(folder, 'result.json'), JSON.stringify(report, null, 2));
  console.log('RESULT', JSON.stringify(report));
}
