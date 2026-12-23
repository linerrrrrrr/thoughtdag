import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Plugin } from 'vite';

// The editor is a self-contained third-party page. Keep its CSS, Yjs singleton,
// Lit decorators and dependency graph outside the host's module graph.
export function edgelessAssets(root: string): Plugin {
  const dir = resolve(root, 'integrations/edgeless');
  const mime = {
    'board.html': 'text/html; charset=utf-8',
    'board.js': 'text/javascript; charset=utf-8',
    'board.css': 'text/css; charset=utf-8',
  };
  type Key = keyof typeof mime;
  async function bundle() {
    const result = await build({
      absWorkingDir: dir, entryPoints: ['board.js'], outdir: 'dist',
      write: false, format: 'esm', bundle: true, minify: true,
      legalComments: 'eof', target: 'chrome120',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const files = new Map<Key, Uint8Array>();
    files.set('board.html', await readFile(resolve(dir, 'board.html')));
    for (const file of result.outputFiles) {
      files.set(file.path.endsWith('.css') ? 'board.css' : 'board.js', file.contents);
    }
    return files;
  }
  return {
    name: 'thoughtdag-edgeless',
    configureServer(server) {
      let cached: ReturnType<typeof bundle> | undefined;
      server.watcher.on('change', file => { if (file.startsWith(dir)) cached = undefined; });
      server.middlewares.use('/edgeless', async (req, res, next) => {
        const key = req.url?.split('?')[0].slice(1) as Key;
        if (!Object.hasOwn(mime, key)) return next();
        try {
          const files = await (cached ??= bundle());
          res.setHeader('Content-Type', mime[key]);
          res.setHeader('Cache-Control', 'no-store');
          res.end(files.get(key));
        } catch (error) { cached = undefined; next(error); }
      });
    },
    async generateBundle() {
      for (const [key, source] of await bundle()) {
        this.emitFile({ type: 'asset', fileName: 'edgeless/' + key, source });
      }
    },
  };
}
