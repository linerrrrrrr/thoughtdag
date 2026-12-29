import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'vite';

const directory = 'runtime/status-pages';
const prefix = '/' + directory + '/';

export function nativeStatusPages(): Plugin {
  return {
    name: 'workbench-native-status-pages',
    enforce: 'post',
    config(config, { command }) {
      if (command !== 'build') return;
      const input = config.build?.rollupOptions?.input;
      const entries = readdirSync(directory).filter(name => name.endsWith('.html'))
        .map(name => path.resolve(directory, name));
      // Storybook registers its preview entry before this plugin runs.
      const inputs = typeof input === 'string' ? [input] : Object.values(input ?? []);
      return { build: { rollupOptions: { input: [...inputs, ...entries] } } };
    },
    configureServer(server) {
      // The Storybook builder serves only its own iframe as HTML middleware.
      server.middlewares.use(async (req, res, next) => {
        const [pathname, query] = (req.url ?? '').split('?', 2);
        if (!pathname.startsWith(prefix)) return next();
        // Source evidence imports the same file as text. Vite owns module
        // requests, while the native preview needs a rendered HTML document.
        const params = new URLSearchParams(query);
        if (['import', 'raw', 'url', 'html-proxy'].some(key => params.has(key))) return next();
        const name = pathname.slice(prefix.length);
        if (path.basename(name) !== name || !name.endsWith('.html')) return next();
        try {
          const source = await readFile(path.resolve(directory, name), 'utf8');
          const html = await server.transformIndexHtml(pathname, source);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(html);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return next();
          next(error);
        }
      });
    },
    handleHotUpdate({ file, server }) {
      const page = '/' + path.relative(server.config.root, file).split(path.sep).join('/');
      if (page.startsWith(prefix) && page.endsWith('.html')) {
        // The source inspector also imports the HTML as text. Vite's module
        // update for that import would otherwise skip reloading the actual page.
        server.ws.send({ type: 'full-reload', path: page });
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.path.startsWith(prefix)) return;
        return html
          // The product serves this callback at /oauth/. In the gallery its
          // dependencies sit beside the other status pages.
          .replace(/(<base\b[^>]*?\bhref\s*=\s*["'])\/oauth\/(?=["'])/i, '$1./')
          // The builder inserts its preview-only mock runtime in every HTML
          // entry. Native product pages run standalone and do not use it.
          .replace(/<script type="module" src="\.?\/vite-inject-mocker-entry\.js"><\/script>/, '');
      },
    },
  };
}
