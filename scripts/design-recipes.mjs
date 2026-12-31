import postcss from 'postcss';

export const typographyRoles = {
  normal: ['meta', 'metadata-value', 'control', 'body'],
  medium: ['inline-action', 'compact-action'],
  semibold: ['title', 'heading', 'section', 'page'],
};

// These fields depend on inheritance, rendered corners, scale or painted
// edges. Every key is consumed by the named browser check in both themes.
export const renderedRecipes = {
  'test-side-cards-ui.mjs': [
    'compact-action-group.typography', 'compact-action-group.iconSize', 'compact-action-group.buttonHeight',
    'compact-action-group.height', 'compact-action-group.dividerWidth', 'compact-action-group.iconColor',
    'compact-action-group.textColor', 'compact-action-group.backgroundColor', 'compact-action-group.borderColor',
  ],
  'test-visual-spacing-ui.mjs': [
    'inline-action-group.hoverGap', 'inline-action-group.relatedGap', 'inline-action-group.groupGap',
    'node-metadata-editor.footerClearance',
  ],
  'test-component-recipes-ui.mjs': [
    'button-inline-small.rounded',
    'provenance-tag.textColor', 'provenance-tag.typography', 'provenance-tag.rounded', 'provenance-tag.padding',
    'thought-node.rounded', 'markdown-node.textColor', 'file-node.textColor', 'focus-panel.rounded',
    'conversation-user-message.rounded', 'conversation-answer.textColor', 'focus-user-message.rounded',
    'node-metadata-editor.textColor', 'node-metadata-editor.rounded',
    'node-summary-preview.backgroundColor', 'node-summary-preview.textColor', 'node-summary-preview.padding',
    'node-summary-heading.padding', 'node-summary-body.backgroundColor', 'node-summary-body.padding',
  ],
};

export function checkRecipeCoverage(paths, bindings) {
  const rendered = new Set();
  for (const key of Object.values(renderedRecipes).flat()) {
    const path = 'components.' + key;
    if (!paths.has(path)) throw new Error('Missing rendered recipe in DESIGN.md: ' + path);
    if (rendered.has(path) || bindings.has(path)) throw new Error('Duplicate design binding: ' + path);
    rendered.add(path);
  }
  for (const path of paths) {
    if (path.startsWith('components.') && !bindings.has(path) && !rendered.has(path)) {
      throw new Error('Unmapped component property in DESIGN.md: ' + path);
    }
  }
  return rendered.size;
}

// Read the structural declarations in the shared sheets. Browser measurements
// catch overrides, clipping, font metrics, the cascade and state transitions.
function sheet(css) {
  const rules = new Map();
  const normalize = selector => selector.replaceAll('"', "'").replace(/\s+/g, ' ').trim();
  postcss.parse(css).walkRules(rule => {
    // A media query, container override or nested state cannot supply the
    // unconditional baseline, even if it comes last in source order.
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type !== 'atrule' || parent.name !== 'layer') return;
    }
    for (const selector of rule.selectors) {
      const key = normalize(selector);
      const props = rules.get(key) ?? {};
      for (const child of rule.nodes) if (child.type === 'decl') props[child.prop] = child.value;
      rules.set(key, props);
    }
  });
  return (selector, property) => {
    const value = rules.get(normalize(selector))?.[property];
    if (!value) throw new Error(`Missing design binding ${selector} / ${property}`);
    return value;
  };
}

const families = { color: 'colors', spacing: 'spacing', text: 'typography', radius: 'rounded' };
function reference(value) {
  value = value.replace(/\s+/g, ' ').trim();
  // Optional overrides (e.g. approval ink) are applied by their host.
  const base = value.replace(/^var\((--conversation-[\w-]+),.+\)$/, 'var($1)')
    .replace(/^var\(--[\w-]+,\s*(var\([^)]+\))\)$/, '$1');
  const result = base.replace(/var\(--(color|spacing|text|radius|conversation)-([\w-]+)\)/g,
    (_, family, key) => family === 'conversation' ? `{colors.conversation-${key}}` : `{${families[family]}.${key}}`);
  if (!/^\{[\w.-]+\}(?:\s+\{[\w.-]+\})*$/.test(result)) throw new Error('Use shared tokens for the design binding: ' + value);
  return result;
}

export function componentRecipes({ controls, editors, disclosures, conversation, dimensions, panel, canvas }, tokens) {
  const control = sheet(controls), editor = sheet(editors), disclosure = sheet(disclosures), reading = sheet(conversation);
  const focus = sheet(panel), materials = sheet(canvas);
  const bindings = new Map();
  function add(name, properties) {
    for (const [key, value] of Object.entries(properties)) {
      bindings.set('components.' + name + '.' + key, value);
    }
  }
  const ref = (read, selector, prop) => reference(read(selector, prop));
  const type = (read, selector, checkWeight = false) => {
    const size = read(selector, 'font-size');
    if (read(selector, 'line-height') !== size.replace(')', '--line-height)')) {
      throw new Error('Mixed text and line-height roles for ' + selector);
    }
    const role = reference(size);
    if (checkWeight) {
      const weight = Object.keys(typographyRoles).find(key =>
        typographyRoles[key].some(name => role === '{typography.' + name + '}'));
      if (!weight || read(selector, 'font-weight') !== 'var(--font-weight-' + weight + ')') {
        throw new Error('Mixed text and weight roles for ' + selector);
      }
    }
    return role;
  };
  const common = ':is([data-button], [data-editor-action])';
  const basic = prop => ref(control, common, prop);
  const minHeight = basic('min-block-size');
  const shape = { minHeight, typography: type(control, common, true), rounded: basic('border-radius'), padding: basic('padding') };
  const paint = selector => ({
    backgroundColor: ref(control, selector, '--button-fill'), textColor: ref(control, selector, 'color'),
  });
  for (const variant of ['primary', 'secondary']) add('button-' + variant, { ...shape, ...paint(`[data-button='${variant}']`) });
  add('button-primary-hover', { backgroundColor: ref(control, "[data-button='primary']:enabled:hover", '--button-fill') });
  add('button-quiet', { typography: shape.typography, minHeight, textColor: ref(control, "[data-button='quiet']", 'color') });
  add('button-danger', { minHeight, ...paint("[data-button='danger']") });
  add('button-icon', {
    iconSize: ref(control, '[data-button][data-icon-only] > svg', 'width'),
    minTargetSize: ref(control, '[data-button][data-icon-only]', 'inline-size'),
  });
  const inline = "[data-action-group='inline']";
  const inlineButton = inline + ' :is([data-button], [data-editor-action])';
  const fill = inlineButton + '::after';
  const focusRing = inline + ' button:focus-visible::before';
  const label = inline + ' button > [data-button-label]';
  const centered = layer => control(layer, 'inset-block') === '50% auto'
    && control(layer, 'block-size') === 'calc(100% - 2 * var(--inline-action-inset))'
    && control(layer, 'translate') === '0 -50%' && control(layer, 'pointer-events') === 'none';
  if (control(common, 'background-color') !== 'var(--button-fill)' || control(fill, 'background-color') !== 'var(--button-fill)'
    || control(inlineButton, 'background-color') !== 'transparent' || !centered(fill) || !centered(focusRing)
    || control(label, 'block-size') !== 'var(--spacing-inline-action-height)' || control(label, 'align-self') !== 'end'
    || control(label, 'inset-block-end') !== 'calc(var(--spacing-control-size) / 2)' || control(label, 'translate') !== '0 50%'
    || control(label, 'text-box') !== 'trim-both cap alphabetic' || control(label, 'align-content') !== 'center'
    || control(fill, 'inset-inline') !== '0' || control(focusRing, 'inset-inline') !== 'var(--action-start) var(--action-side)'
    || control(fill, 'clip-path') !== 'inset(0 var(--action-side) 0 var(--action-start) round var(--radius-tag))') {
    throw new Error('Keep the painted button and its native hit area separate');
  }
  const inlineGap = ref(control, inline, '--action-gap');
  const padding = shape.padding.split(' ');
  if (padding.length !== 2) throw new Error('Shared button padding must declare the block and inline roles');
  if (ref(control, '[data-button][data-icon-only]', 'block-size') !== minHeight ||
      ref(control, '[data-button][data-icon-only]', 'inline-size') !== minHeight ||
      basic('min-inline-size') !== minHeight) throw new Error('Icon and text actions must share the minimum target size');
  const inlineIcon = inline + ' [data-icon-only][data-button] > svg';
  for (const icon of ['[data-button][data-icon-only] > svg', inlineIcon]) {
    if (ref(control, icon, 'height') !== ref(control, icon, 'width')) throw new Error('Icon dimensions must use the same role');
  }
  add('button-inline-small', {
    typography: type(control, inlineButton, true), iconSize: ref(control, inlineIcon, 'width'),
    targetHeight: minHeight, paddingInline: ref(control, inlineButton, '--action-padding'),
  });
  const inlineSize = control(':root', '--inline-action-inset').replace(/\s+/g, ' ');
  const size = /^calc\(\((var\([^)]+\)) - (var\([^)]+\))\) \/ 2\)$/.exec(inlineSize);
  if (!size || reference(size[1]) !== minHeight) throw new Error('Inline actions must center the fill within the shared target');
  add('button-inline-small', { height: reference(size[2]) });
  add('inline-action-group', { hitGap: inlineGap, minTargetSize: basic('min-inline-size') });
  add('action-group', {
    gap: ref(control, '[data-action-group]', 'gap'),
    toolGap: ref(control, "[data-action-group='tool']", '--action-gap'),
    dialogPadding: ref(control, "[data-action-group='dialog'] [data-button]:not([data-icon-only])", 'padding'),
  });
  const field = "[data-editor='field']", composer = "[data-editor-frame='composer']";
  for (const [name, selector] of [['field', field], ['composer', composer]]) {
    add(name, { typography: type(editor, selector), rounded: ref(editor, selector, 'border-radius'),
      padding: ref(editor, selector, 'padding') });
  }
  add('field', { minHeight: ref(editor, field, 'min-block-size') });
  add('composer', { backgroundColor: ref(editor, composer, 'background'), textColor: ref(editor, '[data-editor-frame]', 'color') });
  const height = disclosure(':root', '--disclosure-height').replace(/\s+/g, ' ');
  const row = /^calc\(var\(--spacing-([\w-]+)\) \+ 2 \* var\(--spacing-([\w-]+)\)\)$/.exec(height);
  if (!row || row.slice(1).some(role => !/^\d+(?:\.\d+)?px$/.test(tokens.get('spacing.' + role)))) {
    throw new Error('The disclosure row needs a mapped control height and two insets');
  }
  add('disclosure', {
    typography: type(disclosure, '[data-disclosure]'), gap: ref(disclosure, '[data-disclosure]', 'gap'),
    minHeight: parseFloat(tokens.get('spacing.' + row[1])) + 2 * parseFloat(tokens.get('spacing.' + row[2])) + 'px',
    compactHeight: '{spacing.' + row[1] + '}', formGap: ref(disclosure, ':root', '--disclosure-form-gap'),
  });
  const view = '[data-harness-view-switch]';
  add('view-switch', {
    backgroundColor: ref(control, view, 'background-color'), rounded: ref(control, view, 'border-radius'),
    padding: control(view, 'padding'), height: ref(control, view, 'block-size'),
  });
  const menu = '[data-context-menu]';
  add('context-menu', { typography: type(control, menu), rounded: ref(control, menu, 'border-radius'),
    viewportInset: ref(control, ':root', '--context-menu-inset'), minItemHeight: ref(control, '[data-context-menu] > button', 'min-block-size') });
  add('node-metadata-editor', { titleGap: ref(disclosure, ':root', '--disclosure-form-gap'),
    fieldGap: ref(reading, '.node-metadata-fields', 'gap'), typography: type(reading, '.node-metadata-field :is(input, textarea)') });
  add('conversation-composer', {
    typography: type(editor, composer), rounded: ref(editor, composer, 'border-radius'),
    textColor: ref(editor, '[data-editor-frame]', 'color'), backgroundColor: ref(editor, composer, 'background'),
    padding: ref(reading, '.question-composer', 'padding'),
  });
  for (const [part, role] of [['.conversation-user-message', 'conversation-user-message'], ['.focus-user-message', 'focus-user-message']]) {
    add(role, {
      typography: type(reading, part === '.conversation-user-message' ? '.conversation-node ' + part : part),
      backgroundColor: ref(reading, part, 'background'), textColor: ref(reading, part, 'color'),
      padding: ref(reading, part, 'padding'),
    });
  }
  add('conversation-answer', { typography: type(reading, '.conversation-node .conversation-answer'),
    padding: reading('.conversation-answer', 'padding') });
  const colors = (sheet, selector) => ({ backgroundColor: ref(sheet, selector, 'background'), textColor: ref(sheet, selector, 'color') });
  add('thought-node', colors(reading, '.conversation-node.thought-node'));
  add('focus-panel', colors(focus, '.focus-panel-shell'));
  for (const kind of ['file', 'markdown']) {
    add(kind + '-node', {
      backgroundColor: ref(materials, '.content-card.material-' + kind, 'background'),
      rounded: ref(materials, '.content-card', 'border-radius'),
    });
  }
  add('node-summary-preview', { typography: type(reading, '.node-summary-preview', true) });
  add('node-summary-heading', {
    typography: type(reading, '.node-summary-name'), textColor: ref(reading, '.node-summary-name', 'color'),
    backgroundColor: ref(reading, '.node-summary-heading', 'background'),
  });
  add('node-summary-body', { typography: type(reading, '.node-summary-text'), textColor: ref(reading, '.node-summary-text', 'color') });
  add('node-metadata-editor', { backgroundColor: ref(reading, '.node-metadata', 'background') });
  const width = key => {
    const value = new RegExp('^export\\s+const\\s+' + key + '\\s*=\\s*(\\d+);', 'm').exec(dimensions)?.[1];
    if (!value) throw new Error('Missing canvas dimension: ' + key);
    return value + 'px';
  };
  add('thought-node', { initialWidth: width('DEFAULT_NODE_WIDTH'), legacyWidth: width('NODE_CSS_WIDTH') });
  add('focus-panel', { width: width('PANEL_DEFAULT_WIDTH') });
  return bindings;
}

// Only primitive values and complete typography roles can be referenced.
// A recipe cannot point back to another recipe or silently mistype a role.
export function validateReferences(entries) {
  const paths = new Set(entries.map(item => item.path));
  for (const { path, value } of entries) {
    if (!path.startsWith('components.')) continue;
    const field = path.split('.').at(-1);
    const expected = field === 'typography' ? 'typography' : field === 'rounded' ? 'rounded'
      : field.endsWith('Color') ? 'colors' : 'spacing';
    const rest = value.replace(/\{([\w.-]+)\}/g, (_, key) => {
      const parts = key.split('.');
      if (parts.length !== 2 || parts[0] !== expected ||
        !paths.has(expected === 'typography' ? key + '.fontSize' : key)) {
        throw new Error(`Invalid design reference in ${path}: ${key}`);
      }
      return '';
    });
    if (/[{}]/.test(rest)) throw new Error('Malformed design reference: ' + path);
  }
}
