// Mirror the plugin's packaged layout without building or mutating dsh/lib.
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadPackagedHarness(lib) {
  await mkdir(join(lib, 'runtime'), { recursive: true });
  const entry = join(lib, 'index.mjs');
  await copyFile(new URL('../../dsh/lib/index.js', import.meta.url), entry);
  for (const name of ['backup-write.cjs', 'zstd-frames.cjs', 'api-model-sources.mjs', 'chat-media.mjs']) {
    await copyFile(new URL('../../runtime/' + name, import.meta.url), join(lib, 'runtime', name));
  }
  return import(pathToFileURL(entry).href);
}
