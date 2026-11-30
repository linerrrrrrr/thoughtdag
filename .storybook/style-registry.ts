import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import postcss from 'postcss';
import type { Plugin } from 'vite';

type Entry = { key: string; file: string; symbol: string; marker?: string };
type Binding = { part: string; property: string; source: string; token?: string; local?: string };
type Rule = { selector: string; property: string; value: string; source: string; names: string[] };
const properties: Record<string, string> = {
  'font-size': '字号', 'line-height': '行高', 'border-radius': '圆角',
  'border-top-left-radius': '左上圆角', 'border-top-right-radius': '右上圆角',
  'border-bottom-left-radius': '左下圆角', 'border-bottom-right-radius': '右下圆角',
};
const role = /^(?:meta|control|body|title|heading|section|page|2xs|xs|sm|base|lg|xl|2xl)$/;
const localFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = dir + '/' + entry.name;
  return entry.isDirectory() ? localFiles(file) : [file];
});

function declarations(file: string, sheet: postcss.Root, offset = 0): Rule[] {
  const rules: Rule[] = [];
  sheet.walkDecls(decl => {
    if (!(decl.prop in properties) || decl.parent?.type !== 'rule') return;
    const selector = decl.parent.selector;
    const names = [...selector.matchAll(/\.([A-Za-z][\w-]*)|\[(data-[\w-]+)(?:=["']([^"']+)["'])?/g)]
      .flatMap(m => [m[1] || m[2], ...(m[3] ? [m[3]] : [])]);
    rules.push({ selector, names, property: properties[decl.prop], value: decl.value,
      source: file + '#L' + ((decl.source?.start?.line ?? 1) + offset) });
  });
  return rules;
}

function componentText(entry: Entry, source: string, ast: ts.SourceFile) {
  if (entry.file.endsWith('.html') || entry.file.endsWith('.ts')) return { text: source, start: 0 };
  const spans = new Map<string, ts.Node>();
  let fragment: ts.Node | undefined;
  function collect(node: ts.Node) {
    if (entry.marker && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.getText(ast).includes(entry.marker))
      fragment = ts.isJsxOpeningElement(node) ? node.parent : node;
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isFunctionExpression(node)) && node.name)
      spans.set(node.name.getText(ast), node);
    ts.forEachChild(node, collect);
  }
  collect(ast);
  const owner = fragment ?? spans.get(entry.symbol);
  if (!owner) return { text: source, start: 0 };
  return { text: owner.getText(ast), start: ast.getLineAndCharacterOfPosition(owner.getStart(ast)).line };
}

function getRegistry(inventory: Entry[], cssFiles: string[]) {
  const definitions: Record<string, { source:string; value:string }[]> = {};
  const rules = cssFiles.flatMap(file => {
    const sheet = postcss.parse(fs.readFileSync(file,'utf8'), {from:file});
    sheet.walkDecls(/^--/,decl => {
      (definitions[decl.prop] ??= []).push({ source:file + '#L' + decl.source?.start?.line, value:decl.value });
    });
    return declarations(file, sheet);
  });
  const cssIndex = fs.readFileSync('src/index.css', 'utf8');
  const tokenDefs = new Set([...cssIndex.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(m => m[1]));
  const bindings: Record<string, Binding[]> = {};
  const sources: Record<string, string> = {};
  const cache = new Map<string, { source: string; ast: ts.SourceFile }>();
  for (const entry of inventory) {
    if (!cache.has(entry.file)) {
      const source = fs.readFileSync(entry.file,'utf8');
      cache.set(entry.file, { source, ast: ts.createSourceFile(entry.file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) });
    }
    const { source, ast } = cache.get(entry.file)!;
    const { text, start } = componentText(entry, source, ast);
    const output = new Map<string, Binding>();
    const add = (part: string, property: string, raw: string, location: string) => {
      const direct = /^var\((--[\w-]+)\)$/.exec(raw)?.[1];
      const binding = { part, property, source: location, ...(direct ? { token: direct } : { local: raw }) };
      output.set([part, property,raw,location].join('|'), binding);
    };
    const markerLine = entry.marker ? source.split(/\r?\n/).findIndex(line => line.includes(entry.marker!)) + 1 : start + 1;
    sources[entry.key] = entry.file + '#L' + Math.max(1, markerLine);
    const identifiers = new Set(text.match(/[\w-]+/g) ?? []);
    for (const [n, line] of text.split(/\r?\n/).entries()) {
      const location = entry.file + '#L' + (start + n + 1);
      for (const m of line.matchAll(/(?:^|[;'"`\s])(border-radius|font-size|line-height)\s*:\s*([^;}'"`]+)/g))
        add('内联样式',properties[m[1]],m[2].trim(),location);
      for (const m of line.matchAll(/\b(fontSize|lineHeight|borderRadius)\s*:\s*(?:'([^']+)'|"([^"]+)"|(\d+(?:\.\d+)?))(?=[,}\s])/g)) {
        const label = {fontSize:'字号',lineHeight:'行高',borderRadius:'圆角'}[m[1]];
        if (label) add('元素样式',label,m[2] ?? m[3] ?? (m[4] + (m[1] === 'lineHeight' ? '' : 'px')),location);
      }
      for (const m of line.matchAll(/(?<![\w-])(text|rounded|leading)-([\w-]+|\[[^\]\s]+\])/g)) {
        const [, kind, name] = m;
        if (kind === 'text' && role.test(name)) {
          add(m[0], '字号', 'var(--text-' + name + ')', location);
          add(m[0], '行高', 'var(--text-' + name + '--line-height)', location);
        } else if (kind === 'rounded') {
          const token = '--radius-' + name;
          if (tokenDefs.has(token)) add(m[0], '圆角', 'var(' + token + ')', location);
          else if (name === 'full' || name === 'none' || name.startsWith('[')) add(m[0], '圆角', name === 'none' ? '0' : name === 'full' ? '全圆角' : name.slice(1,-1), location);
        } else if (kind === 'leading') add(m[0], '行高', name.startsWith('[') ? name.slice(1,-1) : m[0], location);
      }
    }
    const localRules = entry.file.endsWith('.html') ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].flatMap(m =>
      declarations(entry.file, postcss.parse(m[1], {from:entry.file}), text.slice(0,m.index).split('\n').length - 1)) : [];
    for (const rule of rules.concat(localRules)) {
      if (!localRules.includes(rule) && (!rule.names.length || !rule.names.every(n => identifiers.has(n)))) continue;
      add(rule.selector, rule.property, rule.value, rule.source);
    }
    // A repeated utility is the same binding. Keep its first call site.
    const unique = new Map<string, Binding>();
    for (const row of output.values()) {
      const key = [row.part,row.property,row.token || row.local].join('|');
      if (!unique.has(key)) unique.set(key,row);
    }
    bindings[entry.key] = [...unique.values()];
  }
  return { bindings, sources, definitions };
}

export function componentStyleRegistry(): Plugin {
  const id = 'virtual:workbench-style-registry';
  const inventoryFile = 'workbench/generated/inventory.json';
  const styleRoots = ['src', 'runtime/design-system', 'runtime/status-pages'];
  let inputs = new Set<string>();
  return {
    name: 'workbench-style-registry',
    resolveId(source) { if (source === id) return '\0' + id; },
    load(source) {
      if (source !== '\0' + id) return;
      const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8')) as Entry[];
      const cssFiles = styleRoots.flatMap(localFiles).filter(file => file.endsWith('.css'));
      inputs = new Set([inventoryFile, ...inventory.map(entry => entry.file), ...cssFiles]);
      for (const file of inputs) this.addWatchFile(path.resolve(file));
      return 'export default ' + JSON.stringify(getRegistry(inventory, cssFiles));
    },
    handleHotUpdate(ctx) {
      const file = path.relative(process.cwd(), ctx.file).replaceAll('\\','/');
      const addedStylesheet = file.endsWith('.css') && styleRoots.some(root => file.startsWith(root + '/'));
      if (!inputs.has(file) && !addedStylesheet) return;
      const mod = ctx.server.moduleGraph.getModuleById('\0' + id);
      if (mod) { ctx.server.moduleGraph.invalidateModule(mod); return [...ctx.modules, mod]; }
    },
  };
}
