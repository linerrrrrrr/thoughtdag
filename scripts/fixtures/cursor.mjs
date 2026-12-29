import assert from 'node:assert/strict';

// Check the role on the owner as well as its computed style. A gesture-wide
// override can otherwise conceal a stale role on a grip or a placeholder.
const styles = {
  neutral: 'default', native: 'auto', action: 'pointer', text: 'text', crosshair: 'crosshair',
  draggable: 'grab', dragging: 'grabbing', 'resize-width': 'ew-resize', 'resize-height': 'ns-resize',
  'resize-column': 'col-resize', 'resize-diagonal': 'nwse-resize', 'resize-antidiagonal': 'nesw-resize',
  unavailable: 'not-allowed', 'zoom-in': 'zoom-in',
};

// Verify the actual asset behind the computed cursor, including transparent gaps.
export async function expectPenCursor(locator) {
  const cursor = await locator.evaluate(el => getComputedStyle(el).cursor);
  const match = /^url\("(data:image\/svg\+xml,[^"]+)"\) 6 12, crosshair$/.exec(cursor);
  assert.ok(match, String(locator) + ' expected the centred pen tip, got ' + cursor);
  const bitmap = await locator.evaluate(async (el, url) => {
    const image = el.ownerDocument.createElement('img');
    image.src = url;
    await image.decode();
    const canvas = el.ownerDocument.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  }, match[1]);
  assert.equal(bitmap.length, 13 * 25 * 4);
  for (let y = 0; y < 25; y++) for (let x = 0; x < 13; x++) {
    const i = (y * 13 + x) * 4;
    const edge = x % 3 === 0 && (x === 0 || x === 12 || y < 3 || y >= 22);
    const value = edge && y % 3 === 0 ? 255 : 0;
    assert.deepEqual(bitmap.slice(i, i + 4), [value, value, value, edge ? 255 : 0], 'Pen pixel ' + x + ',' + y);
  }
  return cursor;
}

export async function expectCursor(locator, role) {
  assert.ok(Object.hasOwn(styles, role), 'Unknown expected role ' + role);
  const actual = await locator.evaluate(el => [el.dataset.cursor, getComputedStyle(el).cursor]);
  assert.deepEqual(actual, [role, styles[role]], String(locator));
}
