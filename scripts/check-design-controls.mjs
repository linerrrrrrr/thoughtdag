// Check the structure we can prove in JSX. Runtime composition, visibility,
// focus, zoom and translated text are checked in the rendered application.
import { readDesignSources } from './check-design-sources.mjs';
import ts from 'typescript';

const values = {
  'data-editor': ['field', 'body', 'embedded', 'prose'],
  'data-editor-frame': ['field', 'composer'],
  'data-editor-border': ['line', 'none'],
  'data-editor-action': ['cancel', 'save'],
  'data-button': ['primary', 'secondary', 'quiet', 'danger'],
  'data-action-group': ['tool', 'form', 'dialog', 'inline'],
  'data-dialog-layout': ['flow', 'split'],
  'data-disclosure': ['section', 'panel'],
  'data-disclosure-layout': ['form'],
  'data-context-menu': ['point', 'anchor'],
};
const nonTextInputs = new Set(['file', 'checkbox', 'radio', 'range', 'color', 'button', 'submit', 'hidden', 'reset', 'image']);
const commandRoles = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'checkbox', 'radio', 'tab']);
const dynamic = Symbol('expression');
const toggleValues = [true, false, 'true', 'false', dynamic];

function alternatives(node) {
  if (!node) return [true];
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return alternatives(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...alternatives(node.whenTrue), ...alternatives(node.whenFalse)];
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return [node.kind === ts.SyntaxKind.TrueKeyword];
  if (node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined')) return [null];
  return [dynamic];
}

const textValue = value => value === dynamic || (typeof value === 'string' && value.trim().length > 0);

function containsCommand(el) {
  return el.children.some(child => ['button', 'input', 'select', 'textarea', 'summary'].includes(child.tag)
    || (child.tag === 'a' && child.has('href')) || child.options('role').some(role => commandRoles.has(role))
    || child.has('data-button') || containsCommand(child));
}

function hasGroup(el) {
  return el && (el.has('data-action-group') || /(?:^|[\s'"`])editor-actions(?:$|[\s'"`])/.test(el.classes));
}

function inLabel(el) {
  for (let owner = el; owner; owner = owner.parent) if (owner.tag === 'label') return true;
  return false;
}

export function checkControlSource(file, code) {
  const source = typeof code === 'string' ? ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) : code;
  const elements = [], issues = [];
  // A matching variable name in a different component cannot supply a frame.
  const slots = new Map(), labels = new Map();
  const scopeOf = node => ts.findAncestor(node, owner => ts.isBlock(owner) || ts.isFunctionLike(owner) || ts.isSourceFile(owner));
  const componentOf = node => ts.findAncestor(node, owner => ts.isFunctionLike(owner) || ts.isSourceFile(owner));
  const attributeKey = attr => {
    const value = attr && ts.isJsxExpression(attr) ? attr.expression : attr;
    if (!value || !alternatives(value).every(textValue)) return;
    return ts.isStringLiteralLike(value) ? value.text : '{' + value.getText(source) + '}';
  };
  function visit(node, parent, frame) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.openingElement ?? node;
      const attributes = new Map(tag.attributes.properties.filter(ts.isJsxAttribute).map(prop => [prop.name.getText(source), prop.initializer]));
      const el = {
        tag: tag.tagName.getText(source), parent, frame, children: [], node,
        classes: attributes.get('className')?.getText(source) ?? '',
        id: attributeKey(attributes.get('id')),
        has: name => attributes.has(name),
        options: name => attributes.has(name) ? alternatives(attributes.get(name)) : [],
        hasChild: name => el.children.some(child => child.has(name)),
      };
      elements.push(el);
      parent?.children.push(el);
      // A field component may forward htmlFor to a native label.
      if (el.tag === 'label' || /^[A-Z]/.test(el.tag)) {
        const key = attributeKey(attributes.get('htmlFor'));
        if (key) {
          const owner = componentOf(node);
          if (!labels.has(owner)) labels.set(owner, new Set());
          labels.get(owner).add(key);
        }
      }
      if (el.has('data-editor-frame')) frame = el;
      // JSX passed through a prop is rendered by its recipient.
      for (const attr of tag.attributes.properties) {
        if (attr.initializer && ts.isJsxExpression(attr.initializer)) visit(attr.initializer);
      }
      // Fragments and conditional branches add no containing element.
      for (const child of node.children ?? []) visit(child, el, frame);
      return;
    }
    // A local JSX fragment may supply the field in a label or a frame.
    if (parent && ts.isIdentifier(node) &&
      (ts.isJsxExpression(node.parent) || (ts.isConditionalExpression(node.parent) && node.parent.condition !== node))) {
      const scope = scopeOf(node);
      if (!slots.has(scope)) slots.set(scope, new Map());
      const owner = slots.get(scope);
      if (!owner.has(node.text)) owner.set(node.text, []);
      owner.get(node.text).push({ parent, frame });
    }
    ts.forEachChild(node, child => visit(child, parent, frame));
  }
  visit(source);
  for (const el of elements) {
    const { node, tag, parent, has, options, hasChild, classes } = el;
    const fail = message => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      issues.push(file + ':' + (line + 1) + ' <' + tag + '> ' + message);
    };
    for (const [name, allowed] of Object.entries(values)) {
      if (!has(name)) continue;
      const choices = options(name);
      if (choices.every(value => value === null) || choices.some(value => value !== null && !allowed.includes(value))) {
        fail(name + ' must use ' + allowed.join(' | '));
      }
    }
    const input = tag === 'textarea' || (tag === 'input' && (!has('type') || options('type').some(type => !nonTextInputs.has(type))));
    if (input && (!has('data-editor') || options('data-editor').includes(null))) fail('Choose a data-editor role for each text field');
    if (tag === 'select' && (!has('data-editor') || options('data-editor').some(role => role !== 'field'))) {
      fail('Use the field role for native selectors');
    }
    if (input && el.frame && !el.frame.options('data-editor-frame').includes(null) && options('data-editor').some(v => v !== 'embedded')) {
      fail('An editor frame owns the border. Use an embedded input');
    }
    if (tag === 'button' && /\bbg-(?:danger-)?action\b/.test(classes)) fail('Use a data-button role instead of inline action colors');
    if ((tag === 'button' || tag === 'a') && /(?:^|[\s'"`])opacity-0\b/.test(classes)
      && /\bhover(?:\/[\w-]+)?:opacity-100\b/.test(classes)) {
      fail('Use data-reveal-action for hover, keyboard focus and touch');
    }
    if (has('data-reveal-action') && !parent?.has('data-action-scope')) {
      const binding = ts.findAncestor(node, ts.isVariableDeclaration);
      const uses = !parent && binding && slots.get(scopeOf(binding))?.get(binding.name.getText(source));
      if (!uses || !uses.every(use => use.parent.has('data-action-scope'))) {
        fail('Keep revealed actions directly within their data-action-scope');
      }
    }
    if ((has('data-button') || has('data-editor-action')) && tag !== 'button') fail('Use button roles on native buttons');
    if (has('data-editor-action') && (has('data-button') || !(hasGroup(parent) || parent?.has('data-action-pair')))) {
      fail('Use one editor action role inside an action group');
    }
    const matches = (name, expected) => has(name) && options(name).every(value => expected.includes(value));
    if (has('data-segment') && (tag !== 'button' || !matches('aria-pressed', [...toggleValues, 'mixed']))) fail('Segment buttons need aria-pressed');
    const named = ['aria-label', 'aria-labelledby'].some(name => has(name) && options(name).every(textValue));
    if (input || tag === 'select') {
      const binding = ts.findAncestor(node, ts.isVariableDeclaration);
      const uses = binding && slots.get(scopeOf(binding))?.get(binding.name.getText(source));
      if (input && options('data-editor').includes('embedded') && !el.frame && !uses?.every(use => use.frame)) {
        fail('Embedded text needs a data-editor-frame');
      }
      if (!named && !inLabel(parent) && !labels.get(componentOf(node))?.has(el.id) && !uses?.every(use => inLabel(use.parent))) {
        fail('Provide a field label that remains available after typing');
      }
    }
    if (has('data-icon-only') && !named) fail('Icon-only actions need an accessible name');
    if (has('data-button-progress') && parent?.tag !== 'button') fail('Place progress directly inside its button');
    const group = parent?.has('data-action-pair') ? parent.parent : parent;
    if (tag === 'button' && group?.options('data-action-group').includes('inline')
      && !has('data-icon-only') && !hasChild('data-button-label')) {
      fail('Use data-button-label to align inline action text with its fill');
    }
    if (hasChild('data-button-progress') && (!(has('data-button') || has('data-editor-action')) || !hasChild('data-button-label')
      || !options('aria-busy').some(v => [dynamic, true, 'true'].includes(v))
      || !options('disabled').some(v => [dynamic, true].includes(v)))) {
      fail('Keep the button label, aria-busy and disabled state during progress');
    }
    if (has('data-action-pair') && (!hasGroup(parent) || el.children.length !== 2 || el.children.some(c => c.tag !== 'button'))) {
      fail('Keep two final buttons together inside an action group');
    }
    if (hasGroup(el) || has('data-action-pair')) {
      const actions = el.children.map(c => c.options('data-editor-action')[0]);
      const editorPair = has('data-action-pair') && el.children.some(child => child.has('data-editor-action'));
      if (editorPair || (actions.includes('save') && actions.includes('cancel'))) {
        if (actions.length > 2) fail('Group Cancel and Save in data-action-pair after auxiliary content');
        else if (el.children.some((child, i) => !child.has('data-editor-action')
          || child.options('data-editor-action').some(value => value !== ['cancel', 'save'][i]))) {
          fail('Keep Cancel before Save in DOM order');
        }
      }
      if (el.children.filter(c => c.has('data-action-pair')).length > 1) fail('Keep only one final pair per action group');
      if (hasChild('data-action-pair') && !el.children.at(-1).has('data-action-pair')) fail('Place auxiliary items before the final pair');
    }
    if (has('data-disclosure')) {
      // A collapsed region may be unmounted. The expanded state still needs a target.
      const targets = options('aria-controls');
      const trigger = tag === 'button' && matches('aria-expanded', toggleValues)
        && targets.some(textValue) && targets.every(value => value === null || textValue(value));
      if (!trigger && !(tag === 'summary' && parent?.tag === 'details')) fail('Use a disclosure button with aria-expanded and aria-controls or a native summary');
      if (!hasChild('data-disclosure-label') || !hasChild('data-disclosure-indicator')
        || el.children.some(c => c.has('data-disclosure-label') && c.has('data-disclosure-indicator'))) fail('Keep a separate title and indicator');
    }
    if (parent?.has('data-disclosure-row') && has('data-button') && has('data-tooltip-icon-only') && !named) {
      fail('Retain an accessible name when the disclosure action hides its label');
    }
    if (has('data-context-menu')) {
      if (!matches('data-type-surface', ['portal'])) fail('Context menus use the portal coordinate system');
      if (!matches('role', ['menu', 'group']) || !named) {
        fail('A command menu or mixed control group needs a role and an accessible name');
      }
    }
    if (has('data-dialog-layout') && (!matches('role', ['dialog', 'alertdialog']) || !named)) {
      fail('Use dialog or alertdialog with an accessible name');
    }
    if (has('data-dialog-layout') && has('aria-modal') && tag !== 'dialog' && !has('tabIndex')) {
      fail('The modal dialog needs a focus target while controls are disabled');
    }
    if (has('data-disclosure-layout') && (!el.children[0]?.has('data-disclosure')
      || el.children.slice(1).some(child => child.has('data-disclosure')))) {
      fail('Place the form disclosure heading directly above the fields');
    }
    if (has('data-disclosure-row') && el.children.filter(c => c.has('data-disclosure')).length !== 1) {
      fail('Keep the disclosure trigger and auxiliary actions as siblings');
    }
    if (has('data-disclosure') && containsCommand(el)) {
      fail('Keep auxiliary actions outside the disclosure trigger');
    }
    if (options('data-dialog-layout').includes('split') && el.children.filter(c => c.has('data-dialog-body')).length !== 1) {
      fail('Split dialogs need one direct data-dialog-body');
    }
    if (has('data-dialog-body') && !parent?.options('data-dialog-layout').includes('split')) fail('Only split dialogs scroll a separate body');
  }
  return { issues, count: elements.filter(el => Object.keys(values).some(el.has) || el.has('data-segment')).length };
}

const componentFile = name => /\.[jt]sx$/.test(name) && !/\.(?:test|spec)\.[jt]sx$/.test(name);

export function inspectControls({ sources }) {
  const issues = [];
  let count = 0, files = 0;
  for (const [file, source] of sources) {
    if (!componentFile(file)) continue;
    const result = checkControlSource(file, source);
    issues.push(...result.issues);
    count += result.count;
    files += 1;
  }
  return { issues, files, count };
}

export function checkDesignControls(root) {
  const result = inspectControls(readDesignSources(root, componentFile));
  if (result.issues.length) throw new Error(result.issues.join('\n'));
  return result;
}
