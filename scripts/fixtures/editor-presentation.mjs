import assert from 'node:assert/strict';

// Compare positions inside the host so that opening a reader can move the
// canvas without being mistaken for an indentation change.
export async function readingColumn(locator) {
  return locator.evaluate(el => {
    const css = getComputedStyle(el);
    const host = el.closest('.react-flow__node, [data-focus-panel], [data-material-reader]');
    return {
      left: el.getBoundingClientRect().left - host.getBoundingClientRect().left,
      font: [css.fontFamily, css.fontSize, css.lineHeight, css.fontWeight],
    };
  });
}

export async function checkProseEditor(input, before) {
  const after = await readingColumn(input);
  assert.deepEqual(after.font, before.font, 'Editing uses the reading type role');
  assert.ok(Math.abs(after.left - before.left) <= 1,
    `Opening the editor moved the text column from ${before.left} to ${after.left}`);
  const chrome = await input.evaluate(el => {
    const css = getComputedStyle(el);
    return {
      padding: css.padding, border: css.borderWidth, radius: css.borderRadius,
      fill: css.backgroundColor, shadow: css.boxShadow, focus: css.outlineStyle,
      focusColor: css.outlineColor, selection: getComputedStyle(el, '::selection').backgroundColor,
      color: css.color, caret: css.caretColor, scrollbar: css.scrollbarColor,
    };
  });
  assert.equal(chrome.padding, '0px');
  assert.equal(chrome.border, '0px');
  assert.equal(chrome.fill, 'rgba(0, 0, 0, 0)');
  assert.equal(chrome.shadow, 'none');
  assert.equal(chrome.focus, 'none', 'Markdown stays borderless at the insertion point');
  assert.notEqual(chrome.selection, 'rgba(0, 0, 0, 0)');
  assert.notEqual(chrome.caret, 'rgba(0, 0, 0, 0)');
  return chrome;
}
