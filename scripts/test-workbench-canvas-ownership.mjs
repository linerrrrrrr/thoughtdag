import { clickNodeAction, openNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007');
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync);
const browser = await chromium.launch({executablePath});
const filter = process.env.OWNERSHIP_SCENES && new RegExp(process.env.OWNERSHIP_SCENES);

// The scan takes its points from the rendered product, independently of the
// inspector's candidate selectors. Only the subsequent resolution uses its API.
function inspectVisible({scope,grid,expectedFrame}) {
  const api = window.__workbenchOwnership;
  const root = document.documentElement;
  const start = scope ? document.querySelector(scope) : document.body;
  if (!start) throw new Error('Missing audit surface ' + scope);
  const hits = new Map(), coordinates = new Set(), documents = new Set();
  const issues = new Map();
  const describe = el => el.localName + (el.id ? '#' + el.id : '') +
    (el.getAttribute('class') ? '.' + el.getAttribute('class').trim().split(/\s+/).slice(0,3).join('.') : '');
  const fail = (reason,detail) => {
    const entry = issues.get(reason) ?? {count:0,examples:[]};
    entry.count++;
    if (entry.examples.length < 5 && !entry.examples.includes(detail)) entry.examples.push(detail);
    issues.set(reason,entry);
  };
  function hitAt(doc,x,y) {
    let hit = doc.elementFromPoint(x,y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x,y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || hit.localName !== 'iframe') return hit;
    let inner;
    try { inner = hit.contentDocument; } catch { return hit; }
    if (!inner?.body || !hit.offsetWidth || !hit.offsetHeight) return hit;
    const rect = hit.getBoundingClientRect();
    documents.add(inner);
    const localX = (x-rect.x)*hit.offsetWidth/rect.width-hit.clientLeft;
    const localY = (y-rect.y)*hit.offsetHeight/rect.height-hit.clientTop;
    return hitAt(inner,localX,localY) ?? hit;
  }
  let embeddedHits = 0, rectangles = 0;
  function* renderedElements(start) {
    yield start;
    for (const el of start.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) for (const child of el.shadowRoot.children) yield* renderedElements(child);
    }
  }
  function probe(x,y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return;
    const key = Math.round(x*8) + ',' + Math.round(y*8);
    if (coordinates.has(key)) return;
    coordinates.add(key);
    const hit = hitAt(document,x,y);
    if (!hit) return;
    const views = hits.get(hit) ?? new Set();
    const surface = api.hitAtDocumentPoint(document,x,y);
    if (!surface) fail('实际拾取未返回对象',describe(hit));
    else views.add(surface);
    hits.set(hit,views);
    if (hit.ownerDocument !== document) embeddedHits++;
  }
  if (grid) {
    for (let y = .5; y < innerHeight; y += 32)
      for (let x = .5; x < innerWidth; x += 32) probe(x,y);
  }
  for (const el of renderedElements(start)) {
    for (const rect of el.getClientRects()) {
      const l=Math.max(0,rect.left),t=Math.max(0,rect.top),r=Math.min(innerWidth,rect.right),b=Math.min(innerHeight,rect.bottom);
      if (r <= l || b <= t) continue;
      rectangles++;
      const x = (l+r)/2, y = (t+b)/2;
      const dx = Math.min(.5,(r-l)/4),dy=Math.min(.5,(b-t)/4);
      probe(x,y); probe(l+dx,y); probe(r-dx,y); probe(x,t+dy); probe(x,b-dy);
      if (el.localName === 'path' && el.closest('.react-flow__edge')) {
        const ctm = el.getScreenCTM(), length = el.getTotalLength();
        if (ctm && length) for (const fraction of [.1,.35,.65,.9]) {
          const pt = el.getPointAtLength(length*fraction).matrixTransform(ctm);
          probe(pt.x,pt.y);
        }
      }
    }
  }
  // Rasterize points on the embedded document's own DOM. Looking only at the
  // host iframe's four edges and centre misses most document content.
  function rootPoint(doc,x,y) {
    while (doc!==document) {
      const frame=doc.defaultView.frameElement;
      if (!frame || !frame.offsetWidth || !frame.offsetHeight) return;
      const box=frame.getBoundingClientRect();
      x=box.x+(frame.clientLeft+x)*box.width/frame.offsetWidth;
      y=box.y+(frame.clientTop+y)*box.height/frame.offsetHeight;
      if (x<box.left || y<box.top || x>=box.right || y>=box.bottom) return;
      doc=frame.ownerDocument;
    }
    return {x,y};
  }
  for (const inner of documents) {
    for (const el of renderedElements(inner.body)) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
      const dx=Math.min(rect.width/4,.5),dy=Math.min(rect.height/4,.5);
      for (const [x,y] of [[cx,cy],[rect.left+dx,cy],[rect.right-dx,cy],[cx,rect.top+dy],[cx,rect.bottom-dy]]) {
        const point=rootPoint(inner,x,y);
        if (point) probe(point.x,point.y);
      }
    }
  }
  const targets = new Set(), families = new Map(), types = new Set(), nodeIds = new Set();
  let edgeHits = 0, frameHits = 0, chromeHits = 0;
  const bareName = /^(?:界面组件|容器|图形|按钮|文本|分区|主区域|侧栏|标题行|控件组)$| · (?:界面组件|容器|按钮)$/;
  const ownershipPaths = [];
  const pathInstances = new Map();
  const originalPaths = new Map(), positionedLevels=new Map();
  const identity=el=>({
    element:describe(el),attributes:Object.fromEntries([...el.attributes].filter(a=>a.name.startsWith('data-')||a.name==='aria-label').map(a=>[a.name,a.value])),
    content:(el.textContent || '').trim().slice(0,100),
  });
  for (const [hit,surfaces] of hits) for (const surface of surfaces) {
    const leaf = api.inspectableTarget(surface);
    if (!leaf) { fail('无归属',describe(hit)); continue; }
    const graphNode = surface.closest('.react-flow__node[data-id]');
    const graphEdge = surface.closest('.react-flow__edge[data-id]');
    const chrome = hit.closest('[data-top-toolbar],[data-content-palette],.react-flow__controls,.react-flow__minimap,[data-focus-panel],[data-material-reader],[data-model-picker-panel],[data-settings-panel]');
    if (graphNode) {
      nodeIds.add(graphNode.dataset.id);
      const part = graphNode.firstElementChild;
      const type = part?.getAttribute('data-runnable-node') ??
        ['frame-node','material-markdown','material-file','material-link','root-node','conversation-step-node']
          .find(name=>part?.classList.contains(name) || part?.hasAttribute('data-'+name));
      if (type) types.add(type);
      if (graphNode.dataset.id.startsWith('scenario-frame-')) frameHits++;
    }
    if (graphEdge) edgeHits++;
    if (chrome) chromeHits++;
    if ((graphNode || graphEdge || chrome) && leaf.matches('[data-inspector-product],.react-flow,.react-flow__pane,html,body'))
      fail('局部命中误归整页或画布',describe(hit)+' → '+describe(leaf));
    const control = hit.closest('button,a[href],input,select,textarea,[role=switch]');
    if (control && control.contains(leaf) && leaf !== control)
      fail('装饰抢占控件',describe(hit)+' → '+describe(leaf));
    targets.add(leaf);
  }
  for (const target of targets) {
    if (api.inspectableTarget(target) !== target) fail('归一后再次点选改变对象',describe(target));
    const {path} = api.inspectionHierarchy(target);
    const titles=path.map(level=>level.title);
    // A generated child label can repeat the title of its positioned parent.
    const suffixes=path.filter(level=>level.position).map(level=>'（'+level.position+'）');
    const original=path.map(level=>suffixes.reduce((title,suffix)=>title.replaceAll(suffix,''),level.title));
    const originalKey=JSON.stringify(original);
    const members=originalPaths.get(originalKey) ?? [];
    members.push({target,titles});
    originalPaths.set(originalKey,members);
    for (const [i,level] of path.entries()) {
      if (!level.position) continue;
      const prefix=JSON.stringify(original.slice(0,i+1));
      const instances=positionedLevels.get(prefix) ?? new Map();
      instances.set(level.element,level.position);
      positionedLevels.set(prefix,instances);
    }
    ownershipPaths.push(titles);
    const key=JSON.stringify(titles);
    const instances=pathInstances.get(key) ?? [];
    instances.push(target);
    pathInstances.set(key,instances);
    if (path.at(-1)?.element !== target) fail('路径末项不等于命中对象',describe(target));
    const pageTitles = {canvas:'综合画布页面'};
    if (path[0]?.element !== root || path[0]?.title !== pageTitles[root.dataset.wbPageScene])
      fail('未接入画布页面',describe(target)+' → '+path.map(l=>l.title).join(' / '));
    if (new Set(path.map(level=>level.element)).size !== path.length) fail('层级重复',describe(target));
    for (const [i,level] of path.entries()) {
      if (!level.title?.trim() || bareName.test(level.title)) fail('名称缺少对象',describe(level.element)+' → '+level.title);
      if (!i) continue;
      const parent = path[i-1];
      const children = families.get(parent.element) ?? new Set();
      children.add(level.element); families.set(parent.element,children);
    }
  }
  let relations = 0;
  for (const [parent,expected] of families) {
    const list = api.directInspectionChildren(parent);
    const actual = new Set(list.map(child=>child.element));
    if (actual.size !== list.length) fail('同一下级重复',describe(parent));
    for (const child of expected) {
      relations++;
      if (!actual.has(child)) fail('无法从直接上级返回',describe(parent)+' → '+describe(child));
    }
    for (const child of actual) {
      if (!expected.has(child) && api.inspectionHierarchy(child).path.at(-2)?.element !== parent)
        fail('下钻后上级改变',describe(parent)+' → '+describe(child));
    }
  }
  if (!targets.size || !rectangles) fail('空场景',scope || '画布');
  if (expectedFrame && !embeddedHits) fail('未命中嵌入文档内容',scope || '阅读器');
  const ambiguousPaths=[];
  for (const [key,instances] of pathInstances) {
    if (instances.length<2) continue;
    const path=JSON.parse(key);
    ambiguousPaths.push({path,objects:instances.map(identity)});
    fail('多个对象共用完整命名路径',path.join(' › ')+' ×'+instances.length);
  }
  const positionGroups=[...positionedLevels].map(([key,entries])=>({path:JSON.parse(key),
    objects:[...entries].map(([el,position])=>({...identity(el),position}))}));
  const positionDependentPaths=[...originalPaths].filter(([,members])=>members.length>1 && new Set(members.map(m=>JSON.stringify(m.titles))).size>1)
    .map(([key,members])=>({path:JSON.parse(key),objects:members.map(({target,titles})=>({...identity(target),displayedPath:titles}))}));
  return {rectangles,points:coordinates.size,hits:hits.size,targets:targets.size,relations,edgeHits,frameHits,chromeHits,positionGroups,positionDependentPaths,
    embeddedHits,nodeIds:[...nodeIds],types:[...types],ownershipPaths,ambiguousPaths,
    viewport:{width:innerWidth,height:innerHeight},camera:document.querySelector('.react-flow__viewport')?.style.transform,issues:Object.fromEntries(issues)};
}

function productUrl(theme = 'light',scene = 'canvas') {
  const url = new URL('iframe.html',base);
  url.search = new URLSearchParams({id:'page-inspector--inspect',viewMode:'story','wb-example':'PageInspector',
    scene,scenario:'all',globals:'theme:'+theme,'wb-ownership-audit':'1'});
  return url.href;
}

try {
  const context = await browser.newContext({viewport:{width:1440,height:960},locale:'zh-CN',reducedMotion:'reduce'});
  await context.routeWebSocket(url => url.host === base.host && url.pathname === '/' && url.searchParams.has('token'), () => {});
  const page = await context.newPage();
  await page.goto(productUrl());
  await page.locator('html[data-scenario-ready=true]').waitFor({state:'attached'});
  await page.waitForFunction(()=>!!window.__workbenchOwnership);
  const groups = await page.evaluate(()=>window.__workbenchOwnership.scenarioGroups);
  const totals = {states:0,rectangles:0,points:0,hits:0,targets:0,relations:0,edgeHits:0,frameHits:0,chromeHits:0,embeddedHits:0,pointerMoves:0};
  const seenNodes = new Set(), seenTypes = new Set(), failures = [], states=[];
  const reported = new Set();
  async function settle() {
    await page.locator('.react-flow__viewport').evaluate(async viewport=>{
      let prev='',stable=0;
      for (let i=0;i<120 && stable<4;i++) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const key = viewport.style.transform + '|' + viewport.querySelectorAll('.react-flow__node').length;
        stable = key === prev ? stable+1 : 0; prev=key;
      }
    });
  }
  async function focus(id,node=false) {
    await page.evaluate(({id,node})=>window.dispatchEvent(new CustomEvent(
      node?'workbench:focus-scenario-node':'workbench:focus-scenario',{detail:id})),{id,node});
    await settle();
    const anchorId = node ? id : groups.find(group=>group.id===id)?.anchorId;
    if (anchorId) await page.waitForFunction(anchorId=>{
      const rect = document.querySelector('.react-flow__node[data-id="'+CSS.escape(anchorId)+'"]')?.getBoundingClientRect();
      return rect && rect.right>0 && rect.left<innerWidth && rect.bottom>0 && rect.top<innerHeight;
    },anchorId);
  }
  async function scan(name,{scope,grid=true,expectedFrame=false,pointer=false,expectedNode}={}) {
    if (filter && !filter.test(name)) return;
    const started = performance.now();
    let pointerMoves=0;
    if (pointer) {
      await page.evaluate(()=>{
        window.__coveragePointers=[];
        window.__coverageListener = e=>{
          const api=window.__workbenchOwnership;
          const raw=api.hitAtDocumentPoint(document,e.clientX,e.clientY);
          const leaf=raw && api.inspectableTarget(raw);
          window.__coveragePointers.push(!!leaf && api.inspectionHierarchy(leaf).path.at(-1)?.element===leaf);
        };
        document.addEventListener('pointermove',window.__coverageListener,true);
      });
      const {width,height} = page.viewportSize();
      for (const dy of [.01,.22,.51,.78,.99]) for (const dx of [.01,.21,.49,.77,.99])
        await page.mouse.move(Math.round(width*dx),Math.round(height*dy));
      const pointerHits = await page.evaluate(()=>{
        document.removeEventListener('pointermove',window.__coverageListener,true);
        const results = window.__coveragePointers;
        delete window.__coveragePointers; delete window.__coverageListener;
        return results;
      });
      assert.ok(pointerHits.length && pointerHits.every(Boolean),'Live pointer capture failed: '+name);
      pointerMoves = pointerHits.length;
    }
    const result = await page.evaluate(inspectVisible,{scope,grid,expectedFrame});
    if (expectedNode) assert.ok(result.nodeIds.includes(expectedNode),'No physical hit in focused node '+expectedNode);
    result.pointerMoves=pointerMoves;
    states.push({name,...result});
    console.log(name+' · '+result.targets+' 个部位，'+result.relations+' 组父子关系，'+
      (performance.now()-started).toFixed(0)+' ms'+(Object.keys(result.issues).length ? ' · '+Object.keys(result.issues).join('、') : ''));
    totals.states++;
    for (const key of Object.keys(totals)) if (typeof result[key]==='number') totals[key]+=result[key];
    result.nodeIds.forEach(id=>seenNodes.add(id)); result.types.forEach(type=>seenTypes.add(type));
    if (Object.keys(result.issues).length) failures.push({state:name,...result.issues});
    for (const [reason,issue] of Object.entries(result.issues)) for (const example of issue.examples) {
      const summary=reason+' · '+example;
      if (!reported.has(summary)) { console.log('  '+summary); reported.add(summary); }
    }
  }
  await scan('overview',{pointer:true});
  for (const group of groups) {
    if (!filter || filter.test('group:'+group.id)) {
      await focus(group.id);
      await scan('group:'+group.id,{pointer:true});
    }
    for (const id of group.nodeIds) {
      const label = 'node:'+id;
      if (filter && !filter.test(label)) continue;
      await focus(id,true);
      await scan(label,{scope:'.react-flow__node[data-id="'+id+'"]',grid:false,expectedNode:id});
    }
  }
  async function overlay(name,trigger,surface,close,scrollSelector) {
    const bottom=name+':bottom';
    if (!wants(name,...(scrollSelector?[bottom]:[]))) return;
    await trigger.click(); await surface.waitFor();
    await scan(name,{pointer:true});
    if (scrollSelector && wants(bottom)) {
      const scroller=surface.locator(scrollSelector);
      await scroller.evaluate(el=>el.scrollTo({top:el.scrollHeight,behavior:'instant'}));
      assert.ok(await scroller.evaluate(el=>el.scrollTop>0),'Expected scrollable content in '+name);
      await scan(bottom,{scope:scrollSelector,grid:false});
    }
    if (close) await close.click(); else await page.keyboard.press('Escape');
    await surface.waitFor({state:'hidden'});
  }
  const q=selector=>page.locator(selector);
  const wants=(...names)=>!filter || names.some(name=>filter.test(name));
  async function resetCanvas() {
    await page.goto(productUrl());
    await q('html[data-scenario-ready=true]').waitFor({state:'attached'});
    await focus('conversation');
  }
  await focus('conversation');
  for (const [name,trigger,surface,scrollSelector] of [
    ['project','[data-project-switcher] button','[data-project-menu]'],
    ['frames','[data-frame-nav-trigger]','[data-frame-nav-panel]'],
    ['chat','[data-chat-entry]','[data-canvas-chat]'],
    ['search','[data-search-entry]','[data-canvas-search]'],
    ['detail','[data-canvas-detail-trigger]','[data-canvas-detail-panel]'],
    ['layout','[data-layout-entry]','[data-canvas-layout-panel]'],
    ['more','[data-toolbar-more]','[data-toolbar-more-panel]'],
    ['default-model','[data-project-switcher] [data-model-picker-trigger]','[data-model-picker-panel="default"]'],
  ]) await overlay('overlay:'+name,q(trigger).first(),q(surface),undefined,scrollSelector);
  if (wants('overlay:timeline','overlay:timeline:bottom')) {
    await focus('all');
    await overlay('overlay:timeline',q('[data-timeline-overview-btn]'),q('[data-timeline-overview-dialog]'),undefined,'[data-timeline-overview]');
    await focus('conversation');
  }
  if (wants('search:results')) {
    await q('[data-search-entry]').first().click();
    await q('[data-search-input]').fill('路线');
    await q('[data-search-hit-row]').first().waitFor();
    await scan('search:results',{pointer:true});
    await page.keyboard.press('Escape');
  }
  for (const [name,trigger,surface] of [
    ['materials','[data-matov-entry]','[data-materials-overview-dialog]'],
    ['highlights','[data-hlov-entry]','[data-highlights-overview-dialog]'],
    ['share','[data-share-canvas]','[data-share-dialog]'],
    ['memory','button:text-is("记忆")','[data-memory-manager]'],
    ['condense','button:has-text("凝练")','[data-condense-dialog]'],
    ['diagnose','[data-menu-diagnose]','[data-diagnostics-panel]'],
  ]) {
    if (!wants('more:'+name)) continue;
    await q('[data-toolbar-more]').click();
    await overlay('more:'+name,q('[data-toolbar-more-panel]').locator(trigger),q(surface));
  }
  const libraryNames = ['overlay:library','library:new-folder','library:new-canvas','library:move','library:export'];
  if (wants(...libraryNames)) {
    await q('[data-project-switcher] button').first().click();
    await q('[data-open-canvas-library]').click();
    const library = q('[data-canvas-library]');
    await library.waitFor();
    await scan('overlay:library',{pointer:true});
    for (const [action,trigger] of [['new-folder','[data-library-new-folder]'],['new-canvas','[data-library-new-canvas]']]) {
      await overlay('library:'+action,library.locator(trigger).first(),q('[data-library-dialog="'+action+'"]'),q('[data-library-dismiss]'));
    }
    if (wants('library:move')) {
      await overlay('library:move',library.locator('.canvas-library-card-actions [data-library-move]').first(),q('[data-library-dialog="move"]'),q('[data-library-dismiss]'));
    }
    if (wants('library:export')) {
      await library.locator('[data-library-new-folder]').click();
      await q('[data-library-dialog] input[data-library-name]').fill('工作台验收');
      await q('[data-library-create]').click();
      await overlay('library:export',library.locator('[data-library-export]'),q('[data-library-dialog="export"]'),q('[data-library-dismiss]'));
    }
    await q('[data-library-back]').click();
    await library.waitFor({state:'hidden'});
  }
  if (wants('project:rename')) {
    await q('[data-project-switcher] button').first().click();
    await q('[data-project-option]').first().getByRole('button',{name:'重命名'}).click();
    await q('[data-project-name-editor]').waitFor();
    await scan('project:rename',{scope:'[data-project-menu]',grid:false});
    await resetCanvas();
  }
  {
    await q('[data-settings-entry]').click();
    const panel = q('[data-settings-panel]');
    await panel.waitFor();
    await scan('overlay:settings',{pointer:true});
    const sections = await panel.locator('[data-settings-section]').evaluateAll(items=>items.map(el=>el.dataset.settingsSection));
    for (const section of sections) {
      if (filter && !filter.test('settings:'+section)) continue;
      await panel.locator('[data-settings-section="'+section+'"]').click();
      await scan('settings:'+section,{scope:'[data-settings-panel]',grid:false});
    }
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'hidden'});
  }
  if (!filter || filter.test('overlay:focus-reader')) {
    await focus('agent-record',true);
    await overlay('overlay:focus-reader',await openNodeAction(q('.react-flow__node[data-id="agent-record"]'), '[data-node-details]'),
      q('[data-focus-panel]'),q('[data-node-details-close]'));
  }
  for (const file of ['html','pdf','docx','notebook','image','text']) {
    const name=file==='html'?'overlay:html-reader':'reader:'+file;
    if (!wants(name,...(file==='html'?['reader:material-menu','reader:docked']:[]))) continue;
    const id='file-'+file;
    await focus(id,true);
    await clickNodeAction(q('.react-flow__node[data-id="'+id+'"]'), '[data-open-export-reader]');
    await q('[data-material-reader]').waitFor();
    if (file==='html') await q('[data-material-reader] iframe').first().waitFor();
    await scan(name,{expectedFrame:file==='html'});
    if (file==='html') await overlay('reader:material-menu',q('[data-reader-material-picker] button').first(),q('[data-reader-material-menu]'));
    if (file==='html' && wants('reader:docked')) {
      if (!await q('[data-reader-docked]').isVisible()) await q('[data-reader-dock]').click();
      await q('[data-reader-docked]').waitFor();
      await scan('reader:docked',{expectedFrame:true});
    }
    await q('[data-material-reader-close]').last().click();
  }
  for (const [kind,id,trigger] of [
    ['agent-models','agent-ready','[data-model-picker-trigger]'],
    ['agent-sources','agent-ready','[data-node-execution-option="codex"]'],
    ['api-models','question-api','[data-model-picker-trigger]'],
    ['api-sources','question-api','[data-node-execution-option="api"]'],
  ]) {
    const name = 'overlay:' + kind;
    if (!wants(name)) continue;
    await focus(id,true);
    const node = q('.react-flow__node[data-id="' + id + '"]');
    await node.locator(trigger).click();
    const panel = q('[data-model-picker-panel="' + kind + '"]');
    await panel.waitFor();
    assert.equal(await panel.evaluate(el => window.__workbenchOwnership.inspectionHierarchy(el)
      .path.at(-2)?.element.parentElement?.dataset.id),id,'The open picker belongs to its draft node');
    await scan(name,{pointer:true});
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'hidden'});
  }
  if (wants('overlay:reader-models')) {
    await focus('agent-ready',true);
    await clickNodeAction(q('.react-flow__node[data-id="agent-ready"]'), '[data-node-details]');
    const reader = q('[data-focus-panel]');
    await reader.locator('[data-model-picker-trigger]').click();
    const menu = q('[data-model-picker-panel="agent-models"]');
    await menu.waitFor();
    assert.ok(await menu.evaluate(el => window.__workbenchOwnership.inspectionHierarchy(el)
      .path.at(-2)?.element === document.querySelector('[data-focus-panel]')));
    await scan('overlay:reader-models',{scope:'[data-model-picker-panel="agent-models"]',grid:false});
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    await reader.locator('[data-node-details-close]').click();
  }
  if (!filter || filter.test('overlay:node-context')) {
    await focus('branch-river',true);
    const header = await q('.react-flow__node[data-id="branch-river"] [data-node-details-header]').first().boundingBox();
    await page.mouse.click(header.x+header.width*.22,header.y+header.height*.6,{button:'right'});
    await q('[data-node-context-menu]').waitFor();
    await scan('overlay:node-context',{pointer:true});
    await page.keyboard.press('Escape');
    await q('[data-node-context-menu]').waitFor({state:'hidden'});
  }
  if (wants('overlay:edge-context','selection:edge-editor')) {
    await focus('conversation');
    const point=await page.evaluate(()=>{
      for (const path of document.querySelectorAll('.react-flow__edge-path')) {
        for (const ratio of [.5,.25,.75,.125,.875]) {
          const pt=path.getPointAtLength(path.getTotalLength()*ratio).matrixTransform(path.getScreenCTM());
          if (document.elementFromPoint(pt.x,pt.y)?.closest('.react-flow__edge')===path.closest('.react-flow__edge'))
            return {x:pt.x,y:pt.y};
        }
      }
    });
    assert.ok(point,'Expected an exposed edge stroke');
    await page.mouse.click(point.x,point.y,{button:'right'});
    await q('[data-edge-context-menu]').waitFor();
    await scan('overlay:edge-context',{pointer:true});
    await q('[data-edge-context-menu] button').first().click();
    await q('[data-edge-context-menu]').waitFor({state:'hidden'});
    await q('[data-selection-properties]').waitFor();
    await scan('selection:edge-editor',{pointer:true});
    await resetCanvas();
  }
  if (wants('selection:nodes','selection:edges','selection:frames')) {
    await focus('conversation');
    const bounds = await Promise.all(['survey-question','branch-river','branch-market'].map(id=>q('.react-flow__node[data-id="'+id+'"]').boundingBox()));
    await page.mouse.move(Math.min(...bounds.map(b=>b.x))-6, Math.min(...bounds.map(b=>b.y))-6);
    await page.mouse.down();
    await page.mouse.move(Math.max(...bounds.map(b=>b.x+b.width))+6,Math.max(...bounds.map(b=>b.y+b.height))+6,{steps:18});
    await page.mouse.up();
    await q('[data-selection-region-surface]').waitFor();
    for (const kind of ['nodes','edges','frames']) {
      await q('[data-selection-target="'+kind+'"]').click();
      await scan('selection:'+kind,{pointer:true});
    }
    await resetCanvas();
  }
  if (wants('selection:create-frame')) {
    await focus('branch-river',true);
    const header = await q('.react-flow__node[data-id="branch-river"] [data-node-details-header]').first().boundingBox();
    await page.mouse.click(header.x+header.width*.22,header.y+header.height*.6);
    await q('[data-create-selection-frame]').click();
    const frame = q('.react-flow__node.selected:has([data-frame-node])');
    const frameId = await frame.getAttribute('data-id');
    await focus(frameId,true);
    await scan('selection:create-frame',{scope:'.react-flow__node[data-id="'+frameId+'"]',grid:false,expectedNode:frameId});
  }
  for (const [type,label] of [['markdown','新建 Markdown 节点'],['file','空文档节点'],['ask','新建提问节点']]) {
    const name='palette:'+type;
    if (!wants(name)) continue;
    const rendered = await q('.react-flow__node[data-id]').evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
    const ids = [...rendered,...groups.flatMap(group=>[...group.nodeIds,group.frameId])];
    const documentItem = type === 'file' || type === 'markdown';
    if (documentItem) await q('[data-creation-trigger="document"]').click();
    await q('[data-content-palette]').getByRole(documentItem ? 'menuitem' : 'button',{name:label,exact:true}).click();
    const id=await page.waitForFunction(ids=>Array.from(document.querySelectorAll('.react-flow__node[data-id]'),n=>n.dataset.id).find(id=>!ids.includes(id)),ids);
    const nodeId=await id.jsonValue();
    await focus(nodeId,true);
    await scan(name,{scope:'.react-flow__node[data-id="'+nodeId+'"]',grid:false,expectedNode:nodeId});
  }
  const runKinds = ['python','notebook-cell','cli'];
  for (const kind of runKinds) {
    const name='runnable:'+kind;
    if (filter && !filter.test(name)) continue;
    await focus('branch-river',true);
    await q('[data-creation-trigger="code"]').click();
    await q('[data-create-runnable="'+kind+'"]').click();
    const created=q('[data-runnable-node="'+kind+'"]').last();
    await created.waitFor();
    const id=await created.evaluate(el=>el.closest('.react-flow__node').dataset.id);
    // The normal camera command accepts a node outside a predefined group.
    await focus(id,true);
    await scan(name,{scope:'.react-flow__node[data-id="'+id+'"]',grid:false,expectedNode:id});
  }
  if (wants('narrow:dark','narrow:more')) {
    await page.setViewportSize({width:390,height:820});
    await page.goto(productUrl('dark'));
    await page.locator('html[data-scenario-ready=true]').waitFor({state:'attached'});
    await focus('conversation'); await scan('narrow:dark',{pointer:true});
    await overlay('narrow:more',q('[data-toolbar-more]'),q('[data-toolbar-more-panel]'));
  }
  assert.ok(totals.states>0,'No matching scenes');
  if (!filter) {
    for (const group of groups) for (const id of [...group.nodeIds,group.frameId]) assert.ok(seenNodes.has(id),'No physical hit in '+id);
    for (const kind of ['frame-node','material-markdown','material-file','material-link','root-node','conversation-step-node',...runKinds])
      assert.ok(seenTypes.has(kind),'No physical hit on '+kind);
    assert.ok(totals.edgeHits && totals.frameHits && totals.chromeHits && totals.embeddedHits && totals.pointerMoves);
  }
  const report = {totals,nodeInstances:seenNodes.size,nodeTypes:[...seenTypes].sort(),scenesWithIssues:failures.length,
    ambiguousPaths:states.reduce((count,state)=>count+state.ambiguousPaths.length,0),
    positionGroups:states.reduce((count,state)=>count+state.positionGroups.length,0),
    positionDependentPaths:states.reduce((count,state)=>count+state.positionDependentPaths.length,0)};
  if (process.env.OWNERSHIP_REPORT) writeFileSync(process.env.OWNERSHIP_REPORT,JSON.stringify({...report,states,failures},null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  assert.equal(failures.length,0,'Canvas ownership failures in '+failures.map(f=>f.state).join(', '));
} finally { await browser.close(); }
