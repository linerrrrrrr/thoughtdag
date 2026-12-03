import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const url = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const output = process.env.READER_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(url, { executablePath, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
const writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', route => {
  if (route.request().method() === 'POST') writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});

const heading = page.locator('[data-reader-heading]');
const body = page.locator('[data-reader-body]');
const footer = page.locator('[data-reader-question-bar]');
const rail = page.locator('[data-reader-rail]');
const ask = heading.locator('[data-reader-compose-toggle]');
const draft = footer.locator('[data-reader-wholeask]');
const screenshot = async (name, target = page.locator('[data-material-reader]')) => {
  if (output) await target.screenshot({ path: `${output}/${name}.png` });
};
async function checkWidth(locator, name) {
  const [actual, visible] = await locator.evaluate(el => [el.scrollWidth, el.clientWidth]);
  assert.ok(actual <= visible + 1, `${name} overflows by ${actual - visible}px`);
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (const lang of ['zh', 'en']) {
    await page.evaluate(lang => {
      localStorage.setItem('thoughtdag.lang', lang);
      localStorage.setItem('thoughtdag.lighting', lang === 'zh' ? 'dark' : 'light');
    }, lang);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated());
    await page.evaluate(async lang => {
      const { buildExampleGraph } = await import('/src/lib/example-graph.ts');
      const graph = buildExampleGraph(lang);
      window.__store.setState({ ...graph, selectedNodeId: null, selectedNodeIds: [] });
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setPanelOpen(false);
      ui.setReaderMode('dock');
      ui.setReaderWidth(560);
      ui.setReaderNodeId('ex-brief');
    }, lang);
    const pdf = body.locator('[data-pdf-page] canvas').first();
    await pdf.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await screenshot(`${lang}-original`);
    assert.equal(await footer.count(), 0, 'The resting reader reserves no footer');
    assert.ok(await ask.isVisible());
    assert.ok(await heading.locator('[data-reader-related-toggle]').isVisible());
    assert.ok(await heading.locator('[data-reader-locate-source]').isVisible());
    await page.evaluate(() => window.__ui.getState().setReaderWidth(1108));
    const relatedToggle = heading.locator('[data-reader-related-toggle]');
    await relatedToggle.click();
    const relatedQuestion = heading.locator('[data-grown-chips] [data-export-reading-label]').first();
    await relatedQuestion.waitFor();
    assert.ok(await relatedQuestion.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), 'A question in the open menu receives pointer input above the native PDF toolbar');
    await relatedToggle.click();
    await ask.click();
    await draft.waitFor();
    // Wait for the bitmap page to refit after the dock resize.
    await page.waitForFunction(() => {
      const reader = document.querySelector('[data-reader-docked]');
      const paper = reader.querySelector('[data-pdf-page]').getBoundingClientRect();
      const composer = reader.querySelector('[data-reader-question-bar] .reader-question-composer').getBoundingClientRect();
      return paper.width > 500 && Math.abs(paper.width - composer.width) < 1;
    });
    const edge = async locator => (await locator.boundingBox()).x;
    const paperEdge = await edge(body.locator('[data-pdf-page]').first());
    for (const item of [body.locator('[data-pdf-mode="read"]'), footer.locator('.reader-question-composer')]) {
      assert.ok(Math.abs(await edge(item) - paperEdge) < 1, 'Align document tools and question editor to the page');
    }
    assert.ok(await edge(heading.locator('.reader-heading-identity')) < paperEdge, 'Window header uses the full dock');
    const tabs = await heading.locator('.reader-heading-views').boundingBox();
    const closeButton = await heading.locator('[data-material-reader-close]').boundingBox();
    assert.ok(Math.abs(tabs.y + tabs.height / 2 - closeButton.y - closeButton.height / 2) < 1, 'Wide dock header occupies one row');
    await page.evaluate(() => window.__ui.getState().setReaderWidth(380));
    await checkWidth(heading, 'Narrow dock header');
    await checkWidth(footer, 'Narrow dock footer');
    const question = lang === 'zh' ? '保存文章时，怎样迈出阅读的第一步？' : 'How can I start reading an article when I save it?';
    await draft.fill(question);
    for (const [name, content] of lang === 'zh'
      ? [['正文', 'Why Saved Articles'], ['导读', '收藏']]
      : [['Body', 'Why Saved Articles'], ['Digest', 'saved articles']]) {
      await heading.getByRole('button', { name, exact: true }).click();
      await body.getByText(content, { exact: false }).first().waitFor();
      await ask.click();
      assert.equal(await draft.inputValue(), question);
      if (name === '正文' || name === 'Body') {
        assert.doesNotMatch(await body.innerText(), /tdag-page/);
      } else {
        const pageLinks = body.locator('[data-digest-page]');
        assert.ok(await pageLinks.count() > 0);
        assert.ok(await pageLinks.evaluateAll(links => links.every(link => link.closest('p') && link.parentElement.textContent.length > link.textContent.length)));
      }
      await checkWidth(body, name);
      await screenshot(`${lang}-${name}`);
    }
    await relatedToggle.click();
    await relatedQuestion.click();
    await rail.waitFor();
    assert.equal(await footer.count(), 0, 'The thread also starts with a quiet reading area');
    await rail.locator('[data-reader-compose-toggle]').click();
    assert.equal(await footer.locator('textarea').count(), 1, 'A thread has one question editor');
    await checkWidth(rail, 'Docked question thread');
    await screenshot(`${lang}-thread`);
    // A narrow window automatically switches to the full-screen reader.
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('[data-material-reader] [role="dialog"]').waitFor();
    const doc = await body.boundingBox();
    const thread = await rail.boundingBox();
    assert.ok(doc.width > 200 && doc.height > 50 && thread.width > 200 && thread.height > 50, 'Both reading regions must have usable space');
    assert.ok(thread.y >= doc.y + doc.height - 1, 'Stack the thread beneath the source in a narrow window');
    await checkWidth(heading, 'Phone header');
    await checkWidth(footer, 'Phone footer');
    await screenshot(`${lang}-phone`);
    await page.locator('[data-material-reader-close]').click();
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-note'));
    const editNote = heading.locator('[data-reader-note-edit]');
    await editNote.click();
    const noteInput = body.locator('[data-reader-note-editor] textarea');
    const initialText = await noteInput.inputValue();
    const noteFooter = page.locator('[data-reader-note-footer]');
    await noteInput.fill('');
    assert.equal(await footer.count(), 0, 'Editing has a dedicated footer');
    await page.keyboard.press('Escape');
    await editNote.click();
    assert.equal(await noteInput.inputValue(), '', 'Resume an intentionally empty draft');
    await noteInput.fill(initialText + '\n\n✓');
    await noteFooter.getByRole('button', { name: lang === 'zh' ? '保存' : 'Save', exact: true }).click();
    await editNote.waitFor();
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'ex-note').data.question), initialText + '\n\n✓');
    await page.locator('[data-material-reader-close]').click();
  }
  // The exported viewer has its own event handlers. Its width must still be
  // relative to the current dock, including after a zoom-in/fit round trip.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 160;
    const content = canvas.toDataURL('image/png').split(',')[1];
    const attachment = { id: 'reader-image', name: 'Figure.png', type: 'image/png', content, size: atob(content).length };
    const original = window.__store.getState().nodes.find(node => node.id === 'ex-brief');
    const node = { ...original, position: { x: 40, y: 80 }, data: { ...original.data, attachments: [attachment] } };
    window.__store.setState({ nodes: [node], edges: [] });
    window.__ui.getState().setReaderNodeId(node.id);
  });
  const testZoom = async viewer => {
    const figure = viewer.locator('[data-material-reader] [data-reader-image]');
    await figure.waitFor();
    await figure.locator('img').evaluate(img => img.decode());
    const fitted = (await figure.boundingBox()).width;
    await checkWidth(viewer.locator('[data-image-pan]'), 'Fitted image');
    for (const [action, ratio] of [['in', 1.25], ['fit', 1]]) {
      await viewer.locator(`[data-zoom-${action}]`).click();
      await viewer.locator('[data-zoom-fit]').filter({ hasText: `${ratio * 100}%` }).waitFor();
      const width = (await figure.boundingBox()).width;
      assert.ok(Math.abs(width - fitted * ratio) < 1, `${action} image width ${width}, expected ${fitted * ratio}`);
    }
  };
  await testZoom(page);
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    return buildCanvasHtml('Figure', window.__store.getState().nodes, []);
  });
  const offline = await context.newPage();
  await offline.setViewportSize({ width: 1440, height: 900 });
  await offline.setContent(html);
  await testZoom(offline);
  await offline.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log('PASS Material reader views, dock widths, narrow threads, note editing, drafts and online/offline image zoom.');
} finally {
  await close();
}
