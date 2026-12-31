import { defineConfig, loadEnv, normalizePath } from 'vite'
import type { Connect, Plugin } from 'vite'
import { renderingPlugins } from './scripts/vite-rendering'
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { designRegistryGate } from './scripts/design-registry-vite'
import { verifySourceOutput } from './scripts/source-build-vite'

type StorageOptions = { dataRoot: string; database: boolean }

function realPath(file: string) {
  try { return realpathSync.native(file) } catch { return file }
}

function inside(dir: string, file: string) {
  const suffix = relative(dir, file)
  return !suffix || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep))
}

function protectLocalData(privateDirs: string[]): Plugin {
  // Vite's public directory is served separately from its fs.deny checks.
  // Check real paths too, so a linked file or directory retains its privacy.
  const realDirs = privateDirs.map(realPath)
  const guard = (servedDirs: string[]): Connect.NextHandleFunction => (req, res, next) => {
    let pathname: string
    try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname) }
    catch { res.writeHead(400).end(); return }
    const fsPath = pathname.slice('/@fs/'.length)
    const candidates = pathname.startsWith('/@fs/')
      ? [resolve(isAbsolute(fsPath) ? fsPath : '/' + fsPath)]
      : servedDirs.filter(Boolean).map(dir => resolve(dir, '.' + pathname))
    const privateFile = candidates.some(candidate => {
      const file = realPath(candidate)
      return realDirs.some(dir => inside(dir, file))
    })
    if (privateFile) { res.writeHead(403).end(); return }
    next()
  }
  return {
    name: 'thoughtdag-private-data',
    configureServer(server) {
      server.middlewares.use(guard([server.config.root, server.config.publicDir]))
    },
    configurePreviewServer(server) {
      server.middlewares.use(guard([resolve(server.config.root, server.config.build.outDir)]))
    },
  }
}

export default defineConfig(({ command, mode, isPreview }) => {
  const projectRoot = fileURLToPath(new URL('.', import.meta.url))
  // A browser fixture must never pick up the checkout's data directory
  // from .env. Disk-backed tests supply their own temporary home.
  const env = mode === 'test' ? process.env : { ...loadEnv(mode, projectRoot, ''), ...process.env }
  const localRequire = createRequire(import.meta.url)
  const { projectStorage } = localRequire(resolve(projectRoot, 'runtime/project-storage.cjs')) as {
    projectStorage: (root: string, env: NodeJS.ProcessEnv, defaultEnabled: boolean) => StorageOptions | null
  }
  const home = env.THOUGHTDAG_HOME
  const skipStorage = mode === 'test' && (!home || inside(realPath(resolve(projectRoot, 'local-data')), realPath(home)))
  const options = skipStorage ? null
    : projectStorage(projectRoot, env, command === 'serve' && !isPreview && mode !== 'test')
  let disposeRunner: (() => Promise<void>) | undefined
  const attachRunner = (server: import('vite').ViteDevServer | import('vite').PreviewServer) => {
    const { createNodeRunHost } = localRequire(resolve(projectRoot, 'runtime/node-run-http.cjs')) as {
      createNodeRunHost: (root: string) => { handle: Connect.NextHandleFunction; close: () => Promise<void> }
    }
    const dataRoot = options?.dataRoot ?? env.THOUGHTDAG_HOME ?? resolve(homedir(), '.thoughtdag')
    const runner = createNodeRunHost(resolve(dataRoot, 'workspaces'))
    disposeRunner = runner.close
    server.middlewares.use(runner.handle)
    server.httpServer?.once('close', runner.close)
  }
  const storageFile = resolve(projectRoot, 'runtime/browser-storage.cjs')
  if (options) delete localRequire.cache[localRequire.resolve(storageFile)]
  const storage = options ? localRequire(storageFile) as {
    createBrowserStorage: (options: StorageOptions) => (req: IncomingMessage, res: ServerResponse, next: () => void) => void
  } : null
  const privateDirs = ['local-data', 'Canvas Files', '.office-runtime'].map(dir => resolve(projectRoot, dir))
  if (options && !options.database) {
    // Some existing installations put browser-storage/ in the checkout itself.
    if (inside(options.dataRoot, projectRoot)) {
      for (const dir of ['browser-storage', 'desktop-profile', 'workspaces', 'canvases', 'Canvas Files', 'tmp']) {
        privateDirs.push(resolve(options.dataRoot, dir))
      }
    } else privateDirs.push(options.dataRoot)
  }
  return {
    define: { __THOUGHTDAG_DISK_STORAGE_REQUIRED__: JSON.stringify(Boolean(options)) },
    plugins: [verifySourceOutput(), protectLocalData(privateDirs), {
      name: 'thoughtdag-local-runner',
      configureServer: attachRunner,
      configurePreviewServer: options ? attachRunner : undefined,
      closeBundle: () => disposeRunner?.(),
    }, designRegistryGate(), ...renderingPlugins(), ...(storage && options ? [{
      name: 'thoughtdag-local-storage',
      configureServer(server: import('vite').ViteDevServer) {
        // A synchronous hot-edit check can delay socket events past the
        // advertised keep-alive interval. Allow a queued autosave to reach
        // the storage handler without increasing the client's reuse window.
        const http = server.httpServer
        if (http && 'keepAliveTimeoutBuffer' in http) {
          http.keepAliveTimeoutBuffer = Math.max(http.keepAliveTimeoutBuffer, 10_000)
        }
        server.middlewares.use(storage.createBrowserStorage(options))
      },
      configurePreviewServer(server: import('vite').PreviewServer) {
        server.middlewares.use(storage.createBrowserStorage(options))
      },
    }] : [])],
    worker: { format: 'es' },
    // Only app entry points can declare frontend dependencies. Test outputs
    // and staged SDK pages in this checkout run in their own origins.
    optimizeDeps: {
      entries: ['index.html', 'design-system.html'],
      // Keep lazy document import/export in the same React generation as the client.
      include: ['react-dom/client', 'react-dom/server', 'docx', 'docx/html', 'docx-preview', 'mammoth'],
    },
    server: {
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/local-data/**', '**/Canvas Files/**', '**/.office-runtime/**'],
      },
      watch: {
        // Packaging replaces the whole payload tree. On Windows watching that
        // replacement can terminate the dev server that also hosts autosave.
        ignored: [normalizePath(resolve('local-tests')) + '/**', normalizePath(resolve('tmp')) + '/**',
          '**/desktop/payload/**', '**/local-data/**', '**/Canvas Files/**', '**/.office-runtime/**'],
      },
    },
  }
})
