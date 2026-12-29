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
  // The track-only marquee below needs a lane narrower than its highlight.
  // The full-width gradient covers the entire painted tick by design.
  await page.addInitScript(() => {
    if (new URLSearchParams(location.search).get('wb-example') === 'PageInspector') {
      sessionStorage.setItem('wb:scenario:preferences:thoughtdag.overviewRuler', JSON.stringify({ style: 'number-line' }));
    }
  });
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base.origin});
  await page.context().routeWebSocket(url => url.host === base.host && url.pathname === '/' && url.searchParams.has('token'), () => {});
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(new URL('?path=/story/component-directory--all',base).href);
  const managerPreview = page.frameLocator('#storybook-preview-iframe');
  await managerPreview.locator('[data-workbench-directory]').waitFor();
  await page.getByRole('button',{name:'Show sidebar',exact:true}).click();
  await page.getByRole('link',{name:'全局画布',exact:true}).click();
  const managerCanvas = managerPreview.frameLocator('.pi-stage > iframe');
  await managerCanvas.locator('html[data-scenario-ready="true"]').waitFor();
  await managerPreview.getByRole('button',{name:'框选对象',exact:true}).click();
  await managerCanvas.locator('[data-workbench-area-surface]').waitFor();
  await managerPreview.getByRole('complementary',{name:'框选结果'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('path'),'/story/page-inspector--inspect');
  console.log('PASS · manager sidebar opens the global canvas and enables rectangle selection');

  await page.goto(new URL('iframe.html?id=page-inspector--inspect&viewMode=story',base).href);

  const iframe = page.locator('.pi-stage > iframe');
  const product = page.frameLocator('.pi-stage > iframe');
  const mode = page.getByRole('button',{name:'框选对象',exact:true});
  const operate = page.getByRole('button',{name:'操作页面',exact:true});
  const results = page.getByRole('complementary',{name:'框选结果'});
  const pointDetails = page.getByRole('complementary',{name:'组件详情'});
  const rows = results.locator('li[data-area-kind]');
  const hoveredRows = results.locator('li[data-area-hovered]');
  const shield = product.locator('[data-workbench-area-surface]');
  const scenes = page.getByRole('combobox',{name:'选择页面'});
  const node = id => product.locator('.react-flow__node[data-id="' + id + '"]');
  const row = (kind,id) => results.locator('li[data-area-kind="' + kind + '"][data-area-id="' + id + '"]');
  const resultNamed = title => rows.filter({has:page.getByRole('button',{name:'高亮'+title,exact:true})});
  const cardToggle = (item,title,expanded) => item.getByRole('button',{
    name:(expanded ? '收起' : '打开')+'「'+title+'」的卡片',expanded,exact:true,
  });
  const inspectorUrl = page.url();
  async function openCard(item,title) {
    await cardToggle(item,title,false).click();
    const toggle = cardToggle(item,title,true);
    await toggle.waitFor();
    await item.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.ok(await toggle.evaluate(button=>{
      const card = document.getElementById(button.getAttribute('aria-controls'));
      const row = button.closest('li');
      if (!card || !row.contains(card)) return false;
      const bounds = row.getBoundingClientRect(), detail = card.getBoundingClientRect();
      return detail.width > 0 && detail.height > 0 && detail.top >= button.getBoundingClientRect().bottom - 1 &&
        detail.left >= bounds.left - 1 && detail.right <= bounds.right + 1 && detail.bottom <= bounds.bottom + 1;
    }),'The expanded card must occupy space below the name inside its own result row');
    assert.equal(page.url(),inspectorUrl);
    assert.equal(page.context().pages().length,1);
  }
  const edgeId = 'survey-question--branch-river';
  const edge = product.locator('.react-flow__edge[data-id="' + edgeId + '"]');

  async function focusScenario(id, {singleNode=false}={}) {
    const event = singleNode ? 'workbench:focus-scenario-node' : 'workbench:focus-scenario';
    await product.locator('html[data-scenario-ready="true"]').evaluate((_,{event,id}) =>
      window.dispatchEvent(new CustomEvent(event,{detail:id})),{event,id});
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

  async function hoverPreview(target) {
    const box = await target.boundingBox();
    assert.ok(box && box.width && box.height);
    // The inspector shield receives the mouse above the underlying product element.
    await page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
  }

  async function checkHoveredRow(result) {
    await result.and(hoveredRows).waitFor();
    assert.equal(await hoveredRows.count(),1);
  }

  // A canvas may keep an offscreen node mounted. Check the location before
  // and after the jump, independently of the renderer's culling strategy.
  async function jumpToPart(target, jump) {
    const visible = () => target.evaluateAll(items => items.some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0;
    }));
    await focusScenario('agent');
    assert.equal(await visible(),false,'The target must start outside the preview');
    await jump.click();
    await target.and(product.locator('[data-workbench-area-focused]')).waitFor();
    assert.ok(await visible(),'The highlighted part must return to the preview');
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
  assert.match(await row('node','branch-river').innerText(), /问答节点 · 河岸路线/);
  assert.match(await row('node','branch-river').innerText(), /画布分区 · 对话分支与汇合/);
  const titles = await rows.allTextContents();
  assert.ok(titles.every(text=>text.trim().length>8),'Each result needs a name and an explanation');
  assert.match(await row('node','branch-river').innerText(), /连续树荫/);
  const riverRow = row('node','branch-river');
  const riverTitle = '问答节点 · 河岸路线';
  await riverRow.getByRole('button',{name:'复制「'+riverTitle+'」的名称',exact:true}).click();
  await riverRow.getByRole('status').filter({hasText:'已复制'}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),riverTitle);
  assert.equal(await riverRow.locator('[aria-current="true"]').count(),0,'Copying should leave the row selection alone');
  const resultCount = await rows.count();
  assert.equal(await results.getByRole('link',{name:/说明卡/}).count(),0);
  await openCard(riverRow,riverTitle);
  assert.match(await riverRow.getByRole('link',{name:/说明卡/}).getAttribute('href'), /\?path=%2Fstory%2F/);
  const marketRow = row('node','branch-market');
  const marketTitle = await marketRow.locator('strong').innerText();
  await openCard(marketRow,marketTitle);
  await cardToggle(riverRow,riverTitle,false).waitFor();
  assert.equal(await riverRow.getByRole('heading').count(),0);
  assert.equal(await rows.count(),resultCount);
  await marketRow.getByRole('button',{name:'收起卡片',exact:true}).press('Escape');
  await cardToggle(marketRow,marketTitle,false).and(page.locator(':focus')).waitFor();
  assert.equal(await mode.getAttribute('aria-pressed'),'true');
  console.log('PASS · result names copy, expand inline, switch rows and restore keyboard focus');
  const headerJump = results.getByRole('button',{name:'定位到问答节点顶栏',exact:true});
  await headerJump.first().waitFor();
  assert.deepEqual(await Promise.all(groupObjects.map(card=>card.evaluate(el=>el.style.transform))),before);
  assert.equal(await product.locator('.react-flow__node.selected').count(),0);
  const viewport = product.locator('.react-flow__viewport');
  const overviewTransform = await viewport.evaluate(element=>element.style.transform);
  for (const [result,object] of [
    [row('node','branch-market'),node('branch-market')],
    [row('frame',frameId),node(frameId)],
    [row('edge',edgeId),edge],
  ]) {
    await result.getByRole('button',{name:/^高亮/}).click();
    await result.locator('[aria-current="true"]').waitFor();
    await object.and(product.locator('[data-workbench-area-focused]')).waitFor();
    assert.equal(await viewport.evaluate(element=>element.style.transform),overviewTransform,
      'Selecting a result should preserve the canvas position and zoom');
  }
  const focusedObject = product.locator('[data-workbench-area-focused]');
  await riverRow.getByRole('button',{name:/复制/}).hover();
  await checkHoveredRow(riverRow);
  await node('branch-river').and(focusedObject).waitFor();
  await row('edge',edgeId).locator('[aria-current="true"]').waitFor();
  const painted = product.locator('[data-workbench-outline="selection"]');
  await painted.waitFor();
  const [ring, thumbnail] = await Promise.all([painted.boundingBox(),node('branch-river').boundingBox()]);
  for (const axis of ['x','y','width','height']) assert.ok(Math.abs(ring[axis] - thumbnail[axis]) < 1);
  assert.ok(await painted.evaluate(el =>
    getComputedStyle(el).borderLeftStyle === 'solid' &&
    parseFloat(getComputedStyle(el).borderLeftWidth) * el.getBoundingClientRect().width / el.offsetWidth >= 1.9
  ),'The overview node needs a visible border in screen pixels');
  await hoverPreview(node('branch-river'));
  await riverRow.and(results.locator('[data-area-hover-owner]')).waitFor();
  await hoveredRows.getByRole('button',{name:'高亮编辑名称与摘要按钮',exact:true}).waitFor();
  await riverRow.getByText('当前部件 · 编辑名称与摘要按钮',{exact:true}).waitFor();
  assert.ok(await riverRow.evaluate(item=>{
    const viewport = item.closest('.pi-area-scroll').getBoundingClientRect();
    const title = item.querySelector('strong').getBoundingClientRect();
    const part = item.querySelector('.pi-area-part-name').getBoundingClientRect();
    return title.top >= viewport.top - 1 && part.bottom <= viewport.bottom + 1;
  }),'The overview should show the node name and hovered part together');
  await mode.hover();
  await hoveredRows.waitFor({state:'detached'});
  await edge.and(focusedObject).waitFor();
  assert.equal(await viewport.evaluate(element=>element.style.transform),overviewTransform);
  await jump('node','branch-market');
  assert.notEqual(await viewport.evaluate(element=>element.style.transform),overviewTransform);
  await jump('frame',frameId);
  await jump('edge',edgeId);

  await focusScenario('agent-ready',{singleNode:true});
  const composer = node('agent-ready').locator('.node-question-composer');
  await draw(union([await composer.boundingBox()],1));
  const composerRow = resultNamed('节点提问输入区');
  const input = composer.locator('textarea');
  await hoverPreview(input);
  await checkHoveredRow(resultNamed('问题多行输入框'));
  // The inner field owns its center. Target the actual padding to inspect
  // the frame without accidentally picking its input or command bar.
  const [frameBox, fieldBox] = await Promise.all([composer.boundingBox(), input.boundingBox()]);
  assert.ok(fieldBox.y > frameBox.y + 1);
  await page.mouse.move(frameBox.x + frameBox.width / 2, (frameBox.y + fieldBox.y) / 2);
  await checkHoveredRow(composerRow);
  await composerRow.getByRole('button',{name:'高亮节点提问输入区',exact:true}).click();
  await composer.and(focusedObject).waitFor();
  assert.equal(await row('node','agent-ready').count(),0);

  // A full-node marquee includes the visible content and controls within it.
  await focusScenario('question-reasoning',{singleNode:true});
  const reasoningNode = node('question-reasoning');
  const reasoningToggle = reasoningNode.locator('[data-reasoning-toggle]');
  const highlight = reasoningNode.locator('mark.highlight-mark');
  const reference = reasoningNode.getByRole('link',{name:'[1] 河岸现场记录',exact:true});
  await draw(union([await reasoningNode.boundingBox()]));
  await row('node','question-reasoning').waitFor();
  for (const [title,target] of [
    [/^高亮.*路程短就一定更快吗？/,reasoningNode.locator('[data-conversation-question] p',{hasText:'路程短就一定更快吗？'})],
    [/^高亮段落 · 距离和等候时间都要考虑/,reasoningNode.locator('[data-conversation-answer] p')],
    [/^高亮.*思考过程/,reasoningToggle],
    [/^高亮高亮片段 · 等候时间$/,highlight],
    [/^高亮\[1\] 河岸现场记录链接$/,reference],
  ]) {
    await results.getByRole('button',{name:title}).click();
    await target.and(product.locator('[data-workbench-area-focused]')).waitFor();
  }
  assert.equal(await reasoningToggle.getAttribute('aria-expanded'),'false');
  assert.equal(await results.getByRole('button',{name:/^高亮.*删除高亮/}).count(),0);
  const highlightRow = rows.filter({has:page.getByRole('button',{name:'高亮高亮片段 · 等候时间',exact:true})});
  await mode.hover();
  const restingColor = await highlightRow.evaluate(item=>getComputedStyle(item).backgroundColor);
  const wasOutside = await highlightRow.evaluate(item=>{
    const list = item.closest('.pi-area-scroll');
    const bounds = list.getBoundingClientRect();
    list.scrollTop = 0;
    if (item.getBoundingClientRect().top < bounds.bottom) list.scrollTop = list.scrollHeight;
    const position = item.getBoundingClientRect();
    return position.bottom <= bounds.top || position.top >= bounds.bottom;
  });
  assert.ok(wasOutside,'The nested highlight must start outside the visible portion of the result list');
  const reasoningView = await viewport.evaluate(element=>element.style.transform);
  await hoverPreview(highlight);
  await checkHoveredRow(highlightRow);
  await highlight.and(focusedObject).waitFor();
  assert.notEqual(await highlightRow.evaluate(item=>getComputedStyle(item).backgroundColor),restingColor,
    'The hovered part must visibly highlight its row');
  assert.ok(await highlightRow.evaluate(item=>{
    const list = item.closest('.pi-area-scroll').getBoundingClientRect();
    const position = item.getBoundingClientRect();
    return position.top >= list.top - 1 && position.bottom <= list.bottom + 1;
  }),'Hovering the marked words should reveal their specific row in the long list');
  const toggleRow = rows.filter({has:page.getByRole('button',{name:/^高亮.*思考过程/})});
  await toggleRow.getByRole('button',{name:/定位/}).hover();
  await checkHoveredRow(toggleRow);
  await reasoningToggle.and(focusedObject).waitFor();
  await operate.hover();
  await hoveredRows.waitFor({state:'detached'});
  await reference.and(focusedObject).waitFor();
  assert.equal(await viewport.evaluate(element=>element.style.transform),reasoningView);
  assert.equal(await reasoningToggle.getAttribute('aria-expanded'),'false');
  await draw(union([await highlight.boundingBox()],1));
  await results.getByRole('button',{name:'高亮高亮片段 · 等候时间',exact:true}).waitFor();
  assert.equal(await rows.count(),1,'A marquee around the highlight only includes the marked text');
  assert.equal(await results.locator('[aria-current="true"]').count(),0,'A new marquee clears the previous pinned item');
  await hoverPreview(reference);
  await hoveredRows.waitFor({state:'detached'});
  assert.equal(await focusedObject.count(),0,'Hovering an item outside the new results should leave the preview clear');

  // The ruler is drawn outside the node. Its track and its yellow port have
  // different visible bounds even though they share a component card.
  const ruler = reasoningNode.locator('[data-overview-ruler]');
  const track = ruler.locator('[data-overview-ruler-track]');
  const tick = ruler.locator('[data-overview-ruler-mark]');
  const tickAction = page.getByRole('button',{name:/^高亮.*等候时间/});
  const tickRow = rows.filter({has:tickAction});
  const trackRow = rows.filter({has:page.getByRole('button',{name:/^高亮节点概览标尺/})}).filter({hasNot:tickAction});
  const rulerBounds = union(await Promise.all([ruler.boundingBox(),tick.boundingBox()]));
  await draw(rulerBounds);
  for (const [result,target] of [[trackRow,ruler],[tickRow,tick]]) {
    await result.getByRole('button',{name:/^高亮/}).click();
    await target.and(product.locator('[data-workbench-area-focused]')).waitFor();
  }
  const trackTitle = await trackRow.locator('strong').innerText();
  const trackBox = await track.boundingBox();
  const tickBox = await tick.boundingBox();
  // Leave room for a real marquee gesture while excluding the wider painted tick.
  const lineBounds = union([trackBox],(tickBox.width - trackBox.width) / 4);
  const lineWidth = lineBounds.right - lineBounds.left;
  assert.ok(lineWidth >= 3 && lineWidth < tickBox.width);
  await draw(lineBounds);
  await trackRow.getByRole('button',{name:/^高亮/}).click();
  await ruler.and(product.locator('[data-workbench-area-focused]')).waitFor();
  assert.equal(await tickRow.count(),0,'The painted line fits inside this marquee but the tick does not');
  // Leave room above and below the tick for the minimum marquee height.
  await draw(union([await tick.boundingBox()],3));
  await tickRow.getByRole('button',{name:/^高亮/}).click();
  await tick.and(product.locator('[data-workbench-area-focused]')).waitFor();
  assert.equal(await trackRow.count(),0,'The tick alone must not select the full ruler');
  assert.equal(await row('node','question-reasoning').count(),0);

  const cover = await ruler.evaluateHandle(track=>{
    const box = track.getBoundingClientRect();
    const cover = track.ownerDocument.createElement('button');
    cover.setAttribute('aria-label','遮挡标尺的测试按钮');
    Object.assign(cover.style,{position:'fixed',left:box.x+'px',top:box.y+'px',width:box.width+'px',
      height:box.height+'px',padding:'0',border:'0',background:'white',zIndex:'2147483646'});
    track.ownerDocument.documentElement.append(cover);
    return cover;
  });
  await draw(rulerBounds);
  await results.getByRole('button',{name:/^高亮.*遮挡标尺的测试按钮/}).waitFor();
  assert.equal(await trackRow.count(),0,'An opaque control must cover the painted track');
  assert.equal(await tickRow.count(),0,'An opaque control must cover the tick');
  await cover.evaluate(element=>element.remove());
  await cover.dispose();

  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  const lineBox = await track.boundingBox();
  await page.mouse.click(lineBox.x+lineBox.width/2,lineBox.y+lineBox.height/4);
  await pointDetails.getByRole('heading',{name:trackTitle,exact:true}).waitFor();
  await operate.click();
  await product.locator('[data-workbench-pick-surface]').waitFor({state:'detached'});
  assert.ok(await track.evaluate(line=>{
    const box = line.getBoundingClientRect();
    const hit = line.ownerDocument.elementFromPoint(box.x+box.width/2,box.y+box.height/4);
    return hit?.closest('.react-flow') && !hit.closest('[data-overview-ruler]');
  }),'Normal canvas interaction must pass through the bare ruler line');
  await mode.click();
  await focusScenario('conversation');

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
  await page.mouse.move(view.x+mid.x,view.y+mid.y);
  await checkHoveredRow(row('edge',edgeId));
  await edge.and(focusedObject).waitFor();
  await page.mouse.move(view.x+clear.x,view.y+clear.y);
  await hoveredRows.waitFor({state:'detached'});
  assert.equal(await focusedObject.count(),0,'An empty corner of the edge bounds must not highlight the connection');
  const blank = {left:view.x+view.width/2-22,right:view.x+view.width/2+22,top:view.y+15,bottom:view.y+32};
  await draw(blank,{cancel:true});
  assert.equal(await row('edge',edgeId).count(),1,'Cancel should preserve the last completed region');
  await draw(blank);
  assert.equal(await rows.count(),0);
  const header = node('branch-river').locator('.thought-node-header');
  await draw(union([await header.boundingBox()],1));
  await headerJump.waitFor();
  assert.equal(await row('node','branch-river').count(),0,'A header alone must not select its whole node');
  const headerResult = resultNamed('问答节点顶栏');
  await openCard(headerResult,'问答节点顶栏');
  assert.match(await headerResult.getByRole('link',{name:'查看「问答节点顶栏」的说明卡'}).getAttribute('href'), /parts-canvas--thought-node-header/);
  await cardToggle(headerResult,'问答节点顶栏',true).click();
  await jumpToPart(header,headerJump);
  await focusScenario('conversation');
  const details = node('survey-question').getByRole('button',{name:'节点操作',exact:true});
  await draw(union([await details.boundingBox()],1));
  const detailJump = results.getByRole('button',{name:'定位到顶栏操作区 · 节点操作',exact:true});
  await detailJump.waitFor();
  await jumpToPart(details,detailJump);
  await operate.click();
  assert.equal(await shield.count(),0);

  // A retained marquee, its grips and the graph behind its tinted surface
  // can all be inspected without changing the product selection.
  await results.getByRole('button',{name:'收起框选结果'}).click();
  await focusScenario('conversation');
  const threeNodes = ['survey-question','branch-river','branch-market'].map(node);
  const selectionBounds = union(await Promise.all(threeNodes.map(card=>card.boundingBox())),6);
  await page.mouse.move(selectionBounds.left,selectionBounds.top);
  await page.mouse.down();
  await page.mouse.move(selectionBounds.right,selectionBounds.bottom,{steps:8});
  await page.mouse.up();
  const region = product.locator('[data-selection-region-surface]');
  const memberEdges = product.locator('[data-shape-node-id="survey-question"]');
  const corner = memberEdges.locator('[data-resize-edge="bottom-right"]');
  const rangeGrip = product.locator('[data-selection-region-resize]');
  await rangeGrip.waitFor();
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
  const selectionResult = resultNamed('画布框选区域');
  await openCard(selectionResult,'画布框选区域');
  assert.match(await selectionResult.getByRole('link',{name:'查看「画布框选区域」的说明卡'}).getAttribute('href'),/parts-canvas--selection-region/);
  await selectionResult.getByRole('button',{name:'收起卡片',exact:true}).click();
  assert.equal(await corner.count(),0,'The parked range hides its member handles');
  assert.equal(await results.getByRole('button',{name:'定位到继续编辑框选范围',exact:true}).count(),0);
  await draw(union([await rangeGrip.boundingBox()],1));
  assert.equal(await regionRow.count(),0);
  await results.getByRole('button',{name:'定位到框选范围手柄 · 调整框选范围 · 拖动左上角调整宽高',exact:true}).click();
  await checkOutline(rangeGrip);
  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  const surfaceBox = await region.boundingBox();
  await page.mouse.click(surfaceBox.x+surfaceBox.width/2,surfaceBox.y+1);
  await pointDetails.getByRole('heading',{name:'框选范围手柄 · 调整框选范围 · 拖动上边调整高度',exact:true}).waitFor();
  await checkOutline(product.locator('[data-selection-region-edge="top"]'));
  const covered = await node('branch-river').boundingBox();
  await page.mouse.click(covered.x+covered.width/2,covered.y+covered.height/2);
  await pointDetails.getByRole('heading',{name:'画布框选区域',exact:true}).waitFor();
  await checkOutline(region);
  await operate.click();
  await page.mouse.click(surfaceBox.x+surfaceBox.width/2,surfaceBox.y+1);
  await corner.waitFor();
  assert.equal(await memberEdges.locator('[data-resize-edge]').count(),8);
  assert.equal(await memberEdges.locator('.resize-grip').count(),0);
  await rangeGrip.waitFor();
  await mode.click();
  await shield.waitFor();
  await draw(union([await region.boundingBox()],2));
  await regionRow.click();
  await checkOutline(region);
  await draw(union([await corner.boundingBox()],1));
  assert.equal(await regionRow.count(),0);
  const cornerTitle = '批量调整节点边缘 · 拖动右下角调整宽高';
  await results.getByRole('button',{name:new RegExp('^定位到'+cornerTitle+'(?:（.*）)?$')}).click();
  await checkOutline(corner);
  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  const cornerBox = await corner.boundingBox();
  await page.mouse.click(cornerBox.x+cornerBox.width/2,cornerBox.y+cornerBox.height/2);
  await pointDetails.getByRole('heading',{name:new RegExp('^'+cornerTitle+'(?:（.*）)?$')}).waitFor();
  await checkOutline(corner);
  assert.equal(await product.locator('.react-flow__node.selected').count(),3);
  await operate.click();

  // The selected connection crosses the center of this active range. Its
  // perimeter handles still identify the whole marquee during area inspection.
  await product.locator('[data-selection-target="edges"]').click();
  await product.locator('[data-node-format-close]').click();
  await region.and(product.locator('[data-selection-region-target="edges"]')).waitFor();
  await mode.click();
  await shield.waitFor();
  await draw(union([await region.boundingBox()],2));
  await regionRow.click();
  await checkOutline(region);
  assert.equal(await corner.count(),0);
  assert.equal(await product.locator('[data-selection-region-edge]:visible').count(),8);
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
  assert.match(await resultNamed('更多操作菜单').innerText(),/右侧工具卡位/);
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
  const sourceElement = await source.elementHandle();
  await sourceElement.waitForElementState('stable');
  await draw(union([await sourceElement.boundingBox()]));
  await sourceElement.dispose();
  const component = rows.filter({hasText:'Codex'}).filter({has:page.getByRole('button',{name:/定位/})}).first();
  await component.waitFor();
  assert.equal(await component.getAttribute('data-area-kind'),'component');
  const componentTitle = await component.locator('strong').innerText();
  await openCard(component,componentTitle);
  const sourceCard = component.getByRole('link',{name:/说明卡/});
  await sourceCard.click();
  const cardDialog = page.getByRole('dialog',{name:'组件说明卡',exact:true});
  await cardDialog.frameLocator('iframe').locator('[data-workbench-card="source-row"]').waitFor();
  assert.equal(page.context().pages().length,1,'Opening a result card should keep the same tab');
  await cardDialog.getByRole('button',{name:'返回检查结果',exact:true}).click();
  await cardDialog.waitFor({state:'hidden'});
  await sourceCard.waitFor();
  await component.getByRole('button',{name:'收起卡片',exact:true}).click();
  await cardToggle(component,componentTitle,false).and(page.locator(':focus')).waitFor();
  await component.getByRole('button',{name:/定位/}).click();
  await product.locator('[data-workbench-outline="selection"]').waitFor();
  assert.ok(await source.isVisible());
  assert.equal(await product.locator('[data-agent-model-options]').count(),0);
  await operate.click();
  await source.click();
  const parameters = product.locator('[data-agent-model-options] .agent-options-parameters');
  await parameters.waitFor();
  const effortHeading = parameters.locator('.agent-options-heading');
  const effortSlider = parameters.getByRole('slider',{name:'思考强度',exact:true});
  const initialEffort = await effortSlider.inputValue();
  const effortParts = [
    [effortHeading, '思考强度标题行', '思考强度设置'],
    [effortHeading.getByText('思考强度',{exact:true}), '思考强度标签', '思考强度标题行'],
    [parameters.locator('[data-agent-effort-label]'), '思考强度当前值', '思考强度设置'],
    [effortSlider, '思考强度滑块', '思考强度设置'],
  ];
  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  const hierarchy = pointDetails.getByRole('navigation',{name:'组件层级'});
  const directParent = pointDetails.locator('dl[aria-label="对象归属"] dt').filter({hasText:/^直接上级$/}).locator('+ dd');
  for (const [target,title,parent] of effortParts) {
    const box = await target.boundingBox();
    await page.mouse.click(box.x + box.width/2,box.y + box.height/2);
    await pointDetails.getByRole('heading',{level:2,name:title,exact:true}).waitFor();
    await hierarchy.getByRole('button',{name:title,exact:true,pressed:true}).waitFor();
    assert.equal(await hierarchy.getByRole('button',{name:title,exact:true}).count(),1);
    assert.equal(await directParent.innerText(),parent);
    await checkOutline(target);
  }
  const effortReset = effortHeading.locator('[data-agent-effort-reset]');
  const resetBounds = await effortReset.boundingBox();
  await page.mouse.click(resetBounds.x+resetBounds.width/2,resetBounds.y+resetBounds.height/2);
  await hierarchy.getByRole('button',{name:/恢复默认思考强度按钮$/,pressed:true}).waitFor();
  assert.equal(await directParent.innerText(),'思考强度标题行');
  await hierarchy.getByRole('button',{name:'思考强度标题行',exact:true}).click();
  await checkOutline(effortHeading);
  await mode.click();
  await shield.waitFor();
  const modelPanel = product.locator('[data-model-picker-panel="agent-models"]');
  // Opening the results column resizes the preview and repositions this popup.
  const panelElement = await modelPanel.elementHandle();
  await panelElement.waitForElementState('stable');
  await draw(union([await panelElement.boundingBox()]));
  await panelElement.dispose();
  const panelRow = resultNamed('Agent 模型设置面板');
  await openCard(panelRow,'Agent 模型设置面板');
  const panelLink = panelRow.getByRole('link',{name:/说明卡/});
  assert.equal(new URL(await panelLink.getAttribute('href'),base).searchParams.get('path'),'/story/source-picker--via-source');
  await panelRow.getByRole('button',{name:'收起卡片',exact:true}).click();
  assert.doesNotMatch(await panelRow.innerText(),/直接上级\s*来源选择器/);
  await panelRow.getByRole('button',{name:'高亮Agent 模型设置面板',exact:true}).click();
  await checkOutline(modelPanel);
  const [effortLabel,effortTitle] = effortParts[1];
  const effortLabelRow = rows.filter({has:page.getByRole('button',{name:'高亮'+effortTitle,exact:true})});
  await hoverPreview(effortLabel);
  await checkHoveredRow(effortLabelRow);
  await checkOutline(effortLabel);
  await cardToggle(panelRow,'Agent 模型设置面板',false).hover();
  await checkHoveredRow(panelRow);
  await checkOutline(modelPanel);
  await mode.hover();
  await hoveredRows.waitFor({state:'detached'});
  await checkOutline(modelPanel);
  await results.getByRole('button',{name:'高亮Agent 模型列表',exact:true}).click();
  await checkOutline(modelPanel.locator('[data-draft-model-catalog]'));
  await results.getByRole('button',{name:'高亮Agent 模型参数区',exact:true}).click();
  await checkOutline(parameters);
  await results.getByRole('button',{name:'高亮思考强度设置',exact:true}).click();
  await checkOutline(parameters.locator('[data-agent-effort-field]'));
  for (const [target,title,parent] of effortParts) {
    const item = rows.filter({has:page.getByRole('button',{name:'高亮'+title,exact:true})});
    await item.getByText('直接上级 '+parent,{exact:true}).waitFor();
    await item.getByRole('button',{name:'高亮'+title,exact:true}).click();
    await checkOutline(target);
  }
  assert.equal(await effortSlider.inputValue(),initialEffort,'Inspection must preserve the selected effort');
  await operate.click();
  await results.getByRole('button',{name:'收起框选结果'}).click();

  await page.setViewportSize({width:390,height:844});
  await scenes.selectOption('canvas');
  await product.locator('[data-inspector-product="canvas"]').waitFor();
  await product.locator('html[data-scenario-ready="true"]').waitFor();
  await mode.click();
  await shield.waitFor();
  // In the full overview the first node is underneath the product's tool
  // palette at this width. Reveal this group before boxing its visible node.
  await focusScenario('conversation');
  // Sample-loading notifications can cover the whole narrow canvas.
  await product.locator('[data-toaster] > *').first().waitFor({state:'hidden'});
  await draw(union([await node('survey-question').boundingBox()]));
  const narrowRow = row('node','survey-question');
  const narrowTitle = await narrowRow.locator('strong').innerText();
  await openCard(narrowRow,narrowTitle);
  const closeNarrowCard = narrowRow.getByRole('button',{name:'收起卡片',exact:true});
  const closeBounds = await closeNarrowCard.boundingBox();
  assert.ok(closeBounds && closeBounds.x >= 0 && closeBounds.x + closeBounds.width <= 390,
    'The inline card can be closed at a narrow viewport width');
  await closeNarrowCard.click();
  await jump('node','survey-question');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors,[]);
  console.log('PASS · linked hover, object jumps, selection borders, nested catalog card, portal and narrow layout');
} finally {
  await browser.close();
}
