// Verify synchronization detects real drift and preserves unrelated document text.
import assert from 'node:assert/strict';
import postcss from 'postcss';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { designBindings, expectedTokens, scalarEntries, synchronizeDesign } from './check-design-system.mjs';
import { componentExpectations } from './fixtures/component-expectations.mjs';
import { checkControlSource, checkDesignControls } from './check-design-controls.mjs';
import { fileURLToPath } from 'node:url';

const [css, conversation, design] = await Promise.all([
  readFile(new URL('../src/index.css', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/ConversationSurface.css', import.meta.url), 'utf8'),
  readFile(new URL('../DESIGN.md', import.meta.url), 'utf8'),
]);
const expected = expectedTokens(css, conversation);
const baseline = synchronizeDesign(design, expected);
assert.ok(baseline.checked > 50, 'The check covers the documented shared token families');
assert.equal(baseline.changes.length, 0, 'The current contract matches the runtime baseline');
const editedValue = css.replace('--text-metadata-value: 0.8125rem;', '--text-metadata-value: 0.875rem;');
const valueChange = synchronizeDesign(design, expectedTokens(editedValue, conversation));
assert.deepEqual(valueChange.changes.map(change => change.path), ['typography.metadata-value.fontSize']);
assert.throws(() => synchronizeDesign(design.replace('  metadata-value:', '  obsolete-value:'), expected), /metadata-value/);
const inlineLabel = css.replace('--text-inline-action: 0.75rem;', '--text-inline-action: 0.8125rem;');
assert.deepEqual(synchronizeDesign(design, expectedTokens(inlineLabel, conversation)).changes.map(change => change.path),
  ['typography.inline-action.fontSize']);
assert.throws(() => synchronizeDesign(design.replace('  inline-action:', '  omitted-action:'), expected), /inline-action/);
const smallAction = css.replace('--spacing-inline-action-height: 20px;', '--spacing-inline-action-height: 22px;');
const actionChange = synchronizeDesign(design, expectedTokens(smallAction, conversation));
assert.deepEqual(actionChange.changes.map(change => change.path), ['spacing.inline-action-height']);
assert.throws(() => synchronizeDesign(design.replace('  inline-action-height:', '  omitted-height:'), expected), /inline-action-height/);
const hitGap = css.replace('--spacing-inline-action-hit-gap: 2px;', '--spacing-inline-action-hit-gap: 4px;');
assert.deepEqual(synchronizeDesign(design, expectedTokens(hitGap, conversation)).changes.map(change => change.path),
  ['spacing.inline-action-hit-gap']);
assert.throws(() => synchronizeDesign(design.replace('  inline-action-hit-gap:', '  omitted-gap:'), expected), /inline-action-hit-gap/);

const changedCss = css.replace('--text-body: 1rem;', '--text-body: 1.125rem;');
assert.notEqual(changedCss, css, 'The fixture mutates the owning body token');
const bodyChange = synchronizeDesign(design, expectedTokens(changedCss, conversation));
assert.ok(bodyChange.changes.some(change => change.path === 'typography.body.fontSize' && change.runtime === '1.125rem'));
assert.ok(!bodyChange.changes.some(change => change.path === 'typography.control.fontSize'), 'A body change does not rewrite controls');
assert.equal(synchronizeDesign(bodyChange.markdown, expectedTokens(changedCss, conversation)).changes.length, 0, 'Synchronization is idempotent');
assert.equal(bodyChange.markdown.split(/\r?\n---\r?\n/)[1], design.split(/\r?\n---\r?\n/)[1], 'All prose survives synchronization');

const darkChange = expectedTokens(css.replace('--color-card: #222833;', '--color-card: #232934;'), conversation);
assert.equal(darkChange.get('colors.dark-conversation-surface'), '#232934', 'Scoped aliases follow dark theme overrides');
assert.equal(darkChange.get('colors.conversation-surface'), expected.get('colors.conversation-surface'), 'Light values stay separate');
assert.equal(expected.get('rounded.toolbar'), '15px', 'Nested corner geometry resolves token references and the border');
assert.equal(expected.get('rounded.conversation-inner'), '13px', 'Inner geometry subtracts the border');

assert.throws(() => expectedTokens(css.replace('--text-body: 1rem;', '--text-body: var(--missing-body);'), conversation), /Undefined design token/);
assert.throws(() => expectedTokens(css.replace('--text-body: 1rem;', '--text-body: var(--text-body);'), conversation), /Circular design token/);
assert.throws(() => synchronizeDesign('---\nname: Example\n---\n', expected), /Document the core roles/);
assert.throws(() => scalarEntries('---\nname: Example'), /not closed/);

const extra = design.replace('\ncomponents:', '\ncustom-note: "Do not change this"\ncomponents:');
assert.ok(synchronizeDesign(extra, expected).markdown.includes('custom-note: "Do not change this"'), 'Unmapped fields are preserved');
console.log('PASS shared tokens, theme variants, geometry and idempotent synchronization');

const full = await designBindings();
await assert.rejects(designBindings({ 'DESIGN.md': design.replace('`--disclosure-form-gap`', '`--retired-title-gap`') }),
  /DESIGN.md names an unknown CSS property --retired-title-gap/);
const complete = synchronizeDesign(design, full);
assert.deepEqual(complete.changes, []);
assert.ok(complete.checked > baseline.checked, 'The application recipes must be checked');
assert.equal(complete.checked + complete.rendered, scalarEntries(design).entries.filter(entry =>
  !['description', 'name'].includes(entry.path)).length, 'Every recipe has a source or browser check');
assert.throws(() => synchronizeDesign(design.replace('  button-primary:', '  button-primary:\n    customGap: 3px'), full), /Unmapped component/);
assert.throws(() => synchronizeDesign(design.replace('    hoverGap:', '    hoverGaps:'), full), /Missing rendered recipe/);
assert.throws(() => synchronizeDesign(design, new Map(full).set('components.inline-action-group.hoverGap', '4px')),
  /Duplicate design binding/);
const painted = componentExpectations(new URL('test-visual-spacing-ui.mjs', import.meta.url), 'light');
assert.equal(painted.pixels('inline-action-group.hoverGap'), 4);
assert.equal(painted.pixels('inline-action-group.relatedGap'), 8);
assert.equal(painted.pixels('inline-action-group.groupGap'), 12);
assert.equal(painted.pixels('node-metadata-editor.footerClearance'), 8);
painted.complete();
const missing = componentExpectations(new URL('test-component-recipes-ui.mjs', import.meta.url), 'dark');
assert.throws(() => missing.complete(), /unmeasured properties/);
assert.throws(() => missing.read('button-primary.rounded'), /No rendered check/);
assert.throws(() => scalarEntries('---\ncolors:\n  ink: black\n  ink: white\n---'), /Duplicate/);
assert.throws(() => scalarEntries('---\ncolors:\n   ink: white\n---'), /indent/);
assert.throws(() => synchronizeDesign(design.replace('  fontWeight: 500', '  weight: 500'), full), /fontWeight/);
assert.throws(() => synchronizeDesign(design.replace('  button-secondary:', '  other-button:'), full), /button-secondary/);
assert.throws(() => synchronizeDesign(design.replace('  control-size:', '  control-width:'), full), /control-size/);
assert.throws(() => synchronizeDesign(design.replace('  white:', '  orphan:'), full), /colors.white/);
assert.throws(() => synchronizeDesign(design.replace('spacing:', 'spacing:\n  ad-hoc: 22px'), full), /Unmapped/);
for (const ref of ['{typography.inline-acton}', '{colors.accent}', '{typography.inline-action.fontSize}', '{typography.body']) {
  assert.throws(() => synchronizeDesign(design.replace('{typography.inline-action}', ref), full), /design reference/);
}
const wrongRole = design.replace('{typography.inline-action}', '{typography.meta}');
const fixedRole = synchronizeDesign(wrongRole, full);
assert.deepEqual(fixedRole.changes.map(item => item.path), ['components.button-inline-small.typography'],
  'Identical sizes still have distinct roles');
assert.equal(fixedRole.markdown, design);
const invalid = new Map(full).set('components.button-danger.textColor', '{colors.invented}');
assert.throws(() => synchronizeDesign(design, invalid), /design reference/, 'Sync cannot write a dangling reference');
const crlf = design.replace(/\r?\n/g, '\r\n');
const weight = await designBindings({ 'src/index.css': css.replace('--font-weight-medium: 500;', '--font-weight-medium: 550;') });
const changedWeight = synchronizeDesign(crlf, weight);
assert.deepEqual(changedWeight.changes.map(item => item.path), ['typography.inline-action.fontWeight', 'typography.compact-action.fontWeight']);
assert.equal(changedWeight.markdown, crlf.replaceAll('fontWeight: 500', 'fontWeight: 550'));
// The external preview renders stand-alone CSS. Verify its fallbacks even
// when the product variables are unavailable in that host.
const preview = JSON.parse(await readFile(new URL('../.impeccable/design.json', import.meta.url), 'utf8'));
const documentedValues = new Map(scalarEntries(design).entries.map(e => [e.path, e.value]));
const documented = new Set([...documentedValues.keys()].filter(key => key.startsWith('components.')).map(key => key.split('.')[1]));
for (const sample of preview.components) assert.ok(documented.has(sample.refersTo), 'Undocumented preview: ' + sample.refersTo);
function specimen(id, selector) {
  const styles = new Map();
  const sample = preview.components.find(entry => entry.refersTo === id);
  postcss.parse(sample.css).walkRules(rule => {
    if (!rule.selectors.includes(selector)) return;
    rule.walkDecls(declaration => styles.set(declaration.prop, declaration.value));
  });
  return styles;
}
const previewValue = path => documentedValues.get(path).replace(/\{spacing\.([\w-]+)\}/g,
  (_, key) => 'var(--spacing-' + key + ',' + full.get('spacing.' + key) + ')');
assert.equal(specimen('thought-node', '.ds-user').get('padding'), previewValue('components.conversation-user-message.padding'));
assert.equal(specimen('focus-panel', '.ds-panel-user').get('padding'), previewValue('components.focus-user-message.padding'));
for (const role of ['primary', 'secondary']) {
  const button = specimen('button-' + role, '.ds-' + role);
  assert.equal(button.get('padding'), previewValue('components.button-' + role + '.padding'));
  assert.equal(button.get('min-height'), previewValue('components.button-' + role + '.minHeight'));
}
const switcher = specimen('view-switch', '.ds-nav');
assert.equal(switcher.get('box-sizing'), 'border-box');
assert.equal(switcher.get('height'), previewValue('components.view-switch.height'));
assert.equal(switcher.get('padding'), previewValue('components.view-switch.padding'));
const pageTag = specimen('provenance-tag', '.ds-tag');
assert.equal(pageTag.get('font-family'), 'var(--font-mono,monospace)');
assert.equal(pageTag.get('padding'), previewValue('components.provenance-tag.padding'));
for (const control of [pageTag, specimen('node-summary-preview', '.ds-summary'),
  specimen('button-primary', '.ds-primary'), specimen('button-secondary', '.ds-secondary')]) {
  assert.equal(control.get('font-size')?.replace(',.', ',0.'), 'var(--text-control,' + full.get('typography.control.fontSize') + ')');
  assert.equal(control.get('line-height'), 'var(--text-control--line-height,' + full.get('typography.control.lineHeight') + ')');
  assert.equal(control.get('font-weight'), 'var(--font-weight-normal,' + full.get('typography.control.fontWeight') + ')');
}
const sampleCard = JSDOM.fragment(preview.components.find(sample => sample.refersTo === 'thought-node').html);
const header = sampleCard.querySelector('.ds-start > header');
assert.deepEqual([...header.querySelectorAll('button')].map(button => {
  assert.ok(button.getAttribute('aria-label')?.trim() && button.querySelector('svg[aria-hidden="true"]'));
  return ['fold', 'menu', 'delete'].find(key => button.hasAttribute('data-node-header-' + key));
}), ['fold', 'menu', 'delete'], 'The editable card keeps its header actions in product order');
const section = sampleCard.querySelector('.ds-metadata-section');
assert.ok(section.querySelector(':scope > summary + .ds-metadata-fields + .ds-metadata-actions:last-child'));
assert.equal(section.querySelectorAll('.ds-metadata-actions button').length, 3);
assert.equal(specimen('thought-node', '.ds-metadata-section[open]:not(.ds-highlights)').get('--disclosure-form-gap'),
  'var(--spacing-control-gap,' + full.get('spacing.control-gap') + ')');
assert.equal(specimen('thought-node', '.ds-start').get('width'), full.get('components.thought-node.initialWidth'));
assert.equal(specimen('focus-panel', '.ds-panel').get('width'), full.get('components.focus-panel.width'));
const send = specimen('conversation-composer', '.ds-composer-tools button');
for (const side of ['width', 'height']) assert.equal(send.get(side), previewValue('components.button-icon.minTargetSize'));
console.log('PASS preview component links, control density, send target and independent node and panel sizes');

const controlsFile = 'src/design-system/controls.css';
const controlsCss = await readFile(new URL('../' + controlsFile, import.meta.url), 'utf8');
const controlsChange = (before, after) => {
  const changed = controlsCss.replace(before, after);
  assert.notEqual(changed, controlsCss, 'Fixture must edit a real declaration ' + before);
  return designBindings({ [controlsFile]: changed });
};
await assert.rejects(controlsChange('inset-block: 50% auto;', 'inset-block: 0;'), /painted button/);
await assert.rejects(controlsChange('translate: 0 -50%;', 'translate: none;'), /painted button/);
await assert.rejects(controlsChange('translate: 0 50%;', 'translate: none;'), /painted button/);
await assert.rejects(controlsChange('text-box: trim-both cap alphabetic;', 'text-box: normal;'), /painted button/);
await assert.rejects(controlsChange('inset-inline: var(--action-start) var(--action-side);', 'inset-inline: 0;'), /painted button/);
await assert.rejects(controlsChange('clip-path: inset(0 var(--action-side)', 'clip-path: inset(0 0'), /painted button/);
await assert.rejects(controlsChange('background-color: var(--button-fill);', 'background-color: transparent;'), /painted button/);
const inlinePadding = await controlsChange('--action-padding: var(--spacing-section-gap);', '--action-padding: var(--spacing-control-gap);');
assert.deepEqual(synchronizeDesign(design, inlinePadding).changes.map(item => item.path), ['components.button-inline-small.paddingInline']);
const changedRole = await controlsChange('var(--color-action);', 'var(--color-accent);');
assert.deepEqual(synchronizeDesign(design, changedRole).changes.map(item => item.path), ['components.button-primary.backgroundColor']);
await assert.rejects(controlsChange('var(--color-action);', '#6251D8;'), /shared tokens/);
await assert.rejects(controlsChange('var(--text-control--line-height)', 'var(--text-body--line-height)'), /Mixed text/);
await assert.rejects(controlsChange("[data-button='danger']", "[data-button='retired']"), /Missing design binding/);
await assert.rejects(controlsChange('padding: var(--spacing-control-gap) var(--spacing-section-gap);', 'padding: var(--spacing-related);'), /block and inline/);
await assert.rejects(controlsChange(/(\[data-button\]\[data-icon-only\]\s*\{[^}]*?block-size:\s*)var\(--spacing-control-size\)/,
  '$1var(--spacing-inline-action-height)'), /minimum target/);
await assert.rejects(controlsChange('height: var(--spacing-control-icon);', 'height: var(--spacing-inline-icon);'), /Icon dimensions/);
await assert.rejects(controlsChange('height: var(--spacing-inline-icon);', 'height: var(--spacing-control-icon);'), /Icon dimensions/);
await assert.rejects(controlsChange('font-weight: var(--font-weight-medium);', 'font-weight: var(--font-weight-normal);'), /Mixed text and weight/);
for (const condition of ['@media (width < 360px)', '@container (width < 360px)', '[data-compact]']) {
  const conditional = condition + " { [data-button='primary'] { --button-fill: var(--color-danger); } }";
  assert.deepEqual(await designBindings({ [controlsFile]: controlsCss + conditional }), full);
}
await assert.rejects(designBindings({ 'src/index.css': css.replace('--color-accent: #6B5CE7;', '--color-accent: #808080;') }), /COLORS.accent/);
console.log('PASS ' + complete.checked + ' values and recipes, including wrong roles, drift, omissions, aliases and invalid CSS bindings');

const inspect = markup => checkControlSource('fixture.tsx', 'const fixture = ' + markup).issues;
const cancel = '<button data-editor-action="cancel"><span data-button-label>Cancel</span></button>';
const save = '<button data-editor-action="save"><span data-button-label>Save</span></button>';
const pair = '<div data-action-pair>' + cancel + save + '</div>';
const disclosure = '<i data-disclosure-indicator/><span data-disclosure-label/>';
const progress = '<span data-button-label>Run</span><Loader data-button-progress/>';
const bad = [
  ['<textarea/>', /data-editor/],
  ['<textarea data-editor="body" placeholder="Type here"/>', /field label/],
  ['<input data-editor="field" aria-label=""/>', /field label/],
  ['<><label htmlFor="old">Field</label><select data-editor="field" id="new" /></>', /field label/],
  ['() => <input id={id} data-editor="field"/>; function Other() {return <label htmlFor={id}>Title</label>}', /field label/],
  ['<select className="settings-field-control"/>', /field role/],
  ['<select data-editor="prose"/>', /field role/],
  ['<div data-button="quiet"/>', /native buttons/],
  ['<button className="opacity-0 group-hover:opacity-100">Locate</button>', /keyboard focus/],
  ['<div data-action-scope><div><button data-reveal-action>Open</button></div></div>', /data-action-scope/],
  ['<button className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100">Open</button>', /touch/],
  ['<a href="#x" className="opacity-0 group-hover/row:opacity-100">Open</a>', /keyboard focus/],
  ['<button data-icon-only aria-label={open ? title : undefined}/>', /accessible name/],
  ['<Helper editor={<input type="number"/>}/>', /data-editor/],
  ['<input data-editor={shown ? "body" : undefined}/>', /each text field/],
  ['<input data-editor="embedded"/>', /data-editor-frame/],
  ['<label data-editor-frame="field"><input data-editor="field"/></label>', /owns the border/],
  ['<button data-button={special ? "primary" : "other"}/>', /data-button must/],
  ['<button className="bg-danger-action hover:bg-danger-action-strong"/>', /action colors/],
  ['<button data-button="quiet" data-icon-only/>', /accessible name/],
  ['<button data-button="quiet" data-icon-only aria-label=" " />', /accessible name/],
  ['<section data-dialog-layout="flow" role="dialog"/>', /accessible name/],
  ['<section data-dialog-layout="flow" role="dialog" aria-modal="true" aria-label="Busy"/>', /focus target/],
  ['<div data-type-surface="portal" role="menu" data-context-menu="point"/>', /accessible name/],
  ['<section data-disclosure-layout="form"><div/></section>', /disclosure heading/],
  ['<section data-disclosure-layout="form"><div/><button data-disclosure="section"/></section>', /disclosure heading/],
  ['<button data-disclosure="panel" aria-expanded={open} aria-controls="target">' +
    disclosure + '<span><a href="/help">Help</a></span></button>', /outside the disclosure/],
  ['<div data-disclosure-row><span>Label</span></div>', /as siblings/],
  ['<button data-disclosure="section" aria-expanded={open} aria-controls="target">' + disclosure + '<button/></button>', /outside the disclosure/],
  ['() => {const field = <input data-editor="embedded"/>; return field;};' +
    'function Other({field}) {return <label data-editor-frame="field">{field}</label>}', /data-editor-frame/],
  ['<button data-segment/>', /aria-pressed/],
  ['<button data-segment aria-pressed={open ? true : undefined}/>', /aria-pressed/],
  ['<button data-segment aria-pressed="off"/>', /aria-pressed/],
  ['<button disabled aria-busy><Loader data-button-progress/></button>', /button label/],
  ['<button data-button="quiet" disabled={false} aria-busy>' + progress + '</button>', /disabled/],
  ['<button data-button="primary" disabled aria-busy="false">' + progress + '</button>', /aria-busy/],
  ['<button disabled aria-busy>' + progress + '</button>', /progress/],
  ['<div disabled aria-busy>' + progress + '</div>', /progress/],
  ['<Loader data-button-progress/>', /progress/],
  [save, /inside an action group/],
  ['<footer className="editor-actions">' + save + cancel + '</footer>', /Cancel before Save/],
  ['<footer data-action-group="inline"><button data-button="quiet"><span data-button-label>More</span></button>' + cancel + save + '</footer>', /data-action-pair/],
  ['<footer data-action-group="inline">' + pair.replaceAll('data-button-label', '') + '</footer>', /data-button-label/],
  ['<footer className="editor-actions">' + pair + '<span/></footer>', /before the final pair/],
  ['<footer data-action-group="form"><div data-action-pair>' + save + save + '</div></footer>', /Cancel before Save/],
  ['<footer data-action-group="form">' + pair + pair + '</footer>', /one final pair/],
  ['<section data-dialog-layout="split"><div><div data-dialog-body/></div></section>', /direct data-dialog-body/],
  ['<button data-disclosure="section">' + disclosure + '</button>', /aria-expanded/],
  ['<button data-disclosure="section" aria-expanded={open} aria-controls=" ">' + disclosure + '</button>', /aria-controls/],
  ['<button data-disclosure="section" aria-expanded={undefined} aria-controls="target">' + disclosure + '</button>', /aria-expanded/],
  ['<button data-disclosure="section" aria-expanded={open} aria-controls="target">' + disclosure +
    '<span role="switch" tabIndex={0}/></button>', /outside the disclosure/],
  ['<details><summary data-disclosure="panel"><i data-disclosure-label data-disclosure-indicator/></summary></details>', /separate title/],
  ['<details><summary data-disclosure="panel">Title</summary></details>', /separate title/],
  ['<div data-context-menu="anchor"/>', /portal/],
  ['<div data-context-menu="anchor" aria-label="Help" role="menu" data-type-surface={fixed ? "portal" : "canvas"}/>', /portal/],
  ['<div data-context-menu="anchor" aria-label="Help" role={fixed ? "menu" : null} data-type-surface="portal"/>', /role/],
  ['<section data-dialog-layout="flow" role={alert ? "alertdialog" : "region"} aria-label="Help"/>', /dialog or alertdialog/],
];
assert.deepEqual(inspect('<div data-action-scope><button data-reveal-action>Locate</button></div>'), []);
for (const [markup, pattern] of bad) assert.match(inspect(markup).join('\n'), pattern, markup);
assert.deepEqual(inspect('<><button data-segment aria-pressed={false}/>' +
  '<button data-disclosure="section" aria-expanded={open} aria-controls={open ? id : undefined}>' + disclosure + '</button>' +
  '<section data-dialog-layout="flow" role={alert ? "alertdialog" : "dialog"} aria-label="Help"/>' +
  '<button data-button="primary" disabled={busy || invalid} aria-busy={busy || undefined}>' + progress + '</button></>'), []);
assert.deepEqual(inspect('() => {const field = <input data-editor="embedded"/>; return <label data-editor-frame="field">{field}</label>;}'), []);
assert.deepEqual(inspect('<><input type="file"/><label>Name<textarea data-editor="body"/></label><input type="range"/>' +
  '<label htmlFor={id}>Choice</label><select id={id} data-editor="field"/>' +
  '<div data-editor-frame="composer"><textarea data-editor="embedded" aria-label="Question"/></div>' +
  '<details><summary data-disclosure="panel">' + disclosure + '</summary></details>' +
  '<footer data-action-group="inline"><button data-button="quiet" aria-label="More" data-icon-only/>' + pair + '</footer>' +
  '<button onClick={onDrag}/></>'), [], 'Native inputs, nested fragments, disclosure and independent gestures are supported');
const controls = await checkDesignControls(fileURLToPath(new URL('../', import.meta.url)));
console.log('PASS ' + controls.count + ' shared controls and groups in ' + controls.files + ' modules, ' + bad.length + ' invalid structures rejected.');
