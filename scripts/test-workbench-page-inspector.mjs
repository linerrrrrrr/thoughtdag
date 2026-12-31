import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { checkWorkbenchModelService } from './check-workbench-model-service.mjs';
import { checkWorkbenchCanvasFiles } from './check-workbench-canvas-files.mjs';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({executablePath});
try {
  const context = await browser.newContext({viewport:{width:1500,height:920},locale:'zh-CN',reducedMotion:'reduce'});
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:base.origin});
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
  await showDirectory.click();
  await globalCanvas.click();
  await showDirectory.waitFor();
  await showDirectory.click();
  const sidebarHandle = page.getByRole('separator',{name:'Sidebar resize handle'});
  const initialWidth = Number(await sidebarHandle.getAttribute('aria-valuenow'));
  const handleBox = await sidebarHandle.boundingBox();
  assert.ok(handleBox);
  const nextWidth = initialWidth + 60;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(nextWidth, handleBox.y + 80, {steps:8});
  await page.mouse.up();
  const atWidth = width => page.waitForFunction(expected =>
    document.querySelector('#storybook-preview-iframe')?.getBoundingClientRect().left === expected, width);
  await atWidth(nextWidth);
  await sidebarHandle.press('Shift+ArrowLeft');
  await atWidth(nextWidth - 50);
  await sidebarHandle.press('ArrowLeft');
  await atWidth(initialWidth);
  const canvasItem = page.locator('[data-item-id="page-inspector--inspect"]');
  await canvasItem.hover();
  await canvasItem.getByRole('button',{name:'Open context menu',exact:true}).click();
  assert.equal(await showDirectory.isVisible(),false,'The item menu keeps the sidebar open');
  await page.keyboard.press('Escape');
  await globalCanvas.click();
  await showDirectory.waitFor();
  await showDirectory.click();
  const explorer = page.locator('#storybook-explorer-menu');
  await explorer.focus();
  await page.keyboard.press('Enter');
  await showDirectory.waitFor();
  await page.waitForFunction(()=>document.activeElement?.id === 'storybook-show-sidebar');

  await showDirectory.click();
  const catalogSearch = page.getByPlaceholder('Find components');
  await catalogSearch.fill('全局画布');
  const canvasResult = page.locator('[role="option"][data-id="page-inspector--inspect"]');
  await canvasResult.click();
  await showDirectory.waitFor();
  await showDirectory.click();
  await catalogSearch.fill('全局画布');
  await canvasResult.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await showDirectory.waitFor();

  await showDirectory.click();
  const directoryGroup = page.locator('[data-nodetype="component"] > button').filter({hasText:'全部组件'});
  if (await directoryGroup.getAttribute('aria-expanded') === 'true') await directoryGroup.click();
  assert.equal(await showDirectory.isVisible(),false,'Collapsing a directory group keeps the sidebar open');
  await directoryGroup.click();
  await page.waitForURL(url=>url.searchParams.get('path')==='/story/component-directory--all');
  await outer.locator('[data-workbench-directory]').waitFor();
  await showDirectory.waitFor();
  await showDirectory.click();
  await directoryGroup.click();
  assert.equal(await showDirectory.isVisible(),false,'Collapsing the active group keeps the sidebar open');
  await directoryGroup.click();
  await showDirectory.waitFor();
  await showDirectory.click();
  await globalCanvas.click();
  await page.waitForURL(url=>url.searchParams.get('path')==='/story/page-inspector--inspect');
  await showDirectory.waitFor();
  const product = outer.frameLocator('.pi-stage > iframe');
  const details = outer.getByRole('complementary',{name:'组件详情'});
  const cardDialog = outer.getByRole('dialog',{name:'组件说明卡',exact:true});
  const hierarchy = details.getByRole('navigation',{name:'组件层级'});
  const related = details.getByRole('navigation',{name:'关联组件'});
  const children = details.getByRole('navigation',{name:'直接下级'});
  const returnToPick = details.getByRole('button',{name:'返回最初点选的对象',exact:true});
  const parentObject = details.locator('dl[aria-label="对象归属"] dt').filter({hasText:/^直接上级$/}).locator('+ dd');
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
  // A cold Storybook server transforms all scenario modules before mounting the canvas.
  await readyCanvas.waitFor({ timeout: 90_000 });
  await inView(survey);
  await inView(node('source-first'));
  const nodes = product.locator('.react-flow__node');
  const overviewIds = await nodes.evaluateAll(cards=>cards.map(card=>card.dataset.id).sort());
  assert.ok(overviewIds.filter(id=>id.startsWith('scenario-frame-')).length >= 8);
  assert.ok(overviewIds.filter(id=>!id.startsWith('scenario-frame-')).length >= 30);
  const desktopViewport = page.viewportSize();
  await page.setViewportSize({width:1440,height:1400});
  await focusGroup('all');
  await inView(survey);
  async function annotationMetrics(title) {
    const label = product.getByRole('button',{name:title,exact:true});
    await inView(label);
    return label.evaluate(button => new Promise((resolve, reject) => {
      // The viewport can settle before React Flow recomputes the label's route.
      const deadline = performance.now() + 2500;
      const sample = () => {
        const rect = button.getBoundingClientRect();
        for (const x of [.08,.5,.92]) for (const y of [.15,.5,.85]) {
          const hit = document.elementFromPoint(rect.left + rect.width * x,rect.top + rect.height * y);
          if (button.contains(hit)) continue;
          if (performance.now() < deadline) requestAnimationFrame(sample);
          else reject(new Error(`Edge annotation "${button.textContent}" is covered at (${x}, ${y}) by ${hit?.closest('[data-id]')?.dataset.id ?? hit?.tagName}`));
          return;
        }
        const viewport = button.closest('.react-flow__viewport');
        const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a;
        resolve({width:rect.width,height:rect.height,zoom});
      };
      sample();
    }));
  }
  const labeledGroups = [['conversation','遮荫记录'],['material','网页引用']];
  const overviewLabels = await Promise.all(labeledGroups.map(([,title])=>annotationMetrics(title)));
  for (const [index,[group,title]] of labeledGroups.entries()) {
    await focusGroup(group);
    const detail = await annotationMetrics(title);
    const overview = overviewLabels[index];
    assert.ok(overview.zoom < detail.zoom);
    const ratio = Math.min(overview.zoom,1) / Math.min(detail.zoom,1);
    for (const dimension of ['width','height']) {
      assert.ok(Math.abs(overview[dimension] - detail[dimension] * ratio) < 1,
        `Edge annotation "${title}" ${dimension} follows its route in the full overview`);
    }
  }
  await page.setViewportSize(desktopViewport);
  await focusGroup('all');
  await inView(survey);
  console.log('PASS · both edge annotations remain fully exposed and shrink in the canvas overview');
  // The full overview exposes the header and the body as distinct surfaces.
  // Hover and commit must agree even when several elements share a React owner.
  const river = node('branch-river');
  const riverHeader = river.locator('[data-node-details-header]');
  const riverActions = riverHeader.locator('[data-node-header-menu]');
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
  const comparison = product.locator('[data-graph-edge="branch-river--branch-market"]');
  await comparison.waitFor({state:'attached'});
  assert.equal(await comparison.getAttribute('data-edge-purpose'),'association');
  assert.equal(await comparison.locator('[data-edge-direction]').count(),0);
  const annotation = product.getByRole('button',{name:'遮荫记录',exact:true});
  await pick.click();
  await pointAt(annotation);
  await details.getByRole('heading',{name:'连线标注 · 遮荫记录',exact:true}).waitFor();
  await checkOutline('selection',annotation);
  assert.equal(await parentObject.innerText(),'续接上文连线 · 遮荫记录');
  await hierarchy.getByRole('button',{name:'续接上文连线 · 遮荫记录',exact:true}).click();
  await product.locator('[data-graph-edge][data-workbench-edge-selection]').waitFor();
  await children.getByRole('button',{name:'连线方向箭头',exact:true}).waitFor();
  await children.getByRole('button',{name:'连线标注 · 遮荫记录',exact:true}).click();
  await checkOutline('selection',annotation);
  await operate.click();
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
  await pickSurface(product.locator('[data-selection-region-edge="top"]'), 0.3, '框选范围手柄 · 调整框选范围 · 拖动上边调整高度');
  await pickSurface(region, 0.5, '画布框选区域', {x: box.x + box.width / 2, y: box.y + 8});
  assert.match(await details.getByRole('link',{name:'查看「画布框选区域」的说明卡'}).getAttribute('href'), /parts-canvas--selection-region/);
  await pickSurface(product.locator('[data-selection-region-edge="top-left"]'),0.5,'框选范围手柄 · 调整框选范围 · 拖动左上角调整宽高');
  await page.mouse.move(box.x + box.width / 2, box.y - 8);
  const groupFrame = node('scenario-frame-conversation').locator('[data-frame-node]');
  const frameBounds = await groupFrame.boundingBox();
  const outsideX = box.x + box.width / 2, outsideY = box.y - 8;
  const overFrame = outsideX >= frameBounds.x && outsideX < frameBounds.x + frameBounds.width &&
    outsideY >= frameBounds.y && outsideY < frameBounds.y + frameBounds.height;
  await checkOutline('hover', overFrame ? groupFrame : product.locator('.react-flow__pane'));
  await pickSurface(riverHeader,0.05,'问答节点顶栏',headerPoint);
  assert.match(await details.getByRole('link',{name:'查看「问答节点顶栏」的说明卡'}).getAttribute('href'),/parts-canvas--thought-node-header/);
  await hierarchy.getByRole('button',{name:'问答节点 · 河岸路线',exact:true}).click();
  await details.getByRole('heading',{name:'问答节点 · 河岸路线',exact:true}).waitFor();
  assert.equal(await parentObject.innerText(),'画布分区 · 对话分支与汇合');
  await checkOutline('selection',river.locator('[data-node-overview-surface]'));
  const badge = riverHeader.locator('[data-node-execution-kind="api"]');
  assert.equal(await badge.getAttribute('data-execution-mode'), 'Chat');
  await pickSurface(badge,0.5,'节点执行方式标记');
  await pickSurface(riverActions,0.5,'顶栏操作区 · 节点操作');
  assert.equal(await region.count(),1);
  assert.deepEqual(await product.locator('.react-flow__node.selected').evaluateAll(nodes=>nodes.map(node=>node.dataset.id)),['branch-river']);
  assert.equal(await river.count(),1);
  assert.equal(await product.locator('[data-focus-panel]').count(),0);
  console.log('PASS · conversation header, execution badge and node menu resolve to their component cards without activating them');
  for (const [action,theme] of [['切换为深色','dark'],['切换为浅色','light']]) {
    await page.getByRole('button',{name:new RegExp(action + '$')}).click();
    await outer.locator(`html[data-theme="${theme}"]`).waitFor();
    await product.locator(`html[data-theme="${theme}"]`).waitFor();
    await details.getByRole('heading',{name:'顶栏操作区 · 节点操作',exact:true}).waitFor();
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
  await hierarchy.getByRole('button',{name:'选区属性标题栏',exact:true,pressed:true}).waitFor();
  const location = details.getByRole('definition').filter({hasText:'右侧工具卡位'});
  await location.waitFor();
  const sampleLink = details.getByRole('link',{name:'查看「选区属性面板」的说明卡'});
  await sampleLink.click();
  await cardDialog.frameLocator('iframe').locator('[data-workbench-card="SelectionInspector"]').waitFor();
  assert.equal(context.pages().length,1,'The owning component card must open in the inspector tab');
  const externalLink = cardDialog.getByRole('link',{name:'在新标签页打开',exact:true});
  const [sampleTab] = await Promise.all([page.waitForEvent('popup'),externalLink.click()]);
  await sampleTab.frameLocator('#storybook-preview-iframe').locator('[data-workbench-card="SelectionInspector"]').waitFor();
  await sampleTab.close();
  await cardDialog.getByRole('button',{name:'返回检查结果',exact:true}).click();
  await hierarchy.getByRole('button',{name:'选区属性标题栏',exact:true,pressed:true}).waitFor();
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
  await details.getByRole('button',{name:'工作区',exact:true}).click();
  assert.equal(await location.count(),0);
  await details.getByRole('link',{name:'查看「工作区」的说明卡'}).waitFor();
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
  const oldBox = await parked.boundingBox();
  await pickSurface(parked,0.5,'保留的画布框选区域',{x:oldBox.x+oldBox.width/2,y:oldBox.y+1});
  // The screen-space resize handles can reach into the overlap. Locate a
  // genuinely exposed spot on the group's move surface inside both regions.
  const overlapOffset = await groupRegion.evaluate(group => {
    const other = group.closest('.react-flow').querySelector('[data-selection-region-mode="inactive"]');
    const move = group.querySelector(':scope > [data-selection-move]');
    const groupBox = group.getBoundingClientRect(), otherBox = other.getBoundingClientRect();
    const left = Math.max(groupBox.left,otherBox.left), right = Math.min(groupBox.right,otherBox.right);
    const top = Math.max(groupBox.top,otherBox.top), bottom = Math.min(groupBox.bottom,otherBox.bottom);
    if (right <= left || bottom <= top || !move) return null;
    for (const fy of [.5,.25,.75]) for (const fx of [.5,.25,.75]) {
      const x=left+(right-left)*fx, y=top+(bottom-top)*fy;
      const hit = document.elementsFromPoint(x,y).find(element =>
        !element.closest('[data-workbench-pick-surface],[data-workbench-outline]'));
      if (move.contains(hit)) return {x:x-groupBox.left,y:y-groupBox.top};
    }
    return null;
  });
  assert.ok(overlapOffset,'The overlapping group exposes its move surface');
  const groupBox = await groupRegion.boundingBox();
  const overlap = {x:groupBox.x+overlapOffset.x,y:groupBox.y+overlapOffset.y};
  assert.ok(overlap.x > oldBox.x && overlap.x < oldBox.x+oldBox.width && overlap.y > oldBox.y && overlap.y < oldBox.y+oldBox.height);
  await pickSurface(groupRegion,0.5,'多选对象包围框',overlap);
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
  await palette.locator('[data-creation-trigger="document"]').click();
  await palette.getByRole('menuitem',{name:'新建 Markdown 节点',exact:true}).click();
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
    const question = card.locator('[data-canvas-question-editor]');
    const draft = await question.inputValue();
    assert.ok(draft.trim(),'Each approval sample must be ready to send');
    // A camera jump does not clear selection. An outside press may only deselect.
    // Review the draft before the single, explicit send in each scenario.
    await question.click();
    assert.equal(await question.inputValue(),draft);
    assert.equal(await card.locator('[data-approval-card]').count(),0);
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
    await clickNodeAction(card, '[data-node-details]');
    const panel = product.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
    await panel.locator('[data-decisions-toggle]').click();
    await panel.locator('[data-approval-records] li').first().waitFor();
    await panel.locator('[data-node-details-close]').click();
  }
  await focusNode('context-summary');
  await inView(node('context-summary'));
  await focusGroup('all');
  await inView(survey);
  await inView(node('source-first'));
  const rendered = await nodes.evaluateAll(elements=>elements.map(el=>el.dataset.id).sort());
  assert.deepEqual(rendered,overviewIds,'The overview should still contain all sample nodes and groups');
  assert.ok(await product.locator('.react-flow__edge').count() >= 10,'The overview must contain connected cases');

  await focusNode('agent-ready');
  const agentDraft = node('agent-ready');
  const agentCard = agentDraft.locator(':scope > [data-type-surface="canvas-geometry"]');
  const agentTitle = '问答节点 · 本地 Agent 提问';
  await inView(agentDraft);
  const composer = agentDraft.locator('.node-question-composer');
  const editor = composer.locator('[data-canvas-question-editor]');
  const draftBefore = await editor.inputValue();
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  // The center belongs to the textarea. Pick the actual gap above it.
  const [composerBox, editorBox] = await Promise.all([composer.boundingBox(), editor.boundingBox()]);
  assert.ok(editorBox.y > composerBox.y + 1);
  await pickSurface(composer,0.5,'节点提问输入区',{y:(composerBox.y+editorBox.y)/2});
  assert.equal(await parentObject.innerText(),agentTitle);
  const middleY = composerBox.y + composerBox.height / 2;
  await pickSurface(composer,0,'节点提问输入区',{x:Math.ceil(composerBox.x),y:middleY});
  await pickSurface(agentCard,0,agentTitle,{x:Math.floor(composerBox.x)-2,y:middleY});
  await children.getByRole('button',{name:'节点提问输入区',exact:true}).click();
  await checkOutline('selection',composer);
  await pickSurface(editor,0.5,'问题多行输入框');
  assert.equal(await parentObject.innerText(),'节点提问输入区');
  await pickSurface(composer.locator('[data-ask-submit]'),0.5,'发送按钮');
  assert.equal(await editor.inputValue(),draftBefore);
  await operate.click();

  // Open the real node popup so a point immediately outside it can hit the canvas.
  await editor.click();
  await agentDraft.locator('[data-model-picker-trigger]').click();
  const modelPanel = product.locator('[data-model-picker-panel="agent-models"]');
  const titleBar = modelPanel.locator('.draft-source-heading');
  const sourceTitle = titleBar.locator('.draft-source-title');
  const modelList = modelPanel.locator('[data-draft-model-catalog]');
  const parameters = modelPanel.locator('[data-agent-model-parameters]');
  const effortField = parameters.locator('[data-agent-effort-field]');
  const effort = parameters.getByRole('slider',{name:'思考强度',exact:true});
  await effort.click({trial:true});
  const effortBefore = await effort.inputValue();
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  const panelBox = await modelPanel.boundingBox();
  const headerBoxInPanel = await titleBar.boundingBox();
  const sourceBox = await sourceTitle.boundingBox();
  // UI zoom can leave the one-pixel outer border between two CSS coordinates.
  const border = await modelPanel.evaluate(panel=>{
    const bounds = panel.getBoundingClientRect(), y = Math.floor(bounds.y+bounds.height/2);
    for (const x of [Math.floor(bounds.left),Math.ceil(bounds.left),Math.floor(bounds.right)-1,Math.floor(bounds.right)]) {
      const hit = document.elementsFromPoint(x,y).find(el=>!el.closest('[data-workbench-pick-surface],[data-workbench-outline]'));
      if (hit === panel) return {x:x-bounds.x,y:y-bounds.y};
    }
    throw new Error('Could not locate an exposed model panel border');
  });
  for (const point of [
    {x:panelBox.x+border.x,y:panelBox.y+border.y},
    {x:headerBoxInPanel.x+headerBoxInPanel.width-8,y:headerBoxInPanel.y+headerBoxInPanel.height/2},
    {x:sourceBox.x+sourceBox.width/2,y:sourceBox.y+sourceBox.height/2},
  ]) {
    await pickSurface(modelPanel,0.5,'Agent 模型设置面板',point);
    await checkPosition(modelPanel);
  }
  const modelSample = details.getByRole('link',{name:/说明卡/});
  assert.equal(new URL(await modelSample.getAttribute('href'),base).searchParams.get('path'),'/story/source-picker--via-source');
  const panelRadius = await modelPanel.evaluate(el=>getComputedStyle(el).borderRadius);
  await details.locator('.pi-values > div').filter({hasText:'圆角'}).getByText(panelRadius,{exact:true}).waitFor();
  const panelCode = details.locator('.wb-source-evidence');
  await panelCode.locator('summary').filter({hasText:/src\/components\/ui\/ModelPicker\.tsx:\d+/}).click();
  await panelCode.locator('pre').filter({hasText:'data-model-picker-panel='}).filter({hasText:'draft-source-panel'}).waitFor();
  await children.getByRole('button',{name:'Agent 模型列表',exact:true}).waitFor();
  assert.equal(await children.getByRole('button',{name:'思考强度滑块',exact:true}).count(),0);
  for (const [title,target,parent] of [
    ['Agent 模型参数区',parameters,'Agent 模型设置面板'],
    ['思考强度设置',effortField,'Agent 模型参数区'],
    ['思考强度滑块',effort,'思考强度设置'],
  ]) {
    await children.getByRole('button',{name:title,exact:true}).click();
    await details.getByRole('heading',{name:title,level:2,exact:true}).waitFor();
    assert.equal(await hierarchy.getByRole('button').last().getAttribute('aria-label'),title);
    assert.equal(await parentObject.innerText(),parent);
    await checkOutline('selection',target);
    await checkPosition(target);
    if (target === effortField) assert.equal(await children.getByRole('button',{name:/Fast|快速模式/i}).count(),0);
  }

  await pickSurface(titleBar.locator('[data-draft-source-back]'),0.5,'返回 Agent 来源列表按钮');
  const scrollArea = await modelList.locator('[data-draft-model-list]').boundingBox();
  await pickSurface(modelList,0.5,'Agent 模型列表',
    {x:scrollArea.x+scrollArea.width/2,y:scrollArea.y+scrollArea.height-8});
  await pickSurface(modelList.locator('[data-draft-model-option]').first(),0.5,/GPT-6\.2-Sol/);
  await pickSurface(parameters,0.01,'Agent 模型参数区');
  await pickSurface(effort,0.4,'思考强度滑块');
  assert.equal(await effort.inputValue(),effortBefore);
  const fieldPath = ['Agent 模型设置面板','Agent 模型参数区','思考强度设置','思考强度滑块'];
  const stepNames = await hierarchy.getByRole('button').evaluateAll(steps=>steps.map(step=>step.getAttribute('aria-label') ?? step.textContent.trim()));
  assert.deepEqual(stepNames.slice(-fieldPath.length - 1),[agentTitle,...fieldPath],'The node owns the open panel and its controls');
  assert.equal(new Set(stepNames).size,stepNames.length,'Each layer has a single selectable entry');
  assert.equal(await hierarchy.getByRole('button',{name:'来源选择器',exact:true}).count(),0);
  assert.equal(await hierarchy.getByRole('button',{name:'画布',exact:true}).count(),1);
  assert.equal(await parentObject.innerText(),'思考强度设置');
  const canvasPane = product.locator('.react-flow__pane');
  for (const [navigation,title,target,parent] of [
    [hierarchy,'思考强度设置',effortField,'Agent 模型参数区'],
    [hierarchy,'Agent 模型参数区',parameters,'Agent 模型设置面板'],
    [hierarchy,'Agent 模型设置面板',modelPanel,agentTitle],
    [hierarchy,agentTitle,agentCard],
    [related,'来源选择器',agentDraft.locator('[data-draft-source-picker]')],
    [hierarchy,'画布',canvasPane],
  ]) {
    await navigation.getByRole('button',{name:title,exact:true}).click();
    await details.getByRole('heading',{name:title,level:2,exact:true}).waitFor();
    await hierarchy.getByRole('button',{name:title,exact:true,pressed:true}).waitFor();
    assert.equal(await hierarchy.getByRole('button').last().getAttribute('aria-label'),title);
    assert.equal(await details.getByRole('navigation').getByRole('button',{pressed:true}).count(),1);
    if (navigation === related) assert.equal(await hierarchy.getByRole('button',{name:'Agent 模型设置面板',exact:true}).count(),0);
    if (parent) assert.equal(await parentObject.innerText(),parent);
    await checkOutline('selection',target);
    await checkPosition(target);
    if (target === agentCard) {
      await children.getByRole('button',{name:'Agent 模型设置面板',exact:true}).click();
      assert.equal(await parentObject.innerText(),agentTitle);
      await checkOutline('selection',modelPanel);
    }
    await returnToPick.click();
    await hierarchy.getByRole('button',{name:'思考强度滑块',exact:true,pressed:true}).waitFor();
    const restored = await hierarchy.getByRole('button').evaluateAll(steps=>steps.map(step=>step.getAttribute('aria-label')));
    assert.deepEqual(restored,stepNames);
    await checkOutline('selection',effort);
  }
  const fast = parameters.getByRole('switch');
  await pointAt(fast);
  await checkOutline('selection',fast);
  await hierarchy.getByRole('button',{name:'Agent 模型参数区',exact:true}).waitFor();
  assert.equal(await hierarchy.getByRole('button',{name:'思考强度设置',exact:true}).count(),0,
    'Fast belongs to the parameters region independently of the effort field');
  await pickSurface(canvasPane,0.5,'画布',
    {x:Math.ceil(panelBox.x+panelBox.width)+2,y:panelBox.y+panelBox.height/2});
  assert.ok(await modelPanel.isVisible(),'Inspection on either side of the border keeps the popup open');
  await operate.click();
  await agentDraft.locator('[data-model-picker-trigger]').click();
  await modelPanel.waitFor({state:'detached'});

  await focusGroup('conversation');
  await inView(survey);
  await page.reload();
  await focusGroup('conversation');
  await inView(survey);
  assert.equal(await renderedPosition(),moved,'Refreshing must keep edited geometry');
  await verifyTitle(newTitle);

  await scenes.selectOption('home');
  await product.locator('[data-landing-page]').waitFor();
  await pick.click();
  await pointAt(product.getByPlaceholder('你想探索什么？',{exact:true}));
  const questionTitle = '你想探索什么？多行输入框';
  await details.getByRole('heading',{name:questionTitle,exact:true}).waitFor();
  await details.getByRole('button',{name:'复制「'+questionTitle+'」的名称',exact:true}).click();
  await details.getByRole('status').filter({hasText:'已复制'}).waitFor();
  assert.equal(await details.evaluate(el=>el.ownerDocument.defaultView.navigator.clipboard.readText()),questionTitle);
  await details.getByRole('link',{name:'查看「首页提问区」的说明卡',exact:true}).click();
  await cardDialog.frameLocator('iframe').locator('[data-workbench-card="LandingPage"]').waitFor();
  await cardDialog.getByRole('button',{name:'返回检查结果',exact:true}).click();
  await details.getByRole('heading',{name:questionTitle,exact:true}).waitFor();
  const agentSource = product.locator('[data-node-execution-option="codex"]');
  assert.equal(await agentSource.getAttribute('aria-label'),'Agent');
  await pointAt(agentSource);
  await details.getByRole('heading',{name:'来源选择器 · Agent',exact:true}).waitFor();
  assert.equal(await product.locator('[data-draft-model-source]').count(),0);
  await operate.click();
  await agentSource.click();
  const row = product.locator('[data-draft-model-source="agent/Codex"]');
  await row.waitFor();
  const sourceName = await row.locator('.draft-source-option-name > :first-child').evaluate(el=>el.firstChild?.textContent?.trim());
  assert.match(sourceName,/Codex/);
  const sourceRowTitle = '来源选项行 · ' + sourceName;
  await pick.click();
  await pointAt(row,0.72);
  await details.getByRole('heading',{name:sourceRowTitle,exact:true}).waitFor();
  assert.ok(await row.isVisible());
  assert.ok(!(await product.locator('[data-agent-model-options]').count()));
  const sourceCard = details.getByRole('link',{name:'查看「来源选项行」的说明卡'});
  await sourceCard.click();
  const sourceSample = cardDialog.frameLocator('iframe').locator('[data-workbench-card="source-row"]');
  await sourceSample.getByRole('button',{name:'交互与位置',exact:true}).click();
  await page.keyboard.press('Escape');
  await cardDialog.waitFor({state:'hidden'});
  await details.getByRole('heading',{name:sourceRowTitle,exact:true}).waitFor();
  await details.getByText('var(--radius-control)',{exact:true}).waitFor();
  await related.getByRole('button',{name:'来源选择器',exact:true}).click();
  await details.getByRole('heading',{name:'来源选择器',exact:true}).waitFor();
  await returnToPick.click();
  await hierarchy.getByRole('button',{name:sourceRowTitle,exact:true,pressed:true}).waitFor();
  assert.deepEqual(await details.locator('.pi-values dt').allTextContents(),['字号','行高','圆角']);
  await operate.click();
  await row.click();
  await product.locator('[data-agent-model-options]').waitFor();
  await pick.click();
  await pointAt(product.locator('[data-agent-model-options] .agent-options-model').first());
  await hierarchy.getByRole('button',{name:'Agent 模型设置面板',exact:true}).waitFor();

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
  await product.locator('[data-rule-family="reading"]').click();
  const previewZoom = product.locator('[data-property-detail="body"] [data-property-zoom]');
  const chart = product.locator('[data-property-detail="body"] [data-property-part="chart"]');
  const sizeHandle = chart.locator('[data-function-point="base"]');
  const initialZoom = await previewZoom.inputValue();
  await previewZoom.scrollIntoViewIfNeeded();
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  await pickSurface(previewZoom,0.4,'预览画布缩放滑块');
  await details.getByRole('button',{name:'收起详情'}).click();
  await chart.scrollIntoViewIfNeeded();
  await pickSurface(chart,0.15,'属性曲线控件组');
  await details.getByRole('button',{name:'收起详情'}).click();
  const anchor = await sizeHandle.boundingBox();
  await pickSurface(sizeHandle,0.5,'属性曲线 · 基准值滑块',
    {x:anchor.x+anchor.width/2, y:anchor.y+anchor.height/2});
  assert.equal(await previewZoom.inputValue(),initialZoom);
  await operate.click();
  // Both controls edit the same setting and expose the same accessible name.
  // The inspector should identify the actual edit surface in the title.
  await product.locator('[data-settings-section="edges"]').click();
  const curvature = product.locator('[data-routing-curvature]');
  const curvatureNumber = curvature.getByRole('spinbutton',{name:'中段弯曲程度',exact:true});
  const curvatureSlider = curvature.getByRole('slider',{name:'中段弯曲程度',exact:true});
  await curvatureNumber.scrollIntoViewIfNeeded();
  const previousCurvature = await curvatureNumber.inputValue();
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  await pickSurface(curvatureNumber,0.5,'中段弯曲程度数字输入框');
  await pickSurface(curvatureSlider,0.5,'中段弯曲程度滑块');
  assert.equal(await curvatureNumber.inputValue(),previousCurvature);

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
  await mobileMenu.click();
  await drawer.getByRole('link',{name:'全局画布',exact:true}).click();
  await drawer.waitFor({state:'hidden'});
  assert.equal(await mobileMenu.getAttribute('aria-expanded'),'false');
  await page.setViewportSize({width:1500,height:920});
  await showDirectory.waitFor();
  assert.deepEqual(errors,[]);
  assert.deepEqual(liveRequests,[]);
  await checkWorkbenchModelService(browser,base);
  await checkWorkbenchCanvasFiles(browser,base);
  console.log('PASS · operational scenario canvas, group coverage, drag, add/delete, edit persistence, project modes, safe inspection, offline operation and narrow dark layout');
} finally { await browser.close(); }
