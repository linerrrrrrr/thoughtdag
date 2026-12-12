import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The catalog authenticates every file, including the replacement font map.
// A missing or corrupt engine must never enable another editor or a remote URL.
export const catalogDigest = '5434f8733fc90ecae75cfbb5c31a5c90a1bf75c66a2c114fd770cf11d86f1c2a';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const pages = fileURLToPath(new URL('./status-pages/', import.meta.url));
const bridgeFiles = new Map(['office.html', 'office-bridge.js', 'typography.css'].map(name => [name, path.join(pages, name)]));
bridgeFiles.set('design-system/cursors.css', path.join(pages, '../design-system/cursors.css'));
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon',
};

export async function readCatalog(directory) {
  const bytes = await readFile(path.join(directory, 'catalog.json'));
  if (digest(bytes) !== catalogDigest) throw new Error('Unexpected document engine catalog');
  return new Map(JSON.parse(bytes));
}

// Serve only immutable engine assets on a separate, ephemeral origin. Neither
// the application API nor a user-selected file path exists on this listener.
export async function startEmbeddedOffice(directory, parentOrigin) {
  const catalog = await readCatalog(directory);
  return startOfficeAssets(directory, parentOrigin, catalog, 'office-bridge.js');
}

export async function startOfficeAssets(directory, parentOrigin, catalog, bridgeScript) {
  const files = new Map(bridgeFiles);
  files.set('office-bridge.js', path.join(pages, bridgeScript));
  if (parentOrigin && !/^http:\/\/127\.0\.0\.1:\d+$/.test(parentOrigin)) throw new Error('Invalid application origin');
  const ancestors = parentOrigin || 'http://127.0.0.1:* http://localhost:*';
  const csp = [
    "default-src 'none'", "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
    "connect-src 'self' blob: data:", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "font-src 'self' data: blob:", "media-src 'self' blob: data:",
    "frame-src 'self' blob:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self' " + ancestors,
  ].join('; ');
  const server = createServer(async (req, res) => {
    const deny = code => res.writeHead(code, { 'cache-control': 'no-store' }).end();
    if (req.headers.host !== '127.0.0.1:' + server.address()?.port
      || !['GET', 'HEAD'].includes(req.method) || req.headers['service-worker']) return deny(403);
    try {
      const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1)).replace(/\/{2,}/g, '/');
      // The local build uses the SDK's stock themes.
      if (name === 'themes.json') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"themes":[]}');
      const bridge = files.has(name);
      if (!bridge && !catalog.has(name)) return deny(404);
      const bytes = await readFile(files.get(name) ?? path.join(directory, name));
      if (!bridge && digest(bytes) !== catalog.get(name)) return deny(500);
      res.writeHead(200, {
        'content-type': mime[path.extname(name)] || 'application/octet-stream',
        'content-length': bytes.length, 'x-content-type-options': 'nosniff',
        'cache-control': bridge ? 'no-store' : 'private, max-age=3600',
        'content-security-policy': csp, 'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch { deny(404); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
