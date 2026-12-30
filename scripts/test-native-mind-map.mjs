// Native mind map on a seeded ThoughtDAG canvas. Never open the user's data directory.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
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
  await waitForInitialCamera(page);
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
  const drag = async (element, dx, dy, target) => {
    const box = await element.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 18 });
    // Focusing the link control at drag start can pan a topic into view.
    // Release on the visible target, even if the camera moved mid-gesture.
    if (target) {
      const live = await target.boundingBox();
      await page.mouse.move(live.x + live.width / 2, live.y + live.height / 2);
    }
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
  const branches = page.locator('[data-mindmap-edge][data-edge-purpose="bidirectional"]');
  await branches.nth(2).waitFor({ state: 'attached' });
  assert.equal(await branches.locator('.react-flow__edge-path').count(), 3);
  const arrowSelector = '[data-edge-direction], [marker-start], [marker-end]';
  assert.equal(await branches.locator(arrowSelector).count(), 0);
  await page.locator('[data-mindmap-properties] [data-topic-choice="both"]').click();
  await page.waitForFunction(id => {
    const box = document.querySelector('[data-mindmap-topic][data-node-id="' + id + '"]')?.getBoundingClientRect();
    return box && box.x > 0 && box.right < innerWidth;
  }, leaf.id);
  const both = await graph();
  assert(both.topics[1].x > root.x && both.topics[2].x < root.x);
  console.log('PASS native creation, child, sibling, shortcut, layout and camera');
  await dismissOtherSelection(second.id);
  await topic(second.id).click();
  await page.locator('[data-topic-action="fold"]').waitFor();
  await page.keyboard.press('Space');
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
  const addChild = page.locator('[data-topic-action="child"]');
  await drag(addChild, 76, 150);
  await edit('Risk');
  const extra = await graph();
  assert.equal(extra.topics.length, 5);
  assert.deepEqual(extra.wires.at(-1).slice(1), [first.id, extra.topics[4].id, true, true, false]);
  console.log('PASS cancel rename and drag a child to empty canvas');
  await action('detach');
  const detached = await graph();
  assert.equal(detached.wires.length, 4);
  assert.equal(detached.topics.length, 5);
  await page.keyboard.press('Control+z');
  const saved = await graph();
  assert.deepEqual(saved.wires, extra.wires);
  await page.reload({waitUntil: 'domcontentloaded', timeout: 90000});
  await topic(leaf.id).waitFor({timeout: 60000});
  await waitForInitialCamera(page);
  const restored = await graph();
  assert.deepEqual(restored, saved);
  console.log('PASS detach, undo, save and reload');

  const connect = async (source, target, kind = 'reparent') => {
    await dismissOtherSelection(source);
    await topic(source).click();
    const origin = page.locator('[data-topic-action="' + kind + '"]');
    const box = await origin.boundingBox();
    const dest = await target.boundingBox();
    await drag(origin, dest.x + dest.width / 2 - box.x - box.width / 2, dest.y + dest.height / 2 - box.y - box.height / 2, target);
  };
  await connect(root.id, page.locator('.react-flow__node[data-id="b"]'), 'associate');
  const mixed = await graph();
  assert.deepEqual(mixed.wires, restored.wires);
  assert.deepEqual(mixed.cards, before.cards);
  const contexts = await page.evaluate(async ([rootId, leafId]) => {
    const { buildQuestionContext } = await import('/src/store/context-builder.ts');
    const { buildQuestionDraft } = await import('/src/lib/question-draft.ts');
    const { nodes, edges, addCrossLink } = window.__store.getState();
    addCrossLink('b', rootId);
    addCrossLink(leafId, 'b');
    if (window.__store.getState().edges !== edges) throw Error('Created a graph-to-chat wire');
    if (buildQuestionDraft({ nodes }, { parentId: rootId }, 'draft')) throw Error('Created a conversation on a graph');
    const read = ids => {
      const live = nodes.map(n => n.id === 'b' ? { ...n, data: { ...n.data, graphReferenceIds: ids } } : n);
      return buildQuestionContext(live.find(n => n.id === 'b'), live, edges, [], false).messages.map(m => m.content).join('\n');
    };
    return { none: read([]), root: read([rootId, rootId]), leaf: read([leafId]) };
  }, [root.id, leaf.id]);
  assert.doesNotMatch(contexts.none, /Strategy|Volatility|Momentum|Past returns/);
  assert.equal(contexts.leaf, contexts.none);
  for (const name of ['Strategy', 'Volatility', 'Momentum', 'Past returns', 'Risk']) {
    assert.equal(contexts.root.split(name).length, 2, name);
  }
  console.log('PASS chat connections blocked and root reference includes the entire graph once');
  // Reopening fits the entire canvas. Keep both endpoints in the part of
  // the canvas beside the selection card before testing a real pointer drag.
  const panelBox = await page.locator('[data-selection-properties]').boundingBox();
  const branchBox = await topic(first.id).boundingBox();
  if (panelBox && branchBox.x + branchBox.width + 12 > panelBox.x) {
    await page.evaluate(dx => {
      const { x, y, zoom } = window.__rf.getViewport();
      return window.__rf.setViewport({ x: x - dx, y, zoom });
    }, branchBox.x + branchBox.width + 12 - panelBox.x);
    await waitForInitialCamera(page);
  }
  await connect(first.id, topic(second.id));
  const joined = await graph();
  const parentEdge = mixed.wires.find(wire => wire[2] === first.id);
  assert.deepEqual(joined.wires.find(wire => wire[0] === parentEdge[0]), [parentEdge[0], second.id, first.id, true, true, false]);
  assert.equal(joined.wires.length, mixed.wires.length);
  await connect(second.id, topic(first.id));
  assert.deepEqual((await graph()).wires, joined.wires);
  console.log('PASS reparent and reject hierarchy cycles');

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

  await page.locator('[data-toolbar-more]').click();
  const morePanel = page.locator('[data-toolbar-more-panel]');
  await morePanel.waitFor();
  assert.equal(await morePanel.getByRole('button', { name: 'Mind map', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await morePanel.waitFor({ state: 'detached' });
  assert.deepEqual(await graph(), placed);
  console.log('PASS More omits mind map creation and closes without changing the canvas');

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
  const near = (actual, expected, name) => assert.ok(Math.abs(actual - expected) < .05, name + ': ' + actual + ' vs ' + expected);
  const measureTopic = el => {
    const box = el.getBoundingClientRect();
    const label = el.querySelector('.mind-map-topic-label');
    const line = label.getBoundingClientRect(), style = getComputedStyle(el);
    const zoom = new DOMMatrix(getComputedStyle(el.closest('.react-flow__viewport')).transform).a;
    const stroke = parseFloat(style.borderTopWidth);
    const title = label.querySelector('span'), ink = title.getBoundingClientRect();
    const screenFont = item => parseFloat(getComputedStyle(item).fontSize) * new DOMMatrix(getComputedStyle(item).transform).a * zoom;
    const input = label.querySelector('input');
    const spread = getComputedStyle(el, '::before').boxShadow.match(/[\d.]+px/g)?.at(-1);
    return { top: (line.top - box.top) / zoom - stroke, bottom: (box.bottom - line.bottom) / zoom - stroke,
      width: box.width / zoom, height: box.height / zoom, lines: line.height / zoom / parseFloat(getComputedStyle(label).lineHeight),
      font: screenFont(title), editor: input && screenFont(input), stroke: parseFloat(spread) * zoom,
      // A compensated title may use the padding. Check its actual painted bounds.
      clipped: title.scrollWidth > title.clientWidth + 1 || ink.left < box.left || ink.right > box.right
        || ink.top < box.top || ink.bottom > box.bottom || Math.abs(el.closest('.react-flow__node').getBoundingClientRect().height - box.height) > 1 };
  };
  const readInsets = id => topic(id).evaluate(measureTopic);
  const stableMap = await graph();
  const wire = page.locator('[data-graph-edge="branch-risk"]');
  const path = await wire.locator('.react-flow__edge-path').getAttribute('d');
  const measureBranch = group => {
    const line = group.querySelector('.react-flow__edge-path');
    const zoom = line.getScreenCTM().a;
    const width = el => el.computedStyleMap().get('stroke-width').to('px').value * zoom;
    const hit = group.querySelector('.react-flow__edge-interaction');
    return { zoom, path: line.getAttribute('d'), stroke: width(line), hit: hit && width(hit) };
  };
  for (const zoom of [.04, .22, .39, .5, .75, 1, 1.5, 2]) {
    await setView(zoom);
    const weight = .6 * Math.sqrt(zoom);
    const boxes = { center: await readInsets('center'), risk: await readInsets('risk') };
    for (const [id, box] of Object.entries(boxes)) {
      assert.ok(Math.abs(box.top - 6) < 0.1 && Math.abs(box.bottom - 6) < 0.1, JSON.stringify(box));
      assert.ok(box.height < 45 && !box.clipped && Math.abs(box.lines - 1) < 0.01, JSON.stringify(box));
      near(box.stroke, 2 * weight / 3, id + ' outline at ' + zoom);
      const baseFont = id === 'center' ? 18 : 16;
      // Each side of the line can use four of the six padding units.
      const limit = Math.min(1.35, 1 + 8 / (baseFont * 1.375));
      near(box.font, baseFont * Math.min(Math.sqrt(zoom), zoom * limit), id + ' title at ' + zoom);
    }
    const branch = await wire.evaluate(measureBranch);
    assert.equal(branch.path, path, 'Zoom must not move the ports or reroute the branch');
    near(branch.stroke, weight, 'branch weight at ' + zoom);
    near(branch.stroke / boxes.risk.stroke, 1.5, 'branch to outline ratio at ' + zoom);
    assert.equal(await wire.locator(arrowSelector).count(), 0, 'No branch arrows at ' + zoom);
    near(branch.hit, Math.max(20 * zoom, 14), 'independent hit path');
    if (zoom === 0.39) await page.screenshot({ path: output + '/zoom-39.png' });
  }
  assert.deepEqual(await graph(), stableMap);
  const selectWire = selected => page.evaluate(selected => {
    const { edges } = window.__store.getState();
    window.__store.setState({ edges: edges.map(edge => edge.id === 'branch-risk' ? { ...edge, selected } : edge) });
  }, selected);
  // Cross both former plateaus with wheel input, including the first paint
  // after each step and the period when the reading layout settles.
  await setView(Math.SQRT2);
  await page.mouse.move(325, 270);
  for (const selected of [false, true]) {
    await selectWire(selected);
    const checkPaint = async () => {
      const branch = await wire.evaluate(measureBranch);
      const outline = (await readInsets('center')).stroke;
      const scale = Math.sqrt(branch.zoom);
      near(branch.stroke, (selected ? 1 : .6) * scale, 'wheel branch');
      near(outline, .4 * scale, 'wheel contour');
      near(branch.hit, Math.max(20 * branch.zoom, 14), 'wheel hit path');
      assert.equal(branch.path, path);
      return { ...branch, outline };
    };
    let last = await checkPaint();
    await page.keyboard.down('Control');
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, selected ? -125 : 125);
      await page.waitForFunction(previous => Math.abs(window.__rf.getZoom() - previous) > .001, last.zoom);
      const paint = await checkPaint();
      const direction = selected ? 1 : -1;
      assert.ok(direction * (paint.stroke - last.stroke) > 0 && direction * (paint.outline - last.outline) > 0,
        'Each wheel step changes both visible widths in the same direction');
      last = paint;
    }
    await page.keyboard.up('Control');
    await page.waitForTimeout(300);
    assert.deepEqual(await checkPaint(), last, 'Stopping the wheel preserves the last camera paint');
  }
  assert.equal(await wire.locator(arrowSelector).count(), 0, 'Selected branches stay arrowless');
  const overrideBranch = enabled => page.evaluate(async enabled => {
    const { useCanvasTypographyPreferences } = await import('/src/lib/canvas-typography-preferences.ts');
    useCanvasTypographyPreferences.getState().commitDocument(current => ({ ...current,
      overrides: enabled ? { edgeStroke: { kind: 'expression', source: '3*z' } } : {} }));
  }, enabled);
  await overrideBranch(true);
  await setView(.5);
  const custom = await wire.evaluate(measureBranch);
  near(custom.stroke, 1.5, 'custom line weight on selected branch');
  near(custom.hit, 14, 'custom line weight preserves hit path');
  near((await readInsets('center')).stroke, .4 * Math.sqrt(.5), 'custom line weight preserves contour');
  await overrideBranch(false);
  await selectWire(false);
  console.log('PASS stable wrapping, geometry, stroke, title and hit path at eight zooms and during continuous wheel zoom');
  await setView(0.72);
  await topic('center').click();
  const panel = page.locator('[data-mindmap-properties]');
  await panel.waitFor();
  const toolbar = page.locator('[data-mindmap-toolbar]');
  await toolbar.waitFor();
  const toolbarHeight = (await toolbar.boundingBox()).height;
  for (const zoom of [.39, .75, 1, 2]) {
    await setView(zoom);
    const associate = toolbar.locator('[data-topic-action="associate"]');
    for (const control of [associate, toolbar.locator('[data-topic-action="child"]'), toolbar.locator('[data-topic-action="fold"]')]) {
      assert.ok(await control.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }), 'Toolbar actions and association are independently reachable at ' + zoom);
    }
    near((await toolbar.boundingBox()).height, toolbarHeight, 'screen toolbar');
  }
  await setView(.5);
  const fold = toolbar.locator('[data-topic-action="fold"]');
  await fold.click();
  await topic('risk').waitFor({ state: 'hidden' });
  assert.equal(await fold.getAttribute('aria-pressed'), 'true');
  await topic('center').locator('.mind-map-topic-label').dblclick();
  await page.locator('[data-topic-input]').fill('Private draft');
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    const { nodes, edges } = window.__store.getState();
    return buildCanvasHtml('Topics', nodes, edges);
  });
  assert.ok(!html.includes('Private draft'));
  const offline = await browser.newPage({ offline: true });
  offline.on('pageerror', error => errors.push(error.message));
  await offline.setContent(html);
  const exported = offline.locator('[data-export-camera]');
  const staticBranch = exported.locator('[data-export-node="risk"] [data-export-static-topic]');
  await staticBranch.waitFor();
  await offline.evaluate(() => document.fonts.ready);
  assert.equal(await exported.locator('[data-root-topic] .mind-map-topic-label').innerText(), '中心主题');
  near((await staticBranch.evaluate(measureTopic)).font, 10.8, 'exported folded topic at 50%');
  const exportedBranches = exported.locator('[data-mindmap-edge][data-edge-purpose="bidirectional"]');
  assert.ok(await exportedBranches.locator('.react-flow__edge-path').count() > 0);
  assert.equal(await exportedBranches.locator(arrowSelector).count(), 0);
  await exported.dispatchEvent('wheel', { ctrlKey: true, deltaY: -1000, deltaMode: 0 });
  const enlarged = await staticBranch.evaluate(measureTopic);
  near(enlarged.font, 16 * Math.sqrt(2), 'exported folded topic at 200%');
  near(enlarged.stroke, .4 * Math.sqrt(2), 'exported folded topic stroke');
  near((await exportedBranches.first().evaluate(measureBranch)).stroke, .6 * Math.sqrt(2), 'exported branch stroke');
  assert.equal(await exportedBranches.locator(arrowSelector).count(), 0);
  await offline.close();
  await page.locator('[data-topic-input]').press('Escape');
  await fold.click();
  await topic('risk').waitFor();
  await setView(.72);
  console.log('PASS action and association hits, fixed toolbar, offline zoom and export of folded topics during a rename');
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
  const inspector = page.locator('[data-selection-properties]');
  const widthField = inspector.locator('[data-node-format-field="width"]');
  assert.equal(await widthField.inputValue(), '162');
  assert.equal(await inspector.locator('[data-format-node-name]').innerText(), '中心主题');
  assert.equal(await inspector.locator('[data-node-format-field="height"],[data-node-format-lock]').count(), 0);
  await widthField.fill('100');
  await widthField.press('Escape');
  assert.equal((await graph()).topics[0].width, 162);
  await widthField.fill('100');
  await widthField.press('Enter');
  const wrapped = await readInsets('center');
  assert.ok(wrapped.lines > 1 && !wrapped.clipped && Math.abs(wrapped.top - 6) < 0.1 && Math.abs(wrapped.bottom - 6) < 0.1, JSON.stringify(wrapped));
  const fitZoom = await page.evaluate(() => window.__rf.getZoom());
  await topic('center').locator('.mind-map-topic-label').dblclick();
  const draft = page.locator('[data-topic-input]');
  await draft.fill('不保存的标题');
  for (const zoom of [.39, 1, 2]) {
    await setView(zoom);
    const box = await readInsets('center');
    near(box.height, wrapped.height, 'wrapped title keeps its height in the editor');
    near(box.editor, box.font, 'editor and display type');
    assert.ok(!box.clipped && await draft.evaluate(input => input === document.activeElement));
    assert.equal(await draft.inputValue(), '不保存的标题');
  }
  await draft.press('Escape');
  assert.equal((await graph()).topics[0].name, '中心主题');
  await setView(fitZoom);
  await inspector.locator('[data-topic-fit]').click();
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
  assert.equal(await widthField.isVisible(), true);
  assert.equal(await inspector.locator('[data-node-format-field="height"],[data-topic-fit],[data-node-format-lock]').count(), 0);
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

  await page.setViewportSize({ width: 1280, height: 820 });
  await pick(['risk']);
  await page.locator('[data-layout-entry]').click();
  const layoutPanel = page.locator('[data-canvas-layout-panel]');
  const chooseLayout = (field, value) => layoutPanel.locator(`[data-layout-${field}] label:has(input[value="${value}"])`).click();
  const mapHint = layoutPanel.locator('[data-layout-mind-map]');
  await chooseLayout('method', 'manual');
  assert.equal(await mapHint.count(), 0);
  await chooseLayout('method', 'layers');
  assert.match(await mapHint.innerText(), /Partially selected/);
  const original = await graph();
  await layoutPanel.locator('[data-layout-preview]').click();
  await layoutPanel.getByRole('alert').waitFor();
  assert.match(await layoutPanel.getByRole('alert').innerText(), /Select all topics/);
  assert.equal(await page.evaluate(() => window.__canvasEditing.getState().layoutPreview), null);
  assert.deepEqual(await graph(), original);
  await chooseLayout('scope', 'all');
  await chooseLayout('direction', 'vertical');
  assert.match(await mapHint.innerText(), /branch directions and spacing/);
  await page.setViewportSize({ width: 680, height: 545 });
  await layoutPanel.locator('[data-layout-preview]').click();
  await page.waitForFunction(() => window.__canvasEditing.getState().layoutPreview && !window.__canvasEditing.getState().layoutBusy);
  await page.waitForTimeout(350);
  assert.ok(await layoutPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await page.evaluate(() => {
    const left = document.querySelector('[data-content-palette]').getBoundingClientRect().right;
    const right = document.querySelector('[data-canvas-layout-panel]').getBoundingClientRect().left;
    return [...document.querySelectorAll('[data-mindmap-topic]')].every(topic => {
      const rect = topic.getBoundingClientRect();
      return rect.left >= left && rect.right <= right;
    });
  }), 'narrow preview must keep both sides of the map clear of the toolbars');
  await page.screenshot({ path: output + '/canvas-layout-en.png' });
  const preview = await page.evaluate(() => window.__canvasEditing.getState().layoutPreview
    .map(n => ({ id: n.id, ...n.position })));
  const projected = id => preview.find(n => n.id === id);
  const center = original.topics.find(n => n.id === 'center');
  for (const n of original.topics) {
    near(projected(n.id).x - projected('center').x, n.x - center.x, n.id + ' horizontal offset');
    near(projected(n.id).y - projected('center').y, n.y - center.y, n.id + ' vertical offset');
  }
  assert.deepEqual(await graph(), original, 'preview must leave the saved map alone');
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.evaluate(async () => {
    const { useI18n } = await import('/src/i18n/index.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useI18n.getState().setLang('zh');
    useAppearance.getState().setLighting('dark');
  });
  await chooseLayout('density', 'relaxed');
  await layoutPanel.locator('[data-layout-preview]').click();
  await page.waitForFunction(() => window.__canvasEditing.getState().layoutPreview && !window.__canvasEditing.getState().layoutBusy);
  await page.waitForTimeout(350);
  assert.match(await mapHint.innerText(), /思维导图整体移动/);
  await page.screenshot({ path: output + '/canvas-layout-zh.png' });
  const positions = () => page.evaluate(() => window.__rf.getNodes().map(n => [n.id, n.position]));
  const shown = await positions();
  await layoutPanel.locator('[data-layout-apply]').click();
  await layoutPanel.waitFor({ state: 'detached' });
  assert.deepEqual(await positions(), shown);
  const applied = await graph();
  assert.deepEqual(applied.wires, original.wires);
  assert.notDeepEqual(applied, original);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await graph(), original);
  assert.deepEqual(errors, []);
  console.log('PASS canvas layout protects partial selections, previews and moves the map as one unit, and undoes once');
} finally {
  await browser?.close();
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
