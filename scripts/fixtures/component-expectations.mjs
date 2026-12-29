// Resolve only the properties that cannot be read directly from a declaration.
// The checked specification, never the page's own CSS, supplies the targets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scalarEntries } from '../check-design-system.mjs';
import { renderedRecipes } from '../design-recipes.mjs';

const design = await readFile(new URL('../../DESIGN.md', import.meta.url), 'utf8');
const tokens = new Map(scalarEntries(design).entries.map(({ path, value }) => [path, value]));

function resolve(path, theme) {
  const dark = path.replace(/^colors\./, 'colors.dark-');
  const value = tokens.get(theme === 'dark' && tokens.has(dark) ? dark : path);
  assert.ok(value, 'Missing component expectation ' + path);
  return value.replace(/\{([\w.-]+)\}/g, (_, role) => resolve(role, theme));
}

export function componentExpectations(url, theme) {
  const file = basename(fileURLToPath(url));
  const keys = renderedRecipes[file];
  assert.ok(keys, 'Register the rendered checks for ' + file);
  const needed = new Set(keys);
  function read(key) {
    assert.ok(keys.includes(key), 'No rendered check registered for ' + key);
    needed.delete(key);
    const path = 'components.' + key;
    if (!key.endsWith('.typography')) return resolve(path, theme);
    const role = /^\{(typography\.[\w-]+)\}$/.exec(tokens.get(path))?.[1];
    assert.ok(role, 'Expected a text role for ' + path);
    const value = resolve(role + '.fontSize', theme);
    assert.match(value, /^\d+(?:\.\d+)?(?:rem|px)$/);
    const size = parseFloat(value) * (value.endsWith('rem') ? 16 : 1);
    return { fontSize: size + 'px', lineHeight: size * Number(resolve(role + '.lineHeight', theme)) + 'px',
      fontWeight: resolve(role + '.fontWeight', theme) };
  }
  return {
    keys, read,
    pixels(key) {
      const value = read(key);
      assert.match(value, /^\d+(?:\.\d+)?px$/, key);
      return parseFloat(value);
    },
    complete() {
      assert.deepEqual([...needed], [], file + ' has unmeasured properties in ' + theme);
    },
  };
}
