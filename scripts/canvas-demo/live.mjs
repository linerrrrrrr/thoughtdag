import { watchFile, unwatchFile } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'vite';
import { demoConfig } from './bundle.mjs';
import { permitted, send } from '../../runtime/browser-storage.cjs';
import { validId } from '../../runtime/storage-library.cjs';

const entry = 'scripts/canvas-demo/app.jsx';
const product = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>
  <body data-type-surface="screen">
    <div id="root"></div><style id="variant"></style>
    <script>parent.mountCanvas(window)</script>
    <script type="module" src="/${entry}"></script>
  </body></html>`;

export async function serve(render, files, { localHistory, scenes, chapters } = {}) {
  const resume = (localHistory || scenes) && process.env.THOUGHTDAG_DEMO_RESUME;
  const address = localHistory || scenes ? '/preview/' + (validId(resume) ? resume : randomUUID()) : '/';
  const port = Number(process.env.THOUGHTDAG_DEMO_PORT || 6173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid demo port');
  const config = demoConfig();
  if (chapters) config.resolve.alias.unshift({
    find: /^\.\.\/lib\/ruler-reference-labels$/, replacement: resolve('scripts/canvas-demo/chapters/references.js'),
  });
  config.plugins.push({
    name: 'canvas-demo-pages',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (scenes && req.url === address + '/scene') {
          if (!permitted(req, 'x-thoughtdag-scene') || req.headers.host !== '127.0.0.1:' + req.socket.localPort) {
            return send(res, 403, {});
          }
          try {
            if (req.method === 'GET') return send(res, 200, await scenes.read());
            if (req.method === 'HEAD') {
              res.setHeader('X-Scene-Revision', await scenes.version());
              return send(res, 200, {});
            }
            return send(res, 405, {});
          } catch {
            return send(res, 500, {});
          }
        }
        if (![address, '/canvas.html'].includes(req.url)) return next();
        if (req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
            !['GET', 'HEAD'].includes(req.method)) return res.writeHead(403).end();
        try {
          const shell = req.url === address;
          const html = shell ? await render() : await server.transformIndexHtml(req.url, product);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' blob: data:; " +
              "style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:* blob: data:; frame-ancestors 'self'",
          });
          res.end(html);
        } catch (error) {
          next(error);
        }
      });
      // A variant or exported graph can live outside Vite's source tree.
      // Watch only the paths passed by the caller, without serving their directories.
      const refresh = () => server.ws.send({ type: 'custom', event: 'demo:reload' });
      for (const file of files) watchFile(file, { interval: 400 }, refresh);
      server.httpServer.once('close', () => {
        for (const file of files) unwatchFile(file, refresh);
      });
    },
  });
  const server = await createServer({
    ...config, cacheDir: 'node_modules/.vite-canvas-demo',
    optimizeDeps: { entries: [entry], include: ['react-dom/client', 'react-dom/server'] },
    server: {
      host: '127.0.0.1', port, cors: false,
      fs: {
        allow: ['src', 'node_modules', 'scripts/canvas-demo', 'runtime/design-system',
          'workbench', '.storybook', 'design-reviews/node-header.png', 'public/favicon.svg'].map(file => resolve(file)),
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.thoughtdag.json'],
      },
      watch: { ignored: ['**/local-data/**', '**/Canvas Files/**', '**/.office-runtime/**', '**/local-tests/**', '**/tmp/**'] },
    },
  });
  await server.listen();
  console.log('http://127.0.0.1:' + server.httpServer.address().port + address);
}
