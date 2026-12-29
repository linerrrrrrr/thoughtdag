// Run an actual canvas and model transport against deterministic, isolated SSE responses.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { checkResearchTools } from './fixtures/research-tools.mjs';

if (!process.env.APP_URL) {
  const { runBrowserChecks } = await import('./fixtures/browser-checks.mjs');
  await runBrowserChecks([['topic research', 'scripts/test-topic-research-ui.mjs']]);
  process.exit(process.exitCode ?? 0);
}

const output = process.env.TOPIC_OUTPUT ?? 'local-tests/topic-research';
await mkdir(output, { recursive: true });
async function checkOfflineReports(page) {
  await page.evaluate(async () => {
    const { useI18n } = await window.__importLive('/src/i18n/index.ts');
    useI18n.getState().setLang('zh');
    await window.__rf.fitView({ padding: .16, maxZoom: 1 });
  });
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await window.__importLive('/src/lib/canvas-html.ts');
    const { nodes, edges } = window.__store.getState();
    return buildCanvasHtml('树荫和步行体验 · 模拟讨论示例', nodes, edges);
  });
  assert.doesNotMatch(html, /OTHER_MAP_SECRET/);
  const offline = await page.context().browser().newPage({ offline: true, viewport: { width: 1650, height: 1020 } });
  const errors = [];
  offline.on('pageerror', error => errors.push(error.message));
  try {
    await offline.setContent(html);
    await offline.evaluate(() => document.fonts.ready);
    const topics = offline.locator('[data-export-camera] [data-research-topic]');
    assert.equal(await topics.count(), 8);
    const boxes = await topics.evaluateAll(items => items.map(item =>
      item.closest('.mind-map-topic').getBoundingClientRect().toJSON()));
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) assert.ok(a.right <= b.left || b.right <= a.left
        || a.bottom <= b.top || b.bottom <= a.top, 'Folded report bodies must not cover neighboring topics');
    }
    const marked = offline.locator('[data-mindmap-topic]:has([data-topic-priority="verify"])');
    assert.match(await marked.innerText(), /补充证据/);
    await marked.locator('[data-open-export-reader]').press('Enter');
    const reader = offline.locator('[data-material-reader]');
    await reader.waitFor();
    assert.match(await reader.innerText(), /作者回应/);
    assert.match(await reader.innerText(), /交叉评议/);
    await reader.locator('[data-material-reader-close]').click();
    await reader.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    await writeFile(output + '/example.html', html);
    console.log('PASS standalone offline HTML preserves research geometry, priorities and readable peer reports');
  } finally { await offline.close(); }
}
const requests = [];
let mode = 'normal';
let hold = null;
const holdAt = phase => {
  const gate = Promise.withResolvers();
  hold = { phase, ...gate };
  return () => { hold = null; gate.resolve(); };
};
const models = ['first', 'second', 'third'].map((id, i) => ({
  id, provider: 'test', name: '研究模型 ' + 'ABC'[i], vision: false,
}));
const catalog = { models, default: models[0].id, capabilities: { webSearch: true, scholarSearch: true } };

async function mock(route, path) {
  if (path === '/api/models') {
    await route.fulfill({ json: catalog });
    return true;
  }
  if (path !== '/api/stream') return false;
  const body = route.request().postDataJSON();
  const [instructions, data] = body.messages;
  const payload = JSON.parse(data.content);
  const { phase, round, own, peers, directions } = payload;
  requests.push({ ...body, payload });
  const role = instructions.content.includes('rival explanation') ? 1 : instructions.content.includes('empirical comparison') ? 2 : 0;
  const title = (round === 1 ? ['树荫能否降低体感温度？', '步行者是否主动绕行？', '如何隔离街道朝向的影响？']
    : ['对照同一路段的不同时段', '记录绕行距离与停留时长', '比较朝向相同的街道'])[role];
  const result = phase === 'propose' ? {
    title, claim: ['树冠遮阴可能降低辐射热负荷，改善体感。', '更耐热的人也可能更愿意选择较短的无遮阴路线。',
      '街道朝向同时影响日照和树荫覆盖率，需要把它单独控制。'][role],
    test: ['比较同一时段的遮阴和无遮阴路段。', '给同一组人随机安排两种路线并交叉复测。', '对朝向、宽度和通风相近的街道进行配对。'][role],
    limitation: ['风速和湿度可能影响结果。', '分配路线可能影响出行意愿。', '街道设施很难完全匹配。'][role], sources: [1, 2],
  } : phase === 'review' ? { reviews: peers.map(peer => ({
    target: peer.id, stance: peer.id === 'A' ? 'support' : 'challenge',
    reason: own.id + ' 评议 ' + peer.id + '，' + (peer.id === 'A' ? '同一时段比较可以控制部分天气差异。'
      : peer.id === 'B' ? '交叉实验还要控制先走哪一条路线。' : '相同朝向的街道可能有不同的路面材质。'),
  })) } : phase === 'respond' ? {
    reply: ['增加风速记录，保留辐射机制假设。', '接受顺序偏差的质疑，随机分配首条路线。', '配对时加入铺装材质。'][role],
    revision: ['体感改善的幅度仍需实测。', '绕行可能来自主动选择，也可能受道路设施影响。', '多项条件匹配后仍需观察重复性。'][role],
    next: ['相同路段不同时段的体感差异有多大？', '多走多少距离会抵消树荫带来的舒适感？', '如何量化通风条件？'][role],
  } : { title: round === 1 ? '先排除路线选择偏差' : '分时段比较相似街道', consensus: '辐射热负荷是值得检验的机制。', disagreement: '绕行选择仍可能引入偏差。',
    decisions: directions.map(item => ({ target: item.id, verdict: mode === 'converge' && round > 1 ? 'hold'
      : item.id === 'B' ? 'drop' : 'advance', reason: item.id === 'B' ? '暂缺路线选择记录。'
      : item.id === 'A' ? '同路段对照便于实施。' : '朝向是需要排除的混杂因素。' })) };
  if (mode === 'budget') {
    if (phase === 'propose') result.title = '独立方向 ' + payload.seat + ' · ' + round;
    if (phase === 'decide') result.decisions.forEach(decision => { decision.verdict = 'advance'; });
  }
  if (hold?.phase === phase) await hold.promise;
  const text = mode === 'malformed' ? '{"broken":true}' : JSON.stringify(result);
  const frames = [{ model: 'api-connection:private-test-route:' + body.model }, { text }, ...(body.webSearch ? [{ sources: [
    { title: '模拟来源 · 城市树荫观测', url: 'https://example.org/shade' }, { title: 'Unsafe', url: 'javascript:alert(1)' },
  ] }] : []), { finishReason: 'stop' }];
  await route.fulfill({ contentType: 'text/event-stream', headers: { 'Access-Control-Allow-Origin': '*' },
    body: frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n' }).catch(() => {});
  return true;
}

await withInteractionApp(async (page, settle) => {
  page.setDefaultTimeout(25000);
  const panel = page.locator('[data-research-panel]');
  const trigger = page.locator('[data-topic-action="research"]');
  const goal = panel.locator('[data-research-goal]');
  const start = panel.locator('[data-research-start]');
  const shot = async name => {
    await settle();
    await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
  };
  const state = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return { list: nodes.filter(node => node.data.mindMap?.research).map(node => ({
      id: node.id, number: node.data.nodeNumber, title: node.data.question, ...node.data.mindMap,
      parent: edges.find(edge => edge.target === node.id && edge.data?.mindMap)?.source,
    })), branches: edges.filter(edge => edge.data?.mindMap).length };
  });
  const status = value => panel.locator('[data-research-status="' + value + '"]').waitFor();
  const waitForRequests = async n => {
    const until = Date.now() + 25000;
    while (requests.length < n && Date.now() < until) await page.waitForTimeout(50);
    assert.ok(requests.length >= n, 'Expected ' + n + ' requests, got ' + requests.length);
  };
  try {
    await checkResearchTools(page, requests, holdAt);
    requests.length = 0;
    await page.evaluate(async () => {
      const { buildMapTopic } = await window.__importLive('/src/lib/mind-map.ts');
      const root = buildMapTopic('树荫如何影响夏季步行体验？', { x: 185, y: 340 }, '#1E96EB', true, { body: '调查步行者感受。' });
      const privateMap = buildMapTopic('OTHER_MAP_SECRET', { x: 3200, y: 200 }, '#123456', true);
      Object.assign(root, { id: 'seed', selected: true });
      window.__store.setState({ nodes: [root, privateMap], edges: [], selectedNodeId: root.id, selectedNodeIds: [root.id],
        history: [], historyIndex: -1, lastNodeNumber: 0 });
      window.__store.getState().pushHistory();
      await window.__rf.setViewport({ x: 90, y: 80, zoom: 1 });
    });
    await trigger.click();
    await goal.waitFor();
    await shot('setup');
    assert.equal(await start.isEnabled(), true);
    assert.equal(await goal.inputValue(), '树荫如何影响夏季步行体验？');
    await page.evaluate(async () => {
      const { setModelsCache } = await window.__importLive('/src/lib/use-models.ts');
      setModelsCache({ models: [], default: '' });
    });
    await panel.locator('[data-research-connect]').waitFor();
    assert.ok(await start.isDisabled() && await panel.locator('[data-research-authorize]').isDisabled());
    await shot('no-connection');
    await page.evaluate(async models => {
      (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(models);
      window.__ui.setState({ explicitContextOnly: true });
    }, catalog);
    assert.ok(await panel.locator('[data-research-search]').isDisabled());
    await page.evaluate(() => window.__ui.setState({ explicitContextOnly: false }));
    await goal.fill('');
    await goal.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await trigger.click();
    assert.equal(await goal.inputValue(), '');
    assert.ok(await start.isDisabled());
    await goal.fill('街道绿化对夏季步行体验的影响');
    await goal.press('Enter');
    assert.ok((await goal.inputValue()).endsWith('\n'));
    assert.equal(requests.length, 0, 'Draft actions must not call a model');
    await panel.locator('[data-research-rounds="2"] + span').click();
    assert.ok(await panel.locator('[data-research-rounds="2"]').isChecked());
    await panel.locator('.research-models > summary').click();
    await panel.locator('[data-research-seat="B"]').selectOption('second');
    // A disconnected override must never visually fall back to another
    // model or silently draw from its budget.
    const cache = models => page.evaluate(async data =>
      (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(data), models);
    await cache({ ...catalog, models: models.slice(0, 1) });
    assert.ok(await start.isDisabled());
    assert.equal(await panel.locator('[data-research-seat="B"] option:checked').innerText(), '模型不可用');
    await panel.locator('[data-research-seat="B"]').selectOption('');
    assert.ok(await start.isEnabled());
    await cache(catalog);
    await panel.locator('[data-research-seat="B"]').selectOption('second');
    await panel.locator('[data-research-search]').check();
    await shot('models');
    const release = holdAt('respond');
    await start.click();
    await waitForRequests(9);
    assert.equal((await state()).list.length, 0, 'An incomplete round has no canvas footprint');
    await panel.locator('[data-research-window="B"] summary').click();
    await panel.getByText(/A 评议 B/).waitFor();
    await shot('peer-review');
    await panel.locator('[data-research-pause]').click();
    await panel.locator('[data-research-close]').click();
    await page.locator('[data-task-monitor-trigger]').click();
    await page.locator('[data-running-task][data-node-id="seed"]').click();
    await panel.waitFor();
    release();
    await status('paused');
    const first = (await state()).list;
    assert.equal(first.length, 4);
    assert.equal(requests.length, 10);
    assert.ok(first.every(node => node.parent === 'seed' && node.bodyFolded && node.number));
    assert.match(first[0].body, /赞同/);
    assert.match(first[1].body, /反驳/);
    assert.match(first[1].body, /作者回应/);
    assert.match(first[1].body, / · second$/);
    assert.doesNotMatch(JSON.stringify(first), /private-test-route/);
    assert.match(first[1].body, /https:\/\/example.org\/shade/);
    assert.doesNotMatch(first[1].body, /javascript:/);
    assert.ok(requests.every(request => request.messages.length === 2 && request.mcpTools === false));
    assert.ok(requests.every(request => !JSON.stringify(request.messages).includes('OTHER_MAP_SECRET')));
    assert.deepEqual(requests.slice(0, 3).map(request => request.model).sort(), ['first', 'first', 'second']);
    assert.ok(requests.slice(0, 3).every(request => request.webSearch && request.scholarSearch));
    assert.ok(requests.slice(3).every(request => !request.webSearch && request.explicitContextOnly));
    await shot('paused');
    await panel.locator('[data-research-mark="' + first[1].id + '"]').selectOption('verify');
    const follow = panel.locator('[data-research-record="' + first[1].id + '"]');
    await follow.locator('.research-read').click();
    const ask = follow.locator('[data-research-follow-up]');
    const question = '如何把绕行距离和树荫分开检验？';
    await ask.fill(question);
    await ask.press('Enter');
    await ask.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await trigger.click();
    await follow.locator('.research-read').click();
    assert.equal(await ask.inputValue(), question + '\n');
    assert.equal(await panel.locator('[data-research-queued]').count(), 0);
    await follow.locator('[data-research-ask]').click();
    await follow.locator('[data-research-queued]').waitFor();
    assert.equal(requests.length, 10);
    await settle();
    const panelLeft = (await panel.boundingBox()).x;
    const rightmost = await page.locator('[data-research-topic]').evaluateAll(items => Math.max(...items.map(
      element => element.closest('.mind-map-topic').getBoundingClientRect().right)));
    assert.ok(rightmost <= panelLeft, 'The task monitor and reopened card leave the complete branch visible');
    await shot('follow-up');
    await panel.locator('[data-research-pause]').click();
    await status('complete');
    assert.equal(requests.length, 20);
    const second = (await state()).list;
    assert.equal(second.length, 8);
    assert.ok(second.slice(4, 7).every(item => item.parent === first[1].id), 'A human evidence mark can reopen a rejected idea');
    assert.ok(requests.slice(10, 13).every(req => req.payload.priority && req.payload.topic === first[1].title));
    assert.ok(requests.slice(10, 13).every(req => req.payload.question === question));
    assert.ok(second.slice(4, 7).every(node => node.body.includes(question)));
    assert.ok(requests.slice(13).every(req => !JSON.stringify(req.messages).includes(question)));
    assert.equal(new Set(second.map(node => node.number)).size, 8);
    await panel.locator('.research-read').first().click();
    const matrix = panel.locator('[data-research-votes]');
    await matrix.waitFor();
    assert.equal(await matrix.locator('[data-vote="support"]').count(), 2);
    assert.equal(await matrix.locator('[data-vote="challenge"]').count(), 4);
    await shot('complete');
    assert.equal(await page.locator('[data-research-topic]').count(), 8);
    assert.match(await page.locator('[data-research-topic="drop"][data-topic-priority="verify"]').innerText(), /补充证据/);
    const backup = await page.evaluate(async () => {
      const { buildCanvasBackup } = await window.__importLive('/src/lib/export.ts');
      const { nodes, edges, lastNodeNumber } = window.__store.getState();
      return buildCanvasBackup({ name: '树荫和步行体验 · 模拟讨论示例', id: null }, {
        nodes: nodes.filter(node => node.id === 'seed' || node.data.mindMap?.research), edges, lastNodeNumber, events: [],
      });
    });
    assert.doesNotMatch(JSON.stringify(backup), /OTHER_MAP_SECRET/);
    await writeFile(output + '/example.thoughtdag.json', JSON.stringify(backup, null, 2));
    await panel.locator('[data-research-exchange]').click();
    const downloading = page.waitForEvent('download');
    await panel.locator('[data-research-download]').click();
    const download = await downloading;
    const archive = output + '/lineage.zip';
    await download.saveAs(archive);
    const zip = await JSZip.loadAsync(await readFile(archive));
    const graph = await zip.file('graph.json').async('string');
    const marks = await zip.file('marks.json').async('string');
    assert.doesNotMatch(graph, /OTHER_MAP_SECRET|javascript:/);
    assert.equal(JSON.parse(graph).nodes.length, 9);
    assert.equal(JSON.parse(marks).marks[0].kind, 'need_evidence');
    await writeFile(output + '/graph.json', graph);
    await writeFile(output + '/marks.json', marks);
    await panel.locator('[data-research-files]').setInputFiles([output + '/graph.json', output + '/marks.json']);
    const preview = page.getByRole('alertdialog');
    await preview.waitFor();
    await shot('import');
    await preview.locator('[data-button="primary"]').click();
    await page.waitForFunction(() => window.__store.getState().nodes.length === 19);
    await page.evaluate(() => window.__store.getState().undo());
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 10);
    await panel.locator('[data-research-exchange]').click();
    console.log('PASS active-branch ZIP export and file-picker round trip without automatic generation');
    await page.evaluate(() => window.__store.getState().undo());
    assert.equal((await state()).list.length, 4, 'One undo removes the complete second round');
    await page.evaluate(() => window.__store.getState().redo());
    assert.equal((await state()).list.length, 8);
    console.log('PASS parallel proposals, all-peer review, replies, evidence, moderator, steering, task monitor, undo and redo');

    await panel.locator('[data-research-new]').click();
    const releaseStop = holdAt('propose');
    await start.click();
    await waitForRequests(23);
    await panel.locator('[data-research-stop]').click();
    await status('stopped');
    releaseStop();
    await settle();
    assert.equal((await state()).list.length, 8);
    await panel.locator('[data-research-new]').click();
    mode = 'malformed';
    await start.click();
    await status('failed');
    assert.equal((await state()).list.length, 8);
    await shot('failure');
    mode = 'normal';
    await panel.locator('[data-research-new]').click();
    const releaseRename = holdAt('propose');
    const before = requests.length;
    await start.click();
    await waitForRequests(before + 3);
    await page.evaluate(async () => (await window.__importLive('/src/lib/mind-map.ts')).renameTopic('seed', '修改后的主题'));
    await status('failed');
    releaseRename();
    assert.match(await panel.innerText(), /更改或移除/);
    assert.equal((await state()).list.length, 8);
    console.log('PASS stop, malformed model data and concurrent seed edit never publish a late round');

    await panel.locator('[data-research-new]').click();
    await page.setViewportSize({ width: 420, height: 640 });
    await page.evaluate(async () => {
      const { useI18n } = await window.__importLive('/src/i18n/index.ts');
      useI18n.getState().setLang('en');
      document.documentElement.dataset.theme = 'dark';
      await window.__rf.setViewport({ x: 40, y: 60, zoom: .55 });
    });
    await settle();
    await start.scrollIntoViewIfNeeded();
    await shot('narrow-en');
    assert.ok(await panel.evaluate(element => {
      const box = element.getBoundingClientRect();
      const scroll = element.querySelector('[data-research-scroll]');
      return box.top >= 0 && box.bottom <= innerHeight + 1 && box.left >= 0 && box.right <= innerWidth + 1
        && scroll.scrollWidth <= scroll.clientWidth + 1;
    }), 'Narrow panel fits the viewport without horizontal clipping');
    assert.ok(await start.isVisible());
    const calls = requests.length;
    await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__store.getState().nodes.some(node => node.id === 'seed'));
    assert.equal((await state()).list.length, 8);
    assert.equal((await state()).list[1].researchMark, 'verify');
    assert.deepEqual((await state()).list[1].research.votes, { A: 'challenge', C: 'challenge' });
    assert.equal(requests.length, calls, 'Reload cannot restart a discussion');
    console.log('PASS narrow English/dark panel and durable results without automatic restart');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(async () => {
      const { showResearch } = await window.__importLive('/src/lib/research/session.ts');
      showResearch('seed');
    });
    await panel.locator('.research-read').first().click();
    await matrix.waitFor();
    await panel.locator('[data-research-new]').click();
    await panel.locator('[data-research-priority] [data-research-mark]').first().selectOption('');
    await panel.locator('[data-research-count="2"] + span').click();
    await panel.locator('[data-research-rounds="3"] + span').click();
    await panel.locator('[data-research-distribute]').check();
    await shot('existing-branches');
    mode = 'converge';
    await start.click();
    await status('complete');
    const auto = requests.slice(calls);
    assert.equal(auto.length, 14, 'A discussion with no advancing directions ends before round three');
    assert.deepEqual(auto.slice(0, 2).map(req => req.payload.topic).sort(), first.slice(0, 2).map(node => node.title).sort());
    assert.ok(auto.slice(7, 9).some(req => req.payload.topic === first[2].title));
    assert.ok(auto.slice(7, 9).some(req => req.payload.question));
    assert.equal((await state()).list.length, 14);
    console.log('PASS existing branches run in separate windows, queued branches advance automatically and convergence stops early');
    await panel.locator('[data-research-new]').click();
    const releaseSwitch = holdAt('propose');
    await start.click();
    await waitForRequests(calls + 16);
    const original = await page.evaluate(() => window.__projects.getState().activeId);
    const example = await readFile(output + '/example.thoughtdag.json', 'utf8');
    const loaded = await page.evaluate(async text => {
      const { importNativeCanvas } = await window.__importLive('/src/lib/export.ts');
      return importNativeCanvas(new File([text], 'example.thoughtdag.json'), { quiet: true });
    }, example);
    assert.equal(loaded, 'imported');
    await page.waitForFunction(previous => window.__projects.getState().activeId !== previous
      && !window.__projects.getState().switching, original);
    releaseSwitch();
    await page.waitForFunction(async () => {
      const { useResearch } = await window.__importLive('/src/lib/research/session.ts');
      return useResearch.getState().job?.status === 'stopped';
    });
    assert.equal((await state()).list.length, 8);
    assert.equal((await state()).list[1].researchMark, 'verify');
    await checkOfflineReports(page);
    await page.evaluate(async previous => {
      const { switchProject } = await window.__importLive('/src/store/projects.ts');
      await switchProject(previous);
    }, original);
    assert.equal((await state()).list.length, 14);
    console.log('PASS native backup import and switching between canvases with identical topic IDs prevents late writes');

    // Every direction advances. Verify the hard budget, ancestry, review
    // cardinality, native placement and undo at the largest allowed size.
    mode = 'budget';
    const budgetStart = requests.length;
    await page.evaluate(async () => {
      const { buildMapTopic } = await window.__importLive('/src/lib/mind-map.ts');
      const root = buildMapTopic('四个方向各自深入', { x: 90, y: 395 }, '#1E96EB', true);
      Object.assign(root, { id: 'budget' });
      window.__store.setState({ nodes: [root], edges: [], selectedNodeId: null, selectedNodeIds: [],
        history: [], historyIndex: -1, lastNodeNumber: 0 });
      window.__store.getState().pushHistory();
      (await window.__importLive('/src/lib/research/session.ts')).showResearch(root.id);
    });
    await panel.locator('[data-research-count="4"] + span').click();
    await panel.locator('[data-research-rounds="5"] + span').click();
    await start.click();
    await status('complete');
    assert.equal(requests.length - budgetStart, 65);
    const { list, branches } = await state();
    assert.equal(branches, 25);
    assert.equal(list.length, 25);
    assert.equal(new Set(list.map(item => item.number)).size, 25);
    for (const topic of list) {
      const { round, seat, votes } = topic.research;
      assert.ok(round >= 1 && round <= 5);
      if (seat !== 'chair') assert.deepEqual(Object.keys(votes).sort(), [...'ABCD'].filter(id => id !== seat));
      const parent = seat === 'chair' || round === 1 ? 'budget'
        : list.find(item => item.research.round === round - 1 && item.research.seat === seat)?.id;
      assert.equal(topic.parent, parent);
    }
    await panel.locator('[data-research-fit]').click();
    await shot('four-by-five');
    const boxes = await page.locator('[data-mindmap-topic]').evaluateAll(items =>
      items.map(item => item.getBoundingClientRect().toJSON()));
    assert.equal(boxes.length, 26);
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, 'Growing branches overlap');
    }
    await page.evaluate(() => window.__store.getState().undo());
    assert.equal((await state()).list.length, 20);
    console.log('PASS 4 isolated windows × 5 rounds use 65 requests and grow four separate paths, with 25 topics and one undo per round');
  } catch (error) {
    hold?.resolve();
    console.error('Panel:', await panel.allInnerTexts(), 'requests:', requests.map(req => req.payload.phase));
    await shot('error');
    throw error;
  }
}, mock);

// A desktop can offer a chat bridge with no separate API key. Run two
// different paired models and keep the native workspace lane out of it.
await withInteractionApp(async page => {
  await page.evaluate(async () => {
    const { buildMapTopic } = await window.__importLive('/src/lib/mind-map.ts');
    const { showResearch } = await window.__importLive('/src/lib/research/session.ts');
    const root = buildMapTopic('怎样比较两种审阅方案？', { x: 240, y: 310 }, '#1E96EB', true);
    window.__ui.getState().setSelectedModel('codex/codex/research-two');
    window.__store.setState({ nodes: [root], edges: [], selectedNodeId: null, selectedNodeIds: [],
      history: [], historyIndex: -1, lastNodeNumber: 0 });
    window.__store.getState().pushHistory();
    showResearch(root.id);
  });
  const panel = page.locator('[data-research-panel]');
  await panel.locator('[data-research-count="2"] + span').click();
  const picker = panel.locator('[data-research-model]');
  assert.equal(await picker.inputValue(), 'codex-chat/research-two');
  await picker.selectOption('codex-chat/research-one');
  assert.equal(await picker.locator('option').count(), 2);
  await panel.locator('.research-models > summary').click();
  await panel.locator('[data-research-seat="B"]').selectOption('codex-chat/research-two');
  assert.ok(await panel.locator('[data-research-search]').isDisabled());
  await panel.locator('[data-research-start]').click();
  await panel.locator('[data-research-status="complete"]').waitFor();
  const { sent, bodies } = await page.evaluate(() => ({
    sent: window.researchRequests,
    bodies: window.__store.getState().nodes.slice(1).map(node => node.data.mindMap.body),
  }));
  assert.equal(sent.length, 7);
  assert.equal(bodies.length, 3);
  assert.match(bodies[1], /research-two/);
  assert.doesNotMatch(bodies.join(''), /codex-chat\//);
  for (const request of sent) {
    assert.equal(request.model.provider, 'codex-chat');
    assert.equal(request.cwd, '');
    assert.equal(request.prompt, '');
    assert.ok(!request.sessionId && !request.canvasTools && !request.images);
    assert.equal(request.codexChat.explicitContextOnly, true);
    const messages = request.codexChat.messages;
    assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
    assert.doesNotMatch(JSON.stringify(messages), /research-one|research-two/);
    assert.equal(request.model.id, JSON.parse(messages[1].content).seat === 'B' ? 'research-two' : 'research-one');
  }
  console.log('PASS isolated desktop chat bridge with two models, no API provider, workspace, session, search or execution tools');
}, undefined, {
  init: () => {
    let notify;
    window.researchRequests = [];
    window.desktopAgents = {
      models: async runtime => ({
        installed: runtime === 'codex', localChat: true, default: 'codex/research-one',
        models: ['research-one', 'research-two'].map(id => ({ id, provider: 'codex', name: id, vision: false })),
      }),
      onEvent: fn => { notify = fn; },
      run: async request => {
        const runId = 'mock-' + window.researchRequests.push(request);
        const { phase, seat, peers, directions } = JSON.parse(request.codexChat.messages[1].content);
        const result = phase === 'propose' ? { title: seat === 'A' ? '按章节审阅' : '交叉抽样',
          claim: '分组后遗漏更少', test: '对比漏检率', limitation: '样本有限' }
          : phase === 'review' ? { reviews: peers.map(peer => ({ target: peer.id,
            stance: seat === 'A' ? 'support' : 'challenge', reason: '需要相同的样本量' })) }
            : phase === 'respond' ? { reply: '采用相同样本量', revision: '分组影响有待确认', next: '如何避免顺序效应？' }
              : { title: '先做配对实验', consensus: '固定样本量', disagreement: '分组影响未定',
                decisions: directions.map(dir => ({ target: dir.id, verdict: 'hold', reason: '需要观测' })) };
        notify({ runId, event: { type: 'run_end', how: 'end', text: JSON.stringify(result) } });
        return runId;
      },
    };
  },
});
