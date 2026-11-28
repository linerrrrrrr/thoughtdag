import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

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
  await outer.getByRole('link',{name:'整页检查'}).click();
  await page.waitForURL(url=>url.searchParams.get('path')==='/story/page-inspector--inspect');
  const product = outer.frameLocator('.pi-stage > iframe');
  const details = outer.getByRole('complementary',{name:'组件详情'});
  const hierarchy = details.getByRole('navigation',{name:'组件层级'});
  const pick = outer.getByRole('button',{name:'点选组件',exact:true});
  const operate = outer.getByRole('button',{name:'操作页面',exact:true});
  // The picker deliberately shields the product from the click. Hit the actual
  // screen coordinate, as a user does, instead of dispatching a synthetic event.
  async function pointAt(locator, fraction=0.5) {
    await locator.waitFor();
    const box = await locator.boundingBox();
    assert.ok(box && box.width && box.height);
    await page.mouse.click(box.x + fraction * box.width,box.y + box.height/2);
  }
  await product.locator('[data-landing-page]').waitFor();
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
  assert.match(await details.getByRole('link',{name:'打开组件说明卡'}).getAttribute('href'),/source-picker--source-row/);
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

  const scenes = outer.getByRole('combobox',{name:'选择页面'});
  await scenes.selectOption('canvas');
  await pointAt(product.locator('.react-flow__node [data-node-details-header]').first());
  await details.waitFor();
  assert.ok((await hierarchy.getByRole('button').count()) >= 3);
  await scenes.selectOption('settings');
  const section = product.locator('[data-settings-section="nodes"]');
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
  await pointAt(narrow.locator('[data-node-execution-option="codex"]'));
  await page.getByRole('complementary',{name:'组件详情'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('button',{name:'收起详情'}).click();
  assert.equal(await page.locator('.pi-details').count(),0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(liveRequests,[]);
  console.log('PASS · full-page navigation, safe picking, portal hierarchy, computed rules, scene switching, normal interaction and narrow dark layout');
} finally { await browser.close(); }
