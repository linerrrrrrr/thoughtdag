import assert from 'node:assert/strict';
import { pngPixels } from './png-pixels.mjs';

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

/** Assert real hit areas and visual order independently from painted spacing. */
export async function assertActionGroup(group, scenario, { count, alignEnd = true, sameRow = false } = {}) {
  await assertControlLayout(group, scenario, { selector: 'button', singleRow: sameRow ? 'button' : undefined });
  const result = await group.evaluate((el, alignEnd) => {
    const controls = [...el.querySelectorAll('button')].filter(b => b.getClientRects().length);
    const boxes = controls.map(b => b.getBoundingClientRect());
    const issues = [];
    const minSize = parseFloat(getComputedStyle(el).getPropertyValue('--spacing-control-size'));
    for (const [i, b] of controls.entries()) {
      if (!(b.offsetWidth >= minSize && b.offsetHeight >= minSize)) issues.push('small target ' + i);
      if (b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1) issues.push('clipped label ' + i);
      if (i === 0) continue;
      const a = boxes[i - 1], next = boxes[i];
      if (next.bottom <= a.top || (next.top < a.bottom - 1 && next.left < a.right - 1)) issues.push('visual order ' + i);
    }
    const edge = el.getBoundingClientRect();
    if (alignEnd && boxes.length) {
      const scale = edge.width / el.offsetWidth;
      const style = getComputedStyle(el);
      const end = edge.right - (parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)) * scale;
      if (Math.abs(boxes.at(-1).right - end) > 1) issues.push('end alignment');
    }
    return { count: boxes.length, issues };
  }, alignEnd);
  if (count !== undefined) assert.equal(result.count, count, scenario + ' visible controls');
  assert.deepEqual(result.issues, [], scenario);
}

/** A focused control must be reachable through every scrolling ancestor. */
export async function assertVisibleFocus(locator, scenario, { paintedOutline = false } = {}) {
  const result = await locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const r = ancestor.getBoundingClientRect(), style = getComputedStyle(ancestor);
      if (style.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
      if (style.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
    }
    const focus = el === document.activeElement;
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const visible = box.width > 0 && box.height > 0 && box.top >= top - 1 && box.bottom <= bottom + 1 &&
      box.left >= left - 1 && box.right <= right + 1 && el.contains(hit);
    const outline = style => style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 &&
      style.outlineColor !== 'rgba(0, 0, 0, 0)' && style.visibility === 'visible' && Number(style.opacity) > 0;
    const keyboard = el.matches(':focus-visible');
    const ring = !el.matches('button:focus-visible') || outline(getComputedStyle(el)) ||
      ['::before', '::after'].some(part => {
        const style = getComputedStyle(el, part);
        return style.content !== 'none' && style.display !== 'none' && outline(style);
      });
    return { focus, visible, keyboard, ring, hit: hit?.outerHTML.slice(0, 110), position: [box.x, box.y, box.width, box.height], clip: [left, top, right, bottom] };
  });
  assert.ok(result.focus && result.visible && result.ring, scenario + ' ' + JSON.stringify(result));
  if (!paintedOutline) return;
  assert.ok(result.keyboard, scenario + ' needs visible keyboard focus');

  // The declared outline can be clipped by a fill or a scrolling ancestor.
  // Compare the actual paint along both axes while keeping focus in place.
  const page = locator.page();
  const [left, top, width, height] = result.position;
  const x = Math.max(0, Math.floor(left) - 5), y = Math.max(0, Math.floor(top) - 5);
  const clip = { x, y, width: Math.ceil(left + width) - x + 5, height: Math.ceil(top + height) - y + 5 };
  const capture = async style => pngPixels(await page.screenshot({ clip, style, animations: 'disabled', caret: 'hide' }));
  const shown = await capture();
  const hidden = await capture(`
    :focus-visible, :focus-visible::before, :focus-visible::after {
      outline-color: transparent !important;
      transition: none !important;
    }
  `);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const cx = Math.round((left + width / 2 - x) * dpr), cy = Math.round((top + height / 2 - y) * dpr);
  for (const [side, dx, dy] of [['top', 0, -1], ['right', 1, 0], ['bottom', 0, 1], ['left', -1, 0]]) {
    let found = false;
    for (let col = cx, row = cy; col >= 0 && col < shown.width && row >= 0 && row < shown.height; col += dx, row += dy) {
      const background = hidden.color(col, row);
      if (shown.color(col, row).some((v, i) => Math.abs(v - background[i]) >= 16)) { found = true; break; }
    }
    assert.ok(found, scenario + ' missing ' + side + ' focus outline');
  }
}
