import assert from 'node:assert/strict';

// Name the physical boundaries from product markup so collecting the evidence
// does not depend on the inspector agreeing with the expected ownership.
export async function capture(page, base, state, snapshot) {
  const url = new URL('iframe.html', base);
  url.search = new URLSearchParams({
    id: 'page-inspector--inspect', viewMode: 'story', 'wb-example': 'PageInspector',
    scene: 'canvas', scenario: 'all', globals: 'theme:' + state.theme,
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.locator('html[data-scenario-ready=true]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('html').getAttribute('data-theme'), state.theme);
  const header = page.locator('[data-canvas-header]');
  const projectBar = header.locator('[data-project-switcher]');
  const projectButton = projectBar.locator('.canvas-project-button');
  const shots = {
    header: await snapshot(header),
    projectBar: await snapshot(projectBar),
    projectButton: await snapshot(projectButton, projectBar),
    actions: await snapshot(header.locator('[data-top-toolbar]')),
  };
  await projectButton.click();
  const projectMenu = page.locator('[data-project-menu]');
  shots.projectMenu = await snapshot(projectMenu);
  await page.keyboard.press('Escape');
  await projectMenu.waitFor({ state: 'hidden' });
  await header.locator('[data-frame-nav-trigger]').click();
  shots.frameMenu = await snapshot(page.locator('[data-frame-nav-panel]'));
  return shots;
}
