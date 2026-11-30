import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin, ResolvedConfig } from 'vite';

export function verifySourceOutput(): Plugin {
  let config: ResolvedConfig;
  let build: typeof import('./source-build.mjs');
  let initialKey: string | undefined;
  let outDir: string;
  return {
    name: 'thoughtdag-source-output',
    enforce: 'post',
    async configResolved(resolved) {
      config = resolved;
      outDir = path.resolve(config.root, config.build.outDir);
      // Run the same native Node module as the desktop launcher and packager.
      build = await import(pathToFileURL(path.join(config.root, 'scripts/source-build.mjs')).href);
    },
    buildStart() {
      const cache = path.join(config.root, 'node_modules', '.cache', 'thoughtdag-source-build');
      if (config.command === 'build' && !config.build.ssr && !config.build.lib && !outDir.startsWith(cache + path.sep)) {
        initialKey = build.sourceKey(config.root, process.env, config.mode, config.base);
      }
    },
    writeBundle(_options, bundle) {
      if (!initialKey || !bundle['index.html']) return;
      if (initialKey !== build.sourceKey(config.root, process.env, config.mode, config.base)) {
        throw new Error('Source changed during the build. Retry with the updated checkout.');
      }
      build.recordWebBuild(config.root, outDir, initialKey, Object.keys(bundle), config.build.copyPublicDir && config.publicDir);
    },
    async configurePreviewServer() {
      await build.ensureSourceBuild({ root: config.root, outDir, mode: config.mode, base: config.base,
        verifyOnly: outDir !== path.join(config.root, 'dist') });
    },
  };
}
