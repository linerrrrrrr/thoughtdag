import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007');
const inventory = JSON.parse(fs.readFileSync(new URL('../workbench/generated/inventory.json',import.meta.url),'utf8'));
const index = (await (await fetch(new URL('index.json',base))).json()).entries;
for (const row of inventory) assert.ok(index[row.storyId], 'Missing direct Storybook entry: ' + row.key);
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(fs.existsSync);
const browser = await chromium.launch({executablePath});
const failures = [];
const pending = inventory.filter(row => row.storyId.startsWith('parts-'));
const standaloneCards = pending.length;
const filter = process.env.WORKBENCH_CARD_FILTER;
if (filter) pending.splice(0,pending.length,...pending.filter(row => new RegExp(filter).test(row.key)));
let passed = 0;
try {
  const context = await browser.newContext({locale:'zh-CN',viewport:{width:1360,height:950}});
  const requests = new Set();
  await context.route('**/*',route => {
    const url = new URL(route.request().url());
    if (/^https?:$/.test(url.protocol) && (url.origin !== base.origin || /^\/(?:api\/|__thoughtdag_)/.test(url.pathname))) {
      requests.add(url.origin + url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  async function check() {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    while (pending.length) {
      const row = pending.shift();
      errors.length = 0;
      try {
        await page.goto(new URL('iframe.html?id=' + row.storyId + '&viewMode=story',base).href,{waitUntil:'domcontentloaded'});
        const card = page.locator('[data-workbench-card="' + row.key + '"]');
        await card.locator('h1').waitFor({timeout:20000});
        assert.equal(await card.locator('h1').innerText(),row.title);
        if (row.preview === 'product-page') {
          assert.match(await card.getByRole('link',{name:'打开产品页面'}).getAttribute('href'),/page-inspector--inspect/);
          assert.equal(await card.locator('.wb-product-frame').count(),0);
          await card.getByRole('button',{name:'源码',exact:true}).click();
          assert.ok((await card.locator('summary').first().textContent()).includes(row.file));
          assert.deepEqual(errors,[]);
          passed++;
          continue;
        }
        const preview = card.frameLocator('.wb-product-frame');
        const sample = preview.locator('[data-example="' + row.key + '"]');
        await sample.waitFor({timeout:20000});
        const styles = card.getByLabel('当前样式',{exact:true});
        await styles.waitFor({timeout:25000});
        assert.deepEqual(await styles.locator('dt').allTextContents(),['字号','行高','圆角']);
        assert.ok((await styles.locator('dd strong').allTextContents()).every(Boolean));
        await card.getByRole('button',{name:'源码',exact:true}).click();
        assert.ok((await card.locator('summary').first().textContent()).includes(row.file));
        if (row.file.endsWith('.html')) {
          const snippet = card.locator('.wb-source-evidence pre code').first();
          await snippet.waitFor({state:'attached'});
          assert.match(await snippet.textContent(), /<(?:!doctype|html)\b/i);
        }
        assert.deepEqual(errors,[]);
        passed++;
        if (passed % 50 === 0) console.log('Verified ' + passed + ' cards.');
      } catch (err) {
        failures.push(row.key + ': ' + (errors[0] || err.message).split('\n')[0]);
        console.error(failures.at(-1));
      }
    }
    await page.close();
  }
  await Promise.all(Array.from({length:Number(process.env.WORKBENCH_WORKERS ?? 4)}, check));
  const page = await context.newPage();
  await page.goto(new URL('iframe.html?id=component-directory--all&viewMode=story',base).href);
  const links = page.locator('.wb-directory-list a');
  await links.first().waitFor();
  assert.equal(await links.count(),standaloneCards+4);
  await page.getByRole('searchbox').fill('PdfComment');
  assert.ok((await links.first().getAttribute('href')).includes('parts-content--pdf-comment'));
  const example = page.frameLocator('.wb-product-frame');
  const part = page.locator('.wb-inspect-live > p');
  const directParent = page.getByLabel('对象归属',{exact:true}).locator('dd');
  const shield = example.locator('[data-workbench-pick-surface]');
  async function pickPart(target,title,parentTitle) {
    // Anchored menus can mount before reaching their final position.
    await target.click({trial:true});
    await page.getByRole('button',{name:'选取预览中的部位'}).click();
    await shield.waitFor();
    await target.click({force:true}); // Hit the inspection shield at the target coordinates.
    await shield.waitFor({state:'detached'});
    assert.equal((await part.innerText()).replace(/\s*<[^>]+>\s*$/, ''),title);
    if (parentTitle) assert.equal(await directParent.innerText(),parentTitle);
  }
  await page.goto(new URL('iframe.html?id=parts-controls--timeline-rail&viewMode=story',base).href);
  const tick = example.locator('[data-timeline-dot]').first();
  const line = tick.locator('span').first();
  const resting = await line.evaluate(el => parseFloat(el.style.width));
  await example.locator('[data-timeline-overview-btn]').press('Tab');
  assert.ok(await tick.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
  assert.ok(await line.evaluate(el => parseFloat(el.style.width)) > resting, 'Keyboard focus lengthens the tick');
  await page.keyboard.press('Escape');
  assert.equal(await line.evaluate(el => parseFloat(el.style.width)), resting);
  await page.goto(new URL('iframe.html?id=parts-controls--profile-drawer&viewMode=story',base).href);
  const edit = example.locator('[data-mp-profile-edit]');
  await pickPart(edit,'编辑按钮');
  assert.ok(await edit.isVisible(),'Picking the Edit button should leave the editor closed');
  const live = page.getByLabel('当前样式',{exact:true});
  await live.getByText('var(--radius-control)',{exact:true}).waitFor();
  assert.match(await live.innerText(),/--text-control--line-height/);
  await page.goto(new URL('iframe.html?id=parts-controls--agent-model-parameters&viewMode=story',base).href);
  const effortHeading = example.locator('.agent-options-parameters .agent-options-heading');
  const effortValue = example.locator('[data-agent-effort-label]');
  const effortSlider = example.getByRole('slider',{name:'思考强度',exact:true});
  assert.equal(await directParent.innerText(),'Agent 模型设置面板');
  await pickPart(effortHeading,'思考强度标题行','思考强度设置');
  await pickPart(effortHeading.getByText('思考强度',{exact:true}),'思考强度标签','思考强度标题行');
  await pickPart(effortValue,'思考强度当前值','思考强度设置');
  await pickPart(effortSlider,'思考强度滑块','思考强度设置');
  const originalValue = await effortSlider.inputValue();
  await effortSlider.press(originalValue === '0' ? 'End' : 'Home');
  assert.notEqual(await effortSlider.inputValue(),originalValue);
  await pickPart(effortValue,'思考强度当前值','思考强度设置');
  await page.goto(new URL('iframe.html?id=parts-canvas--node-details-button&viewMode=story',base).href);
  await pickPart(example.getByRole('button',{name:'查看详情',exact:true}),'节点阅读入口 · 查看详情');
  assert.equal(await example.locator('[data-focus-panel]').count(),0);
  await page.goto(new URL('iframe.html?id=parts-canvas--connection-layout-controls&viewMode=story',base).href);
  const fixedInput = example.getByRole('switch',{name:'固定输入区',exact:true});
  if (!await fixedInput.isChecked()) await fixedInput.click();
  for (const name of ['固定输入区','显示附件来源']) {
    await pickPart(example.getByRole('group',{name,exact:true}),'设置开关 · '+name);
  }
  assert.deepEqual([...requests],[],'The workbench attempted to use a live backend or external resource');
  assert.deepEqual(failures,[]);
  console.log('PASS ' + passed + ' direct cards, rendered examples, live style readings, source evidence and searchable directory.');
} finally { await browser.close(); }
