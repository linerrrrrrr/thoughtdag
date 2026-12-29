// Synchronize the documented design roles and component recipes with their
// runtime definitions. Browser checks validate the cascade and interaction.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecipeCoverage, componentRecipes, typographyRoles, validateReferences } from './design-recipes.mjs';
import { checkDesignControls } from './check-design-controls.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stripComments = value => value.replace(/\/\*[\s\S]*?\*\//g, '');

function declarations(block) {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)]
    .map(([, key, value]) => [key, value.trim()]));
}

function variables(css, dark) {
  const text = stripComments(css);
  const result = {};
  const pattern = dark
    ? /:root\[data-theme=['"]dark['"]\]\s*\{([^{}]*)\}/g
    : /(?:@theme|:root)\s*\{([^{}]*)\}/g;
  for (const match of text.matchAll(pattern)) Object.assign(result, declarations(match[1]));
  return result;
}

function resolveValue(value, tokens, chain = []) {
  let result = value.replace(/var\((--[\w-]+)\)/g, (_, name) => {
    if (!(name in tokens)) throw new Error(`Undefined design token: ${name}`);
    if (chain.includes(name)) throw new Error(`Circular design token: ${[...chain, name].join(' -> ')}`);
    return resolveValue(tokens[name], tokens, [...chain, name]);
  });
  // Evaluate only additive pixel geometry; do not evaluate arbitrary CSS as code.
  if (/^calc\(\s*\d+(?:\.\d+)?px(?:\s*[+-]\s*\d+(?:\.\d+)?px)+\s*\)$/.test(result)) {
    const terms = result.slice(5, -1).replace(/\s/g, '').match(/[+-]?\d+(?:\.\d+)?px/g);
    result = `${terms.reduce((total, term) => total + Number.parseFloat(term), 0)}px`;
  }
  return result;
}

// DESIGN.md uses a deliberately small nested scalar subset of YAML. Preserve its
// formatting and all unmapped content instead of parsing and rewriting the file.
export function scalarEntries(markdown) {
  const lines = markdown.split('\n');
  if (lines[0].trim() !== '---') throw new Error('DESIGN.md requires YAML frontmatter.');
  const entries = [];
  const parents = [], paths = new Set();
  let closed = false;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') { closed = true; break; }
    const match = /^( *)([\w-]+):(?:\s+(.*?))?\r?$/.exec(lines[index]);
    if (!match) {
      if (!lines[index].trim() || lines[index].trimStart().startsWith('#')) continue;
      throw new Error(`Unsupported frontmatter on line ${index + 1}`);
    }
    const depth = match[1].length / 2;
    if (!Number.isInteger(depth) || depth > parents.length) throw new Error(`Unsupported frontmatter indent on line ${index + 1}`);
    parents.length = depth;
    const path = [...parents, match[2]].join('.');
    if (paths.has(path)) throw new Error(`Duplicate design entry ${path} on line ${index + 1}`);
    paths.add(path);
    if (!match[3]) { parents.push(match[2]); continue; }
    const raw = match[3].trim();
    const value = raw.startsWith('"') ? JSON.parse(raw) : raw.replace(/^'|'$/g, '');
    entries.push({ path, value: String(value), index, prefix: `${match[1]}${match[2]}: ` });
  }
  if (!closed) throw new Error('DESIGN.md frontmatter is not closed.');
  return { entries, lines };
}

export function expectedTokens(globalCss, conversationCss) {
  const base = { ...variables(globalCss, false), ...variables(conversationCss, false) };
  const dark = { ...base, ...variables(globalCss, true), ...variables(conversationCss, true) };
  const expected = new Map();
  const token = (name, theme = base) => {
    if (!(name in theme)) throw new Error(`Missing core design token: ${name}`);
    return resolveValue(theme[name], theme, [name]);
  };
  for (const [weight, names] of Object.entries(typographyRoles)) {
    for (const name of names) {
      expected.set(`typography.${name}.fontSize`, token(`--text-${name}`));
      expected.set(`typography.${name}.lineHeight`, token(`--text-${name}--line-height`));
      expected.set(`typography.${name}.fontWeight`, token(`--font-weight-${weight}`));
    }
  }
  expected.set('typography.body.fontFamily', token('--font-sans'));
  expected.set('typography.mono.fontFamily', token('--font-mono'));
  for (const role of ['port', 'tag', 'control', 'content', 'node', 'overlay', 'panel', 'toolbar']) {
    expected.set(`rounded.${role}`, token(`--radius-${role}`));
  }
  expected.set('rounded.conversation', token('--radius-node'));
  expected.set('rounded.conversation-send', token('--radius-circle'));
  expected.set('rounded.conversation-inner', resolveValue('calc(var(--radius-node) - 1px)', base));
  expected.set('rounded.conversation-code', token('--radius-content'));
  expected.set('rounded.conversation-bubble-corner', token('--radius-tag'));
  expected.set('rounded.conversation-bubble', ['content', 'content', 'tag', 'content'].map(role => token(`--radius-${role}`)).join(' '));
  for (const role of ['canvas-inset', 'surface-inset', 'toolbar-inset', 'control-gap', 'section-gap', 'related',
    'control-size', 'inline-action-height', 'inline-action-hit-gap', 'control-icon', 'inline-icon', 'tight']) {
    expected.set(`spacing.${role}`, token(`--spacing-${role}`));
  }
  for (const [name, value] of Object.entries(base)) {
    // Numeric utility palette steps are legacy class aliases, not semantic roles.
    if (/^--(?:color-|conversation-)/.test(name) && !/^--color-[a-z]+-\d+$/.test(name)) {
      const key = name.replace(/^--color-/, '').replace(/^--/, '');
      expected.set(`colors.${key}`, resolveValue(value, base, [name]));
      expected.set(`colors.dark-${key}`, token(name, dark));
    }
  }
  return expected;
}

export function synchronizeDesign(markdown, expected) {
  const { entries, lines } = scalarEntries(markdown);
  const present = new Set(entries.map(entry => entry.path));
  // Dark-theme values are required only where the palette changes.
  const required = [...expected.keys()].filter(path => {
    if (path.startsWith('colors.dark-')) return expected.get(path) !== expected.get(path.replace('dark-', ''));
    return true;
  });
  const missing = required.filter(path => !present.has(path));
  if (missing.length) throw new Error(`Document the core roles in DESIGN.md before syncing: ${missing.join(', ')}`);
  for (const path of present) {
    if (/^(?:typography|spacing|rounded|colors)\./.test(path) && !expected.has(path)) {
      throw new Error('Unmapped design role in DESIGN.md: ' + path);
    }
  }
  validateReferences(entries);
  const rendered = required.some(path => path.startsWith('components.')) ? checkRecipeCoverage(present, expected) : 0;
  const changes = [];
  let checked = 0;
  for (const entry of entries) {
    if (!expected.has(entry.path)) continue;
    checked += 1;
    const value = expected.get(entry.path);
    if (/\.fontWeight$/.test(entry.path) && !/^[1-9]\d{0,2}$|^1000$/.test(value)) throw new Error('Invalid font weight for ' + entry.path);
    if (/\.lineHeight$/.test(entry.path) && (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) <= 0)) throw new Error('Invalid line height for ' + entry.path);
    if (entry.value === value || (/^#[A-F\d]+$/i.test(value) && entry.value.toLowerCase() === value.toLowerCase())) continue;
    changes.push({ path: entry.path, documented: entry.value, runtime: value });
    const numeric = /\.(?:fontWeight|lineHeight)$/.test(entry.path);
    lines[entry.index] = `${entry.prefix}${numeric ? value : JSON.stringify(value)}${lines[entry.index].endsWith('\r') ? '\r' : ''}`;
  }
  const updated = lines.join('\n');
  if (changes.length) validateReferences(scalarEntries(updated).entries);
  return { checked, rendered, changes, markdown: updated };
}

export function checkColorMirror(constants, expected) {
  const colors = /export\s+const\s+COLORS\s*=\s*\{([^}]*)\}/.exec(constants)?.[1];
  const entries = [...(colors ?? '').matchAll(/^\s*(\w+):\s*['"]([^'"]+)['"]/gm)];
  if (!entries.length) throw new Error('Missing COLORS mirror in constants.ts');
  for (const [, role, value] of entries) {
    const key = 'colors.' + role.replace(/[A-Z]/g, char => '-' + char.toLowerCase());
    if (expected.get(key)?.toLowerCase() !== value.toLowerCase()) throw new Error('Update COLORS.' + role + ' to match ' + key);
  }
}

// Inline code in the maintenance guides is a copyable reference. Check the
// actual property, independently of any matching numeric snapshot.
function checkPropertyNames(styles, documents) {
  const declared = new Set(Object.keys(declarations(stripComments(styles.join('\n')))));
  for (const [file, text] of documents) {
    for (const [, name] of text.matchAll(/`(--[\w-]+)(?=[:`])/g)) {
      if (!declared.has(name)) throw new Error(file + ' names an unknown CSS property ' + name);
    }
  }
}

export async function designBindings(overrides = {}) {
  const docs = ['DESIGN.md', 'docs/reference/design-acceptance.md', 'docs/reference/visual-spacing.md'];
  const [css, conversation, controls, editors, disclosures, dimensions, panel, canvas, collection, ...guides] = await Promise.all([
    'src/index.css', 'src/components/ConversationSurface.css', 'src/design-system/controls.css',
    'src/design-system/editors.css', 'src/design-system/disclosures.css', 'src/lib/constants.ts',
    'src/components/focus-panel/FocusPanel.css', 'src/components/CanvasReading.css',
    'src/design-system/collection-page.css', ...docs,
  ].map(file => overrides[file] ?? readFile(resolve(repoRoot, file), 'utf8')));
  const expected = expectedTokens(css, conversation);
  checkColorMirror(dimensions, expected);
  const recipes = componentRecipes({ controls, editors, disclosures, conversation, dimensions, panel, canvas }, expected);
  checkPropertyNames([css, conversation, controls, editors, disclosures, panel, canvas, collection],
    docs.map((file, i) => [file, guides[i]]));
  return new Map([...expected, ...recipes]);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--write')) throw new Error('Usage: node scripts/check-design-system.mjs [--write]');
  const markdown = await readFile(resolve(repoRoot, 'DESIGN.md'), 'utf8');
  const expected = await designBindings({ 'DESIGN.md': markdown });
  const controls = checkDesignControls(repoRoot);
  console.log(`PASS JSX structure for ${controls.count} shared controls and groups in ${controls.files} modules.`);
  const result = synchronizeDesign(markdown, expected);
  if (!result.changes.length) {
    console.log(`PASS ${result.checked} documented design values and component bindings. ${result.rendered} additional properties require browser measurements.`);
    return;
  }
  for (const change of result.changes) console.log(`${change.path}: ${change.documented} -> ${change.runtime}`);
  if (!args.includes('--write')) {
    console.error(`FAIL ${result.changes.length} design bindings differ. Review the runtime change, then run with --write to synchronize DESIGN.md.`);
    process.exitCode = 1;
    return;
  }
  // Avoid overwriting another task's edits made while the inputs were loading.
  if (await readFile(resolve(repoRoot, 'DESIGN.md'), 'utf8') !== markdown) throw new Error('DESIGN.md changed during the check; retry with the current file.');
  await writeFile(resolve(repoRoot, 'DESIGN.md'), result.markdown);
  console.log(`Updated ${result.changes.length} mapped snapshots. Prose and browser-measured properties were preserved.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
