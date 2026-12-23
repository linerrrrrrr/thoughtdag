import assert from 'node:assert/strict';

const targetId = 'pan-edit-0-0';
const question = 'Which observation needs a follow-up?';
const home = { x: 140, y: 150, zoom: 1 };
const targetSelector = `.react-flow__node[data-id="${targetId}"]`;
const editorSelector = `${targetSelector} [data-canvas-question-editor]`;
const focusSelector = '.react-flow__controls-zoomin';

async function installGraph(page) {
  const installed = await page.evaluate(async ({ targetId, question }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setCanvasDetail('auto');
    if (window.__store.getState().nodes[0]?.id === targetId) return false;

    const nodes = [], edges = [];
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 24; col++) {
        const id = `pan-edit-${row}-${col}`;
        const response = `Observation ${row + 1}.${col + 1}\n\n- Record the initial result.\n- Compare with the next observation.`;
        nodes.push({
          id, type: 'thought', dragHandle: '.drag-handle', position: { x: col * 600, y: row * 540 },
          width: 520, height: 480, measured: { width: 520, height: 480 },
          data: {
            question: id === targetId ? question : `How does observation ${col + 1} change the result?`,
            response, responses: [response], responseIndex: 0, isLoading: false,
            isCollapsed: false, isEditing: false, isEditingResponse: false, tokenCount: 24,
            highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit',
            // A stopped generation has an editable composer and a nonempty saved question.
            ...(id === targetId ? { interruptedResponses: [true], questionHeightRatio: .7 } : {}),
          },
        });
        if (col > 0) edges.push({ id: `edge-${id}`, source: `pan-edit-${row}-${col - 1}`, target: id,
          type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' });
      }
    }
    // This scenario starts on an already measured graph. React Flow must mount
    // every node lacking handle bounds even when its dimensions are known.
    // Measure one full-size product card and seed its geometry on the grid.
    const [sample] = nodes.splice(1, 1);
    nodes.push(sample); // Keep the app's newest-node camera move near the origin.
    window.__store.setState({ nodes: [sample], edges: [] });
    const deadline = performance.now() + 15000;
    let bounds;
    while (!bounds?.source?.length || !bounds?.target?.length) {
      if (performance.now() >= deadline) throw Error('Timed out measuring the canvas fixture handles');
      await new Promise(resolve => requestAnimationFrame(resolve));
      bounds = window.__rf.getInternalNode(sample.id)?.internals.handleBounds;
    }
    const handles = [...bounds.source, ...bounds.target].map(({ id, type, position, x, y, width, height }) =>
      ({ id, type, position, x, y, width, height }));
    const graph = nodes.map(node => ({ ...node, handles }));
    window.__store.setState({ nodes: graph, edges, selectedNodeId: null, selectedNodeIds: [], history: [{ nodes: graph, edges }], historyIndex: 0 });
    return true;
  }, { targetId, question });
  // The app starts a 400 ms camera animation shortly after inserting new nodes.
  if (installed) await page.waitForTimeout(700);
}

export async function measureCanvasPanEdit(page) {
  await installGraph(page);
  await page.evaluate(async home => {
    for (const key of Object.keys(window.__ui.getState().drafts)) {
      if (key.startsWith('question-edit:')) window.__ui.getState().setDraft(key, '');
    }
    await window.__rf.setViewport(home, { duration: 0 });
  }, home);
  const editor = page.locator(editorSelector);
  assert.equal(await editor.inputValue(), question, 'The saved question must be distinct from the empty draft');
  await editor.fill('');
  await editor.press('Escape');
  await page.locator(focusSelector).focus();
  // The same isolated scenario can run against checkouts with older draft keys.
  const draftKey = await page.evaluate(() => Object.keys(window.__ui.getState().drafts).find(key => key.startsWith('question-edit:')));
  assert.equal(await page.evaluate(key => window.__ui.getState().drafts[key], draftKey), '', 'Clearing the question must create an explicit empty draft');

  // Each move is followed by a rendering opportunity, including the final move.
  // The fixed route measures viewport/render work without driver input pacing.
  const intervals = await page.evaluate(async home => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    // Each sampled card has already been in view for several moves. Check the
    // rendered text itself so an empty shell cannot make a faster frame pass.
    const checkQuestion = col => {
      const id = `pan-edit-0-${col}`;
      const question = document.querySelector(`.react-flow__node[data-id="${id}"] [data-highlight-turn="question"]`);
      const expected = `How does observation ${col + 1} change the result?`;
      if (question?.textContent.trim() !== expected) throw Error(`Missing question text while panning past ${id}`);
      const walker = document.createTreeWalker(question, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent.startsWith('How')) text = walker.nextNode();
      if (!text?.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) {
        throw Error(`Question text is hidden while panning past ${id}`);
      }
      const firstWord = document.createRange();
      firstWord.setStart(text, 0);
      firstWord.setEnd(text, 3);
      const box = firstWord.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (!box.width || !box.height || !text.parentElement.contains(hit)) {
        throw Error(`Question text is offscreen or covered while panning past ${id} (hit ${hit?.tagName}.${hit?.className})`);
      }
    };
    const checkpoints = new Map([[24, 5], [48, 9], [72, 12]]);
    const intervals = [];
    let previous = await frame();
    for (let step = 1; step <= 72; step++) {
      await window.__rf.setViewport({ ...home, x: home.x - step * 100 }, { duration: 0 });
      const now = await frame();
      intervals.push(now - previous);
      previous = now;
      if (checkpoints.has(step)) checkQuestion(checkpoints.get(step));
    }
    return intervals;
  }, home);
  // Check the same traversal on older reference builds that unmount distant cards.
  await page.waitForFunction(selector => {
    const start = document.querySelector(selector);
    return !start || start.getBoundingClientRect().right <= 0;
  }, targetSelector);

  // Time from the return request through a trusted keystroke and a subsequent
  // paint opportunity. A hit test avoids Playwright's retry/backoff for clicks.
  await page.evaluate(home => {
    performance.clearMarks('pan-edit-return');
    performance.clearMarks('pan-edit-typed');
    performance.mark('pan-edit-return');
    return window.__rf.setViewport(home, { duration: 0 });
  }, home);
  const ready = await page.waitForFunction(({ editorSelector, focusSelector }) => {
    const input = document.querySelector(editorSelector);
    if (!input || input.disabled || input.readOnly) return false;
    const box = input.getBoundingClientRect();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (document.elementFromPoint(x, y) !== input) return false;
    if (document.activeElement !== document.querySelector(focusSelector)) throw Error('Returning to an idle node stole focus');
    if (input.value !== '') throw Error('Returning to the node restored the saved question over an empty draft');
    input.addEventListener('input', event => {
      if (event.isTrusted && input.value === 'x') {
        requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('pan-edit-typed')));
      }
    }, { once: true });
    return { x, y };
  }, { editorSelector, focusSelector });
  const { x, y } = await ready.jsonValue();
  await page.mouse.click(x, y);
  await page.keyboard.press('x');
  const timing = await page.waitForFunction(() => {
    const typed = performance.getEntriesByName('pan-edit-typed')[0];
    return typed && typed.startTime - performance.getEntriesByName('pan-edit-return')[0].startTime;
  });
  const resumeInputMs = await timing.jsonValue();
  assert.equal(await editor.inputValue(), 'x');
  assert.equal(await page.evaluate(key => window.__ui.getState().drafts[key], draftKey), 'x', 'Typing must update the session draft');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.question), question, 'Typing must leave the committed question intact');
  await editor.press('Escape');
  await ready.dispose();
  await timing.dispose();
  intervals.sort((a, b) => a - b);
  return { panFrameP95Ms: intervals[Math.ceil(intervals.length * .95) - 1], resumeInputMs };
}
