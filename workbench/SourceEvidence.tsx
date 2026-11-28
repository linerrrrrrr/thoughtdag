import { useEffect, useState } from 'react';

// Source snippets live in the development workbench. Load a file only when its
// evidence is displayed, including in a standalone static build.
const files = import.meta.glob<string>([
  '/src/components/**/*.{tsx,css}', '/src/design-system/*.css', '/src/index.css',
  '/src/App.tsx', '/src/main.tsx', '/src/lib/anchored-menu.ts', '/src/lib/canvas-html*.{ts,tsx,css}', '/runtime/status-pages/*.{html,css}',
  '/runtime/design-system/*.css',
], {query:'?raw',import:'default'});
const cache = new Map<string, Promise<string>>();
export function SourceEvidence({ source, expanded }: { source: string; expanded?: boolean }) {
  const separator = source.indexOf('#');
  const path = separator < 0 ? source : source.slice(0, separator);
  const marker = separator < 0 ? '' : source.slice(separator + 1);
  const [file,setFile] = useState({ path:'', content:'' });
  useEffect(() => {
    let active = true;
    const load = files['/' + path];
    if (load) {
      const promise = cache.get(path) ?? load();
      cache.set(path,promise);
      void promise.then(content => { if (active) setFile({ path,content }); });
    }
    return () => { active = false; };
  },[path]);
  const lines = file.path === path ? file.content.split(/\r?\n/) : [];
  const lineMarker = /^L(\d+)$/.exec(marker);
  const index = lineMarker ? Number(lineMarker[1])-1 : lines.findIndex(line => line.includes(marker));
  const start = Math.max(0,index-2);
  const blockEnd = path.endsWith('.css') && index >= 0 && lines[index]?.includes('{')
    ? lines.findIndex((line,i) => i >= index && line.includes('}')) : -1;
  const end = Math.max(index+6,blockEnd+1);
  return <details className="wb-source-evidence" open={expanded || undefined}>
    <summary><code>{path}{index >= 0 && ':' + (index+1)}</code></summary>
    {index >= 0 && lines.length ? <pre tabIndex={0} aria-label={path + ' 源码片段'}><code>{lines.slice(start,end)
      .map((line,offset) => String(start + offset + 1).padStart(4) + '  ' + line).join('\n')}</code></pre>
      : <p>{files['/'+path] && !lines.length ? '读取源码…' : '源码定位 ' + source}</p>}
  </details>;
}
