import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const fixture = await mkdtemp(path.join(tmpdir(), 'thoughtdag-dev-launcher-'))
const api = port => `http://127.0.0.1:${port}`

async function reservePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

async function run(frontPort, backPort, extraArgs, extraEnv) {
  const env = { ...process.env }
  for (const key of ['PORT', 'VITE_API_BASE', 'VITE_PORT', 'VITE_STRICT_PORT']) delete env[key]
  const launcher = spawn(process.execPath, ['scripts/dev-vite-server.mjs', '--host', '127.0.0.1', ...extraArgs], {
    cwd: fixture, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let log = ''
  for (const stream of [launcher.stdout, launcher.stderr]) stream.on('data', data => { log += data })
  const exited = once(launcher, 'exit')
  async function ready(url) {
    for (let i = 0; i < 150 && launcher.exitCode === null; i++) {
      const response = await fetch(url).catch(() => null)
      if (response?.ok) return response.text()
      await delay(100)
    }
    throw new Error(`Service did not start at ${url}\n${log}`)
  }
  try {
    assert.equal(await ready(api(backPort)), 'ready:' + frontPort, 'The proxy must trust the selected frontend port')
    const module = await ready(api(frontPort) + '/app.js')
    const expectedBase = extraEnv.VITE_API_BASE || `http://localhost:${backPort}`
    assert.ok(module.includes(JSON.stringify(expectedBase)), 'Vite must receive the intended API base')
    await fetch(api(backPort) + '/stop', { method: 'POST' })
    const [code] = await Promise.race([exited, delay(10000, ['timed out'], { ref: false })])
    assert.equal(code, 7, log)
    await assert.rejects(fetch(api(frontPort) + '/app.js'), 'Vite is still listening after the proxy exited')
  } finally {
    if (launcher.exitCode === null && launcher.signalCode === null) {
      await fetch(api(backPort) + '/stop', { method: 'POST' }).catch(() => {})
      await Promise.race([exited, delay(6000, undefined, { ref: false })])
      if (launcher.exitCode === null && launcher.signalCode === null) launcher.kill()
    }
  }
}

try {
  await mkdir(path.join(fixture, 'scripts'))
  await copyFile(path.join(repo, 'scripts/dev-vite-server.mjs'), path.join(fixture, 'scripts/dev-vite-server.mjs'))
  await symlink(path.join(repo, 'node_modules'), path.join(fixture, 'node_modules'), 'junction')
  await writeFile(path.join(fixture, 'vite.config.mjs'), "export default { cacheDir: './cache' }")
  await writeFile(path.join(fixture, 'app.js'), 'export default import.meta.env.VITE_API_BASE')
  await writeFile(path.join(fixture, 'server.mjs'), `
    import { createServer } from 'node:http'
    const server = createServer((req, res) => {
      res.end('ready:' + process.env.VITE_PORT)
      if (req.method === 'POST' && req.url === '/stop') server.close(() => process.exit(7))
    })
    server.listen(Number(process.env.PORT), '127.0.0.1')
  `)
  const reservations = await Promise.all([reservePort(), reservePort()])
  const [front, back] = reservations.map(server => server.address().port)
  await Promise.all(reservations.map(server => new Promise(resolve => server.close(resolve))))
  await writeFile(path.join(fixture, '.env'), 'PORT=1\nVITE_PORT=1\n')
  await writeFile(path.join(fixture, '.env.local'), `PORT=${back}\nVITE_PORT=${front}\nVITE_STRICT_PORT=1\n`)
  await run(front, back, [], {})
  await run(back, front, ['--port', String(back), '--strictPort'], {
    PORT: String(front), VITE_API_BASE: 'http://custom.test/api',
  })
  console.log('PASS combined startup, port and API overrides, exit status and sibling cleanup')
} finally {
  await rm(fixture, { recursive: true, force: true })
}
