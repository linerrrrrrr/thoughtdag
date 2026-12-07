import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { renderingOptimizeDeps, renderingPlugins } from '../scripts/vite-rendering';
import { componentStyleRegistry } from './style-registry';
import { ownershipInstrumentation } from './ownership-instrumentation';
import { workbenchInventory } from './inventory-plugin';
import { workbenchCanvasFiles } from './canvas-files-host';

// The application Vite config mounts the local database during development.
// The workbench renders its own fixtures on a separate origin.
export default defineConfig({
  optimizeDeps: renderingOptimizeDeps,
  // Match the product build so document workers can split their imports.
  worker: { format: 'es' },
  plugins: [...renderingPlugins({babel:{plugins:[ownershipInstrumentation]}}), workbenchInventory(), componentStyleRegistry(), workbenchCanvasFiles(), {
    name: 'workbench-startup-fixture',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!importer?.endsWith('/src/main.tsx?wb-boot')) return;
      if (id === './lib/disk-storage') return fileURLToPath(new URL('./boot-storage.fixture.ts',import.meta.url));
      if (id === './app-entry') return fileURLToPath(new URL('./boot-ready.fixture.ts',import.meta.url));
    },
  }],
  envDir: false,
  publicDir: false,
  resolve: {
    alias: [{
      find: /^\/favicon\.svg(?=\?|$)/,
      replacement: fileURLToPath(new URL('../public/favicon.svg', import.meta.url)),
    }, {
      find: /^(?:\.\.\/|\.\/)+(?:lib\/)?openrouter-oauth$/,
      replacement: fileURLToPath(new URL('../workbench/examples/controls/oauth.fixture.ts', import.meta.url)),
    }, {
      find: /^idb-keyval$/,
      replacement: fileURLToPath(new URL('./storage.fixture.ts', import.meta.url)),
    }, {
      find: /^(?:\.\.\/|\.\/)+(?:lib\/)?why-bridge$/,
      replacement: fileURLToPath(new URL('../workbench/examples/content/why.ts', import.meta.url)),
    }, {
      find: /^(?:\.\.\/|\.\/)+(?:lib\/)?embedded$/,
      replacement: fileURLToPath(new URL('../workbench/examples/controls/embedded.fixture.ts', import.meta.url)),
    }, {
      find: /^(?:\.\.\/|\.\/)+(?:lib\/)?agents\/host$/,
      replacement: fileURLToPath(new URL('./agent-host.fixture.ts', import.meta.url)),
    }],
  },
  define: {
    __THOUGHTDAG_DISK_STORAGE_REQUIRED__: false,
    'import.meta.env.VITE_API_BASE': JSON.stringify(''),
  },
});
