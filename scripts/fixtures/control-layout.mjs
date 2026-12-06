import assert from 'node:assert/strict';

/** Check a group of controls that should be simultaneously visible in the current UI state. */
export async function assertControlLayout(surface, scenario, { selector = 'button, textarea', required = [], singleRow } = {}) {
  const issues = await surface.evaluate((root, { selector, required, singleRow }) => {
    const failures = [];
    const tolerance = 1; // Screen CSS pixels after canvas and interface scaling.
    const rect = element => element.getBoundingClientRect();
    const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      && rect(element).width > 0 && rect(element).height > 0;
    const label = element => element.getAttribute('aria-label') || element.getAttribute('data-tooltip')
      || element.textContent.trim().slice(0, 60) || element.classList[0] || element.tagName;
    const escapes = (a, b) => a.left < b.left - tolerance || a.right > b.right + tolerance
      || a.top < b.top - tolerance || a.bottom > b.bottom + tolerance;
    const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance
      && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance;
    function clip(bounds, ancestor) {
      const { overflowX, overflowY } = getComputedStyle(ancestor);
      const edge = rect(ancestor);
      return {
        left: overflowX === 'visible' ? bounds.left : Math.max(bounds.left, edge.left),
        right: overflowX === 'visible' ? bounds.right : Math.min(bounds.right, edge.right),
        top: overflowY === 'visible' ? bounds.top : Math.max(bounds.top, edge.top),
        bottom: overflowY === 'visible' ? bounds.bottom : Math.min(bounds.bottom, edge.bottom),
      };
    }
    const controls = [...root.querySelectorAll(selector)].filter(visible);
    if (!controls.length) failures.push('No visible controls');
    if (singleRow) {
      const members = [...root.querySelectorAll(singleRow)].filter(visible);
      if (!members.length) failures.push('Empty single row');
      const middle = element => (rect(element).top + rect(element).bottom) / 2;
      for (const member of members) {
        if (Math.abs(middle(member) - middle(members[0])) > tolerance) failures.push(label(member) + ' moved to another row');
        const walker = document.createTreeWalker(member, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode;
          if (!text.textContent.trim() || !visible(text.parentElement) || text.parentElement.closest('svg, .sr-only')) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          const lines = [...range.getClientRects()].filter(r => r.width && r.height);
          if (lines.some(r => Math.abs(r.top - lines[0].top) > tolerance)) failures.push(label(member) + ' has a wrapped label');
        }
      }
    }
    for (const expected of required) {
      if (!controls.some(control => control.matches(expected))) failures.push('Missing visible ' + expected);
    }
    for (const [index, control] of controls.entries()) {
      const name = label(control);
      const box = rect(control);
      for (const peer of controls.slice(0, index)) {
        if (intersects(box, rect(peer))) failures.push(name + ' overlaps ' + label(peer));
      }
      let available = rect(root);
      for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
        available = clip(available, ancestor);
      }
      if (escapes(box, available) || escapes(box, { top: 0, left: 0, right: innerWidth, bottom: innerHeight })) {
        failures.push(name + ' is clipped or outside the group/viewport');
      }
      // Flex items can paint outside their button even when its own rectangle fits.
      for (const svg of control.querySelectorAll('svg')) {
        if (visible(svg) && escapes(rect(svg), box)) failures.push(name + ' has an icon outside its button');
      }
      const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!text.textContent.trim() || !visible(text.parentElement) || text.parentElement.closest('svg, .sr-only')) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (let line of range.getClientRects()) {
          // A clipping caption can intentionally ellipsize within its own area.
          for (let ancestor = text.parentElement; ancestor !== control; ancestor = ancestor.parentElement) {
            line = clip(line, ancestor);
          }
          if (getComputedStyle(control).textOverflow === 'ellipsis') line = clip(line, control);
          if (line.right > line.left && line.bottom > line.top && escapes(line, box)) {
            failures.push(name + ' has text outside its control');
            break;
          }
        }
      }
      if (control.matches(':disabled, [aria-disabled="true"]')) continue;
      for (const [x, y] of [[.5, .5], [.2, .5], [.8, .5], [.5, .2], [.5, .8]]) {
        const hit = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
        if (!control.contains(hit)) {
          failures.push(name + ' is obscured by ' + (hit ? label(hit) : 'the viewport'));
          break;
        }
      }
    }
    return failures;
  }, { selector, required, singleRow });
  assert.deepEqual(issues, [], scenario);
}
