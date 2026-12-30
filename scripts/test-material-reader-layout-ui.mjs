import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { openDocumentMenu } from './fixtures/node-header-actions.mjs';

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
const footer = page.locator('[data-reader-follow-up-bar]');
const rail = page.locator('[data-reader-rail]');
const materialAsk = heading.locator('[data-reader-compose-toggle]');
const followUp = rail.locator('[data-reader-compose-toggle]');
const draft = footer.locator('textarea');
const screenshot = async (name, target = page.locator('[data-material-reader]')) => {
  if (output) await target.screenshot({ path: `${output}/${name}.png` });
};
async function checkWidth(locator, name) {
  const [actual, visible] = await locator.evaluate(el => [el.scrollWidth, el.clientWidth]);
  assert.ok(actual <= visible + 1, `${name} overflows by ${actual - visible}px`);
}

async function checkPdfHeader(scenario) {
  await assertControlLayout(heading, scenario, {
    selector: 'button, summary',
    required: ['[data-reader-related-toggle]', '[data-reader-locate-source]', '[data-document-more]', '[data-material-reader-close]'],
    singleRow: '.reader-heading-identity, button, summary',
  });
}

async function checkDockFrames(viewer = page, left = 'docked', right = true) {
  const leftFrame = viewer.locator(left === 'strip' ? '[data-reader-strip]' : '[data-reader-docked] .reader-dock-sheet');
  const rightFrame = viewer.locator('[data-focus-panel]');
  await leftFrame.waitFor({ state: left ? 'visible' : 'hidden' });
  await rightFrame.waitFor({ state: right ? 'visible' : 'hidden' });
  await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const [material, canvas, details] = await Promise.all([
    left ? leftFrame.boundingBox() : null, viewer.locator('.react-flow').boundingBox(), right ? rightFrame.boundingBox() : null,
  ]);
  const viewport = viewer.viewportSize();
  const near = (a, b, message) => assert.ok(Math.abs(a - b) <= 1, `${message}: ${a} vs ${b}`);
  for (const frame of [material, canvas, details].filter(Boolean)) {
    near(frame.y, 0, 'Columns reach the top of the workspace');
    near(frame.y + frame.height, viewport.height, 'Columns reach the bottom of the workspace');
  }
  near(material?.x ?? canvas.x, 0, 'Workspace starts at the left window edge');
  near(canvas.x, material?.width ?? 0, 'The canvas starts at the material divider');
  near(canvas.x + canvas.width, details?.x ?? viewport.width, 'The canvas ends at the details divider');
  if (details) near(details.x + details.width, viewport.width, 'Details reach the right window edge');
  for (const [frame, present, side] of [[leftFrame, left, 'Right'], [rightFrame, right, 'Left']]) {
    if (!present) continue;
    const { plain, edgeColor, strong } = await frame.evaluate((el, side) => {
      const css = getComputedStyle(el);
      const plain = css.borderRadius === '0px' && css.boxShadow === 'none' && css['border' + side + 'Style'] === 'solid'
        && ['Top', 'Bottom', side === 'Right' ? 'Left' : 'Right'].every(edge => parseFloat(css['border' + edge + 'Width']) === 0);
      const color = document.createElement('span').style;
      color.color = css.getPropertyValue('--color-line-strong').trim();
      return { plain, edgeColor: css['border' + side + 'Color'], strong: color.color };
    }, side);
    assert.ok(plain, 'Each square column has one canvas-facing divider');
    assert.equal(edgeColor, strong, 'The canvas divider uses the full strong line color');
  }
  const header = await viewer.locator('[data-canvas-header]').boundingBox();
  near(header.x - canvas.x, canvas.x + canvas.width - header.x - header.width, 'The toolbar insets are relative to the center column');
  await viewer.waitForFunction(() => {
    const pane = document.querySelector('.react-flow').getBoundingClientRect();
    return [...document.querySelectorAll('[data-project-switcher], [data-top-toolbar], .react-flow__minimap')].every(el => {
      const rect = el.getBoundingClientRect();
      return !rect.width || (rect.left >= pane.left - 1 && rect.right <= pane.right + 1);
    });
  });
  return { material, canvas, details };
}

async function assertPlainDockEdge(edge) {
  assert.equal(await edge.locator(':scope > :visible').count(), 0, 'A dock edge has no visible grip');
  const style = await edge.evaluate(el => {
    const css = getComputedStyle(el);
    return { cursor: css.cursor, fill: css.backgroundColor };
  });
  assert.deepEqual(style, { cursor: 'col-resize', fill: 'rgba(0, 0, 0, 0)' }, 'The transparent dock edge uses the resize cursor');
}

async function dragDockEdge(edge, distance) {
  const box = await edge.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 3;
  await assertPlainDockEdge(edge);
  await page.mouse.move(x, y);
  await assertPlainDockEdge(edge);
  await page.mouse.down();
  await page.mouse.move(x + distance, y, { steps: 8 });
  await assertPlainDockEdge(edge);
  await page.mouse.up();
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
      // Reproduce a saved canvas with both a legacy digest node and an attachment copy.
      const source = graph.nodes.find(node => node.id === 'ex-brief').data.attachments[0];
      if (graph.nodes.some(node => node.data.digestOf)) throw new Error('New examples should contain only normal discussions');
      graph.nodes.find(node => node.id === 'ex-brief-digest').data.digestOf = source.id;
      graph.nodes.find(node => node.id === 'ex-brief').data.attachments = [{ ...source, digest: 'Saved legacy content' }];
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
    assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0, 'PDF pages omit manual expansion');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => {
      window.__ui.getState().setPanelWidth(520);
      window.__ui.getState().setPanelOpen(true, 'ex-chain1');
    });
    await page.locator('[data-focus-panel]').waitFor();
    const initial = await checkDockFrames();
    await screenshot(`${lang}-workspace-columns`, page);
    await page.setViewportSize({ width: 960, height: 900 });
    const compact = await checkDockFrames();
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-toolbar-more-panel]').waitFor();
    await page.evaluate(() => window.__ui.getState().setPanelWidth(550));
    const shifted = await checkDockFrames();
    assert.ok(Math.abs(shifted.canvas.width - compact.canvas.width) <= 1 && shifted.canvas.x < compact.canvas.x - 10,
      JSON.stringify({ compact: compact.canvas, shifted: shifted.canvas }));
    await page.waitForFunction(() => {
      const menu = document.querySelector('[data-toolbar-more-panel]').getBoundingClientRect();
      const toolbar = document.querySelector('[data-top-toolbar]').getBoundingClientRect();
      return Math.abs(menu.right - toolbar.right) <= 1;
    });
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__ui.getState().setPanelWidth(520));
    await page.setViewportSize({ width: 1440, height: 900 });
    await checkDockFrames();
    await dragDockEdge(page.locator('[data-reader-resize]'), 64);
    const afterLeft = await checkDockFrames();
    assert.ok(Math.abs(afterLeft.material.width - initial.material.width - 64) <= 3, 'The material frame follows its resize handle');
    assert.ok(Math.abs(afterLeft.details.width - initial.details.width) <= 1, 'Resizing the material keeps the details width');
    await dragDockEdge(page.locator('[data-panel-resize]'), -64);
    const afterRight = await checkDockFrames();
    assert.ok(Math.abs(afterRight.details.width - afterLeft.details.width - 64) <= 3, 'The details frame follows its resize handle');
    assert.ok(Math.abs(afterRight.material.width - afterLeft.material.width) <= 1, 'Resizing the details keeps the material width');
    await page.setViewportSize({ width: 1440, height: 420 });
    await checkDockFrames();
    await screenshot(`${lang}-short-docks`, page);
    await page.setViewportSize({ width: 1440, height: 900 });
    const divider = page.locator('[data-reader-resize]');
    const manualWidth = await page.evaluate(() => window.__ui.getState().readerWidth);
    await divider.dblclick();
    const fittedDock = await checkDockFrames();
    assert.ok(fittedDock.material.width > afterLeft.material.width + 100, 'Double-click opens the full reading column');
    assert.ok(Math.abs(fittedDock.details.width - afterRight.details.width) <= 1, 'Fitting leaves details at its own width');
    assert.equal(await page.evaluate(() => window.__ui.getState().readerWidth), manualWidth, 'Fitting preserves the manual preference');
    await page.setViewportSize({ width: 1200, height: 900 });
    const constrained = await checkDockFrames();
    assert.ok(Math.abs(constrained.canvas.width - 240) <= 1, 'Leave at least 320 UI units for the canvas beside details');
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.ok(Math.abs((await checkDockFrames()).material.width - fittedDock.material.width) <= 1, 'Fit recovers after a constrained window');
    await divider.dblclick();
    const restoredLeft = await checkDockFrames();
    assert.ok(Math.abs(restoredLeft.material.width - afterLeft.material.width) <= 1, 'Double-click again restores the hand-adjusted width');
    await page.locator('[data-node-details-close]').click();
    await checkDockFrames(page, 'docked', false);
    const grip = await divider.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x - 68, grip.height / 2, { steps: 4 });
    await page.locator('[data-reader-resize-overlay]').waitFor();
    await page.setViewportSize({ width: 670, height: 900 });
    await divider.waitFor({ state: 'detached' });
    await page.mouse.up();
    await page.setViewportSize({ width: 1440, height: 900 });
    const restored = await checkDockFrames(page, 'docked', false);
    assert.ok(Math.abs(restored.material.width - restoredLeft.material.width) <= 1, 'Removing the divider cancels an unfinished drag');
    assert.equal(await page.locator('[data-reader-resize-overlay]').count(), 0, 'Returning to columns restores normal hit targets');
    await screenshot(`${lang}-original`);
    assert.equal(await footer.count(), 0, 'The resting reader reserves no footer');
    assert.equal(await materialAsk.count(), 0, 'Materials have no whole-document question action');
    assert.equal(await heading.getByRole('button', { name: /导读|digest/i }).count(), 0, 'Legacy nodes do not add a digest tab');
    assert.ok(await heading.locator('[data-reader-related-toggle]').isVisible());
    assert.ok(await heading.locator('[data-reader-locate-source]').isVisible());
    await page.evaluate(() => window.__ui.getState().setReaderWidth(1108));
    const relatedToggle = heading.locator('[data-reader-related-toggle]');
    await relatedToggle.click();
    const relatedQuestion = heading.locator('[data-grown-chips] [data-export-reading-label]').first();
    await relatedQuestion.waitFor();
    assert.equal(await heading.locator('[data-grown-chips] [data-export-reading-label]').count(), 1, 'Legacy digests are not questions');
    assert.ok(await relatedQuestion.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), 'A question in the open menu receives pointer input above the native PDF toolbar');
    await relatedToggle.click();
    assert.equal(await heading.locator('[data-grown-chips]').isVisible(), false);
    // Wait for the bitmap page to refit after the dock resize.
    await page.waitForFunction(() => {
      const reader = document.querySelector('[data-reader-docked]');
      const paper = reader.querySelector('[data-pdf-page]').getBoundingClientRect();
      return paper.width > 500;
    });
    const edge = async locator => (await locator.boundingBox()).x;
    const paperEdge = await edge(body.locator('[data-pdf-page]').first());
    const pager = body.locator('[data-pdf-page-tools]');
    assert.ok(Math.abs(await edge(pager) - paperEdge) < 10, 'Float the pager at the leading edge of the page');
    assert.ok(await edge(body.locator('[data-pdf-ink-tools]')) > await edge(pager), 'Keep highlighter tools after the pager');
    assert.ok(await edge(heading.locator('.reader-heading-identity')) < paperEdge, 'Window header uses the full dock');
    await checkPdfHeader(lang + ' wide PDF reader header');
    await page.evaluate(() => window.__ui.getState().setReaderWidth(380));
    await checkDockFrames(page, 'docked', false);
    await checkWidth(heading, 'Narrow dock header');
    await checkPdfHeader(lang + ' narrow PDF reader header');
    const name = lang === 'zh' ? '正文' : 'Body';
    await heading.getByRole('button', { name, exact: true }).click();
    await body.getByText('Why Saved Articles', { exact: false }).first().waitFor();
    assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0, 'PDF text keeps the same window controls');
    await checkPdfHeader(lang + ' narrow PDF text header');
    assert.doesNotMatch(await body.innerText(), /tdag-page/);
    assert.equal(await materialAsk.count(), 0);
    const menu = await openDocumentMenu(heading);
    for (const action of ['data-structure-open', 'data-reading-entry', 'data-document-freeze', 'data-reader-copy-body', 'data-document-original']) {
      assert.equal(await heading.locator(`[${action}]`).count(), 0, 'No duplicated ' + action);
      await menu.locator(`[${action}]`).waitFor();
    }
    const recognize = menu.getByRole('menuitem', {
      name: lang === 'zh' ? '重新识别并替换正文' : 'Recognize again and replace body', exact: true,
    });
    assert.ok(await recognize.isDisabled(), 'Recognition stays unavailable without a vision model');
    assert.ok(await recognize.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el).cursor !== 'pointer'));
    await menu.locator('[data-reading-entry]').click();
    const readingMenu = page.locator('[data-reading-menu]');
    await readingMenu.waitFor();
    await menu.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await readingMenu.waitFor({ state: 'detached' });
    assert.ok(await heading.locator('[data-document-more]').evaluate(button => document.activeElement === button),
      'The reading history returns focus to the reader menu trigger');
    await checkWidth(body, name);
    await screenshot(`${lang}-${name}`);
    await relatedToggle.click();
    await relatedQuestion.click();
    await rail.waitFor();
    assert.equal(await footer.count(), 0, 'The thread also starts with a quiet reading area');
    assert.equal(await materialAsk.count(), 0, 'Opening history must not bring back Ask');
    await followUp.click();
    assert.equal(await footer.locator('textarea').count(), 1, 'A thread has one question editor');
    await checkWidth(footer, 'Narrow dock footer');
    const question = lang === 'zh' ? '保存文章时，怎样迈出阅读的第一步？' : 'How can I start reading an article when I save it?';
    await draft.blur();
    await footer.locator('.reader-question-composer').click({ position: { x: 4, y: 10 } });
    assert.ok(await draft.evaluate(el => el === document.activeElement));
    await page.keyboard.insertText(question);
    await draft.press('Escape');
    await footer.waitFor({ state: 'detached' });
    await followUp.click();
    assert.equal(await draft.inputValue(), question, 'A thread retains its follow-up draft');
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
    await checkDockFrames(page, false, false);

    await page.evaluate(() => {
      window.__store.getState().setSelectedNodeId('ex-chain1');
      window.__ui.getState().setPanelWidth(700);
      window.__ui.getState().setPanelOpen(true, 'ex-chain1');
    });
    await checkDockFrames(page, false, true);
    await page.setViewportSize({ width: 800, height: 640 });
    await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-brief'));
    await checkDockFrames(page, 'strip', true);
    assert.equal(await page.locator('[data-reader-strip] [data-reader-expand]').count(), 0);
    await page.locator('[data-reader-strip-expand]').click();
    await checkDockFrames(page, 'docked', false);
    assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'ex-chain1');
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-note'));
    const markdownSurface = page.locator('[data-reader-body][data-markdown-edit-surface]');
    await markdownSurface.waitFor();
    assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0, 'Markdown has no expansion control');
    assert.equal(await materialAsk.count(), 0, 'Markdown reading has no whole-node question action');
    await markdownSurface.click();
    const markdownInput = body.locator('[data-reader-markdown-editor] textarea');
    const initialText = await markdownInput.inputValue();
    const markdownFooter = page.locator('[data-reader-markdown-footer]');
    await markdownInput.fill('');
    assert.equal(await footer.count(), 0, 'Editing has a dedicated footer');
    await page.keyboard.press('Escape');
    await markdownSurface.click();
    assert.equal(await markdownInput.inputValue(), '', 'Resume an intentionally empty draft');
    await markdownInput.fill(initialText + '\n\n✓');
    await markdownFooter.getByRole('button', { name: lang === 'zh' ? '保存' : 'Save', exact: true }).click();
    await markdownSurface.waitFor();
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
    const conversation = window.__store.getState().nodes.find(item => item.id === 'ex-chain1');
    window.__store.setState({ nodes: [node, conversation], edges: [] });
    window.__ui.getState().setReaderNodeId(node.id);
    window.__ui.getState().setPanelOpen(true, conversation.id);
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
      // The zoom label can update before the image's container-relative width is laid out.
      await viewer.waitForFunction(expected => {
        const image = document.querySelector('[data-material-reader] [data-reader-image]');
        return image && Math.abs(image.getBoundingClientRect().width - expected) < 1;
      }, fitted * ratio);
    }
  };
  const expandImage = async viewer => {
    await viewer.locator('[data-reader-docked] [data-reader-expand]').click();
    await viewer.locator('[data-material-reader] [role="dialog"] [data-reader-image]').waitFor();
  };
  await expandImage(page);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-chain1', { conversationTurn: 'response' }));
  await page.locator('[data-reader-docked] [data-reader-body]').waitFor();
  assert.equal(await heading.locator('[data-reader-expand], [data-reader-dock]').count(), 0);
  assert.equal(await page.evaluate(() => window.__ui.getState().readerMode), 'full', 'Reading an answer preserves the image preference');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-brief'));
  await heading.locator('[data-reader-dock]').click();
  await checkDockFrames(page);
  await testZoom(page);
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    return buildCanvasHtml('Figure', window.__store.getState().nodes, []);
  });
  const offline = await context.newPage();
  await offline.setViewportSize({ width: 1440, height: 900 });
  await offline.setContent(html);
  await checkDockFrames(offline);
  await expandImage(offline);
  await offline.locator('[data-reader-dock]').click();
  await checkDockFrames(offline);
  await testZoom(offline);
  await offline.setViewportSize({ width: 800, height: 640 });
  await checkDockFrames(offline, 'strip', true);
  assert.ok(await offline.locator('[data-reader-strip] [data-reader-expand]').isVisible());
  await offline.locator('[data-reader-strip-expand]').click();
  await checkDockFrames(offline, 'docked', false);
  await offline.locator('[data-material-reader-close]').click();
  await checkDockFrames(offline, false, false);
  await offline.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log('PASS Aligned reading docks, independent resizing, short windows, material views, narrow threads, Markdown node editing, drafts and online/offline image zoom.');
} finally {
  await close();
}
