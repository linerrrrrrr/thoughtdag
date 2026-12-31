// Exercise the real confirmation, generation, history and graph mutations.
// The browser intercepts all model traffic and releases each answer on demand.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const catalog = { default: 'fixture/model', models: [{ id: 'fixture/model', name: 'Synthetic API', provider: 'fixture' }] };
const requests = [];
const memoryChecks = [];
const ok = 'data: {"text":"Completed synthesis"}\n\ndata: {"finishReason":"stop"}\n\ndata: [DONE]\n\n';
const partial = 'data: {"text":"Incomplete answer"}\n\n';
const limited = ['length', 'content-filter', 'max-tokens', 'unknown', 'aborted'];
async function onApi(route, path) {
  if (path === '/api/models' || path === '/api/runtime-providers') {
    await route.fulfill({ json: catalog });
    return true;
  }
  if (path === '/api/claude' && route.request().postData()?.includes('Existing memory entries')) {
    memoryChecks.push(route.request().postData());
    await route.fulfill({ json: { text: '{"action":"skip"}' } });
    return true;
  }
  if (path !== '/api/stream') return false;
  let body = ok;
  if (route.request().postData()?.includes('Synthesize the discussion')) {
    const task = Promise.withResolvers();
    requests.push(task);
    body = await task.promise;
  }
  await route.fulfill({ contentType: 'text/event-stream', body, headers: { 'access-control-allow-origin': '*' } });
  return true;
}

await withInteractionApp(async (page, settle) => {
  const panel = page.locator('[data-node-format-panel]');
  const dialog = page.getByRole('alertdialog');
  const merge = panel.getByRole('button', { name: '合并并删除', exact: true });
  const intent = panel.locator('input[data-editor="field"]');
  const snapshot = () => page.evaluate(() => {
    const state = window.__store.getState();
    return {
      ids: state.nodes.map(n => n.id).sort(), edges: state.edges.map(e => [e.source, e.target]),
      selected: state.selectedNodeIds, active: state.selectedNodeId,
    };
  });
  const reset = async () => {
    await page.evaluate(async catalog => {
      (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
      const ui = window.__ui.getState();
      ui.setSelectedModel(catalog.default);
      ui.setJudge({ provider: 'off' });
      const nodes = ['P', 'A', 'B', 'C', 'other'].map((id, index) => ({
        id, type: 'thought', width: 380, position: { x: 40 + (index % 3) * 400, y: 120 + Math.floor(index / 3) * 400 },
        data: { question: 'Question ' + id, response: 'Answer ' + id, responses: ['Answer ' + id], responseIndex: 0,
          isLoading: false, isEditing: false, isEditingResponse: false, detailLevel: 'full', tokenCount: 10,
          highlightMode: 'off', highlights: [], excludedAttachmentIds: [], includedAttachmentIds: [],
          attachments: id === 'B' ? [{ id: 'txt', name: 'file.txt', type: 'text/plain', content: 'Original', size: 8 }] : [] },
      }));
      const edges = [['P', 'A'], ['A', 'B'], ['B', 'C'], ['other', 'C']].map(([source, target]) => ({
        id: source + '-' + target, source, target, type: 'smoothstep', data: {},
      }));
      window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
      window.__store.getState().setSelectedNodeIds(['A', 'B']);
      window.__canvasEditing.getState().requestProperties();
    }, catalog);
    await merge.waitFor();
    await settle();
  };
  const begin = async (fromUi = false, deleteAfter = true) => {
    const before = requests.length;
    if (fromUi) await dialog.getByRole('button', { name: '合并并删除', exact: true }).click();
    else await page.evaluate(flag => { void window.__store.getState().batchMergeSummarize(['A', 'B'], flag); }, deleteAfter);
    const deadline = Date.now() + 8000;
    while (requests.length === before && Date.now() < deadline) await page.waitForTimeout(20);
    assert.equal(requests.length, before + 1, 'One confirmed request');
    const inserted = await snapshot();
    const summary = inserted.ids.find(id => !['P', 'A', 'B', 'C', 'other'].includes(id));
    assert.ok(summary);
    assert.deepEqual(inserted.selected, [summary]);
    assert.equal(inserted.active, summary);
    return { summary, finish: async (body = ok) => {
      requests[before].resolve(body);
      await page.waitForFunction(id => !window.__store.getState().nodes.find(n => n.id === id)?.data.isLoading, summary);
      await settle();
    } };
  };

  await reset();
  await merge.click();
  await intent.fill('Keep the findings');
  await intent.press('Enter');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /2 个原节点/);
  assert.equal(await dialog.getByRole('button', { name: '合并并删除', exact: true }).evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await dialog.getByRole('button', { name: '取消' }).evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(requests.length, 0);
  assert.equal(await intent.inputValue(), 'Keep the findings');
  await intent.press('Enter');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(requests.length, 0);
  assert.equal(await intent.inputValue(), 'Keep the findings');
  await panel.getByRole('button', { name: '提问', exact: true }).click();
  const request = await begin(true);
  await page.evaluate(() => {
    const state = window.__store.getState();
    state.pushHistory();
    const extra = { ...state.nodes.find(n => n.id === 'C'), id: 'late', position: { x: 200, y: 1100 } };
    window.__store.setState({ nodes: [...state.nodes, extra], edges: [...state.edges,
      { id: 'late-edge', source: 'B', target: 'late', data: {} }] });
    state.setSelectedNodeIds(['C', 'late']);
    state.pushHistory();
  });
  const waiting = await snapshot();
  await request.finish();
  const done = await snapshot();
  assert.deepEqual(done.ids, ['P', 'C', 'late', 'other', request.summary].sort());
  assert.deepEqual(done.selected, ['C', 'late']);
  assert.deepEqual(done.edges, [['other', 'C'], ['P', request.summary]]);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual((await snapshot()).ids, waiting.ids);
  assert.deepEqual((await snapshot()).edges, waiting.edges);
  await page.evaluate(() => window.__store.getState().redo());
  assert.deepEqual((await snapshot()).ids, done.ids);
  console.log('PASS cancellation, explicit confirmation, unchanged selection boundary, late descendants, shared children and undo/redo');

  for (const scenario of ['edited', 'editing', 'new-mark', 'file-replaced', 'partial', ...limited, 'empty', 'missing-summary', 'ordinary']) {
    await reset();
    const pending = await begin(false, scenario !== 'ordinary');
    await page.evaluate(({ scenario, summary }) => {
      window.__store.setState(state => ({ nodes: state.nodes.filter(n => n.id !== summary || scenario !== 'missing-summary')
        .map(node => {
          if (node.id !== 'B') return node;
          const patch = scenario === 'edited' ? { question: 'Edited while waiting' }
            : scenario === 'editing' ? { isEditingResponse: true }
            : scenario === 'file-replaced' ? { attachments: [{ ...node.data.attachments[0], content: 'Modified' }] }
            : scenario === 'new-mark' ? { highlights: [{ id: 'new', text: 'Answer' }] } : {};
          return { ...node, data: { ...node.data, ...patch } };
        }) }));
    }, { scenario, summary: pending.summary });
    const limitedBody = partial + 'data:' + JSON.stringify({ finishReason: scenario }) + '\n\ndata: [DONE]\n\n';
    await pending.finish(limited.includes(scenario) ? limitedBody
      : scenario === 'partial' ? partial : scenario === 'empty' ? 'data: [DONE]\n\n' : ok);
    const saved = await snapshot();
    if (scenario === 'partial' || limited.includes(scenario)) {
      const data = await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, pending.summary);
      assert.equal(data.response, 'Incomplete answer');
      assert.equal(data.interruptedResponses[data.responseIndex], true);
    }
    assert.ok(['P', 'A', 'B', 'C', 'other'].every(id => saved.ids.includes(id)), scenario);
    assert.ok(saved.edges.some(([from, to]) => from === 'A' && to === 'B'), scenario);
    console.log('PASS merge keeps originals for', scenario);
  }
  assert.ok(memoryChecks.length > 0);
  assert.ok(memoryChecks.every(request => request.includes('Completed synthesis')), 'Incomplete answers cannot trigger memory checks');
}, onApi);
