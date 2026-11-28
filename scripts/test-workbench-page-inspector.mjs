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
  const context = await browser.newContext({viewport:{width:1500,height:920},locale:'zh-CN'});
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
  const product = outer.frameLocator('.pi-stage > iframe');
  const details = outer.getByRole('complementary',{name:'组件详情'});
  const hierarchy = details.getByRole('navigation',{name:'组件层级'});
  const pick = outer.getByRole('button',{name:'点选组件',exact:true});
  const operate = outer.getByRole('button',{name:'操作页面',exact:true});
  const scenes = outer.getByRole('combobox',{name:'选择页面'});
  const groups = outer.getByRole('combobox',{name:'定位节点组合'});
  const choices = outer.getByRole('combobox',{name:'定位样例节点'});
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
  assert.equal(await groups.inputValue(),'all');
  // The full overview exposes the header and the body as distinct surfaces.
  // Hover and commit must agree even when several elements share a React owner.
  const river = node('branch-river');
  const riverHeader = river.locator('[data-node-details-header]');
  const removeRiver = riverHeader.getByRole('button',{name:'删除节点',exact:true});
  async function checkOutline(state,target) {
    const outline = product.locator(`[data-workbench-outline="${state}"]`);
    await outline.waitFor();
    const [actual,expected] = await Promise.all([outline.boundingBox(),target.boundingBox()]);
    for (const key of ['x','y','width','height']) {
      assert.ok(Math.abs(actual[key]-expected[key])<1,`${state} ${key}: ${actual[key]} vs ${expected[key]}`);
    }
  }
  async function pickSurface(target,fractionX,title) {
    const box = await target.boundingBox();
    const x=box.x+box.width*fractionX, y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await checkOutline('hover',target);
    await page.mouse.click(x,y);
    await details.getByRole('heading',{name:title,exact:true}).waitFor();
    await checkOutline('selection',target);
  }
  await outer.locator('select[aria-label="定位节点组合"]:enabled').waitFor();
  await inView(riverHeader);
  await pick.click();
  await product.locator('[data-workbench-pick-surface]').waitFor();
  await pickSurface(riverHeader,0.05,'问答节点顶栏');
  assert.match(await details.getByRole('link',{name:'打开组件说明卡'}).getAttribute('href'),/parts-canvas--thought-node-header/);
  await hierarchy.getByRole('button',{name:'问答节点',exact:true}).click();
  await details.getByRole('heading',{name:'问答节点',exact:true}).waitFor();
  await checkOutline('selection',river.locator('[data-node-overview-surface]'));
  await pickSurface(riverHeader.getByText('API 聊天',{exact:true}),0.5,'节点执行方式标记');
  await pickSurface(removeRiver,0.5,'删除节点');
  assert.equal(await river.count(),1);
  assert.equal(await product.getByRole('alertdialog').count(),0);
  await operate.click();
  await groups.selectOption('conversation');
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
  const nodes = product.locator('.react-flow__node');
  const existing = await nodes.evaluateAll(elements=>elements.map(el=>el.getAttribute('data-id')));
  await palette.getByRole('button',{name:/^新建便笺/}).click();
  const newNote = product.locator('.react-flow__node' + existing.map(id=>`:not([data-id="${id}"])`).join(''));
  await newNote.waitFor();
  const createdId = await newNote.getAttribute('data-id');
  await newNote.locator('.drag-handle').first().click({button:'right'});
  await product.locator('[data-selection-menu]').getByRole('button',{name:'删除',exact:true}).click();
  await product.getByRole('alertdialog').getByRole('button',{name:'删除',exact:true}).click();
  await node(createdId).waitFor({state:'detached'});

  const groupIds = await groups.locator('option').evaluateAll(options=>options.map(option=>option.value).filter(value=>value!=='all'));
  assert.ok(groupIds.length>=8);
  for (const id of groupIds) {
    await groups.selectOption(id);
    const first = choices.locator('optgroup option').first();
    await first.waitFor({state:'attached'});
    const anchor = await first.getAttribute('value');
    await inView(node(anchor));
    if (id==='conversation') assert.equal(await first.textContent(),newTitle);
  }
  await groups.selectOption('approvals');
  for (const kind of ['confirm','select','input','editor','form']) {
    const id = 'approval-' + kind;
    await choices.selectOption(id);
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
  await groups.selectOption('provenance');
  await choices.selectOption('context-distilled');
  await inView(node('context-distilled'));
  await groups.selectOption('all');
  await inView(survey);
  await inView(node('source-first'));
  const indexed = await choices.locator('optgroup option').evaluateAll(options=>options.map(option=>option.value));
  const rendered = await nodes.evaluateAll(elements=>elements.map(el=>el.dataset.id));
  assert.ok(indexed.length>=30);
  assert.deepEqual(indexed.filter(id=>!rendered.includes(id)),[],'Every indexed node should be present in the overview');
  assert.ok(await product.locator('.react-flow__edge').count() >= 10,'The overview must contain connected cases');
  await groups.selectOption('conversation');
  await inView(survey);
  await page.reload();
  await groups.selectOption('conversation');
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
  const sourceCard = details.getByRole('link',{name:'打开组件说明卡'});
  const [sourceTab] = await Promise.all([page.waitForEvent('popup'),sourceCard.click()]);
  await sourceTab.frameLocator('#storybook-preview-iframe').locator('[data-workbench-card="source-row"]').waitFor();
  await sourceTab.close();
  await details.getByText('var(--radius-control)',{exact:true}).waitFor();
  await hierarchy.getByRole('button',{name:'来源选择器',exact:true}).click();
  await details.getByRole('heading',{name:'来源选择器',exact:true}).waitFor();
  await hierarchy.getByRole('button',{name:/命中元素/}).click();
  assert.deepEqual(await details.locator('dt').allTextContents(),['字号','行高','圆角']);
  await operate.click();
  await row.click();
  await product.locator('[data-agent-model-options]').waitFor();
  await pick.click();
  await pointAt(product.locator('[data-agent-model-options] .agent-options-model').first());
  assert.ok(await hierarchy.getByRole('button',{name:'模型设置',exact:true}).count());

  await scenes.selectOption('canvas');
  await groups.selectOption('conversation');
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
  assert.deepEqual(errors,[]);
  assert.deepEqual(liveRequests,[]);
  await checkWorkbenchModelService(browser,base);
  console.log('PASS · operational scenario canvas, group coverage, drag, add/delete, edit persistence, project modes, safe inspection, offline operation and narrow dark layout');
} finally { await browser.close(); }
