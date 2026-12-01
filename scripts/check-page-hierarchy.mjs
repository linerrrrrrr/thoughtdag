import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';
import { makeJsxComponentIndex } from './check-typography-render.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const stylesheet = 'src/design-system/collection-page.css';
const text = { title: 'page', 'section-title': 'section', 'item-title': 'title', metadata: 'meta' };
const gaps = { groups: 'group-gap', section: 'heading-gap', 'item-copy': 'detail-gap' };
const parts = new Set([...Object.keys(text), ...Object.keys(gaps), 'items', 'primary-action', 'utility']);
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');

function attr(tag, key) {
  const value = tag.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === key);
  if (!value) return undefined;
  const literal = value.initializer && ts.isJsxExpression(value.initializer) ? value.initializer.expression : value.initializer;
  return literal && ts.isStringLiteralLike(literal) ? literal.text : '';
}

function checkMarkup(ast, resolve, errors) {
  const expanding = new Set();
  function report(tag, message) {
    const file = tag.getSourceFile();
    errors.add(file.fileName + ':' + (file.getLineAndCharacterOfPosition(tag.getStart()).line + 1) + ': ' + message);
  }

  // Inspect the component's returned JSX. An unused local element in the same
  // function cannot provide the title of a page that renders something else.
  function render(node, context) {
    if (!node || expanding.has(node)) return;
    expanding.add(node);
    if (ts.isVariableDeclaration(node)) render(node.initializer, context);
    else if (ts.isIdentifier(node)) render(resolve(node.text, node), context);
    else if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body)) {
      const returns = child => {
        if (ts.isReturnStatement(child)) render(child.expression, context);
        else if (!ts.isFunctionLike(child)) ts.forEachChild(child, returns);
      };
      ts.forEachChild(node.body, returns);
    } else if (ts.isFunctionLike(node)) render(node.body, context);
    else if (ts.isCallExpression(node) && /\b(?:memo|forwardRef)$/.test(node.expression.getText())) render(node.arguments[0], context);
    else visit(node, context);
    expanding.delete(node);
  }

  // Check the landmarks and headings themselves. A comment, hidden template or
  // data marker on an unrelated sibling cannot register the visible heading.
  function visit(node, context = {}) {
    if (context.children && ts.isJsxExpression(node) && /^(?:[\w$]+\.)?children$/.test(node.expression?.getText() ?? '')) {
      const { children, ...owner } = context;
      for (const child of children) visit(child, owner);
      return;
    }
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) {
      ts.forEachChild(node, child => visit(child, context));
      return;
    }
    const tag = node.openingElement ?? node;
    const name = tag.tagName.getText();
    const part = attr(tag, 'data-collection-part');
    const profile = attr(tag, 'data-page-profile');
    const main = name === 'main' || attr(tag, 'role') === 'main';
    if (/^[A-Z]/.test(name) && (context.page || context.entry || context.section || context.item)) {
      const component = resolve(name, tag);
      if (component) {
        render(component, { ...context, children: node.children });
        return;
      }
    }
    if (main && !['entry', 'collection'].includes(profile)) report(tag, 'classify the main landmark with data-page-profile');
    if (profile !== undefined && !main) report(tag, 'data-page-profile belongs on the main landmark');
    if (part !== undefined && !parts.has(part)) report(tag, 'unknown data-collection-part ' + part);
    if (Object.hasOwn(text, part)) {
      const classes = tag.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === 'className')?.getText() ?? '';
      const style = tag.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === 'style')?.getText() ?? '';
      const localSize = /\btext-(?:meta|control|body|title|heading|section|page|xs|sm|base|lg|xl|\d+xl)\b|\btext-\[(?:length:|[\d.]+(?:px|rem|em)|var\(--text-)/;
      if (localSize.test(classes) || /\b(?:font|fontSize|lineHeight)\s*:/.test(style)) {
        report(tag, 'collection typography is owned by its part; remove the competing size or line-height override');
      }
    }

    const hidden = context.hidden || attr(tag, 'aria-hidden') === 'true' || /(?:^|\s)hidden(?:\s|$)/.test(attr(tag, 'className') ?? '') ||
      tag.attributes.properties.some(a => ts.isJsxAttribute(a) && a.name.getText() === 'hidden' && !a.initializer);
    const next = { ...context, hidden };
    if (main) {
      next.page = profile === 'collection' ? { titles: 0, groups: 0, sections: 0 } : null;
      next.entry = profile === 'entry' ? { titles: 0 } : null;
      next.group = false;
      next.section = null;
    }
    if (next.entry && name === 'h1' && !hidden && attr(tag, 'data-type-surface') === 'entry-display') next.entry.titles++;
    if (next.entry && part === 'groups') report(tag, 'a collection groups layout requires the collection page profile');
    if (part === 'groups') {
      next.group = true;
      if (next.page && !hidden) next.page.groups++;
    }
    if (part === 'section') {
      if (next.page && !next.group) report(tag, 'place a collection section inside its groups layout');
      if (next.page && !hidden) next.page.sections++;
      next.section = { headings: 0 };
    }
    if (part === 'item-copy') next.item = { titles: 0 };
    if (next.page && name === 'article') next.collectionArticle = true;
    if (next.collectionArticle && !next.item && !hidden && (part === 'metadata' || part === 'item-title')) {
      report(tag, 'place the visible card title and all metadata rows inside item-copy');
    }
    if (name === 'h1' && next.page && part !== 'title') report(tag, 'the collection h1 must have data-collection-part="title"');
    if (part === 'title') {
      if (name !== 'h1') report(tag, 'the collection title belongs on the h1');
      if (next.page && !next.group) report(tag, 'place the collection title inside its groups layout');
      if (next.page && !hidden) next.page.titles++;
    }
    if (part === 'section-title') {
      if (name !== 'h2') report(tag, 'the section-title belongs on the section h2');
      if (next.section && !hidden) next.section.headings++;
    }
    if (part === 'item-title' && next.item && !hidden) next.item.titles++;
    if (node.children) for (const child of node.children) visit(child, next);
    if (main && next.entry && next.entry.titles !== 1) report(tag, 'an entry main requires its visible h1 with data-type-surface="entry-display"');
    if (main && next.page && (next.page.titles !== 1 || next.page.groups !== 1 || !next.page.sections)) {
      report(tag, 'a collection main requires one visible title, one groups layout and at least one section');
    }
    if (part === 'section' && !hidden && next.section.headings !== 1) report(tag, 'a collection section requires its own visible h2 section-title');
    if (part === 'item-copy' && !hidden && next.item.titles !== 1) report(tag, 'item-copy requires its own visible item-title');
  }
  visit(ast);
}

// These are design-scale lengths. Require comparable units within each ladder,
// so the order holds at every user font scale and no pixels are guessed for rem.
function length(token, declarations, seen = new Set()) {
  const value = declarations.get(token);
  if (!value || seen.has(token)) return null;
  seen.add(token);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  if (alias) return length(alias[1], declarations, seen);
  const numeric = /^(\d+(?:\.\d+)?)(rem|px)$/.exec(value);
  return numeric && { value: Number(numeric[1]), unit: numeric[2] };
}

function checkRecipe(root, errors) {
  const global = postcss.parse(read(root, 'src/index.css'));
  if (!global.nodes.some(node => node.type === 'atrule' && node.name === 'import' && /^["']\.\/design-system\/collection-page\.css["']$/.test(node.params))) {
    errors.push('src/index.css: import the shared collection-page.css recipe');
  }
  const recipe = postcss.parse(read(root, stylesheet));
  const variables = new Map();
  global.walkAtRules('theme', rule => rule.walkDecls(/^--/, decl => variables.set(decl.prop, decl.value)));
  recipe.walkRules(':root', rule => rule.walkDecls(/^--collection-/, decl => variables.set(decl.prop, decl.value)));
  const required = new Map();
  for (const [part, role] of Object.entries(text)) {
    required.set(part, { 'font-size': 'var(--text-' + role + ')', 'line-height': 'var(--text-' + role + '--line-height)' });
  }
  for (const [part, role] of Object.entries(gaps)) {
    required.set(part, { display: 'grid', gap: 'var(--collection-' + role + ')' });
  }
  required.set('primary-action', { background: 'var(--color-action)' });
  required.set('utility', { background: 'transparent', color: 'var(--color-ink-muted)' });
  for (const [part, properties] of required) {
    const selector = '[data-collection-part="' + part + '"]';
    const declarations = new Map();
    recipe.walkRules(rule => {
      if (rule.parent !== recipe || !rule.selectors.includes(selector)) return;
      rule.walkDecls(decl => declarations.set(decl.prop, decl.value));
    });
    for (const [property, value] of Object.entries(properties)) {
      if (declarations.get(property) !== value) errors.push(stylesheet + ': ' + selector + ' must set ' + property + ' to ' + value);
    }
  }
  for (const tokens of [
    Object.values(text).map(role => '--text-' + role),
    Object.values(gaps).map(role => '--collection-' + role),
  ]) {
    const values = tokens.map(token => length(token, variables));
    if (!values.every((v, i) => v && v.value > 0 && (i === 0 || v.unit === values[i-1].unit && v.value < values[i-1].value))) {
      errors.push(stylesheet + ': expected ' + tokens.join(' > ') + ' in comparable units');
    }
  }
}

export function checkPageHierarchy(root = project) {
  const errors = [];
  const markupErrors = new Set();
  const files = new Map();
  for (const entry of fs.readdirSync(path.join(root, 'src'), {recursive: true})) {
    const file = 'src/' + entry.split(path.sep).join('/');
    if (!/\.[jt]sx$/.test(file) || file === 'src/design-system/StyleGuide.tsx') continue;
    files.set(file, read(root, file));
  }
  const parsed = new Map();
  function source(file) {
    if (!files.has(file)) return;
    if (!parsed.has(file)) parsed.set(file, ts.createSourceFile(file, files.get(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return parsed.get(file);
  }
  const { resolve } = makeJsxComponentIndex({ get: source });
  for (const [file, contents] of files) {
    if (/<main\b|role\s*=\s*(?:\{\s*)?["']main["']|data-collection-part|data-page-profile/.test(contents)) checkMarkup(source(file), resolve, markupErrors);
  }
  checkRecipe(root, errors);
  return [...markupErrors, ...errors];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkPageHierarchy();
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('PASS page profiles, collection roles, runtime stylesheet and typography/spacing order');
}
