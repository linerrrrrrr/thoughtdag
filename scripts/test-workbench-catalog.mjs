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
        const sample = card.frameLocator('.wb-product-frame').locator('[data-example="' + row.key + '"]');
        await sample.waitFor({timeout:20000});
        await card.locator('.wb-inspect-live dl').waitFor({timeout:25000});
        assert.deepEqual(await card.locator('.wb-inspect-live dt').allTextContents(),['字号','行高','圆角']);
        assert.ok((await card.locator('.wb-inspect-live dd strong').allTextContents()).every(Boolean));
        await card.getByRole('button',{name:'源码',exact:true}).click();
        assert.ok((await card.locator('summary').first().textContent()).includes(row.file));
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
  await page.goto(new URL('iframe.html?id=parts-controls--profile-drawer&viewMode=story',base).href);
  const edit = page.frameLocator('.wb-product-frame').locator('[data-mp-profile-edit]');
  await edit.waitFor();
  await page.getByRole('button',{name:'选取预览中的部位'}).click();
  await edit.click();
  const live = page.locator('.wb-inspect-live dl');
  await live.getByText('var(--radius-control)',{exact:true}).waitFor();
  assert.match(await live.innerText(),/--text-control--line-height/);
  assert.deepEqual([...requests],[],'The workbench attempted to use a live backend or external resource');
  assert.deepEqual(failures,[]);
  console.log('PASS ' + passed + ' direct cards, rendered examples, live style readings, source evidence and searchable directory.');
} finally { await browser.close(); }
