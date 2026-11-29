import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { storyNameFromExport, toId } from 'storybook/internal/csf';

const root = new URL('../', import.meta.url);
const resolve = name => new URL(name, root);
const groups = { canvas: '画布与节点', content: '内容与阅读', controls: '设置与基础控件', workspace: '工作区' };
const existing = new Map([['CanvasSettingSwitch', 'setting-switch--off'], ['DraftExecutionPicker', 'source-picker--closed']]);
const canvas = /^(Canvas|Connection|ContentNode|Edge|Frame|Node|Overview|Paradigm|Resize|RunnableNode|Selection|Thought|Zoom)/;
const groupFor = file => file.includes('/ui/') ? 'controls'
  : !file.includes('/focus-panel/') && canvas.test(path.basename(file)) ? 'canvas' : 'content';

function walk(dir) {
  return fs.readdirSync(resolve(dir), { withFileTypes: true }).flatMap(entry => {
    const file = dir + '/' + entry.name;
    return entry.isDirectory() ? walk(file) : [file];
  });
}

// Read the same literal labels the preview factories receive, without importing
// application modules into the catalog, the manager, or the Node build process.
function exampleLabels() {
  const labels = new Map();
  for (const file of walk('workbench/examples').filter(f => f.endsWith('.tsx'))) {
    const ast = ts.createSourceFile(file, fs.readFileSync(resolve(file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const constants = new Map();
    function visit(node) {
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isStringLiteralLike(node.initializer))
        constants.set(node.name.getText(ast), node.initializer.text);
      if (ts.isPropertyAssignment(node) && ts.isCallExpression(node.initializer)) {
        const call = node.initializer;
        if (call.expression.getText(ast) === 'part' && call.arguments.length >= 3) {
          const [parent,title,description] = call.arguments;
          if (ts.isStringLiteralLike(title) && ts.isStringLiteralLike(description)) {
            labels.set(node.name.getText(ast), {title:title.text,description:description.text,category:labels.get(parent.text)?.category ?? '内容与阅读'});
          }
        }
        if (['entry','example'].includes(call.expression.getText(ast)) && call.arguments.length >= 4) {
          const text = call.arguments.slice(0,3).map(a => ts.isStringLiteralLike(a) ? a.text : constants.get(a.getText(ast)));
          const groupFirst = /examples\/(canvas|controls)/.test(file);
          const [title, category, description] = groupFirst ? [text[1],text[0],text[2]] : text;
          if (title && description) labels.set(node.name.getText(ast), { title, category, description });
        }
      }
      ts.forEachChild(node,visit);
    }
    visit(ast);
  }
  return labels;
}

export function componentInventory() {
  const result = [];
  for (const file of walk('src/components').filter(p => p.endsWith('.tsx'))) {
    const ast = ts.createSourceFile(file, fs.readFileSync(resolve(file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const statement of ast.statements) {
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        const key = path.basename(file, '.tsx');
        result.push({ key, file, symbol: key, group: groupFor(file) });
        continue;
      }
      if (!statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
      let symbols = [];
      if (ts.isFunctionDeclaration(statement) && statement.name) symbols = [statement.name];
      if (ts.isVariableStatement(statement)) symbols = statement.declarationList.declarations
        .filter(d => d.initializer && (ts.isCallExpression(d.initializer) || ts.isArrowFunction(d.initializer))).map(d => d.name);
      for (const symbol of symbols) {
        const name = symbol.getText(ast);
        if (!/^[A-Z][a-zA-Z0-9]*$/.test(name)) continue;
        const isDefault = statement.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword);
        const key = isDefault && !file.endsWith('/index.tsx') ? path.basename(file, '.tsx') : name;
        result.push({ key, file, symbol: name, group: groupFor(file) });
      }
    }
  }
  const extra = JSON.parse(fs.readFileSync(resolve('workbench/surfaces.json'), 'utf8'));
  for (const row of extra) result.push(row);
  for (const group of Object.keys(groups)) {
    const file = resolve('workbench/examples/' + group + '-surfaces.json');
    if (fs.existsSync(file)) result.push(...JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  const seen = new Set(), labels = exampleLabels();
  return result.sort((a,b) => a.key.localeCompare(b.key, 'en')).map(entry => {
    if (seen.has(entry.key)) throw new Error('Duplicate component ' + entry.key);
    seen.add(entry.key);
    return { ...entry, ...labels.get(entry.key), storyId: existing.get(entry.key) ?? toId('parts-' + entry.group, storyNameFromExport(entry.key)) };
  });
}

const items = componentInventory();
if (process.argv.includes('--check')) {
  for (const item of items) {
    if (!existing.has(item.key) && (!item.title || !item.description))
      throw new Error('Missing example metadata: ' + item.key);
  }
  const registry = JSON.parse(fs.readFileSync(resolve('src/design-system/typography-registry.json'),'utf8'));
  for (const [file,symbols] of Object.entries(registry.modules)) {
    if (file !== 'src/App.tsx' && !file.startsWith('src/components/')) continue;
    for (const symbol of symbols.filter(n => /^[A-Z]/.test(n))) {
      if (!items.some(row => row.file === file && row.symbol === symbol))
        throw new Error('Missing registered UI part: ' + file + '#' + symbol);
    }
  }
}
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
fs.mkdirSync(resolve('workbench/generated/'), {recursive: true});
for (const [name, content] of output) {
  const file = resolve('workbench/generated/' + name);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === content) continue;
  if (process.argv.includes('--check')) throw new Error('Run npm run storybook:sync to update ' + name);
  fs.writeFileSync(file, content);
}
console.log('Registered ' + items.length + ' component and surface entries.');
