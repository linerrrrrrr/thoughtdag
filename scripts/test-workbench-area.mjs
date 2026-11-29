import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({executablePath});

function union(boxes, padding = 3) {
  return {
    left: Math.min(...boxes.map(box => box.x)) - padding,
    top: Math.min(...boxes.map(box => box.y)) - padding,
    right: Math.max(...boxes.map(box => box.x + box.width)) + padding,
    bottom: Math.max(...boxes.map(box => box.y + box.height)) + padding,
  };
}

try {
  const page = await browser.newPage({viewport:{width:1450,height:930}, reducedMotion:'reduce', locale:'zh-CN'});
  await page.context().routeWebSocket(url => url.host === base.host && url.pathname === '/' && url.searchParams.has('token'), () => {});
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(new URL('iframe.html?id=page-inspector--inspect&viewMode=story',base).href);

  const iframe = page.locator('.pi-stage > iframe');
  const product = page.frameLocator('.pi-stage > iframe');
  const mode = page.getByRole('button',{name:'框选对象',exact:true});
  const operate = page.getByRole('button',{name:'操作页面',exact:true});
  const results = page.getByRole('complementary',{name:'框选结果'});
  const rows = results.locator('li[data-area-kind]');
  const shield = product.locator('[data-workbench-area-surface]');
  const scenes = page.getByRole('combobox',{name:'选择页面'});
  const node = id => product.locator('.react-flow__node[data-id="' + id + '"]');
  const row = (kind,id) => results.locator('li[data-area-kind="' + kind + '"][data-area-id="' + id + '"]');
  const edgeId = 'survey-question--branch-river';
  const edge = product.locator('.react-flow__edge[data-id="' + edgeId + '"]');

  async function focusGroup(id) {
    await product.locator('html[data-scenario-ready="true"]').evaluate((_,id) =>
      window.dispatchEvent(new CustomEvent('workbench:focus-scenario',{detail:id})),id);
    // React Flow reapplies its camera and reroutes edges during the next paints.
    await product.locator('.react-flow__viewport').evaluate(async viewport=>{
      let previous = '', matches = 0;
      for (let i = 0; i < 120 && matches < 5; i++) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const geometry = [viewport.style.transform,...Array.from(viewport.querySelectorAll('.react-flow__edge-path'),p=>p.getAttribute('d'))].join('|');
        matches = previous === geometry ? matches + 1 : 0;
        previous = geometry;
      }
    });
  }

  async function draw(rect, {reverse=false,cancel=false}={}) {
    await shield.waitFor();
    const x = reverse ? rect.right : rect.left, y = reverse ? rect.bottom : rect.top;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(reverse ? rect.left : rect.right,reverse ? rect.top : rect.bottom,{steps:5});
    await product.locator('[data-workbench-area-rect]').waitFor();
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await product.locator('[data-workbench-area-rect]').waitFor({state:'detached'});
  }

  async function jump(kind,id) {
    await row(kind,id).getByRole('button',{name:/定位/}).click();
    const target = kind === 'edge' ? edge : node(id);
    await target.and(product.locator('[data-workbench-area-focused]')).waitFor();
    const [rect,view] = await Promise.all([target.boundingBox(),iframe.boundingBox()]);
    const centerX = rect.x + rect.width/2, centerY = rect.y + rect.height/2;
    assert.ok(centerX >= view.x && centerX <= view.x+view.width && centerY >= view.y && centerY <= view.y+view.height,
      'Jump should reveal the actual selected object');
  }

  await product.locator('html[data-scenario-ready="true"]').waitFor();
  await mode.click();
  await shield.waitFor();
  await results.waitFor();
  const [listBox,canvasBox] = await Promise.all([results.boundingBox(),iframe.boundingBox()]);
  assert.ok(listBox.x >= canvasBox.x + canvasBox.width - 2,'The object list should occupy the right side');
  const conversation = ['survey-question','branch-river','branch-market','merge-routes'];
  const frameId = 'scenario-frame-conversation';
  const groupObjects = [...conversation,frameId].map(node);
  const before = await Promise.all(groupObjects.map(card=>card.evaluate(el=>el.style.transform)));
  const groupBounds = union(await Promise.all(groupObjects.map(card=>card.boundingBox())));
  await draw(groupBounds,{reverse:true});
  await row('node','survey-question').waitFor();
  assert.deepEqual((await results.locator('[data-area-kind="node"]').evaluateAll(items=>items.map(item=>item.dataset.areaId))).sort(),
    [...conversation].sort());
  await row('frame',frameId).waitFor();
  await row('edge',edgeId).waitFor();
  const titles = await rows.allTextContents();
  assert.ok(titles.every(text=>text.trim().length>8),'Each result needs a name and an explanation');
  assert.match(await row('node','branch-river').innerText(), /连续树荫/);
  const detailCard = row('node','branch-river').getByRole('link',{name:/说明卡/});
  assert.match(await detailCard.getAttribute('href'), /\?path=%2Fstory%2F/);
  const headerJump = results.getByRole('button',{name:'定位到问答节点顶栏',exact:true});
  assert.equal(await headerJump.count(),0,'A fully contained node already represents its parts');
  assert.deepEqual(await Promise.all(groupObjects.map(card=>card.evaluate(el=>el.style.transform))),before);
  assert.equal(await product.locator('.react-flow__node.selected').count(),0);
  const viewport = product.locator('.react-flow__viewport');
  const overviewTransform = await viewport.evaluate(element=>element.style.transform);
  for (const [result,object] of [
    [row('node','branch-market'),node('branch-market')],
    [row('frame',frameId),node(frameId)],
    [row('edge',edgeId),edge],
  ]) {
    await result.locator('strong').click();
    await result.locator('[aria-current="true"]').waitFor();
    await object.and(product.locator('[data-workbench-area-focused]')).waitFor();
    assert.equal(await viewport.evaluate(element=>element.style.transform),overviewTransform,
      'Selecting a result should preserve the canvas position and zoom');
  }
  await jump('node','branch-market');
  assert.notEqual(await viewport.evaluate(element=>element.style.transform),overviewTransform);
  await jump('frame',frameId);
  await jump('edge',edgeId);
  await focusGroup('conversation');

  // Select just the wire at its actual path midpoint. A frame or large node
  // that surrounds this small box must not be reported as a contained object.
  const path = edge.locator('.react-flow__edge-interaction');
  const {mid,clear} = await path.evaluate(el=>{
    const samples = Array.from({length:65},(_,i)=>{
      const p = el.getPointAtLength(el.getTotalLength()*i/64).matrixTransform(el.getScreenCTM());
      return {x:p.x,y:p.y};
    });
    const r = el.getBoundingClientRect();
    const corners = [[.15,.15],[.85,.15],[.15,.85],[.85,.85]].map(([fx,fy])=>{
      const x = r.x+r.width*fx, y = r.y+r.height*fy;
      return {x,y,distance:Math.min(...samples.map(p=>Math.hypot(p.x-x,p.y-y)))};
    });
    return {mid:samples[32],clear:corners.sort((a,b)=>b.distance-a.distance)[0]};
  });
  const view = await iframe.boundingBox();
  const around = p => ({left:view.x+p.x-6,right:view.x+p.x+6,top:view.y+p.y-6,bottom:view.y+p.y+6});
  assert.ok(clear.distance > 12,'The curve must leave an empty corner inside its bounding box');
  await draw(around(clear));
  assert.equal(await row('edge',edgeId).count(),0,'An edge bounding box alone must not cause a hit');
  await draw(around(mid));
  await row('edge',edgeId).waitFor();
  assert.equal(await rows.count(),1);
  const blank = {left:view.x+view.width/2-22,right:view.x+view.width/2+22,top:view.y+15,bottom:view.y+32};
  await draw(blank,{cancel:true});
  assert.equal(await row('edge',edgeId).count(),1,'Cancel should preserve the last completed region');
  await draw(blank);
  assert.equal(await rows.count(),0);
  const header = node('branch-river').locator('.thought-node-header');
  await draw(union([await header.boundingBox()],1));
  await headerJump.waitFor();
  assert.equal(await row('node','branch-river').count(),0,'A header alone must not select its whole node');
  assert.match(await results.getByRole('link',{name:'问答节点顶栏的说明卡'}).getAttribute('href'), /parts-canvas--thought-node-header/);
  await focusGroup('agent');
  await header.waitFor({state:'detached'});
  await headerJump.click();
  await header.and(product.locator('[data-workbench-area-focused]')).waitFor();
  await focusGroup('conversation');
  const details = node('survey-question').getByRole('button',{name:'查看详情',exact:true});
  await draw(union([await details.boundingBox()],1));
  const detailJump = results.getByRole('button',{name:'定位到查看详情',exact:true});
  await detailJump.waitFor();
  await focusGroup('agent');
  await details.waitFor({state:'detached'});
  await detailJump.click();
  await details.and(product.locator('[data-workbench-area-focused]')).waitFor();
  await operate.click();
  assert.equal(await shield.count(),0);

  // A retained marquee, its grips and the graph behind its tinted surface
  // can all be inspected without changing the product selection.
  await results.getByRole('button',{name:'收起框选结果'}).click();
  await focusGroup('conversation');
  const threeNodes = ['survey-question','branch-river','branch-market'].map(node);
  const selectionBounds = union(await Promise.all(threeNodes.map(card=>card.boundingBox())),6);
  await page.mouse.move(selectionBounds.left,selectionBounds.top);
  await page.mouse.down();
  await page.mouse.move(selectionBounds.right,selectionBounds.bottom,{steps:8});
  await page.mouse.up();
  const region = product.locator('[data-selection-region-surface]');
  const corner = product.locator('[data-selection-resize="both"]');
  const grip = corner.locator('.resize-grip');
  const rangeGrip = product.locator('[data-selection-region-resize] .resize-grip');
  await corner.waitFor();
  assert.equal(await product.locator('.react-flow__node.selected').count(),3);
  await product.locator('[data-selection-properties-close]').click();
  const checkOutline = async target => {
    const outline = product.locator('[data-workbench-outline="selection"]');
    await outline.waitFor();
    const [actual,expected] = await Promise.all([outline.boundingBox(),target.boundingBox()]);
    for (const field of ['x','y','width','height']) assert.ok(Math.abs(actual[field]-expected[field]) < 1,field);
  };
  await mode.click();
  await shield.waitFor();
  await draw(union([await region.boundingBox()],2));
  const regionRow = results.getByRole('button',{name:'定位到画布框选区域',exact:true});
  await regionRow.click();
  await checkOutline(region);
  for (const id of ['survey-question','branch-river','branch-market']) await row('node',id).waitFor();
  assert.match(await results.getByRole('link',{name:'画布框选区域的说明卡'}).getAttribute('href'),/parts-canvas--selection-region/);
  assert.equal(await corner.count(),1,'The retained selection keeps its object sizing grips');
  assert.equal(await results.getByRole('button',{name:'定位到继续编辑框选范围',exact:true}).count(),0);
  await draw(union([await rangeGrip.boundingBox()],1));
  assert.equal(await regionRow.count(),0);
  await results.getByRole('button',{name:'定位到框选范围手柄',exact:true}).click();
  await checkOutline(rangeGrip);
  await draw(union([await grip.boundingBox()],1));
  assert.equal(await regionRow.count(),0);
  await results.getByRole('button',{name:'定位到选区尺寸控制柄',exact:true}).click();
  await checkOutline(grip);
  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  const pointDetails = page.getByRole('complementary',{name:'组件详情'});
  const surfaceBox = await region.boundingBox();
  await page.mouse.click(surfaceBox.x+surfaceBox.width/2,surfaceBox.y+1);
  await pointDetails.getByRole('heading',{name:'画布框选区域',exact:true}).waitFor();
  await checkOutline(region);
  const covered = await node('branch-river').boundingBox();
  await page.mouse.click(covered.x+covered.width/2,covered.y+covered.height/2);
  await pointDetails.getByRole('heading',{name:'画布框选区域',exact:true}).waitFor();
  await checkOutline(region);
  const cornerBox = await grip.boundingBox();
  await page.mouse.click(cornerBox.x+cornerBox.width/2,cornerBox.y+cornerBox.height/2);
  await pointDetails.getByRole('heading',{name:'选区尺寸控制柄',exact:true}).waitFor();
  await checkOutline(grip);
  assert.equal(await product.locator('.react-flow__node.selected').count(),3);
  await operate.click();

  // Changing the product target keeps the region and its range handle.
  await page.mouse.click(surfaceBox.x+surfaceBox.width/2,surfaceBox.y+1);
  await product.locator('[data-selection-target="edges"]').click();
  await product.locator('[data-node-format-close]').click();
  await region.and(product.locator('[data-selection-region-target="edges"]')).waitFor();
  await mode.click();
  await shield.waitFor();
  await draw(union([await region.boundingBox()],2));
  await regionRow.click();
  await checkOutline(region);
  assert.equal(await corner.count(),0);
  assert.equal(await rangeGrip.count(),1);
  await operate.click();

  const segment = await path.evaluate(el=>{
    const box = document.querySelector('[data-selection-region]').getBoundingClientRect();
    const group = el.closest('.react-flow__edge');
    for (let step=1;step<100;step++) {
      const point = el.getPointAtLength(el.getTotalLength()*step/100).matrixTransform(el.getScreenCTM());
      if (point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom
        && document.elementFromPoint(point.x,point.y)?.closest('.react-flow__edge') === group) return {x:point.x,y:point.y};
    }
    throw new Error('Expected an exposed connection segment inside the editing marquee');
  });
  const stage = await iframe.boundingBox();
  await page.mouse.click(stage.x+segment.x,stage.y+segment.y);
  await edge.and(product.locator('.selected')).waitFor();
  assert.equal(await product.locator('.react-flow__edge.selected').count(),1);
  await product.locator('[data-selection-region-mode="inactive"]').waitFor();

  await product.locator('[data-toolbar-more]').click();
  const morePanel = product.locator('[data-toolbar-more-panel]');
  await morePanel.waitFor();
  await mode.click();
  await shield.waitFor();
  await draw(union([await morePanel.boundingBox()]));
  const more = results.getByRole('button',{name:'定位到更多操作菜单',exact:true});
  await more.waitFor();
  assert.match(await results.getByRole('button',{name:'高亮更多操作菜单',exact:true}).innerText(),/右侧工具卡位/);
  await more.click();
  assert.ok(await morePanel.isVisible());
  await operate.click();

  // A portal lives outside the app root. Box-selection and list navigation
  // must identify its row without accepting the underlying product action.
  await scenes.selectOption('home');
  const trigger = product.locator('[data-inspector-product="home"] [data-node-execution-option="codex"]');
  await trigger.click();
  const source = product.locator('[data-draft-model-source="agent/Codex"]');
  await source.waitFor();
  await mode.click();
  await shield.waitFor();
  await draw(union([await source.boundingBox()]));
  const component = rows.filter({hasText:'Codex'}).filter({has:page.getByRole('button',{name:/定位/})}).first();
  await component.waitFor();
  assert.equal(await component.getAttribute('data-area-kind'),'component');
  const sourceCard = component.getByRole('link',{name:/说明卡/});
  const popupPromise = page.waitForEvent('popup');
  await sourceCard.click();
  const popup = await popupPromise;
  await popup.waitForURL(url=>url.searchParams.get('path') === '/story/source-picker--source-row');
  await popup.close();
  await component.getByRole('button',{name:/定位/}).click();
  await product.locator('[data-workbench-outline="selection"]').waitFor();
  assert.ok(await source.isVisible());
  assert.equal(await product.locator('[data-agent-model-options]').count(),0);
  await operate.click();
  await source.click();
  await product.locator('[data-agent-model-options]').waitFor();

  await page.setViewportSize({width:390,height:844});
  await scenes.selectOption('canvas');
  await product.locator('[data-inspector-product="canvas"]').waitFor();
  await product.locator('html[data-scenario-ready="true"]').waitFor();
  await mode.click();
  await shield.waitFor();
  // In the full overview the first node is underneath the product's tool
  // palette at this width. Reveal this group before boxing its visible node.
  await focusGroup('conversation');
  await draw(union([await node('survey-question').boundingBox()]));
  await row('node','survey-question').waitFor();
  await jump('node','survey-question');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors,[]);
  console.log('PASS · rectangle selection, selection borders and visible grips, object jumps, cancellation, portal and narrow layout');
} finally {
  await browser.close();
}
