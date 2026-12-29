import assert from 'node:assert/strict';

// Locate the actual draggable surface after hover, including on narrow headers.
// An action inside the header is a descendant, but cannot start a drag.
export async function dragSurfacePoint(locator) {
  const page = locator.page();
  const box = await locator.boundingBox();
  assert.ok(box, 'The drag surface is rendered');
  const hover = async ({ x, y }) => {
    await page.mouse.move(x, y);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  await hover({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const findPoint = (element, at) => {
    const valid = ({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return hit && element.contains(hit) && hit.closest('.drag-handle')
        && !hit.closest('.nodrag, .react-flow__handle, .react-flow__resize-control, [data-resize-edge], button, input, textarea, select, a[href], [contenteditable=true]');
    };
    if (at) return valid(at) ? at : null;
    const bounds = element.getBoundingClientRect();
    for (const fy of [.5, .25, .75, .1, .9]) for (const fx of [.5, .25, .75, .1, .9]) {
      const point = { x: bounds.x + bounds.width * fx, y: bounds.y + bounds.height * fy };
      if (valid(point)) return point;
    }
    return null;
  };
  const point = await locator.evaluate(findPoint, null);
  assert.ok(point, 'A drag surface must remain outside controls and connection targets');
  await hover(point);
  assert.ok(await locator.evaluate(findPoint, point), 'The drag surface must remain available on hover');
  return point;
}
