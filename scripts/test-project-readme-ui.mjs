import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { assertSettingsModal, openSettingsSection } from './fixtures/canvas-model-picker.mjs';

await withInteractionApp(async (page, settle) => {
  const externalImages = [];
  const origin = new URL(page.url()).origin;
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.resourceType() === 'image' && /^https?:$/.test(url.protocol) && url.origin !== origin) {
      externalImages.push(url.hostname);
    }
  });
  await openSettingsSection(page, 'general');
  const panel = await assertSettingsModal(page);
  const scroll = panel.locator('.settings-page-scroll');
  const reader = panel.locator('[data-project-readme] article');
  const language = lang => panel.locator('[data-readme-language="' + lang + '"]');
  const ui = panel.locator('[data-menu-language] button[aria-pressed="true"]');
  const fit = async () => {
    await settle();
    for (const region of [reader, scroll]) {
      assert.ok(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'No horizontal overflow');
    }
  };
  for (const [lang, name] of [['zh', 'README_ZH.md'], ['en', 'README.md']]) {
    if (lang === 'en') await language(lang).click();
    const md = readFileSync(new URL('../' + name, import.meta.url), 'utf8');
    const headings = Array.from(md.matchAll(/^## (.+)$/gm), match => match[1].trim());
    assert.equal(await reader.getAttribute('lang'), lang);
    assert.equal(await language(lang).getAttribute('aria-pressed'), 'true');
    assert.equal(await ui.innerText(), '中文');
    assert.deepEqual(await reader.locator('h2').allTextContents(), headings);
    await reader.locator(':scope > img').evaluate(image => image.decode());
    await fit();
    assert.ok(await scroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    assert.ok(await reader.evaluate(el => el.scrollTop === 0 && el.clientHeight >= 200 && el.scrollHeight > el.clientHeight));
    assert.ok(await reader.locator('h1').evaluate(el => el.checkVisibility() &&
      el.getBoundingClientRect().bottom <= el.closest('article').getBoundingClientRect().bottom));
    const url = page.url();
    await reader.locator('a[href^="#"]').first().click();
    assert.equal(page.url(), url);
    assert.ok(await reader.evaluate(el => el.scrollTop > 0));
    await reader.focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-project-readme] article');
      return el.scrollHeight - el.clientHeight - el.scrollTop < 2;
    });
    assert.equal(await scroll.evaluate(el => el.scrollTop), 0);
    assert.match(await reader.locator('a[href$="/LICENSE"]').getAttribute('href'), /^https:\/\//);
  }
  await language('zh').click();
  assert.equal(await reader.getAttribute('lang'), 'zh');
  assert.deepEqual(externalImages, []);
  await openSettingsSection(page, 'visual');
  assert.equal(await reader.count(), 0);
  assert.ok(await scroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await openSettingsSection(page, 'general');
  await panel.locator('[data-menu-language]').getByText('English').click();
  assert.equal(await reader.getAttribute('lang'), 'en');
  await page.setViewportSize({ width: 390, height: 700 });
  await fit();
  await language('zh').click();
  await fit();
  assert.equal(await ui.innerText(), 'English');
  console.log('PASS inline bilingual project README, independent language, local images and scrolling');
}, undefined, { viewport: { width: 1440, height: 900 } });
