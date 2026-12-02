import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { storyNameFromExport, toId } from 'storybook/internal/csf';

const repository = fileURLToPath(new URL('..', import.meta.url));
const groups = { canvas: '画布与节点', content: '内容与阅读', controls: '设置与基础控件', workspace: '工作区' };
const existing = new Map([['CanvasSettingSwitch', 'setting-switch--off'], ['DraftExecutionPicker', 'source-picker--closed']]);
const canvas = /^(Canvas|Connection|ContentNode|Edge|Frame|Node|Overview|Paradigm|Resize|RunnableNode|Selection|Thought|Zoom)/;
const groupFor = file => file === 'src/App.tsx' ? 'workspace' : file.includes('/ui/') ? 'controls'
  : !file.includes('/focus-panel/') && canvas.test(path.basename(file)) ? 'canvas' : 'content';

export function isInventoryInput(file) {
  return file === 'src/design-system/typography-registry.json' || file === 'workbench/surfaces.json'
    || file === 'src/App.tsx'
    || (file.startsWith('src/components/') || file.startsWith('workbench/examples/')) && file.endsWith('.tsx')
    || /^workbench\/examples\/[^/]+-surfaces\.json$/.test(file);
}

function walk(root, dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const file = dir + '/' + entry.name;
    return entry.isDirectory() ? walk(root, file) : [file];
  });
}

function parseTsx(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const error = ast.parseDiagnostics[0];
  if (error) {
    const { line, character } = ast.getLineAndCharacterOfPosition(error.start ?? 0);
    throw new Error(file + ':' + (line + 1) + ':' + (character + 1) + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  return ast;
}

// Read the same literal labels the preview factories receive, without importing
// application modules into the catalog, the manager, or the Node build process.
function exampleLabels(file, ast) {
  const labels = [];
  const constants = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isStringLiteralLike(node.initializer))
      constants.set(node.name.getText(ast), node.initializer.text);
    if (ts.isPropertyAssignment(node) && ts.isCallExpression(node.initializer)) {
      const call = node.initializer;
      const factory = call.expression.getText(ast);
      if (factory === 'part') {
        const [parent,title,description] = call.arguments;
        if (!title || !description || !ts.isStringLiteralLike(title) || !ts.isStringLiteralLike(description) || !title.text || !description.text)
          throw new Error('Missing example metadata: ' + file + '#' + node.name.getText(ast));
        labels.push([node.name.getText(ast), {title:title.text,description:description.text,parent:parent.text}]);
      }
      if (factory === 'entry' || factory === 'example') {
        const text = call.arguments.slice(0,3).map(a => ts.isStringLiteralLike(a) ? a.text : constants.get(a.getText(ast)));
        const groupFirst = /examples\/(canvas|controls)/.test(file);
        const [title, category, description] = groupFirst ? [text[1],text[0],text[2]] : text;
        if (!title || !description || call.arguments.length < 4) throw new Error('Missing example metadata: ' + file + '#' + node.name.getText(ast));
        labels.push([node.name.getText(ast), { title, category, description }]);
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(ast);
  return labels;
}

const componentName = /^[A-Z][a-zA-Z0-9]*$/;

function defaultComponent(file, symbol) {
  const base = path.basename(file, '.tsx');
  const stem = base === 'index' ? path.basename(path.dirname(file)) : base;
  const key = componentName.test(base) ? base : symbol && componentName.test(symbol) ? symbol
    : stem.split(/[^a-zA-Z0-9]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join('');
  if (!componentName.test(key)) throw new Error('Name the default component in ' + file + ' so it has a valid story export.');
  return { key, file, symbol: symbol ?? 'default', group: groupFor(file) };
}

function exportedComponents(file, ast) {
  const result = [];
  for (const statement of ast.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      let body = statement.expression;
      while (ts.isCallExpression(body) && body.arguments[0]) body = body.arguments[0];
      const symbol = ts.isIdentifier(body) ? body.text : ts.isFunctionExpression(body) ? body.name?.text : undefined;
      result.push(defaultComponent(file, symbol));
      continue;
    }
    if (!statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(statement) && !statement.name && statement.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      result.push(defaultComponent(file));
      continue;
    }
    let symbols = [];
    if (ts.isFunctionDeclaration(statement) && statement.name) symbols = [statement.name];
    if (ts.isVariableStatement(statement)) symbols = statement.declarationList.declarations
      .filter(d => d.initializer && (ts.isCallExpression(d.initializer) || ts.isArrowFunction(d.initializer)
        || ts.isFunctionExpression(d.initializer))).map(d => d.name);
    for (const symbol of symbols) {
      const name = symbol.getText(ast);
      if (!componentName.test(name)) continue;
      const isDefault = statement.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword);
      result.push(isDefault ? defaultComponent(file, name) : { key: name, file, symbol: name, group: groupFor(file) });
    }
  }
  return result;
}

export function componentInventory(root = repository, cache = new Map()) {
  const components = ['src/App.tsx', ...walk(root, 'src/components').filter(file => file.endsWith('.tsx'))];
  const examples = walk(root, 'workbench/examples').filter(file => file.endsWith('.tsx'));
  const live = new Set([...components, ...examples]);
  for (const file of cache.keys()) if (!live.has(file)) cache.delete(file);

  // Re-read the actual input even on a watcher notification for a different
  // file. A concurrent publisher can have observed a newer batch of edits.
  function extract(file, collect) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const cached = cache.get(file);
    if (cached?.source === source) return cached.rows;
    const rows = collect(file, parseTsx(file, source));
    cache.set(file, { source, rows });
    return rows;
  }
  const result = components.flatMap(file => extract(file, exportedComponents));
  const labels = new Map();
  for (const file of examples) {
    for (const [key, info] of extract(file, exampleLabels)) {
      const { parent, title, description } = info;
      labels.set(key, 'parent' in info
        ? { title, description, category: labels.get(parent)?.category ?? '内容与阅读' } : info);
    }
  }
  const manual = JSON.parse(fs.readFileSync(path.join(root, 'workbench/surfaces.json'), 'utf8'));
  for (const group of Object.keys(groups)) {
    const file = path.join(root, 'workbench/examples/' + group + '-surfaces.json');
    if (fs.existsSync(file)) manual.push(...JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  const explicit = new Set(manual.map(row => row.key));
  // An explicit entry can describe the same export, for example to identify
  // the panel to inspect inside a full product canvas. Conflicting keys still fail below.
  const entries = result.filter(row =>
    !manual.some(surface => surface.file === row.file && surface.key === row.key && surface.symbol === row.symbol));
  entries.push(...manual);
  const seen = new Set();
  return entries.sort((a,b) => a.key.localeCompare(b.key, 'en')).map(entry => {
    if (seen.has(entry.key)) throw new Error('Duplicate component ' + entry.key);
    seen.add(entry.key);
    const metadata = labels.get(entry.key);
    if (explicit.has(entry.key) && (!Object.hasOwn(groups, entry.group) || !fs.existsSync(path.join(root, entry.file))))
      throw new Error('Invalid workbench surface: ' + entry.key + ' (' + entry.file + ')');
    if (!metadata && explicit.has(entry.key) && !existing.has(entry.key)) throw new Error('Missing example metadata: ' + entry.key);
    const fallback = !metadata && !existing.has(entry.key) ? { title:entry.key, preview:'product-page' } : undefined;
    return { ...entry, ...(metadata ?? fallback), storyId: existing.get(entry.key) ?? toId('parts-' + entry.group, storyNameFromExport(entry.key)) };
  });
}

function verifyRegistry(root, items) {
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'src/design-system/typography-registry.json'),'utf8'));
  for (const [file,symbols] of Object.entries(registry.modules)) {
    if (file !== 'src/App.tsx' && !file.startsWith('src/components/')) continue;
    for (const symbol of symbols.filter(n => /^[A-Z]/.test(n))) {
      if (!items.some(row => row.file === file && row.symbol === symbol))
        throw new Error('Missing registered UI part: ' + file + '#' + symbol);
    }
  }
}
function generatedFiles(items) {
  const output = new Map([['inventory.json', JSON.stringify(items, null, 2) + '\n']]);
  for (const [group, label] of Object.entries(groups)) {
    const stories = items.filter(row => row.group === group && !existing.has(row.key));
    const lines = [
      '// Generated by scripts/workbench-inventory.mjs.',
      "import { componentStory } from '../RegisteredStory';",
      '',
      "export default { id: 'parts-" + group + "', title: '组件/" + label + "' };",
      '',
      ...stories.map(row => 'export const ' + row.key + " = { ...componentStory('" + row.key + "'), name: " + JSON.stringify(row.title ?? row.key) + ' };'),
    ];
    output.set(group + '.stories.tsx', lines.join('\n') + '\n');
  }
  return output;
}

function publishFile(temp, file) {
  // Windows can briefly deny replacement while an indexer or another build
  // has the destination open. Keep the old complete file visible throughout.
  const deadline = Date.now() + 1000;
  for (let delay = 10; ; delay = Math.min(delay * 2, 100)) {
    try {
      fs.renameSync(temp, file);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EBUSY', 'EACCES', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

export function syncWorkbenchInventory(root = repository, { check = false, cache = new Map() } = {}) {
  const dir = path.join(root, 'workbench/generated');
  const changed = new Set();
  // Dev, build and the explicit sync command may share a checkout. Publish only
  // complete files, then re-read the authoritative inputs after any write so a
  // slower publisher cannot leave an older catalog behind.
  for (;;) {
    const items = componentInventory(root, cache);
    verifyRegistry(root, items);
    const pending = [];
    for (const [name, content] of generatedFiles(items)) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== content) pending.push({ name, file, content });
    }
    if (!pending.length) return { count: items.length, changed: [...changed] };
    if (check) throw new Error('Stale generated workbench files: ' + pending.map(p => p.name).join(', '));
    fs.mkdirSync(dir, { recursive: true });
    for (const { name, file, content } of pending) {
      const temp = path.join(dir, '.' + name + '.' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, content, { flag: 'wx' });
        publishFile(temp, file);
        changed.add(name);
      } finally { fs.rmSync(temp, { force: true }); }
    }
  }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { count } = syncWorkbenchInventory(repository, { check:process.argv.includes('--check') });
  console.log('Registered ' + count + ' component and surface entries.');
}
