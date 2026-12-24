// Native mind map on a seeded ThoughtDAG canvas. Never open the user's data directory.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const temp = await mkdtemp(join(tmpdir(), 'thoughtdag-topics-'));
process.env.THOUGHTDAG_HOME = temp;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-proxy-server"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/seed.html', r => r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  await page.route('**/__thoughtdag_storage**', r => r.fulfill({ status: 404 }));
  await page.route('**/api/**', r => r.fulfill({ json: { models: [], sessions: [], items: [] } }));
  await page.goto(base + 'seed.html');
  await page.evaluate(async () => {
    for (const [k,v] of Object.entries({seeded:'yes',tutorialDone:'1',lang:'en',lighting:'light'})) localStorage.setItem('thoughtdag.'+k,v);
    const request=indexedDB.open('keyval-store',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('keyval');
    const db=await new Promise((r,j)=>{request.onsuccess=()=>r(request.result);request.onerror=()=>j(request.error)});
    const tx=db.transaction('keyval','readwrite'), store=tx.objectStore('keyval');
    const now=Date.now(), id='research';
    store.put({activeId:id, projects:[{id,name:'Research board',createdAt:now,updatedAt:now}]}, 'thoughtdag:projects');
    const make=(id,x,title,response)=>({id,type:'thought',position:{x,y:140},width:430,height:280,dragHandle:'.drag-handle',
      data:{question:title,displayName:title,response,responses:[response],responseIndex:0,
        isCollapsed:false,isEditing:false,isEditingResponse:false,isLoading:false,tokenCount:12,
        highlights:[],highlightMode:'tag',attachments:[],excludedAttachmentIds:[],includedAttachmentIds:[],layoutDirection:'horizontal'}});
    const nodes=[make('a',60,'Research A','Which hypotheses explain the price trend?'),make('b',620,'Research B','Compare the baseline against the model.')];
    const edges=[{id:'edge-a-b',source:'a',target:'b',type:'smoothstep',sourceHandle:'continue',targetHandle:'top',data:{},style:{stroke:'#6B5CE7',strokeWidth:2}}];
    store.put(JSON.stringify({version:1,state:{nodes,edges,events:[],lastNodeNumber:2}}),'thoughtdag:project:'+id);
    await new Promise((r,j)=>{tx.oncomplete=r;tx.onerror=()=>j(tx.error)});
    db.close();
  });
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__ui);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  await page.locator('.react-flow__edge[data-id="edge-a-b"]').waitFor({ state: 'attached' });
  page.setDefaultTimeout(10000);
  const graph = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return {
      topics: nodes.filter(n => n.data.mindMap).map(n => ({
        id: n.id, name: n.data.question, ...n.position, width: n.width, height: n.height, ...n.data.mindMap,
      })),
      cards: nodes.filter(n => !n.data.mindMap).map(n => [n.id, n.data.question, n.position]),
      wires: edges.map(e => [e.id, e.source, e.target, !!e.data?.mindMap, !!e.data?.isBidirectional, !!e.data?.isAssociation]),
    };
  });
  const before = await graph();
  const edit = async title => {
    const input = page.locator('[data-topic-input]');
    await input.fill(title);
    await input.press('Enter');
    await input.waitFor({state: 'detached'});
  };
  const action = name => page.locator('[data-topic-action="' + name + '"]').click();
  const topic = id => page.locator('[data-mindmap-topic][data-node-id="' + id + '"]');
  const dismissOtherSelection = async id => {
    const selected = () => page.evaluate(() => window.__store.getState().selectedNodeIds);
    const ids = await selected();
    if (!ids.length || ids.includes(id)) return;
    // A click on another object dismisses the old selection before it can activate the new one.
    await topic(id).click();
    assert.deepEqual(await selected(), []);
    assert.equal(await page.locator('[data-topic-input]').count(), 0);
  };
  const drag = async (element, dx, dy) => {
    const box = await element.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 18 });
    await page.mouse.up();
  };
  await page.locator('[data-create-mindmap]').click();
  await edit('Strategy');
  await action('child');
  await edit('Volatility');
  await page.keyboard.press('Enter');
  await edit('Momentum');
  await page.keyboard.press('Tab');
  const editorBox = await page.locator('[data-topic-input]').boundingBox();
  const mini = await page.locator('.react-flow__minimap').boundingBox();
  assert(editorBox.x + editorBox.width < mini.x || editorBox.y + editorBox.height < mini.y);
  await edit('Past returns');
  const initial = await graph();
  assert.deepEqual(initial.topics.map(n => n.name), ['Strategy', 'Volatility', 'Momentum', 'Past returns']);
  assert.equal(initial.wires.length, 4);
  assert(initial.wires.slice(1).every(e => e[3] && e[4] && !e[5]));
  assert.deepEqual(initial.cards, before.cards);
  assert.deepEqual(initial.wires[0], before.wires[0]);
  const [root, first, second, leaf] = initial.topics;
  assert.equal(await page.locator('.react-flow__node [data-mindmap-topic]').count(), 4);
  const branchTips = page.locator('[data-mindmap-edge] [data-edge-end="source"]');
  await branchTips.nth(2).waitFor({ state: 'attached' });
  const spacing = await branchTips.evaluateAll((tips, ids) => {
    const points = tips.filter(tip => ids.includes(tip.closest('[data-graph-edge]').dataset.graphEdge)).map(tip => {
      const m = tip.getCTM();
      return [m.e, m.f];
    });
    return points.length === 2 ? Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]) : 0;
  }, initial.wires.filter(wire => wire[1] === root.id).map(wire => wire[0]));
  assert.ok(spacing > 12, 'Parent-facing arrows must clear each other and the fold control');
  await page.locator('[data-topic-layout="both"]').click();
  await page.waitForFunction(id => {
    const box = document.querySelector('[data-mindmap-topic][data-node-id="' + id + '"]')?.getBoundingClientRect();
    return box && box.x > 0 && box.right < innerWidth;
  }, leaf.id);
  const both = await graph();
  assert(both.topics[1].x > root.x && both.topics[2].x < root.x);
  console.log('PASS native creation, child, sibling, shortcut, layout and camera');
  await dismissOtherSelection(second.id);
  await topic(second.id).click();
  await action('fold');
  await topic(leaf.id).waitFor({state: 'hidden'});
  assert.equal((await graph()).topics.length, 4);
  await action('fold');
  await topic(leaf.id).waitFor();
  await action('color');
  const colored = await graph();
  assert.notEqual(colored.topics[2].color, second.color);
  assert.equal(colored.topics[2].color, colored.topics[3].color);
  assert.equal(colored.topics[1].color, first.color);
  await drag(topic(second.id), 30, 78);
  const moved = await graph();
  assert.notEqual(moved.topics[2].y, colored.topics[2].y);
  assert.equal(moved.topics[3].y, moved.topics[2].y);
  assert.deepEqual(moved.cards, before.cards);
  assert.deepEqual(moved.topics.slice(0, 2), colored.topics.slice(0, 2));
  await page.keyboard.press('Control+z');
  assert.deepEqual((await graph()).topics, colored.topics);
  console.log('PASS collapse, expand, branch color, subtree drag and undo');
  await page.keyboard.down('Alt');
  await drag(topic(second.id), 24, 55);
  await page.keyboard.up('Alt');
  const single = await graph();
  assert.notEqual(single.topics[2].y, colored.topics[2].y);
  assert.deepEqual(single.topics[3], colored.topics[3]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await graph()).topics, colored.topics);
  console.log('PASS move one topic independently');

  await dismissOtherSelection(first.id);
  await topic(first.id).dblclick();
  await page.locator('[data-topic-input]').fill('Discard');
  await page.keyboard.press('Escape');
  assert.equal((await graph()).topics[1].name, first.name);
  const port = topic(first.id).locator('[data-connection-role="source"][data-connection-side="right"]');
  await drag(port, 76, 100);
  await edit('Risk');
  const extra = await graph();
  assert.equal(extra.topics.length, 5);
  assert.deepEqual(extra.wires.at(-1).slice(1), [first.id, extra.topics[4].id, true, true, false]);
  console.log('PASS cancel rename and drag from port to empty canvas');
  await action('detach');
  const detached = await graph();
  assert.equal(detached.wires.length, 4);
  assert.equal(detached.topics.length, 5);
  await page.keyboard.press('Control+z');
  const saved = await graph();
  assert.deepEqual(saved.wires, extra.wires);
  await page.reload({waitUntil: 'domcontentloaded', timeout: 90000});
  await topic(leaf.id).waitFor({timeout: 60000});
  const restored = await graph();
  assert.deepEqual(restored, saved);
  console.log('PASS detach, undo, save and reload');

  const connect = async (source, target) => {
    await topic(source).hover();
    const origin = topic(source).locator('[data-connection-role="source"][data-connection-side="right"]');
    const box = await origin.boundingBox();
    const dest = await target.boundingBox();
    await drag(origin, dest.x + dest.width / 2 - box.x - box.width / 2, dest.y + dest.height / 2 - box.y - box.height / 2);
  };
  await connect(root.id, page.locator('.react-flow__node[data-id="b"]'));
  const mixed = await graph();
  assert.deepEqual(mixed.wires.at(-1).slice(1), [root.id, 'b', false, false, true]);
  assert.deepEqual(mixed.cards, before.cards);
  const contexts = await page.evaluate(async leafId => {
    const { buildQuestionContext } = await import('/src/store/context-builder.ts');
    const { applyBatchEdgeSettings } = await import('/src/lib/edge-edit.ts');
    const { nodes, edges } = window.__store.getState();
    const read = (id, links) => buildQuestionContext(nodes.find(n => n.id === id), nodes, links, [], false)
      .messages.map(m => m.content).join('\n');
    const result = { visual: read('b', edges) };
    for (const relation of ['reference', 'continue', 'bidirectional']) {
      const edited = applyBatchEdgeSettings(nodes, edges, [edges.at(-1).id], { relation });
      if (!edited.ok) throw Error(edited.error);
      result[relation] = read('b', edited.edges);
      result[relation + 'Back'] = read(leafId, edited.edges);
    }
    return result;
  }, leaf.id);
  assert.doesNotMatch(contexts.visual, /Strategy|Volatility|Momentum|Past returns/);
  assert.match(contexts.reference, /Strategy/);
  assert.doesNotMatch(contexts.reference, /Volatility|Momentum|Past returns/);
  for (const name of ['Strategy', 'Volatility', 'Momentum', 'Past returns']) {
    for (const text of [contexts.continue, contexts.bidirectional]) assert.equal(text.split(name).length, 2, name);
  }
  assert.doesNotMatch(contexts.continueBack, /Compare the baseline/);
  assert.match(contexts.bidirectionalBack, /Compare the baseline/);
  assert.doesNotMatch(contexts.bidirectionalBack, /Past returns/);
  console.log('PASS a mixed connection can isolate, quote or share map context in either direction');
  await connect(second.id, topic(first.id));
  const joined = await graph();
  assert.deepEqual(joined.wires.at(-1).slice(1), [second.id, first.id, true, true, false]);
  assert.equal(joined.wires.length, mixed.wires.length);
  await connect(first.id, topic(root.id));
  assert.deepEqual((await graph()).wires, joined.wires);
  console.log('PASS link to an existing card, reparent and reject cycles');

  await dismissOtherSelection(root.id);
  await topic(root.id).click();
  await action('child');
  await edit('New branch');
  const appended = await graph();
  assert.deepEqual(appended.topics.slice(0, -1).map(n => [n.x,n.y]), joined.topics.map(n => [n.x,n.y]));
  assert.equal(appended.topics.length, 6);
  console.log('PASS preserve manually placed topics');
  const palette = page.locator('[data-create-mindmap]');
  const origin = await palette.boundingBox();
  await drag(palette, 200 - origin.x - origin.width / 2, 180 - origin.y - origin.height / 2);
  await edit('新主题');
  const placed = await graph();
  const newRoot = placed.topics.at(-1);
  const rect = await topic(newRoot.id).boundingBox();
  assert.equal(newRoot.name, '新主题');
  assert(Math.abs(rect.x + rect.width / 2 - 200) < 3 && Math.abs(rect.y + rect.height / 2 - 180) < 3);
  assert.deepEqual(placed.wires, appended.wires);
  assert.deepEqual(errors, []);
  console.log('PASS place a second map by dragging from the palette');

  // Reopen old fixed-height topics through the normal persistence boundary.
  const output = 'local-tests/mind-map';
  await mkdir(output, { recursive: true });
  await page.setViewportSize({ width: 978, height: 910 });
  await page.evaluate(async () => {
    const { useI18n } = await import('/src/i18n/index.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useI18n.getState().setLang('zh');
    useAppearance.getState().setLighting('dark');
    const root = window.__store.getState().nodes.find(n => n.data.mindMap);
    const make = (id, question, x, y, color, central = false) => ({
      ...root, id, width: central ? 160 : 140, height: 120, measured: { width: 160, height: 120 },
      position: { x, y }, selected: false,
      data: { ...root.data, question, mindMap: { color, ...(central && { layout: 'both' }) } },
    });
    const nodes = [
      make('center', '中心主题', 340, 380, '#1E96EB', true),
      make('risk', '风险评估', 700, 342, '#D55B88'),
      make('return', '收益归因', 700, 425, '#189C80'),
      make('factor', '因子研究', 0, 382, '#7C5CDB'),
    ];
    const edges = nodes.slice(1).map(n => ({ id: 'branch-' + n.id, source: 'center', target: n.id, type: 'smoothstep',
      data: { mindMap: true, isBidirectional: true }, style: { stroke: n.data.mindMap.color, strokeWidth: 3 } }));
    const other = window.__store.getState().nodes.find(n => !n.data.mindMap);
    window.__store.setState({ nodes: [...nodes, { ...other, position: { x: 2000, y: 100 } }], edges,
      selectedNodeId: null, selectedNodeIds: [] });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await topic('center').waitFor({ timeout: 60000 });
  await page.waitForTimeout(600);
  const setView = async zoom => {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 376 - zoom * 420, y: 435 - zoom * 400, zoom }), zoom);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const readInsets = id => topic(id).evaluate(el => {
    const box = el.getBoundingClientRect();
    const label = el.querySelector('.mind-map-topic-label');
    const line = label.getBoundingClientRect(), style = getComputedStyle(el);
    const zoom = window.__rf.getZoom(), stroke = parseFloat(style.borderTopWidth);
    return { top: (line.top - box.top) / zoom - stroke, bottom: (box.bottom - line.bottom) / zoom - stroke,
      width: box.width / zoom, height: box.height / zoom, lines: line.height / zoom / parseFloat(getComputedStyle(label).lineHeight),
      clipped: label.scrollWidth > label.clientWidth + 1 || Math.abs(el.closest('.react-flow__node').getBoundingClientRect().height - box.height) > 1 };
  });
  for (const zoom of [0.22, 0.39, 0.75, 1, 1.5]) {
    await setView(zoom);
    for (const id of ['center', 'risk']) {
      const box = await readInsets(id);
      assert.ok(Math.abs(box.top - 6) < 0.1 && Math.abs(box.bottom - 6) < 0.1, JSON.stringify(box));
      assert.ok(box.height < 45 && !box.clipped && Math.abs(box.lines - 1) < 0.01);
    }
    if (zoom === 0.39) await page.screenshot({ path: output + '/zoom-39.png' });
  }
  console.log('PASS legacy 120px heights, symmetric text padding and stable single lines at five camera zooms');
  await setView(0.72);
  await topic('center').click();
  const panel = page.locator('[data-mindmap-properties]');
  await panel.waitFor();
  assert.equal(await page.locator('[data-canvas-detail-trigger]').isDisabled(), true);
  assert.equal(await page.locator('[data-node-format-content],[data-node-format-golden-ratio]').count(), 0);
  const choice = value => panel.locator('[data-topic-choice="' + value + '"]');
  const adjust = axis => panel.locator('[data-topic-inset="' + axis + '"] button').last();
  await choice('compact').click();
  await choice('both').click();
  await panel.locator('[data-topic-fit-map]').click();
  await page.waitForFunction(() => window.__rf.getZoom() > 0.72);
  const positioned = (await graph()).topics;
  assert.equal(positioned[1].x - positioned[0].x - positioned[0].width, 128);
  assert.equal(positioned[0].x - positioned[2].x - positioned[2].width, 128);
  await adjust('paddingY').click();
  assert.ok(Math.abs((await readInsets('center')).top - 7) < 0.1);
  await page.keyboard.press('Control+z');
  assert.ok(Math.abs((await readInsets('center')).top - 6) < 0.1);
  await adjust('paddingX').click();
  assert.equal((await graph()).topics[0].width, 162);
  await choice('large').click();
  await panel.getByRole('button', { name: '填充底色' }).click();
  await page.mouse.move(100, 306);
  await page.screenshot({ path: output + '/properties-zh.png' });
  await panel.getByRole('button', { name: '尺寸与位置' }).click();
  const widthField = panel.locator('[data-node-format-field="width"]');
  await widthField.fill('100');
  await widthField.press('Escape');
  assert.equal((await graph()).topics[0].width, 162);
  await widthField.fill('100');
  await widthField.press('Enter');
  const wrapped = await readInsets('center');
  assert.ok(wrapped.lines > 1 && !wrapped.clipped && Math.abs(wrapped.top - 6) < 0.1 && Math.abs(wrapped.bottom - 6) < 0.1);
  await panel.locator('[data-topic-fit]').click();
  assert.ok((await readInsets('center')).lines < 1.01);
  console.log('PASS inspector spacing, size, fill, padding undo, Escape, wrapping and fit to text');
  const pick = ids => page.evaluate(ids => {
    window.__store.getState().setSelectedNodeIds(ids);
    window.__canvasEditing.getState().requestProperties();
  }, ids);
  await pick(['risk', 'return']);
  assert.equal(await panel.locator('[data-topic-arrangement]').count(), 0);
  const bottomEdge = page.locator('[data-shape-node-id="risk"] [data-resize-edge="bottom"]');
  await bottomEdge.waitFor();
  await drag(bottomEdge, 0, 28);
  for (const id of ['risk', 'return']) {
    const box = await readInsets(id);
    assert.ok(Math.abs(box.top - 12) < 0.1 && Math.abs(box.bottom - 12) < 0.1 && box.height < 52, JSON.stringify(box));
  }
  await page.keyboard.press('Control+z');
  for (const id of ['risk', 'return']) assert.ok(Math.abs((await readInsets(id)).top - 6) < 0.1);
  console.log('PASS vertical group drag caps both insets and undo restores natural height');
  await choice('pill').click();
  await panel.locator('[data-topic-color="#189C80"]').click();
  const edited = await graph();
  for (const i of [1, 2]) {
    assert.equal(edited.topics[i].shape, 'pill');
    assert.equal(edited.topics[i].color, '#189C80');
  }
  assert.deepEqual(edited.topics[3], positioned[3]);
  assert.equal(edited.topics[0].color, '#1E96EB');
  await pick(['center', 'a']);
  assert.equal(await page.locator('[data-canvas-detail-trigger]').isEnabled(), true);
  assert.equal(await page.locator('[data-mindmap-properties],[data-node-format-content]').count(), 0);
  assert.match(await page.locator('[data-selection-summary]').innerText(), /导图节点 1 个.*内容节点 1 个/);
  await pick(['a']);
  await page.locator('[data-node-format-content]').waitFor();
  await pick(['risk']);
  await panel.waitFor();
  await page.setViewportSize({ width: 680, height: 545 });
  await page.evaluate(async () => {
    const { useI18n } = await import('/src/i18n/index.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useI18n.getState().setLang('en');
    useAppearance.getState().setLighting('light');
  });
  await panel.getByRole('button', { name: 'Detach as central topic' }).waitFor();
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-mindmap-topic][data-node-id="risk"]').getBoundingClientRect();
    const inspector = document.querySelector('[data-selection-properties]').getBoundingClientRect();
    return node.right < inspector.left && node.bottom < innerHeight;
  });
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: output + '/properties-en.png' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await topic('center').waitFor({ timeout: 60000 });
  assert.deepEqual((await graph()).topics, edited.topics);
  assert.deepEqual(errors, []);
  console.log('PASS topic-only / mixed selection, narrow panel and persisted topic styling');
} finally {
  await browser?.close();
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
