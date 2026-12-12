// Host-side build for the disconnected guest. Only browser code is staged.
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';

export async function buildTestPage(outDir) {
  await mkdir(outDir, { recursive: true });
  await build({
    stdin: {
      contents: `export * from './office-document-client';
        export { createEmbeddedEditor } from './office-embedded';`,
      resolveDir: fileURLToPath(new URL('../../src/lib/', import.meta.url)),
      sourcefile: 'office-dual-client.ts', loader: 'ts',
    },
    bundle: true, platform: 'browser', format: 'iife', target: 'es2022', loader: { '.css': 'empty' },
    define: { 'import.meta.env': JSON.stringify({ VITE_API_BASE: '', MODE: 'test' }) },
    globalName: 'office', outfile: path.join(outDir, 'office.js'),
  });
  await writeFile(path.join(outDir, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Document integration test</title>
<link rel="icon" href="data:,">
<style>html,body,#editor-shell,iframe{width:100%;height:100%;margin:0;border:0;display:block;overflow:hidden}</style>
<script src="/office.js"></script></head><body><div id="editor-shell"></div></body></html>`);
}
