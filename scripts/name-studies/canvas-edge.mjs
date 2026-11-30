import assert from 'node:assert/strict';

export async function capture(page, base, state, snapshot) {
  const url = new URL('iframe.html',base);
  url.search = new URLSearchParams({id:'page-inspector--inspect',viewMode:'story','wb-example':'PageInspector',
    scene:'canvas',scenario:'conversation',globals:'theme:' + state.theme});
  await page.goto(url.href,{waitUntil:'domcontentloaded'});
  await page.locator('html[data-scenario-ready=true]').waitFor({state:'attached'});
  assert.equal(await page.locator('html').getAttribute('data-theme'),state.theme);
  const route = id => page.locator('[data-graph-edge="'+id+'"]');
  const shade = route('branch-river--merge-routes');
  const shadeLabel = page.getByRole('button',{name:'遮荫记录',exact:true});
  const captures = {
    canvas:await snapshot(page.locator('.react-flow__pane')),
    shadeEdge:await snapshot(shade),
    shadeLabel:await snapshot(shadeLabel,shade),
    marketEdge:await snapshot(route('branch-market--merge-routes')),
  };
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench:focus-scenario',{detail:'material'})));
  const reference = route('link-snapshot--material-consumer');
  captures.reference = await snapshot(reference);
  captures.referenceLabel = await snapshot(page.getByRole('button',{name:'网页引用',exact:true}),reference);
  return captures;
}
