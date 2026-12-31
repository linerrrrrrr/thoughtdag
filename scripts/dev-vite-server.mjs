import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadEnv } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const viteArgs = process.argv.slice(2)
const { values } = parseArgs({
  args: viteArgs,
  options: { mode: { type: 'string', short: 'm' }, port: { type: 'string' } },
  strict: false,
  allowPositionals: true,
})
const config = loadEnv(values.mode || 'development', root, ['PORT', 'VITE_'])
const port = config.PORT || '3001'
const webPort = values.port || config.VITE_PORT || '5173'
const apiBase = config.VITE_API_BASE || `http://localhost:${port}`
if (!values.port && config.VITE_PORT) viteArgs.push('--port', config.VITE_PORT)
if (config.VITE_STRICT_PORT === '1' && !viteArgs.includes('--strictPort')) viteArgs.push('--strictPort')

const children = []
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  // Give the proxy time to close its connections before forcing a stalled child to exit.
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }, 5000).unref()
}

function start(name, args, env) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit', windowsHide: true })
  children.push(child)
  child.once('error', error => {
    console.error(`[dev:vite-server] ${name}: ${error.message}`)
    stop(1)
  })
  child.once('exit', (code, signal) => {
    if (stopping) return
    console.log(`[dev:vite-server] ${name} exited (${signal ?? code}), stopping both services`)
    stop(code ?? 1)
  })
}

start('server', ['server.mjs'], { ...process.env, PORT: port, VITE_PORT: webPort })
start('vite', ['node_modules/vite/bin/vite.js', ...viteArgs], { ...process.env, VITE_API_BASE: apiBase })
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
