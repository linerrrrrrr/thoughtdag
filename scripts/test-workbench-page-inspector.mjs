import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { checkWorkbenchModelService } from './check-workbench-model-service.mjs';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({executablePath});
try {
  const context = await browser.newContext({viewport:{width:1500,height:920},locale:'zh-CN',reducedMotion:'reduce'});
  // Keep the inspected frame stable across gestures on a live dev server.
  // Storybook's manager channel still handles story navigation and state.
  await context.routeWebSocket(url => url.host === base.host && url.pathname === '/' && url.searchParams.has('token'), () => {});
  const liveRequests = [];
  await context.route('**/*',route=>{
    const url = new URL(route.request().url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== base.origin || /^\/(api\/|__thoughtdag_)/.test(url.pathname))) {
      liveRequests.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(new URL('?path=/story/component-directory--all',base).href);
  const outer = page.frameLocator('#storybook-preview-iframe');
  await outer.locator('[data-workbench-directory]').waitFor();
  const showDirectory = page.getByRole('button',{name:'Show sidebar',exact:true});
  await showDirectory.click();
  const globalCanvas = page.getByRole('link',{name:'全局画布',exact:true});
  await globalCanvas.waitFor();
  const [search,entry,directory] = await Promise.all([
    page.getByPlaceholder('Find components').boundingBox(),globalCanvas.boundingBox(),
    page.getByText('目录',{exact:true}).boundingBox(),
  ]);
  assert.ok(search && entry && directory && search.y+search.height <= entry.y && entry.y+entry.height <= directory.y,
    'Global canvas belongs between the sidebar search and the directory');
  await globalCanvas.click();
  await page.waitForURL(url=>url.searchParams.get('path')==='/story/page-inspector--inspect');
  await showDirectory.waitFor();
  const product = outer.frameLocator('.pi-stage > iframe');
  const details = outer.getByRole('complementary',{name:'组件详情'});
  const hierarchy = details.getByRole('navigation',{name:'组件层级'});
  const pick = outer.getByRole('button',{name:'点选组件',exact:true});
  const operate = outer.getByRole('button',{name:'操作页面',exact:true});
  const scenes = outer.getByRole('combobox',{name:'选择页面'});
  const readyCanvas = product.locator('html[data-scenario-ready="true"]');
  const focusGroup = id => readyCanvas.evaluate((_,id) => window.dispatchEvent(new CustomEvent('workbench:focus-scenario',{detail:id})),id);
  const focusNode = id => readyCanvas.evaluate((_,id) => window.dispatchEvent(new CustomEvent('workbench:focus-scenario-node',{detail:id})),id);
  const node = id => product.locator(`.react-flow__node[data-id="${id}"]`);
  // The picker deliberately shields the product from the click. Hit the actual
  // screen coordinate, as a user does, instead of dispatching a synthetic event.
  async function pointAt(locator, fraction=0.5, surface=product) {
    await locator.waitFor();
    await surface.locator('[data-workbench-pick-surface]').waitFor();
    const box = await locator.boundingBox();
    assert.ok(box && box.width && box.height);
    await page.mouse.click(box.x + fraction * box.width,box.y + box.height/2);
  }
  // React Flow renders only the visible part of the canvas. A group jump
  // succeeds when its real anchor is inside the viewport and the camera settles.
  async function inView(locator) {
    await locator.waitFor({state:'attached',timeout:10000}).catch(async error=>{
      const visible = await product.locator('.react-flow__node').evaluateAll(cards=>cards.map(card=>card.dataset.id));
      const text = (await product.locator('body').innerText()).slice(-1700);
      throw new Error(`Canvas failed to locate an anchor. Rendered: ${visible.join(', ')}. Page: ${text}. Errors: ${errors.join(', ')}`,{cause:error});
    });
    await locator.evaluate(el => new Promise((resolve,reject) => {
      const end = performance.now() + 6000;
      let previous = '', stableSince = 0;
      function check() {
        const {x,y,width,height} = el.getBoundingClientRect();
        const cx = x + width/2, cy = y + Math.min(40,height/2);
        const key = [x,y,width,height].join(',');
        if (key !== previous) { previous = key; stableSince = performance.now(); }
        if (width && height && cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight &&
            performance.now() - stableSince >= 100) resolve();
        else if (performance.now() >= end) reject(new Error('Canvas anchor is outside the active viewport: ' + el.dataset.id));
        else requestAnimationFrame(check);
      }
      check();
    }));
  }
  // Use a free spot on the drag handle. Its buttons, resize handles and the
  // metadata editor correctly consume the pointer for their own interactions.
  async function dragPoint(card) {
    const header = card.locator('[data-node-details-header]').first();
    const offset = await header.evaluate(el => {
      const rect = el.getBoundingClientRect();
      for (let y = 2; y < rect.height; y+=2) for (let x = 3; x < rect.width; x+=4) {
        const hit = document.elementFromPoint(rect.x+x,rect.y+y);
        if (hit && el.contains(hit) && !hit.closest('button,input,textarea,.nodrag')) return {x,y};
      }
      throw new Error('No unobstructed node drag handle');
    });
    const rect = await header.boundingBox();
    return {x:rect.x+offset.x,y:rect.y+offset.y};
  }
  const survey = node('survey-question');
  const renderedPosition = () => survey.evaluate(el=>el.style.transform);
  const rightClickHeader = async card => {
    const pos = await dragPoint(card);
    await page.mouse.click(pos.x,pos.y,{button:'right'});
    await product.locator('[data-rename-node]').waitFor();
  };
  const newTitle = '移动后保存的观察问题';
  async function verifyTitle(expected) {
    await rightClickHeader(survey);
    await product.locator('[data-rename-node]').click();
    const field = product.locator('[data-node-rename]');
    assert.equal(await field.inputValue(),expected);
    await field.press('Escape');
  }
  assert.equal(await scenes.inputValue(),'canvas');
  assert.equal(await operate.getAttribute('aria-pressed'),'true');
  const toolbar = outer.locator('.pi-toolbar');
  assert.deepEqual(await toolbar.getByRole('combobox').evaluateAll(fields=>fields.map(field=>field.getAttribute('aria-label'))),
    ['选择页面','API 回答服务']);
  assert.equal(await toolbar.getByRole('link',{name:'组件目录'}).count(),0);
  assert.equal(await toolbar.getByRole('heading',{name:'全局画布'}).count(),0);
  assert.equal(await toolbar.getByRole('button',{name:'重新定位'}).count(),0);
  await readyCanvas.waitFor();
  await inView(survey);
  await inView(node('source-first'));
  const nodes = product.locator('.react-flow__node');
  const overviewIds = await nodes.evaluateAll(cards=>cards.map(card=>card.dataset.id).sort());
  assert.ok(overviewIds.filter(id=>id.startsWith('scenario-frame-')).length >= 8);
  assert.ok(overviewIds.filter(id=>!id.startsWith('scenario-frame-')).length >= 30);
  // The full overview exposes the header and the body as distinct surfaces.
  // Hover and commit must agree even when several elements share a React owner.
  const river = node('branch-river');
  const riverHeader = river.locator('[data-node-details-header]');
  const readRiver = riverHeader.locator('[data-node-details]');
  async function checkOutline(state,target) {
    const outline = product.locator(`[data-workbench-outline="${state}"]`);
    await outline.waitFor();
    const [actual,expected] = await Promise.all([outline.boundingBox(),target.boundingBox()]);
    for (const key of ['x','y','width','height']) {
      assert.ok(Math.abs(actual[key]-expected[key])<1,`${state} ${key}: ${actual[key]} vs ${expected[key]}`);
    }
  }
  async function pickSurface(target,fractionX,title,point) {
    const box = await target.boundingBox();
    const x=point?.x ?? box.x+box.width*fractionX, y=point?.y ?? box.y+box.height/2;
    await page.mouse.move(x,y);
    await checkOutline('hover',target);
    await page.mouse.click(x,y);
    await details.getByRole('heading',{name:title,exact:true}).waitFor();
    await checkOutline('selection',target);
  }
  await focusGroup('conversation');
  await inView(riverHeader);
  const riverBox = await river.boundingBox();
  await page.mouse.move(riverBox.x - 20, riverBox.y - 20);
  await page.mouse.down();
  await page.mouse.move(riverBox.x + riverBox.width + 20, riverBox.y + riverBox.height + 20, {steps: 10});
  await page.mouse.up();
  const region = product.locator('[data-selection-region-surface]');
  await region.waitFor();
  const headerPoint = await dragPoint(river);
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  const box = await region.boundingBox();
  await pickSurface(region, 0.5, '画布框选区域', {x: box.x + box.width / 2, y: box.y + 0.5});
  assert.match(await details.getByRole('link',{name:'打开「画布框选区域」的目录样例'}).getAttribute('href'), /parts-canvas--selection-region/);
  await pickSurface(region, 0.5, '画布框选区域', {x: box.x + box.width / 2, y: box.y + 8});
  await pickSurface(product.locator('[data-selection-region-resize] .resize-grip'),0.5,'框选范围手柄');
  await page.mouse.move(box.x + box.width / 2, box.y - 8);
  await checkOutline('hover', product.locator('.react-flow__pane'));
  await pickSurface(riverHeader,0.05,'问答节点顶栏',headerPoint);
  assert.match(await details.getByRole('link',{name:'打开「问答节点顶栏」的目录样例'}).getAttribute('href'),/parts-canvas--thought-node-header/);
  await hierarchy.getByRole('button',{name:'问答节点',exact:true}).click();
  await details.getByRole('heading',{name:'问答节点',exact:true}).waitFor();
  await checkOutline('selection',river.locator('[data-node-overview-surface]'));
  await pickSurface(riverHeader.getByText('API 聊天',{exact:true}),0.5,'节点执行方式标记');
  await pickSurface(readRiver,0.5,'节点阅读入口');
  assert.equal(await region.count(),1);
  assert.deepEqual(await product.locator('.react-flow__node.selected').evaluateAll(nodes=>nodes.map(node=>node.dataset.id)),['branch-river']);
  assert.equal(await river.count(),1);
  assert.equal(await product.locator('[data-focus-panel]').count(),0);
  console.log('PASS · conversation header, execution badge and reading entry resolve to their component cards without activating them');
  for (const [action,theme] of [['切换为深色','dark'],['切换为浅色','light']]) {
    await page.getByRole('button',{name:new RegExp(action + '$')}).click();
    await outer.locator(`html[data-theme="${theme}"]`).waitFor();
    await product.locator(`html[data-theme="${theme}"]`).waitFor();
    await details.getByRole('heading',{name:'节点阅读入口',exact:true}).waitFor();
    assert.equal(await pick.getAttribute('aria-pressed'),'true');
    assert.equal(await region.count(),1);
  }
  console.log('PASS · single-click theme changes preserve the inspected selection in both directions');
  await details.getByRole('button',{name:'收起详情'}).click();
  const properties = product.locator('[data-selection-properties]');
  const header = properties.locator(':scope > header');
  // Hit the exposed header next to its controls, as in a real raw-element pick.
  const offset = await header.evaluate(el => {
    const rect = el.getBoundingClientRect();
    for (let y=rect.height-1; y>0; y-=2) for (let x=rect.width-1; x>0; x-=2) {
      const hit = document.elementsFromPoint(rect.x+x,rect.y+y).find(item=>!item.closest('[data-workbench-pick-surface]'));
      if (hit === el) return {x,y};
    }
    throw new Error('The selection panel header has no exposed surface');
  });
  const headerBox = await header.boundingBox();
  const hitX = headerBox.x+offset.x, hitY = headerBox.y+offset.y;
  await page.mouse.move(hitX,hitY);
  const dockLabel = product.locator('[data-workbench-dock-label]');
  await dockLabel.waitFor();
  assert.equal(await dockLabel.textContent(),'右侧工具卡位 › 选区属性面板');
  await page.mouse.click(hitX,hitY);
  await hierarchy.getByRole('button',{name:'命中元素 <header>',pressed:true}).waitFor();
  const location = details.getByRole('definition').filter({hasText:'右侧工具卡位'});
  await location.waitFor();
  const sampleLink = details.getByRole('link',{name:'打开「选区属性面板」的目录样例'});
  const [sampleTab] = await Promise.all([page.waitForEvent('popup'),sampleLink.click()]);
  await sampleTab.frameLocator('#storybook-preview-iframe').locator('[data-workbench-card="SelectionInspector"]').waitFor();
  await sampleTab.close();
  async function checkPosition(target) {
    const {x,y,width,height} = await target.evaluate(el=>{
      const {x,y,width,height} = el.getBoundingClientRect();
      return {x:Math.round(x),y:Math.round(y),width:Math.round(width),height:Math.round(height)};
    });
    await details.getByText('左 '+x+' px · 上 '+y+' px',{exact:true}).waitFor();
    await details.getByText(width+' × '+height+' px',{exact:true}).waitFor();
  }
  await checkPosition(header);
  await hierarchy.getByRole('button',{name:'选区属性面板',exact:true}).click();
  await checkPosition(properties);
  await page.setViewportSize({width:1370,height:890});
  await checkPosition(properties);
  await hierarchy.getByRole('button',{name:'推进版工作区',exact:true}).click();
  assert.equal(await location.count(),0);
  await details.getByRole('link',{name:'打开「推进版工作区」的目录样例'}).waitFor();
  await page.setViewportSize({width:1500,height:920});
  console.log('PASS · collapsed catalog navigation, raw-element story link, dock label and live viewport bounds');
  await operate.click();
  await focusGroup('conversation');
  await inView(river);
  const riverHit = await dragPoint(river);
  await page.mouse.click(riverHit.x,riverHit.y);
  const parked = product.locator('[data-selection-region-mode="inactive"]');
  await parked.locator('[data-selection-region-resume]').waitFor();
  await river.and(product.locator('.selected')).waitFor();
  assert.equal(await product.locator('.react-flow__node.selected').count(),1,'Clicking the node inside its editing marquee selects the node itself');
  const marketHit = await dragPoint(node('branch-market'));
  await page.keyboard.down('Control');
  await page.mouse.click(marketHit.x,marketHit.y);
  await page.keyboard.up('Control');
  const groupRegion = product.locator('[data-selection-resizer]');
  await groupRegion.waitFor();
  assert.equal(await region.count(),2,'The parked marquee and current group are distinct canvas surfaces');
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  const oldBox = await parked.boundingBox(), groupBox = await groupRegion.boundingBox();
  await pickSurface(parked,0.5,'画布框选区域',{x:oldBox.x+oldBox.width/2,y:oldBox.y+1});
  const overlap = {x:groupBox.x+groupBox.width/2,y:groupBox.y+1};
  assert.ok(overlap.x > oldBox.x && overlap.x < oldBox.x+oldBox.width && overlap.y > oldBox.y && overlap.y < oldBox.y+oldBox.height);
  await pickSurface(groupRegion,0.5,'画布框选区域',overlap);
  assert.equal(await parked.getAttribute('data-selection-region-mode'),'inactive');
  console.log('PASS · inspector resolves the resume border and the overlapping independent group without activating either');
  await operate.click();
  await inView(survey);
  const initialPosition = await renderedPosition();
  const start = await dragPoint(survey);
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(start.x+50,start.y+35,{steps:10});
  await page.mouse.up();
  const moved = await renderedPosition();
  assert.notEqual(moved,initialPosition,'Dragging a node must update its canvas coordinates');
  await rightClickHeader(survey);
  await product.locator('[data-rename-node]').click();
  const name = product.locator('[data-node-rename]');
  await name.fill(newTitle);
  await name.press('Enter');
  await pick.click();
  await pointAt(survey.locator('[data-node-details-header]').first());
  await details.waitFor();
  assert.ok(await hierarchy.getByRole('button').count() >= 3);
  await operate.click();
  assert.equal(await renderedPosition(),moved);
  await rightClickHeader(survey);
  await product.locator('[data-selection-menu]').getByRole('button',{name:'查看详情',exact:true}).click();
  await product.locator('[data-focus-panel]').waitFor();
  await product.locator('[data-node-details-close]').click();
  await product.locator('[data-focus-panel]').waitFor({state:'hidden'});

  const palette = product.locator('[data-content-palette]');
  const existing = await nodes.evaluateAll(elements=>elements.map(el=>el.getAttribute('data-id')));
  await palette.getByRole('button',{name:/^新建便笺/}).click();
  const newNote = product.locator('.react-flow__node' + existing.map(id=>`:not([data-id="${id}"])`).join(''));
  await newNote.waitFor();
  const createdId = await newNote.getAttribute('data-id');
  await newNote.locator('.drag-handle').first().click({button:'right'});
  await product.locator('[data-selection-menu]').getByRole('button',{name:'删除',exact:true}).click();
  await product.getByRole('alertdialog').getByRole('button',{name:'删除',exact:true}).click();
  await node(createdId).waitFor({state:'detached'});

  for (const kind of ['confirm','select','input','editor','form']) {
    const id = 'approval-' + kind;
    await focusNode(id);
    const card = node(id);
    await inView(card);
    assert.ok((await card.locator('[data-canvas-question-editor]').inputValue()).trim(),'Each approval sample must be ready to send');
    await card.locator('[data-ask-submit]').click();
    const request = card.locator(`[data-approval-card][data-question-kind="${kind}"]`);
    await request.waitFor();
    if (kind==='confirm') await request.locator('[data-approval-allow]').click();
    else if (kind==='select') await request.locator('[data-question-option="河岸"]').click();
    else {
      if (kind==='form') {
        await request.getByRole('radio',{name:'河岸'}).click();
        await request.getByRole('checkbox',{name:'有风'}).click();
      } else await request.locator('[data-question-input]').fill(kind==='input' ? '午后' : '桥头有连续树荫。');
      await request.locator('[data-question-submit]').click();
    }
    await request.waitFor({state:'detached'});
    await card.locator('[data-node-details]').click();
    const panel = product.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
    await panel.locator('[data-decisions-toggle]').click();
    await panel.locator('[data-approval-records] li').first().waitFor();
    await panel.locator('[data-node-details-close]').click();
  }
  await focusNode('context-distilled');
  await inView(node('context-distilled'));
  await focusGroup('all');
  await inView(survey);
  await inView(node('source-first'));
  const rendered = await nodes.evaluateAll(elements=>elements.map(el=>el.dataset.id).sort());
  assert.deepEqual(rendered,overviewIds,'The overview should still contain all sample nodes and groups');
  assert.ok(await product.locator('.react-flow__edge').count() >= 10,'The overview must contain connected cases');
  await focusGroup('conversation');
  await inView(survey);
  await page.reload();
  await focusGroup('conversation');
  await inView(survey);
  assert.equal(await renderedPosition(),moved,'Refreshing must keep edited geometry');
  await verifyTitle(newTitle);

  await scenes.selectOption('template');
  const template = node('p-q').locator('[data-node-paradigm]');
  await template.waitFor();
  const step = template.locator('input');
  if (!await step.isVisible()) await template.locator('[data-node-overview]').dblclick();
  await step.waitFor();
  assert.ok(await step.isEditable());
  await scenes.selectOption('run');
  const human = product.locator('.human-node [data-canvas-question-editor]').first();
  await human.waitFor();
  assert.ok(await human.isEditable());
  await scenes.selectOption('home');
  await product.locator('[data-landing-page]').waitFor();
  await pick.click();
  await pointAt(product.locator('[data-node-execution-option="codex"]'));
  await details.getByRole('heading',{name:'来源选择器',exact:true}).waitFor();
  assert.equal(await product.locator('[data-draft-model-source]').count(),0);
  await operate.click();
  await product.locator('[data-node-execution-option="codex"]').click();
  const row = product.locator('[data-draft-model-source="agent/Codex"]');
  await row.waitFor();
  await pick.click();
  await pointAt(row,0.72);
  await details.getByRole('heading',{name:'来源选项行',exact:true}).waitFor();
  assert.ok(await row.isVisible());
  assert.ok(!(await product.locator('[data-agent-model-options]').count()));
  const sourceCard = details.getByRole('link',{name:'打开「来源选项行」的目录样例'});
  const [sourceTab] = await Promise.all([page.waitForEvent('popup'),sourceCard.click()]);
  await sourceTab.frameLocator('#storybook-preview-iframe').locator('[data-workbench-card="source-row"]').waitFor();
  await sourceTab.close();
  await details.getByText('var(--radius-control)',{exact:true}).waitFor();
  await hierarchy.getByRole('button',{name:'来源选择器',exact:true}).click();
  await details.getByRole('heading',{name:'来源选择器',exact:true}).waitFor();
  await hierarchy.getByRole('button',{name:/命中元素/}).click();
  assert.deepEqual(await details.locator('.pi-values dt').allTextContents(),['字号','行高','圆角']);
  await operate.click();
  await row.click();
  await product.locator('[data-agent-model-options]').waitFor();
  await pick.click();
  await pointAt(product.locator('[data-agent-model-options] .agent-options-model').first());
  assert.ok(await hierarchy.getByRole('button',{name:'模型设置',exact:true}).count());

  await scenes.selectOption('canvas');
  await focusGroup('conversation');
  await inView(survey);
  await verifyTitle(newTitle);
  const reset = outer.getByRole('button',{name:'还原样例',exact:true});
  const confirmation = product.getByRole('alertdialog');
  await reset.click();
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await inView(survey);
  assert.equal(await renderedPosition(),moved);
  await reset.click();
  await confirmation.getByRole('button',{name:'还原',exact:true}).click();
  await product.locator(`.react-flow__node[data-id="survey-question"][style*="${initialPosition}"]`).waitFor();
  await inView(survey);
  assert.equal(await renderedPosition(),initialPosition);
  await scenes.selectOption('settings');
  const section = product.locator('[data-settings-section="nodes"]');
  await section.waitFor();
  await pick.click();
  await pointAt(section);
  await details.waitFor();
  assert.ok(!(await section.getAttribute('aria-current')));
  await hierarchy.getByRole('button',{name:'设置分类导航',exact:true}).waitFor();
  await operate.click();
  await section.click();
  assert.equal(await section.getAttribute('aria-current'),'page');

  await page.setViewportSize({width:375,height:812});
  await page.goto(new URL('iframe.html?id=page-inspector--inspect&viewMode=story&globals=theme:dark',base).href);
  const narrow = page.frameLocator('.pi-stage > iframe');
  await narrow.locator('.react-flow__viewport').waitFor();
  assert.equal(await narrow.locator('html').getAttribute('data-theme'),'dark');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('combobox',{name:'选择页面'}).selectOption('home');
  await narrow.locator('[data-landing-page]').waitFor();
  await page.getByRole('button',{name:'点选组件',exact:true}).click();
  await pointAt(narrow.locator('[data-node-execution-option="codex"]'),0.5,narrow);
  await page.getByRole('complementary',{name:'组件详情'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('button',{name:'收起详情'}).click();
  assert.equal(await page.locator('.pi-details').count(),0);
  await page.getByRole('button',{name:'操作页面',exact:true}).click();
  const question = narrow.locator('[data-landing-page] textarea');
  await question.fill('这个画布如何保存观察？');
  await question.press('Enter');
  await narrow.locator('.react-flow__node').first().waitFor();
  await narrow.getByText(/本地演示回答/).first().waitFor();
  await page.goto(new URL('?path=/story/component-directory--all',base).href);
  await outer.locator('[data-workbench-directory]').waitFor();
  const mobileMenu = page.getByRole('button',{name:'Open navigation menu',exact:true});
  await mobileMenu.click();
  const drawer = page.getByRole('dialog',{name:'Menu',exact:true});
  await drawer.getByRole('link',{name:'全局画布',exact:true}).click();
  await outer.locator('[data-page-inspector]').waitFor();
  await drawer.waitFor({state:'hidden'});
  assert.equal(await mobileMenu.getAttribute('aria-expanded'),'false');
  await page.setViewportSize({width:1500,height:920});
  await showDirectory.waitFor();
  assert.deepEqual(errors,[]);
  assert.deepEqual(liveRequests,[]);
  await checkWorkbenchModelService(browser,base);
  console.log('PASS · operational scenario canvas, group coverage, drag, add/delete, edit persistence, project modes, safe inspection, offline operation and narrow dark layout');
} finally { await browser.close(); }
