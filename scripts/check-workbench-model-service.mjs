import assert from 'node:assert/strict';

// Exercise the real form and generation transport without charging an account.
export async function checkWorkbenchModelService(browser, base) {
  const context = await browser.newContext({locale:'zh-CN',viewport:{width:1400,height:900}});
  const calls = [];
  let available = false;
  try {
    await context.route('**/*',async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === base.origin) return route.continue();
      if (url.origin !== 'http://127.0.0.1:3002') return route.abort();
      if (request.method() === 'OPTIONS') return route.fulfill({headers:{
        'Access-Control-Allow-Origin':base.origin,'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'content-type',
      }});
      calls.push(url.pathname);
      if (url.pathname === '/api/models') {
        if (!available) return route.abort();
        return route.fulfill({json:{models:[{id:'field-model',name:'场景验收模型',provider:'API',vision:false}],default:'field-model'}});
      }
      if (url.pathname === '/api/claude') {
        // The product can also name or summarize the turn after generation.
        return route.fulfill({json:{text:'两条路线',model:'field-model'}});
      }
      assert.equal(url.pathname,'/api/stream');
      assert.equal(request.postDataJSON().model,'field-model');
      assert.match(JSON.stringify(request.postDataJSON().messages),/比较两条步行路线/);
      return route.fulfill({contentType:'text/event-stream',body:'data: {"text":"两条步行路线已比较。"}\n\ndata: [DONE]\n\n'});
    });
    const page = await context.newPage();
    await page.goto(new URL('iframe.html?id=page-inspector--inspect&viewMode=story&scene=home',base).href);
    const product = page.frameLocator('.pi-stage > iframe');
    const input = product.locator('[data-landing-page] textarea');
    await input.waitFor();
    const select = page.getByRole('combobox',{name:'API 回答服务'});
    assert.equal(await select.inputValue(),'sample');
    assert.deepEqual(calls,[]);
    await select.selectOption('local');
    await page.getByRole('status').filter({hasText:'未连上本机模型服务'}).waitFor();
    assert.equal(await select.inputValue(),'sample');
    available = true;
    await select.selectOption('local');
    // The compact trigger displays the route. Verify the actual identifier
    // and the outgoing payload independently of the catalog description.
    const model = product.locator('[data-landing-execution] [data-model-picker-trigger]');
    await model.getByText('field-model', {exact:true}).waitFor();
    assert.match(await model.getAttribute('aria-label'), /field-model/);
    await input.fill('比较两条步行路线');
    await input.press('Enter');
    await product.getByText('两条步行路线已比较。',{exact:true}).first().waitFor();
    assert.deepEqual(calls.filter(path=>path !== '/api/claude'),['/api/models','/api/models','/api/stream']);
    await select.selectOption('sample');
    assert.equal(await select.inputValue(),'sample');
    console.log('PASS · explicit local API selection, offline recovery and streaming through the real composer');
  } finally { await context.close(); }
}
