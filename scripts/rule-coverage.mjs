// Read-only inventory checks. This module never loads a user's canvas or runs test commands.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { componentInventory } from './workbench-inventory.mjs';
import { planChecks, uniqueChecks } from './acceptance-plan.mjs';
import { journeys, rules } from './rule-coverage.data.mjs';
import { checkVisualStates } from './check-visual-states.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const hasFile = file => fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile();
const filled = value => typeof value === 'string' && !!value.trim();

export function validateRows(rows, axes, inventory, modules, checkExists) {
  const problems = [];
  const byKey = new Map(inventory.map(item => [item.key, item]));
  const used = new Set();
  const files = new Set();
  const names = new Set();
  for (const { name, area, cells, parts, files: sources } of rows) {
    if (!filled(name) || !filled(area) || names.has(name)) problems.push('Invalid or duplicate journey: ' + name);
    names.add(name);
    if (!parts.length && !sources.length) problems.push(name + ': missing source');
    for (const key of parts) {
      if (!byKey.has(key)) problems.push(name + ': unknown workbench key ' + key);
      else files.add(byKey.get(key).file);
      if (used.has(key)) problems.push(name + ': duplicate owner of ' + key);
      used.add(key);
    }
    for (const file of sources) {
      if (!hasFile(file)) problems.push(name + ': missing file ' + file);
      files.add(file);
    }
    for (const k of Object.keys(cells)) if (!Object.hasOwn(axes, k)) problems.push(name + ': unknown rule ' + k);
    if (Object.keys(axes).every(k => cells[k]?.status === 'na')) problems.push(name + ': no applicable rule');
    for (const k of Object.keys(axes)) {
      const cell = cells[k];
      if (!cell || !['covered', 'partial', 'gap', 'na'].includes(cell.status) ||
          !filled(cell.note) || !Array.isArray(cell.checks)) {
        problems.push(name + ': missing or invalid cell ' + k);
        continue;
      }
      if (cell.status === 'covered' && !cell.checks.length) problems.push(name + ': missing evidence for ' + k);
      for (const check of cell.checks) {
        if (!checkExists(check)) problems.push(name + ': unknown check ' + check);
      }
    }
  }
  for (const { key, file } of inventory) if (!used.has(key)) problems.push('Unassigned part: ' + key + ' (' + file + ')');
  for (const file of modules) if (!files.has(file)) problems.push('Unassigned surface file: ' + file);
  return problems;
}

export function validateOverlays(registry, dialogFiles, source) {
  const errors = [];
  const evidence = new Set(), ids = new Set(), files = new Set();
  for (const group of registry.groups) {
    for (const item of group.surfaces) {
      if (!filled(item.id) || ids.has(item.id)) errors.push('Invalid or duplicate overlay: ' + item.id);
      ids.add(item.id);
      if (![item.name, item.entry, item.natural, item.fallback ?? group.fallback,
        item.coexistence ?? group.coexistence].every(filled) || !item.evidence?.length) {
        errors.push('Incomplete overlay: ' + item.id);
      }
      for (const entry of item.evidence ?? []) evidence.add(entry);
    }
    for (const entry of group.evidence) evidence.add(entry);
  }
  for (const item of registry.related) for (const entry of item.evidence) evidence.add(entry);
  for (const entry of evidence) {
    const at = entry.indexOf('#');
    const file = entry.slice(0, at), marker = entry.slice(at + 1);
    if (at <= 0 || !filled(marker) || !source(file)?.includes(marker)) errors.push('Missing overlay evidence: ' + entry);
    else files.add(file);
  }
  for (const file of dialogFiles) if (!files.has(file)) errors.push('Unregistered dialog/menu file: ' + file);
  return errors;
}

function dictionary(locale) {
  const file = 'src/i18n/' + locale + '.ts';
  const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const entries = new Map();
  for (const statement of ast.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (decl.name.text !== locale) continue;
      const obj = ts.isAsExpression(decl.initializer) ? decl.initializer.expression : decl.initializer;
      for (const prop of obj.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer)) {
          throw new Error(file + ': expected a literal message at ' + prop.pos);
        }
        const key = prop.name.text;
        if (entries.has(key)) throw new Error(file + ': duplicate message ' + key);
        entries.set(key, prop.initializer.text);
      }
    }
  }
  if (!entries.size) throw new Error(file + ': no messages found');
  return entries;
}

export function compareMessages(en, zh) {
  const slots = text => [...new Set(text.match(/\{\w+\}/g))].sort().join(',');
  const errors = [];
  for (const key of new Set([...en.keys(), ...zh.keys()])) {
    if (!en.has(key) || !zh.has(key)) errors.push('Missing translation: ' + key);
    else if (slots(en.get(key)) !== slots(zh.get(key))) errors.push('Different placeholders: ' + key);
  }
  return errors;
}

// Resolve a file to its npm alias only for an identical invocation. A different
// environment or flag is a different check. Reuse the planner's suite deduplication.
export function planOwner(check, selected, scripts) {
  const candidates = [check];
  for (const [key, cmd] of Object.entries(scripts)) {
    if (cmd === 'node scripts/' + check) candidates.push(key);
  }
  return selected.find(name => candidates.includes(name)) ??
    selected.find(name => candidates.some(c => !uniqueChecks([name, c]).includes(c))) ?? null;
}

export function acceptanceTable(markdown) {
  const section = markdown.split('## 现有回归入口')[1]?.split(/^## /m)[0];
  const rows = [];
  for (const line of section?.split('\n') ?? []) {
    if (!line.startsWith('|')) continue;
    const [, area, column] = line.split('|').map(s => s.trim());
    if (area === '影响范围' || /^:?-+:?$/.test(area)) continue;
    const commands = [...column.matchAll(/`(npm run |node scripts\/)([\w.:-]+)`/g)];
    if (!commands.length || commands.length !== (column.match(/`/g) ?? []).length / 2) {
      throw new Error('Unknown acceptance command in ' + line);
    }
    for (const [, prefix, check] of commands) rows.push({ area, check, command: prefix + check });
  }
  if (!rows.length) throw new Error('Design acceptance table is missing');
  return rows;
}

// The audit tables are the source for both the written guide and the report.
// Validate references here so a renamed control or test cannot leave a dead path.
export function readDesignAudit(markdown, exists = hasFile) {
  const lines = markdown.split(/\r?\n/);
  function rows(first, width) {
    const start = lines.findIndex(line => line.startsWith('| ' + first + ' |'));
    if (start < 0 || !lines[start + 1]?.startsWith('| ---')) throw new Error('Missing design table: ' + first);
    const items = [];
    for (let i = start + 2; lines[i]?.startsWith('|'); i++) {
      const cells = lines[i].split('|').slice(1, -1).map(value => value.trim());
      if (cells.length !== width || cells.some(value => !filled(value))) throw new Error('Incomplete design row: ' + lines[i]);
      items.push(cells);
    }
    if (!items.length) throw new Error('Empty design table: ' + first);
    return items;
  }
  function sources(cell) {
    const refs = [...cell.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    if (!refs.length || refs.length !== (cell.match(/\]\(/g) ?? []).length) throw new Error('Missing design reference: ' + cell);
    return refs.map(([, label, href]) => {
      const file = path.posix.normalize(path.posix.join('docs/reference', href.split('#')[0]));
      if (!/^(?:DESIGN\.md|(?:src|scripts|docs|runtime)\/[\w./-]+)$/.test(file) || !exists(file)) {
        throw new Error('Missing design file: ' + file);
      }
      return { label, file };
    });
  }
  const layers = rows('层', 4).map(([title, question, source, risk], i) => {
    if (!title.startsWith((i + 1) + ' ')) throw new Error('Unexpected design layer: ' + title);
    return { id: i + 1, title, question, sources: sources(source), risk };
  });
  if (layers.length !== 5) throw new Error('Expected five design layers');
  function ids(value) {
    const keys = value.split('、').map(Number);
    if (keys.some((id, i) => !layers[id - 1] || id <= (keys[i - 1] ?? 0))) throw new Error('Invalid design layers: ' + value);
    return keys;
  }
  const issues = rows('缺口层级', 4).map(([levels, symptom, reason, change]) => ({ layers: ids(levels), symptom, reason, change }));
  const paths = rows('核对层级', 4).map(([levels, action, expected, source]) => ({
    layers: ids(levels), action, expected, checks: sources(source).map(({ file }) => {
      if (!/^scripts\/test-[\w-]+\.mjs$/.test(file)) throw new Error('Invalid design test: ' + file);
      return path.posix.basename(file);
    }),
  }));
  for (const { id, title } of layers) {
    if (!paths.some(row => row.layers.includes(id))) throw new Error('No design acceptance path: ' + title);
  }
  return { layers, issues, paths };
}

// A suite can run several unrelated checks. Only the exact script (or a
// flag-free npm alias) identifies which behavior a matrix cell exercises.
export function linkDesignEvidence(paths, rows, commands, scripts) {
  const canonical = key => /^node scripts\/([\w.-]+\.mjs)$/.exec(scripts[key])?.[1] ?? key;
  const links = new Map();
  const documented = commands.map(c => c.check);
  for (const [index, path] of paths.entries()) {
    for (const key of path.checks) {
      if (!planOwner(key, documented, scripts)) throw new Error('Design check missing from acceptance table: ' + key);
      const id = canonical(key);
      if (!links.has(id)) links.set(id, { paths: [], cells: [] });
      const link = links.get(id);
      if (!link.paths.includes(index)) link.paths.push(index);
    }
  }
  for (const { name, cells } of rows) {
    for (const [rule, cell] of Object.entries(cells)) {
      if (cell.status !== 'covered' && cell.status !== 'partial') continue;
      for (const id of new Set(cell.checks.map(canonical))) {
        links.get(id)?.cells.push({ name, rule, status: cell.status });
      }
    }
  }
  for (const [id, { cells }] of links) {
    if (!cells.length) throw new Error('Design check missing from applicable journey rules: ' + id);
  }
  return key => links.get(canonical(key));
}

export function collectCoverage() {
  const inventory = componentInventory();
  const registry = json('src/design-system/typography-registry.json');
  const overlays = json('src/design-system/overlay-placement.json');
  const scripts = json('package.json').scripts;
  const selected = planChecks([], { all: true }).checks;
  const files = new Set([...Object.keys(registry.modules), ...Object.keys(registry.boundaries)]);
  const dialogs = [];
  // Catch an unregistered file even before the workbench catalog is regenerated.
  for (const file of fs.readdirSync(path.join(root, 'src'), { recursive: true })) {
    if (!file.endsWith('.tsx')) continue;
    const name = 'src/' + file.replaceAll('\\', '/');
    files.add(name);
    if (/\brole\s*=\s*["'](?:alertdialog|dialog|menu|listbox)["']/.test(read(name))) dialogs.push(name);
  }
  const checkExists = key => Object.hasOwn(scripts, key) ||
    (key.endsWith('.mjs') && hasFile(key.startsWith('cli/test/') ? key : 'scripts/' + key));
  const en = dictionary('en');
  const errors = [
    ...validateRows(journeys, rules, inventory, files, checkExists),
    ...checkVisualStates(inventory),
    ...validateOverlays(overlays, dialogs, file => hasFile(file) ? read(file) : null),
    ...compareMessages(en, dictionary('zh')),
  ];
  for (const [name, [label, description, file]] of Object.entries(rules)) {
    if (!filled(label) || !filled(description) || !hasFile(file)) errors.push('Invalid rule: ' + name);
  }
  const evidence = {};
  const audit = readDesignAudit(read('docs/reference/design-system-audit.md'));
  const auditChecks = new Set(audit.paths.flatMap(row => row.checks));
  const commands = acceptanceTable(read('docs/reference/design-acceptance.md'));
  const linkFor = linkDesignEvidence(audit.paths, journeys, commands, scripts);
  const checks = new Set([...auditChecks, ...commands.map(r => r.check), ...journeys.flatMap(j => Object.values(j.cells).flatMap(c => c.checks))]);
  for (const key of checks) {
    if (!checkExists(key)) errors.push('Missing check: ' + key);
    const npm = Object.hasOwn(scripts, key);
    const command = npm ? 'npm run ' + key : key.startsWith('cli/test/') ? 'npm --prefix cli test' : 'node scripts/' + key;
    const design = linkFor(key);
    evidence[key] = { command, owner: planOwner(key, selected, scripts), ...(design && { design }) };
    if (auditChecks.has(key) && !evidence[key].owner) errors.push('Design test missing from acceptance plan: ' + key);
    if (npm) for (const [, file] of scripts[key].matchAll(/(?:^|\s)(scripts\/[\w./-]+\.[cm]?[jt]s)\b/g)) {
      if (!hasFile(file)) errors.push('Missing npm script target: ' + file);
    }
  }
  if (errors.length) throw new Error([...new Set(errors)].join('\n') + '\nSee docs/reference/rule-coverage.md');
  return { rules, journeys, inventory, commands, evidence, audit,
    messages: en.size, surfaces: files.size, overlays: overlays.groups.flatMap(g => g.surfaces).length };
}

export function renderReport(data) {
  const template = read('scripts/rule-coverage.html');
  return template.replace('<!--COVERAGE-->', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const data = collectCoverage();
  const planned = data.commands.filter(c => data.evidence[c.check].owner).length;
  console.log('PASS', data.journeys.length, 'journeys ×', Object.keys(data.rules).length, 'rules,',
    data.audit.layers.length, 'design layers,', data.audit.paths.length, 'acceptance paths,',
    data.inventory.length, 'workbench entries,', data.surfaces, 'surface files,', data.overlays, 'overlays,',
    data.messages, 'message pairs.', planned + '/' + data.commands.length, 'documented commands in local plan.');
  if (process.argv.includes('--report')) {
    const file = path.join(root, 'local-tests/rule-coverage/index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, renderReport(data));
    console.log(file);
  }
}
