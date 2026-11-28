// Include only source files referenced by the catalog in the private workbench bundle.
const files = import.meta.glob<string>([
  '/src/index.css',
  '/src/components/LandingPage.css',
  '/src/components/LandingPage.tsx',
  '/src/components/CanvasLayoutPanel.css',
  '/src/components/CanvasSettingSwitch.tsx',
  '/src/components/ui/AgentModelOptions.css',
  '/src/components/ui/ModelPicker.tsx',
  '/src/components/ui/NodeExecutionPicker.tsx',
  '/src/lib/anchored-menu.ts',
], { eager: true, query: '?raw', import: 'default' });

export function SourceEvidence({ source }: { source: string }) {
  const separator = source.indexOf('#');
  const path = separator < 0 ? source : source.slice(0, separator);
  const marker = separator < 0 ? '' : source.slice(separator + 1);
  const lines = files['/' + path]?.split(/\r?\n/);
  const index = marker && lines ? lines.findIndex(line => line.includes(marker)) : -1;
  const start = Math.max(0, index - 2);
  // A CSS selector can introduce a long block. Include its declarations when showing a binding.
  const blockEnd = path.endsWith('.css') && index >= 0 && lines?.[index].includes('{')
    ? lines.findIndex((line, lineIndex) => lineIndex >= index && line.includes('}')) : -1;
  const end = Math.max(index + 6, blockEnd + 1);
  return <details className="wb-source-evidence">
    <summary><code>{path}{index >= 0 && `:${index + 1}`}</code></summary>
    {lines && index >= 0
      ? <pre tabIndex={0} aria-label={`${path} 源码片段`}><code>{lines.slice(start, end)
        .map((line, offset) => `${String(start + offset + 1).padStart(4)}  ${line}`).join('\n')}</code></pre>
      : <p>源码定位 <code>{source}</code></p>}
  </details>;
}
