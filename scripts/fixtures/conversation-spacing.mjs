import assert from 'node:assert/strict';
import { assertVisualGap, visualGap } from './visual-spacing.mjs';

function close(label, actual, expected, tolerance = 1) {
  assert.ok(Math.abs(actual - expected) <= tolerance, label + ': ' + actual + 'px, expected ' + expected + 'px');
}

export async function checkReadingInsets(root, label, scale, compact) {
  const canvas = label === 'Canvas';
  const title = root.locator('[data-node-metadata-toggle] > span').first();
  const toggle = root.locator('[data-highlight-disclosure]');
  const band = root.locator(canvas ? '[data-node-highlights]' : '.focus-panel-prelude');
  // Keep the approved insets independent of the styles being tested.
  const section = 12, control = 4, size = 32;
  const row = compact ? size : size + 2 * control;
  close(label + ' divider height', (await root.locator('.conversation-divider').boundingBox()).height / scale, section);
  // Compare the content edges inside the panes. Native scrollbar gutters
  // can reduce both widths without changing either horizontal inset.
  const [heading, question, answer] = await Promise.all([
    '[data-node-metadata-toggle]', canvas ? '.conversation-question' : '.focus-user-turn', '[data-highlight-turn="response"]',
  ].map(selector => root.locator(selector).boundingBox()));
  close(label + ' question aligned to metadata', (question.x - heading.x) / scale, 0);
  close(label + ' answer aligned to metadata', (answer.x - heading.x) / scale, 0);
  close(label + ' reading widths', (question.width - answer.width) / scale, 0);
  if (canvas) {
    const body = await root.locator('[data-thought-body]').boundingBox();
    const footer = await root.locator('[data-node-response-footer]').boundingBox();
    close(label + ' inset below actions', (body.y + body.height - footer.y - footer.height) / scale, section);
  }
  for (const button of [root.locator('[data-node-metadata-toggle]'), toggle]) {
    close(label + ' disclosure height', (await button.boundingBox()).height / scale, row);
  }
  const ink = await visualGap(title, toggle.locator('span').first(), { scale, glyphOverhang: true });
  assertVisualGap(label + ' name and highlights lettering', ink, compact ? 19.5 : 27.5, 2);
  const first = await visualGap(band, root.locator('[data-question-attachment]').first(), { scale });
  assertVisualGap(label + ' end of metadata fill to first attachment', first, section, 1);
  return { ink, row };
}

// Hold the turn constant while crossing the 430px container boundary. A
// narrower footer must never pull the top of the question up with it.
export async function checkBubbleInsets(page, settle, card) {
  const band = card.locator('[data-node-highlights]');
  const bubble = card.locator('[data-conversation-user-message]').first();
  for (const [width, mode, zoom] of [
    [680, 'fixed', 1], [433, 'fixed', 1], [432, 'fixed', 1], [400, 'fixed', 1],
    [400, 'auto', .85], [680, 'auto', .85], [680, 'fit', 1.15], [400, 'fit', 1.15],
    [400, 'stream', 1], [400, 'complete', 1], [400, 'minimum', 1], [400, 'fixed', 1],
    [360, 'minimum', 1], [520, 'minimum', 1], [1120, 'legacy', 1],
  ]) {
    await page.evaluate(({ width, mode, zoom }) => {
      const response = 'Answer paragraph.\n\n'.repeat(12);
      const node = { id: 'spacing', type: 'thought', width, position: { x: 120, y: 100 },
        height: { minimum: 240, legacy: 174, fixed: 270, stream: 270, complete: 270 }[mode],
        data: { detailLevel: 'full', question: 'How does this work?', displayName: 'Trial', response,
          responses: [response, response], responseIndex: 1, fitContentHeight: mode === 'fit',
          isCollapsed: false, isEditing: false, isLoading: mode === 'stream', tokenCount: 5, highlights: [], attachments: [] } };
      window.__store.setState({ nodes: [node], edges: [], selectedNodeIds: [], selectedNodeId: null });
      return window.__rf.setViewport({ x: 0, y: 0, zoom }, { duration: 0 });
    }, { width, mode, zoom });
    await settle();
    const label = width + 'px ' + mode + ' at ' + zoom;
    assert.equal(await card.locator('[data-node-response-footer]').count(), mode === 'stream' ? 0 : 1, label + ' footer');
    if (mode === 'complete') {
      // Streaming follows the answer tail. Return to the question before comparing the two top edges.
      await card.locator('[data-continuous-reading]').evaluate(el => {
        if (!el.scrollTop) return;
        return new Promise(resolve => {
          el.addEventListener('scrollend', () => resolve(), { once: true });
          el.scrollTo({ top: 0, behavior: 'instant' });
        });
      });
      await settle();
    }
    const inset = mode === 'legacy' ? 4 : 12;
    // The reading surface compensates for zoom above 100% inside the card.
    const scale = await band.evaluate(el => el.currentCSSZoom * window.__rf.getZoom());
    if (width === 432 || width === 433) {
      assert.equal(await card.evaluate(el => el.clientWidth), width - 2, label + ' container width');
    }
    const [bandBox, bubbleBox] = await Promise.all([band.boundingBox(), bubble.boundingBox()]);
    close(label + ' reading inset', (bubbleBox.y - bandBox.y - bandBox.height) / scale, inset, .1);
    const gap = await visualGap(band, bubble, { scale });
    assertVisualGap(label + ' highlights to bubble', gap, inset, 1);
    if (mode === 'minimum' || mode === 'legacy') {
      const view = await card.locator('[data-continuous-reading]').boundingBox();
      const text = await bubble.locator('p').boundingBox();
      assert.ok(text.y >= view.y - 1 && text.y + text.height <= view.y + view.height + 1, label + ' first line visible');
      assert.ok(await card.locator('[data-node-response-footer] button').evaluateAll(buttons => buttons.length > 0
        && buttons.every(button => {
          const r = button.getBoundingClientRect();
          return !r.width || button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })), label + ' reachable footer');
    }
  }
  console.log('PASS highlights to bare question at the width boundary, across height modes, live completion and minimum sizes');
}

// Use the same message in each state so line height and font rasterization
// cannot be mistaken for a second margin or an extra streaming line.
export async function checkAnswerStates(page, settle, card) {
  const panel = page.locator('[data-focus-panel][data-focus-node-id="spacing"]');
  const show = async change => {
    await page.evaluate(change => {
      const response = 'Review the record.';
      const node = { id: 'spacing', type: 'thought', width: 550, position: { x: 340, y: 130 },
        data: { detailLevel: 'full', question: 'Next trial?', displayName: 'Trial', response, responses: [response],
          responseIndex: 0, fitContentHeight: true, isCollapsed: false, isEditing: false, isLoading: false,
          tokenCount: 5, highlights: [], attachments: [], ...change } };
      window.__store.setState({ nodes: [node], edges: [], selectedNodeIds: [], selectedNodeId: null });
    }, change);
    await settle();
  };
  const empty = { response: '', responses: [], responseIndex: -1 };
  await show(empty);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setPanelWidth(550);
    ui.setPanelOpen(true, 'spacing');
  });
  await panel.locator('[data-edit-question]').waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await settle();
  const surfaces = [[card, 1], [panel, await panel.evaluate(el => el.currentCSSZoom)]];
  const section = 12, related = 8;
  const edges = async (root, a, b, scale) => {
    const [above, below] = await Promise.all([a, b].map(sel => root.locator(sel).boundingBox()));
    return (below.y - above.y - above.height) / scale;
  };
  const compareInk = async (label, a, b) => {
    // Each measurement suppresses paint on the same page, so take them in order.
    const read = ([root, scale]) => visualGap(root.locator(a), root.locator(b), { scale });
    assertVisualGap(label, await read(surfaces[0]), (await read(surfaces[1])).gap, 2);
  };

  // A standalone question needs only the body's own bottom inset. The
  // action target includes transparent padding, so measure it separately.
  const body = await card.locator('.conversation-question-body').boundingBox();
  const actions = await card.locator('.conversation-question-actions').boundingBox();
  close('Standalone action row to card body', body.y + body.height - actions.y - actions.height, section);
  assert.equal(await panel.locator('.focus-question-section').evaluate(el => getComputedStyle(el).marginBottom), '0px');
  close('Panel bottom inset', await panel.locator('.focus-panel-content').evaluate(el => parseFloat(getComputedStyle(el).paddingBottom)), section);
  await compareInk('Standalone pencil', '[data-conversation-user-message]', '[data-edit-question] svg');

  await show({ ...empty, isLoading: true, toolProgress: { name: 'web_search', query: 'Gathering observations' },
    reasoning: 'Compare the sites.' });
  await compareInk('Tool progress to reasoning', '[data-tool-progress] > span', '[data-live-reasoning] > :last-child');
  for (const [root, scale] of surfaces) {
    close('Progress rows', await edges(root, '[data-tool-progress]', '[data-live-reasoning]', scale), related);
    const gap = await visualGap(root.locator('[data-tool-progress] > span'), root.locator('[data-live-reasoning]'),
      { scale, minChannelDelta: 6 });
    const padding = await visualGap(root.locator('[data-tool-progress] > span'), root.locator('[data-live-reasoning] > :first-child'), { scale });
    assert.ok(padding.gap - gap.gap >= related - 1, 'Live reasoning fill starts above its label');
  }

  await show({ ...empty, isLoading: true, agentTrace: [{ name: 'read', query: 'notes', status: 'running' }],
    pendingApprovals: [{ id: 'example', name: 'Review', toolName: 'read', query: 'notes' }] });
  for (const [root, scale] of surfaces) {
    // The translucent trace fill differs from the dark surface by only
    // nine levels in the strongest channel. Count its edge before the text.
    const gap = await visualGap(root.locator('[data-approval-card]'), root.locator('[data-agent-trace]'),
      { scale, minChannelDelta: 6 });
    assertVisualGap('Pending request to trace', gap, related, 1);
  }

  await show({ isLoading: true });
  for (const [root, scale] of surfaces) {
    const stream = root.locator('.markdown-body[aria-busy="true"]');
    const text = stream.locator('p');
    close('Live caret stays on a short line', (await stream.boundingBox()).height / scale,
      await text.evaluate(el => parseFloat(getComputedStyle(el).lineHeight)));
    assert.notEqual(await text.evaluate(el => getComputedStyle(el, '::after').content), 'none');
  }

  const duration = { responseDurationsMs: [7000] };
  const timed = async () => {
    const gaps = [];
    for (const [root, scale] of surfaces) {
      gaps.push(await visualGap(root.locator('[data-answer-duration]'), root.locator('[data-highlight-turn="response"] p'), { scale }));
    }
    return gaps;
  };
  await show(duration);
  const plain = await timed();
  await show({ ...duration, reasonings: ['Read the field notes.'] });
  const folded = await timed();
  for (const [index, [root, scale]] of surfaces.entries()) {
    assertVisualGap('Time label with folded reasoning', folded[index], plain[index].gap, 1);
    await root.locator('[data-reasoning-toggle]').click();
    await settle();
    close('Expanded reasoning to answer', await edges(root, '[data-reasoning-body]', '[data-highlight-turn="response"]', scale), related);
  }

  await show({});
  for (const [root, scale] of surfaces) {
    await root.locator('[data-edit-response]').click();
    await settle();
    close('Response editor to actions', await edges(root, '[data-canvas-response-editor], .focus-message-editor textarea',
      '.conversation-editor-actions', scale), related, 1.5);
    await root.locator('.conversation-editor-actions [data-editor-action="cancel"]').click();
    await settle();
  }
  await show({ generationFailed: true });
  await compareInk('Answer to failure message', '[data-highlight-turn="response"] p', '.conversation-failure');
  for (const [root, scale] of surfaces) {
    close('Failure message clearance', await edges(root, '[data-highlight-turn="response"] p', '.conversation-failure', scale), related, 1.5);
  }
  await show({ ...empty, generationFailed: true });
  for (const [root, scale] of surfaces) {
    close('Failure before the first token', await edges(root, '[data-conversation-divider]', '.conversation-failure', scale), related, 1.5);
  }
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  console.log('PASS standalone question, progress, pending approvals, live text, duration, editing and failure spacing');
}
