// Real application + embedded editor. Never open the user's data directory.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import './ensure-edgeless.mjs';

const temp = await mkdtemp(join(tmpdir(), 'thoughtdag-board-'));
process.env.THOUGHTDAG_HOME = temp;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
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
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__ui);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
  });
  await page.locator('.react-flow__edge[data-id="edge-a-b"]').waitFor({ state: 'attached' });
  const frame = page.frameLocator('[data-edgeless-frame]');
  const editor = frame.locator('edgeless-editor');
  const saved = () => page.locator('[data-board-state="saved"]').waitFor({ timeout: 60000 });
  const open = async () => {
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-edgeless-entry]').click();
    await saved();
    await editor.waitFor();
  };
  const close = async () => {
    await page.locator('[data-board-close]').click();
    await page.locator('[data-edgeless-panel]').waitFor({ state: 'detached' });
  };
  const native = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return { position: nodes[0].position, question: nodes[0].data.question, edges: edges.map(e => e.id) };
  });
  const original = await native();
  await open();
  const title = frame.getByText('Research A', { exact: true }).first();
  // An inactive note has a mask that intentionally owns the first double click.
  await title.waitFor();
  const box = await title.boundingBox();
  await page.mouse.dblclick(box.x + 30, box.y + 10);
  await page.keyboard.press('End');
  await page.keyboard.type(' NEW');
  await page.mouse.click(100, 200);
  await saved();
  const edited = frame.getByText('Research A NEW', { exact: true }).first();
  await edited.waitFor();
  const { x, y } = await edited.boundingBox();
  await page.mouse.move(x + 216, y + 10);
  await page.mouse.down();
  await page.mouse.move(x + 245, y - 100, { steps: 20 });
  await page.mouse.up();
  await saved();
  assert.deepEqual(await native(), original);
  await page.locator('[data-board-apply]').click();
  const moved = await native();
  assert.notDeepEqual(moved.position, original.position);
  assert.deepEqual(moved, { ...original, position: moved.position });
  await editor.evaluate(async e => {
    await e.doc.blobSync.set('test-asset', new Blob(['proof'], { type: 'text/plain' }));
    e.doc.spaceDoc.getMap('fixture').set('asset', 'test-asset');
  });
  await close();
  await open();
  await edited.waitFor();
  await page.locator('[data-board-append]').click();
  assert.deepEqual(await editor.evaluate(async e => ({
    notes: e.doc.getBlockByFlavour('affine:note').length,
    connectors: e.doc.getBlockByFlavour('affine:surface')[0].getElementsByType('connector').length,
    asset: await (await e.doc.blobSync.get('test-asset')).text(),
  })), { notes: 2, connectors: 1, asset: 'proof' });
  await close();
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.__store.getState().nodes[0].position.x === 60);
  assert.deepEqual(await native(), original);
  assert.deepEqual(errors, []);
  console.log('PASS board text, connectors, drag, explicit apply, restore, asset and native undo');
} finally {
  await browser?.close();
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
