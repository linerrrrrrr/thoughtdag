import assert from 'node:assert/strict';

// Zoom can change the last decimals of DOM handle coordinates. Require
// identical path commands and compare every control and endpoint in order.
const tokens = path => path.match(/[MLCQ]|[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi);
export function samePath(actual, expected, message) {
  const a = tokens(actual), b = tokens(expected);
  assert.equal(a.length, b.length, message);
  for (const [i, token] of a.entries()) {
    assert.ok(token === b[i] || Math.abs(Number(token) - Number(b[i])) < 0.001,
      message + ' (path token ' + i + ', ' + token + ' vs ' + b[i] + ')');
  }
}
