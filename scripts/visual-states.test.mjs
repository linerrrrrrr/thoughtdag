import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkVisualStates, sourceErrors, paletteErrors, sampleErrors } from './check-visual-states.mjs';
import { visualSample } from './visual-states.data.mjs';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const issues = source => sourceErrors('src/components/Test.tsx', source).join('\n');
const styles = source => sourceErrors('src/components/Test.css', source).join('\n');

test('visual contract resolves every current application surface and theme role', () => {
  assert.deepEqual(checkVisualStates(), []);
});

test('fixed palettes are rejected even under state variants or in inline styles', () => {
  assert.equal(issues('<button className="text-ink hover:bg-wash disabled:opacity-50" />'), '');
  assert.match(issues('<button className="hover:text-red-500" />'), /semantic color/);
  assert.match(issues('<span style={{ color: "#fa1414" }}/>'), /semantic color/);
  assert.match(styles('.notice { background: rgb(12 34 56); }'), /theme role/);
  assert.match(styles('.notice { color: var(--color-red-600); }'), /semantic color/);
});

test('blocking dialogs declare a scrim scope and keep paint off their interaction boundary', () => {
  const example = attrs => `<div ${attrs}><div role="dialog" aria-modal="true">Text</div></div>`;
  for (const scope of ['viewport', 'surface', 'none']) {
    assert.equal(issues(example(`data-scrim="${scope}"`)), '');
  }
  assert.match(issues(example('className="fixed inset-0"')), /data-scrim/);
  assert.match(issues('<dialog>Details</dialog>'), /data-scrim/);
  assert.match(issues('<dialog />'), /data-scrim/);
  assert.match(issues('<div><div aria-modal={true} /></div>'), /data-scrim/);
  assert.equal(issues('<dialog data-scrim="viewport">Details</dialog>'), '');
  assert.equal(issues('<button className="hover:bg-ink/85" />'), '');
  for (const paint of ['bg-ink/30', 'bg-black/25', 'backdrop-blur-sm']) {
    assert.match(issues(example(`data-scrim="viewport" className="fixed inset-0 ${paint}"`)), /shared scrim/);
  }
  assert.match(styles('.modal-overlay { background: rgb(0 0 0 / 40%); }'), /theme role/);
  const blockers = new Set();
  assert.deepEqual(sourceErrors('Modal.tsx', example('data-scrim="surface" className="shield"'), blockers), []);
  const paint = '{ inset: 0; background: color-mix(in srgb, var(--color-ink) 13%, transparent); }';
  assert.match(sourceErrors('Modal.css', '.shield ' + paint, blockers).join(), /shared scrim/);
  assert.deepEqual(sourceErrors('Icon.css', '.icon::before ' + paint, blockers), []);
  assert.match(styles('dialog::backdrop { background-color: var(--color-ink); }'), /shared scrim/);
});

test('themes may change paint but not geometry or icon weight', () => {
  assert.equal(styles('[data-theme=dark] .node { color: var(--color-ink); }'), '');
  assert.match(styles('[data-theme=dark] .node { border: 3px solid; }'), /geometry/);
  assert.match(styles('@media (prefers-color-scheme: dark) { .x { stroke-width: 2; } }'), /geometry/);
  assert.match(issues('<span className="text-danger dark:px-4" />'), /geometry/);
  assert.match(issues('<span className="dark:hidden" />'), /geometry/);
});

test('both palettes retain readable semantic pairs and white filled actions', () => {
  assert.deepEqual(paletteErrors(css), []);
  const missing = css.replace(/--color-success-wash:\s*#[\da-f]+;/ig, '');
  assert.match(paletteErrors(missing).join('\n'), /Missing distinct theme values for --color-success-wash/);
  const pale = css.replace(/--color-danger-action:\s*#[\da-f]+;/i, '--color-danger-action: #F9F9F9;');
  assert.match(paletteErrors(pale).join('\n'), /white on danger-action contrast/);
});

test('each product journey owns one executable visual example', () => {
  const row = { name: 'Fixture', parts: [], files: [] };
  assert.throws(() => visualSample(row), /expected one visual sample/);
  assert.throws(() => visualSample({ ...row, parts: ['ConfirmDialog', 'BackupDialog'] }), /expected one visual sample/);
  const hidden = { ...row, cells: { theme: { status: 'na' }, type: { status: 'covered' } } };
  assert.ok(sampleErrors([hidden], []).includes('Fixture: missing visual coverage'));
  const noFixture = { ...row, parts: ['ConfirmDialog'], cells: { theme: { status: 'covered', checks: [] } } };
  assert.ok(sampleErrors([noFixture], []).includes('ConfirmDialog: no runnable component example'));
});
