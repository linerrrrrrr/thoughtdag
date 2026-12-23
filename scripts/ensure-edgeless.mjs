// Use the same lockfile and per-checkout install guard as the host. Dependencies
// are isolated because the editor icon package declares React 18 peers.
import { fileURLToPath } from 'node:url';
import storageLock from '../runtime/storage-lock.cjs';
import { ensureDependencies } from './source-dependencies.mjs';

const root = fileURLToPath(new URL('../integrations/edgeless/', import.meta.url));
await storageLock.withStorageLock(root + 'node_modules/.cache/edgeless-deps',
  () => ensureDependencies(root, { ...process.env, npm_config_ignore_scripts: 'true' }));
