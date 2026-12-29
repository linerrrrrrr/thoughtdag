import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { startNativeOffice } from '../../runtime/native-office.mjs';
import { createOfficeRuntime } from '../../runtime/onlyoffice-service.mjs';
import { createTestServer } from './vite-test-server.mjs';

/** Serve the real UI and optional Windows editor using an isolated, disposable
 * document store. A static run deliberately has no Office endpoints. */
export async function createOfficeTestServer({ cacheDir, output, native = true }) {
  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  process.env.VITE_API_BASE = '';
  const base = path.resolve(output);
  await mkdir(base, { recursive: true });
  let host, assets, dataRoot;
  const server = await createTestServer({
    cacheDir, logLevel: 'error', server: { hmr: false, watch: null, open: false },
    plugins: [{ name: 'office-ui-test-host', enforce: 'pre', configureServer(vite) {
      vite.middlewares.use((req, res, next) => host && req.url.startsWith('/api/office/')
        ? host.handle(req, res, next) : next());
    } }],
  });
  const close = async () => {
    await server.close();
    await host?.close();
    await assets?.close();
    if (dataRoot) {
      assert.equal(path.dirname(dataRoot), base);
      await rm(dataRoot, { recursive: true, force: true });
    }
  };
  try {
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    if (native) {
      const directory = path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native');
      assets = await startNativeOffice(directory, origin);
      dataRoot = await mkdtemp(path.join(base, 'office-test-'));
      host = createOfficeRuntime({ dataRoot, nativeOrigin: assets.origin, nativeConvert: assets.convert, env: {} });
      await host.start();
    }
    return { origin, assetOrigin: assets?.origin, dataRoot, close };
  } catch (error) {
    await close();
    throw error;
  }
}
