// Exercise the production library and storage boundary with an isolated catalog.
// Run directly for a focused fixture; importing this file only exports the checks.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const library = page => page.locator('[data-canvas-library]');
const main = page => library(page).locator('main');
const card = (page, id) => main(page).locator(`[data-canvas-library-card="${id}"]`);
const folder = (page, id) => library(page).locator(`aside [data-library-folder="${id}"]`);
const sidebarCanvas = (page, id) => library(page).locator(`aside [data-library-sidebar-canvas="${id}"]`);
const clone = value => JSON.parse(JSON.stringify(value));
const nearly = (actual, expected, label, tolerance = 1.5) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, received ${actual}`);
const cardAspect = 25 / 16;

async function catalog(page) {
  return page.evaluate(async () => {
    const storage = await import('/src/lib/disk-storage.ts');
    return storage.get('thoughtdag:projects');
  });
}

async function liveGraph(page) {
  return page.evaluate(() => {
    const { activeId, projects } = window.__projects.getState();
    const project = projects.find(item => item.id === activeId);
    const { nodes, edges } = window.__store.getState();
    return {
      activeId, createdAt: project.createdAt, updatedAt: project.updatedAt,
      nodes: nodes.map(node => ({ id: node.id, question: node.data.question,
        responses: node.data.responses, attachments: node.data.attachments })),
      edges: edges.map(edge => ({ id: edge.id, source: edge.source, target: edge.target })),
    };
  });
}

async function storedGraph(page, id) {
  return page.evaluate(async projectId => {
    const storage = await import('/src/lib/disk-storage.ts');
    return storage.get('thoughtdag:project:' + projectId);
  }, id);
}

async function frames(page, count = 2) {
  await page.evaluate(async number => {
    for (let i = 0; i < number; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  }, count);
}

async function dimensions(page) {
  return main(page).evaluate(async el => {
    await document.fonts.ready;
    const page = el.closest('.canvas-library-page'), nav = page.querySelector('.canvas-library-nav');
    const firstCard = el.querySelector('[data-canvas-library-card]');
    const grid = el.querySelector('.canvas-library-grid');
    const rect = element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const css = getComputedStyle(el), scale = el.currentCSSZoom;
    // Measure the text and pencil stroke, excluding both buttons' hit padding.
    let visualGap, baselineDelta, codeClipped, actions, groupGap;
    if (firstCard) {
      const code = firstCard.querySelector('[data-project-uuid] code');
      const label = firstCard.querySelector('[data-project-uuid] > span');
      // A zero-height inline box sits on the actual text baseline even if
      // two font faces have different ascent inside equal line boxes.
      const baseline = part => {
        const probe = document.createElement('i');
        probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
        part.append(probe);
        const top = probe.getBoundingClientRect().top;
        probe.remove();
        return top;
      };
      baselineDelta = baseline(label) - baseline(code);
      codeClipped = code.scrollWidth > code.clientWidth;
      groupGap = rect(firstCard.querySelector('.canvas-library-card-actions')).x - rect(code.parentElement).right;
      actions = Array.from(firstCard.querySelectorAll('.canvas-library-card-actions button'), button => ({
        ...rect(button), icon: rect(button.querySelector('svg')),
        inset: parseFloat(getComputedStyle(button).paddingInlineStart), clip: getComputedStyle(button).backgroundClip,
      }));
      const uuid = document.createRange();
      uuid.selectNodeContents(code);
      const pencil = firstCard.querySelector('[data-library-rename] svg path');
      const stroke = parseFloat(getComputedStyle(pencil).strokeWidth) * pencil.getScreenCTM().a;
      visualGap = pencil.getBoundingClientRect().left - stroke / 2 - uuid.getBoundingClientRect().right;
    }
    return {
      page: rect(page), main: rect(el), nav: rect(nav), card: firstCard && rect(firstCard), visualGap,
      baselineDelta, codeClipped, actions, groupGap,
      footer: firstCard && rect(firstCard.querySelector('.canvas-library-card-body')),
      preview: firstCard && rect(firstCard.querySelector('.canvas-library-card-visual')),
      gridWidth: grid && rect(grid).width,
      search: rect(el.querySelector('.canvas-library-search')),
      cardWidth: parseFloat(css.getPropertyValue('--library-card-width')) * scale,
      columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      gap: grid ? parseFloat(getComputedStyle(grid).columnGap) * scale : 0,
      scale, inset: (parseFloat(css.paddingLeft) + parseFloat(css.paddingRight)) * scale,
      scrollbar: (el.offsetWidth - el.clientWidth) * scale,
      mainOverflow: el.scrollWidth > el.clientWidth + 1,
      documentOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
}

function checkCardGeometry(layout, label) {
  const { card, cardWidth, visualGap, scale, footer, preview } = layout;
  nearly(cardWidth / scale, 320, `${label}: the preferred width is 320 logical px`, .25);
  nearly(card.width * layout.columns + layout.gap * (layout.columns - 1), layout.gridWidth,
    `${label}: full rows reach the end of the header`);
  if (layout.nav.right <= layout.main.x) nearly(card.width, cardWidth, `${label}: the docked layout keeps standard card width`);
  nearly(card.width / card.height, cardAspect, `${label}: the complete card keeps a 25:16 ratio`, .015);
  nearly(footer.height / scale, 76, `${label}: two full control rows with compact padding`, .25);
  nearly(preview.height, card.height - footer.height - 2 * (preview.y - card.y),
    `${label}: the preview fills all height inside the border above the footer`, .25);
  nearly(layout.baselineDelta, 0, `${label}: UUID and its value share the same baseline`, .25);
  assert.equal(layout.codeClipped, false, `${label}: the complete short code fits`);
  assert.ok(layout.groupGap / scale >= 16, `${label}: the UUID and action group keep independent space`);
  assert.equal(layout.actions.length, 5);
  layout.actions.forEach((button, index) => {
    nearly(button.width / scale, 32, `${label}: each tool retains its full hit width`, .25);
    nearly(button.height / scale, 32, `${label}: each tool retains its full hit height`, .25);
    nearly(button.icon.width / scale, 18, `${label}: the library action icon fills more of the control`, .25);
    assert.equal(button.clip, 'content-box', `${label}: tool feedback stays inside the hit target`);
    if (index) {
      const previous = layout.actions[index - 1];
      nearly(button.x, previous.right, `${label}: adjacent tools have no extra gap or overlap`, .25);
      nearly(button.inset + previous.inset, 4, `${label}: tool feedback uses the shared control gap`, .25);
    }
  });
  nearly(visualGap / scale, 54 + (card.width - cardWidth) / scale, `${label}: the UUID-to-pencil gap follows the card width`, 2);
}

function checkDesktopGrid(layout, label) {
  const { card, gap, inset, scrollbar } = layout;
  assert.equal(layout.columns, 4, `${label}: sufficient width keeps four complete columns`);
  assert.equal(layout.mainOverflow || layout.documentOverflow, false, `${label}: no horizontal overflow`);
  nearly(layout.main.width - inset - scrollbar, 4 * card.width + 3 * gap, `${label}: four cards and three gutters fill the results area`, 2);
  nearly(layout.search.width, card.width, `${label}: search spans one track`);
  nearly(layout.search.right, card.x + 4 * card.width + 3 * gap, `${label}: search aligns with the last track`);
  checkCardGeometry(layout, label);
}

async function pointerDrag(page, source, destination, { release = true, hold = 0 } = {}) {
  const bounds = await source.boundingBox();
  assert.ok(bounds, 'The real drag source has a rendered rectangle');
  const start = { x: bounds.x + bounds.width * .45, y: bounds.y + Math.min(bounds.height * .3, 28) };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  if (hold) await page.waitForTimeout(hold);
  await page.mouse.move(start.x + 12, start.y + 3, { steps: 3 });
  await page.locator('.canvas-library-drag-preview').waitFor();
  const target = typeof destination === 'function' ? await destination() : destination;
  await page.mouse.move(target.x, target.y, { steps: 18 });
  await frames(page, 3);
  if (release) {
    await page.mouse.up();
    await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
    await frames(page);
  }
}

async function cardLayout(page) {
  return main(page).locator('[data-canvas-library-card]').evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { id: element.dataset.canvasLibraryCard, x, y, width, height, visibility: getComputedStyle(element).visibility };
  }));
}

async function checkSidebarAvatar(page, sourceBounds, sourceRow) {
  const preview = page.locator('.canvas-library-drag-preview');
  assert.equal(await preview.locator('.canvas-library-sidebar-canvas').count(), 1, 'A directory drag keeps its directory-row appearance');
  assert.equal(await preview.locator('.canvas-library-card').count(), 0, 'A directory drag never becomes an overview card');
  const bounds = await preview.boundingBox();
  nearly(bounds.width, sourceBounds.width, 'The directory avatar keeps the directory row width');
  nearly(bounds.height, sourceBounds.height, 'The directory avatar keeps the directory row height');
  const measure = row => [...row.children].map(button => {
    const { width, height } = button.getBoundingClientRect(), style = getComputedStyle(button);
    return { width, height, fontSize: style.fontSize, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight };
  });
  assert.deepEqual(await preview.locator('.canvas-library-sidebar-canvas').evaluate(measure), await sourceRow.evaluate(measure),
    'The detached directory avatar preserves both the name and action button geometry');
}

async function checkDragSurfaceIsolation(page, ids, output, openLibrary) {
  const nav = library(page).locator('aside');
  await folder(page, ids.folder).click();
  await frames(page);
  const source = card(page, ids.source);
  const open = source.locator('.canvas-library-card-open');
  const folderRow = nav.locator('[data-library-folder-row="' + ids.folder + '"]');
  const sidebar = sidebarCanvas(page, ids.source);
  await expectCursor(nav, 'neutral');
  await expectCursor(main(page), 'neutral');
  await expectCursor(folderRow, 'draggable');
  await expectCursor(sidebar, 'draggable');
  await expectCursor(source, 'draggable');
  await expectCursor(open, 'draggable');
  await page.evaluate(() => window.__projects.setState({ switching: true }));
  await frames(page);
  await expectCursor(folderRow, 'neutral');
  await expectCursor(sidebar, 'neutral');
  await expectCursor(open, 'neutral');
  await page.evaluate(() => window.__projects.setState({ switching: false }));
  await frames(page);
  const before = await catalog(page), mainBefore = await cardLayout(page);
  const row = sidebarCanvas(page, ids.source).locator('..');
  const sourceBounds = await row.boundingBox();
  const targetBounds = await sidebarCanvas(page, ids.target).boundingBox();
  const target = { x: targetBounds.x + targetBounds.width * .55, y: targetBounds.y + targetBounds.height * .85 };
  await pointerDrag(page, sidebarCanvas(page, ids.source), target, { release: false, hold: 400 });
  await checkSidebarAvatar(page, sourceBounds, row);
  await expectCursor(nav, 'dragging');
  await expectCursor(sidebar, 'dragging');
  await expectCursor(main(page), 'neutral');
  await expectCursor(open, 'draggable');
  assert.equal(await nav.getAttribute('data-library-dragging'), ids.source, 'The directory owns its active pointer gesture');
  assert.equal(await main(page).getAttribute('data-library-dragging'), null, 'The main pane does not adopt a directory gesture');
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 0, 'A directory preview does not hide any overview card');
  assert.deepEqual(await cardLayout(page), mainBefore, 'A directory preview does not rearrange the main pane');
  assert.deepEqual(await catalog(page), before, 'Directory magnetic previews do not save until release');
  if (output) await page.screenshot({ path: join(output, 'magnetic-sidebar-drag.png') });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  await expectCursor(nav, 'neutral');
  await expectCursor(sidebar, 'draggable');
  assert.equal(await nav.locator('.is-drag-placeholder').count(), 0, 'Directory cancellation removes its placeholder');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Long-press cancellation suppresses the release click');
  assert.deepEqual(await catalog(page), before);
  assert.ok(await library(page).isVisible(), 'Directory Escape cancels only the gesture');
  await sidebarCanvas(page, ids.active).click();
  await library(page).waitFor({ state: 'hidden' });
  assert.equal((await catalog(page)).activeId, ids.active, 'A fresh directory click directly enters the selected canvas');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Directory entry does not open an overview');
  await openLibrary(page);
  await folder(page, ids.folder).click();
  await frames(page);

  await pointerDrag(page, sidebarCanvas(page, ids.source), target);
  await page.waitForFunction(({ source, target }) => {
    const order = window.__projects.getState().projectOrder;
    return order && order.indexOf(source) > order.indexOf(target);
  }, ids);
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Directory sorting does not open the source canvas');
  await library(page).locator('[data-library-undo]').click();
  await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('[data-canvas-library] main [data-canvas-library-card]')]
    .map(element => element.dataset.canvasLibraryCard)) === JSON.stringify(expected), mainBefore.map(item => item.id));

  // The directory still owns the same source when the main pane shows a
  // different folder and has no matching overview card to clone.
  await folder(page, ids.otherFolder).click();
  await frames(page);
  assert.equal(await card(page, ids.source).count(), 0);
  const filteredLayout = await cardLayout(page);
  const filteredSource = await row.boundingBox();
  const filteredTarget = await sidebarCanvas(page, ids.target).boundingBox();
  await pointerDrag(page, sidebarCanvas(page, ids.source), {
    x: filteredTarget.x + filteredTarget.width * .55, y: filteredTarget.y + filteredTarget.height * .85,
  }, { release: false });
  await checkSidebarAvatar(page, filteredSource, row);
  assert.deepEqual(await cardLayout(page), filteredLayout, 'Directory preview is independent of the main folder filter');
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 0);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });

  // Keep the single filtered card partially below the fold at every density.
  // Hovering over the other pane must neither scroll it nor accept the drop.
  const [filteredCard] = filteredLayout;
  await page.setViewportSize({ width: 1874, height: Math.min(360, Math.floor(filteredCard.y + filteredCard.height - 24)) });
  await sidebarCanvas(page, ids.source).scrollIntoViewIfNeeded();
  await main(page).evaluate(el => { el.scrollTop = 0; });
  await frames(page);
  assert.ok(await main(page).evaluate(el => el.scrollHeight > el.clientHeight + 20), 'The foreign main pane can scroll in this fixture');
  const beforeCrossing = await catalog(page), mainBounds = await main(page).boundingBox();
  await pointerDrag(page, sidebarCanvas(page, ids.source), {
    x: mainBounds.x + mainBounds.width * .6, y: mainBounds.y + mainBounds.height - 10,
  }, { release: false });
  await frames(page, 12);
  assert.equal(await main(page).evaluate(el => el.scrollTop), 0, 'A directory gesture cannot auto-scroll the main pane');
  assert.equal(await main(page).getAttribute('data-library-dragging'), null);
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 0);
  assert.equal(await nav.locator('[data-library-drop]').count(), 0, 'Leaving the directory clears its magnetic destination');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  assert.deepEqual(await catalog(page), beforeCrossing, 'Dropping a directory row in the main pane cancels the placement');

  await folder(page, ids.folder).click();
  await card(page, ids.source).scrollIntoViewIfNeeded();
  await nav.evaluate(el => { el.scrollTop = 0; });
  await frames(page);
  assert.ok(await nav.evaluate(el => el.scrollHeight > el.clientHeight + 20), 'The foreign directory can scroll in this fixture');
  const beforeCardCrossing = await catalog(page), navBounds = await nav.boundingBox();
  await pointerDrag(page, card(page, ids.source), {
    x: navBounds.x + navBounds.width * .6, y: navBounds.y + navBounds.height - 10,
  }, { release: false });
  await frames(page, 12);
  assert.equal(await page.locator('.canvas-library-drag-preview .canvas-library-card').count(), 1, 'A main-pane gesture keeps its overview-card appearance');
  await expectCursor(main(page), 'dragging');
  await expectCursor(source, 'dragging');
  await expectCursor(open, 'dragging');
  await expectCursor(nav, 'neutral');
  await expectCursor(sidebar, 'draggable');
  assert.equal(await nav.evaluate(el => el.scrollTop), 0, 'A main-pane gesture cannot auto-scroll the directory');
  assert.equal(await nav.getAttribute('data-library-dragging'), null, 'The directory does not adopt a main-pane gesture');
  assert.equal(await nav.locator('.is-drag-placeholder,[data-library-drop]').count(), 0, 'A main-pane gesture creates no directory placeholder or target');
  assert.equal(await sidebarCanvas(page, ids.source).evaluate(el => getComputedStyle(el).visibility), 'visible');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  await expectCursor(main(page), 'neutral');
  await expectCursor(source, 'draggable');
  await expectCursor(open, 'draggable');
  assert.deepEqual(await catalog(page), beforeCardCrossing, 'Dropping an overview card in the directory cancels the placement');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Cross-pane cancellation suppresses preview clicks');
  await page.setViewportSize({ width: 1874, height: 988 });
  await main(page).evaluate(el => { el.scrollTop = 0; });
  await nav.evaluate(el => { el.scrollTop = 0; });
  await frames(page);
  console.log('PASS independent directory/card avatars, local sorting and undo, filtered sources, cross-pane cancellation and scroll isolation');
}

async function checkSidebarDropTargets(page, ids) {
  const nav = library(page).locator('aside');
  await folder(page, ids.folder).click();
  for (const { folderId, expanded, label, emptyHint = false } of [
    { folderId: ids.otherFolder, expanded: true, label: 'expanded header' },
    { folderId: ids.otherFolder, expanded: false, label: 'collapsed header' },
    { folderId: ids.emptyFolder, expanded: true, label: 'empty header' },
    { folderId: ids.emptyFolder, expanded: true, label: 'empty directory hint', emptyHint: true },
  ]) {
    const targetRow = nav.locator(`[data-library-folder-row="${folderId}"]`);
    const toggle = targetRow.locator('button[aria-expanded]').first();
    if (await toggle.getAttribute('aria-expanded') !== String(expanded)) await toggle.click();
    await frames(page);
    const target = emptyHint ? nav.locator(`[data-library-sidebar-group="${folderId}"] .canvas-library-empty-children`) : targetRow;
    const before = await catalog(page), beforeLayout = await cardLayout(page), targetBounds = await target.boundingBox();
    if (emptyHint) {
      assert.ok(before.projects.filter(project => !project.archived && project.folderId === ids.folder).length >= 2,
        'The source directory retains other rows after moving one into the empty destination');
      assert.equal(before.projects.filter(project => !project.archived && project.folderId === folderId).length, 0);
    }
    await pointerDrag(page, sidebarCanvas(page, ids.source), {
      x: targetBounds.x + targetBounds.width * (emptyHint ? .5 : .6), y: targetBounds.y + targetBounds.height / 2,
    }, { release: false });
    if (emptyHint) await frames(page, 5); // Keep the pointer stationary through layout updates before release.
    const hoveringBounds = await target.boundingBox();
    for (const dimension of ['x', 'y', 'width', 'height']) {
      nearly(hoveringBounds[dimension], targetBounds[dimension], `The ${label} keeps its ${dimension} while hovering`);
    }
    assert.equal(await targetRow.getAttribute('data-library-drop'), 'inside', `The ${label} identifies the correct magnetic destination`);
    assert.equal(await nav.locator(`[data-library-sidebar-group="${ids.folder}"] .is-drag-placeholder`).count(), 1,
      'Directory hovering preserves the source slot in its original directory');
    assert.equal(await nav.locator(`[data-library-sidebar-group="${folderId}"] .is-drag-placeholder`).count(), 0,
      'Directory hovering does not insert a row below the destination');
    assert.deepEqual(await cardLayout(page), beforeLayout, 'Directory hovering leaves the overview layout untouched');
    assert.deepEqual(await catalog(page), before, `Hovering the ${label} does not write directory membership`);
    await page.mouse.up();
    await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
    await page.waitForFunction(({ source, folderId }) => window.__projects.getState().projects.find(project => project.id === source)?.folderId === folderId,
      { source: ids.source, folderId });
    assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, `A short drop onto the ${label} moves without opening a preview`);
    const after = await catalog(page);
    assert.deepEqual(after.projects.filter(project => project.id !== ids.source), before.projects.filter(project => project.id !== ids.source),
      'Dropping into this directory preserves every other canvas, including the following directory');
    assert.deepEqual(after.folders, before.folders, 'Dropping a canvas does not reorder or modify directory metadata');
    await library(page).locator('[data-library-undo]').click();
    await page.waitForFunction(({ source, folder }) => window.__projects.getState().projects.find(project => project.id === source)?.folderId === folder, ids);
    assert.deepEqual((await cardLayout(page)).map(item => item.id), beforeLayout.map(item => item.id), 'Undo restores the original directory order');
  }

  for (const cancellation of ['pointercancel', 'blur']) {
    const before = await catalog(page), targetBounds = await sidebarCanvas(page, ids.target).boundingBox();
    await page.evaluate(() => {
      document.addEventListener('pointerdown', event => { window.__libraryPointerId = event.pointerId; }, { capture: true, once: true });
    });
    await pointerDrag(page, sidebarCanvas(page, ids.source), {
      x: targetBounds.x + targetBounds.width * .55, y: targetBounds.y + targetBounds.height * .85,
    }, { release: false });
    await nav.evaluate((el, kind) => {
      if (kind === 'pointercancel') el.dispatchEvent(new PointerEvent('pointercancel', {
        bubbles: true, pointerId: window.__libraryPointerId, pointerType: 'mouse', isPrimary: true,
      }));
      else window.dispatchEvent(new Event('blur'));
      delete window.__libraryPointerId;
    }, cancellation);
    await page.mouse.up();
    await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
    await expectCursor(nav, 'neutral');
    await expectCursor(sidebarCanvas(page, ids.source), 'draggable');
    assert.equal(await nav.locator('.is-drag-placeholder,[data-library-drop]').count(), 0, `${cancellation} clears directory previews and targets`);
    assert.equal(await nav.getAttribute('data-library-dragging'), null, `${cancellation} releases directory ownership`);
    assert.deepEqual(await catalog(page), before, `${cancellation} never saves the pending directory order`);
    assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, `${cancellation} suppresses the release click`);
    assert.ok(await library(page).isVisible());
  }
  console.log('PASS stable expanded/collapsed/empty directory targets and hints, stationary drops and undo, pointercancel and blur');
}

async function resizeDrag(page, target, delta, { cancel = false } = {}) {
  const bounds = await target.boundingBox();
  assert.ok(bounds, 'The resize divider is visible');
  const x = bounds.x + bounds.width / 2, y = Math.min(bounds.y + bounds.height * .5, 500);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 10 });
  await frames(page);
  assert.equal(await main(page).evaluate(el => getComputedStyle(el).cursor), 'ew-resize');
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await frames(page);
}

async function checkAdaptiveLibraryWidth(page, initial) {
  const nav = library(page).locator('aside');
  const navResize = library(page).locator('[data-library-resize]');
  const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem('thoughtdag:canvas-library:layout:v1') ?? '{}'));
  const checkWidth = async (label, expected = initial.main.width) => {
    await frames(page, 3);
    const layout = await dimensions(page);
    checkDesktopGrid(layout, label);
    nearly(layout.main.width, expected, `${label}: the results pane retains its width`);
    return layout;
  };
  assert.equal(await library(page).getByRole('separator').count(), 1, 'Only the sidebar has a resize handle');
  assert.equal(await library(page).locator('[data-library-panel-resize]').count(), 0, 'The outer edge cannot resize the results pane');
  await resizeDrag(page, navResize, 48);
  const wider = await checkWidth('Wider directory');
  nearly(wider.nav.width, initial.nav.width + 48, 'Navigation resizes in screen coordinates', 3);
  nearly(wider.page.width, initial.page.width + 48, 'The panel follows the directory width', 3);
  const savedNav = await preference();
  assert.equal(typeof savedNav.navWidth, 'number', 'A directory resize persists the changed boundary');
  assert.equal(savedNav.panelWidth, undefined, 'There is no independent outer width preference');
  await resizeDrag(page, navResize, -45, { cancel: true });
  nearly((await dimensions(page)).nav.width, wider.nav.width, 'Escape restores the navigation width');
  assert.deepEqual(await preference(), savedNav, 'Cancelled resizing does not overwrite the saved layout');
  assert.ok(await library(page).isVisible(), 'Resize Escape does not dismiss the library');

  await page.setViewportSize({ width: 375, height: 812 });
  await frames(page, 3);
  const stacked = await dimensions(page);
  assert.ok(await nav.isVisible() && stacked.nav.bottom <= stacked.main.y, 'The narrow directory sits above the results');
  await page.setViewportSize({ width: 1874, height: 988 });
  const reopened = await checkWidth('Restored desktop');
  nearly(reopened.nav.width, wider.nav.width, 'Resizing the viewport preserves the chosen directory width');
  await navResize.dblclick();
  nearly((await dimensions(page)).nav.width, initial.nav.width, 'Double-click restores default navigation width');
  assert.equal((await preference()).navWidth, undefined, 'Directory reset clears its fixed-width preference');
  await resizeDrag(page, navResize, -250);
  nearly((await checkWidth('Minimum directory')).nav.width, 256 * initial.scale, 'Navigation enforces its logical minimum', 3);
  await resizeDrag(page, navResize, 800);
  nearly((await checkWidth('Maximum directory')).nav.width, 480 * initial.scale, 'Navigation enforces its logical maximum', 3);
  await navResize.press('Home');
  nearly((await dimensions(page)).nav.width, initial.nav.width, 'Home restores default navigation width');

  await page.setViewportSize({ width: 1562, height: 988 });
  await frames(page, 3);
  checkDesktopGrid(await dimensions(page), 'Standard desktop');
  await page.setViewportSize({ width: 1874, height: 988 });
  await checkWidth('Returning from a narrower CSS viewport');

  const beforeZoom = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio }));
  await page.keyboard.press('Control+Shift+Equal');
  await frames(page, 3);
  const afterZoom = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio }));
  if (afterZoom.width !== beforeZoom.width || afterZoom.dpr !== beforeZoom.dpr) {
    try {
      assert.ok(afterZoom.width < beforeZoom.width, 'The native zoom accelerator actually reduces the CSS viewport');
      assert.equal((await dimensions(page)).mainOverflow, false, 'Native zoom keeps all cards within the scrollport');
    } finally { await page.keyboard.press('Control+0'); }
    await page.waitForFunction(expected => innerWidth === expected.width && devicePixelRatio === expected.dpr, beforeZoom);
    await checkWidth('Native Ctrl+Shift++ then Ctrl+0');
  } else {
    console.log('SKIP native browser zoom accelerator: this Chromium renderer has no browser-level shortcut handler; CSS viewport and UI-density paths are tested separately');
  }

  const priorScale = await page.evaluate(() => document.documentElement.style.getPropertyValue('--ui-scale'));
  try {
    await page.setViewportSize({ width: 2600, height: 1200 });
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-scale', '1'));
    await frames(page, 3);
    const fullScale = await dimensions(page);
    nearly(fullScale.scale, 1, 'The UI-density regression changes the real rendered scale', .01);
    checkDesktopGrid(fullScale, 'UI density 100%');
    await resizeDrag(page, navResize, 40);
    await checkWidth('Directory resize at UI density 100%', fullScale.main.width);
    await navResize.dblclick();
    await page.setViewportSize({ width: 2560, height: 1493 });
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-scale', '1.35'));
    await frames(page, 3);
    const enlarged = await dimensions(page);
    nearly(enlarged.nav.width / enlarged.scale, 352, 'Directory follows the enlarged interface', .25);
    checkDesktopGrid(enlarged, 'Enlarged desktop');
  } finally {
    await page.evaluate(value => {
      if (value) document.documentElement.style.setProperty('--ui-scale', value);
      else document.documentElement.style.removeProperty('--ui-scale');
    }, priorScale);
    await page.setViewportSize({ width: 1874, height: 988 });
  }
  await checkWidth('Restored UI density and viewport');
  console.log('PASS fixed four-column results pane, independent directory resizing, bounds, reset, stacked navigation and UI density');
}

async function checkFolderStacks(page, ids, { gap }) {
  const expected = [ids.active, ids.source, ids.target, ids.copy, ids.last];
  const unfiled = [ids.unfiled, 'unfiled-2', 'unfiled-3', 'unfiled-4'];
  const all = [...expected, ids.other, ...unfiled];
  const checkFullList = async (members, label) => {
    const cards = await cardLayout(page);
    assert.deepEqual(cards.map(item => item.id), members, `${label}: show every matching canvas in order`);
    assert.equal(await main(page).locator('[data-library-folder-stack]').count(), 0);
    nearly(cards[3].y, cards[0].y, `${label}: the fourth card stays on the first row`);
    if (cards.length > 4) assert.ok(cards[4].y > cards[0].y, `${label}: the fifth card starts a new row`);
  };
  for (const [folderId, members] of [[ids.folder, expected], ['', unfiled]]) {
    const section = main(page).locator(`[data-library-section-folder="${folderId}"]`);
    const visible = await section.locator('[data-canvas-library-card]').evaluateAll(items => items.map(item => item.dataset.canvasLibraryCard));
    assert.deepEqual(visible, members.slice(0, 3), 'A large group exposes only its first three canvases');
    const stack = section.locator(`button[data-library-folder-stack="${folderId}"]`);
    const [third, fourth] = await Promise.all([card(page, members[2]).boundingBox(), stack.boundingBox()]);
    nearly(fourth.x, third.x + third.width + gap, 'The folder stack occupies the fourth column');
    nearly(fourth.y, third.y, 'The folder stack stays on the same row');
    nearly(fourth.width, third.width, 'The folder stack shares the card width');
    nearly(fourth.height, third.height, 'The folder stack shares the card height');
    await stack.click();
    await checkFullList(members, 'Opened folder');
    await folder(page, 'all').click();
  }
  const search = main(page).locator('[data-library-search]');
  await search.fill('画布');
  await checkFullList(all, 'Search');
  await search.fill('');
  await main(page).locator('[data-library-view="flat"]').click();
  await checkFullList(all, 'Flat view');
  await main(page).locator('[data-library-view="folders"]').click();
  const before = await catalog(page);
  const stack = main(page).locator('[data-library-folder-stack=""]');
  const bounds = await stack.boundingBox();
  await pointerDrag(page, card(page, ids.other), {
    x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
  }, { release: false });
  assert.equal(await stack.getAttribute('data-library-drop'), 'inside', 'A stack accepts drops into its folder');
  nearly((await stack.boundingBox()).y, bounds.y, 'Moving the only card out of the preceding row keeps the stack in place');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await catalog(page), before, 'Cancelling over a stack preserves the original order and folder');
  console.log('PASS fourth-slot stacks, stable stack drop targets, full search, folder and flat lists');
}

async function blankPoint(page, groupId) {
  return main(page).evaluate((el, id) => {
    const allowed = target => target instanceof HTMLElement
      && target.matches('main, [data-collection-part="groups"], [data-collection-part="section"], .canvas-library-grid, .canvas-library-empty');
    const viewport = el.getBoundingClientRect();
    const group = id === undefined ? el : [...el.querySelectorAll('[data-library-section-folder]')]
      .find(item => item.dataset.librarySectionFolder === id);
    if (!group) return null;
    const grid = group.querySelector('.canvas-library-grid');
    if (grid) {
      const cards = [...grid.querySelectorAll('.canvas-library-slot')].map(item => item.getBoundingClientRect());
      for (let index = 1; index < cards.length; index++) {
        const a = cards[index - 1], b = cards[index];
        const x = a.y === b.y ? (a.right + b.left) / 2 : b.left + Math.min(b.width, 60);
        const y = a.y === b.y ? a.y + a.height / 2 : (a.bottom + b.top) / 2;
        const hit = document.elementFromPoint(x, y);
        if (y > viewport.top && y < viewport.bottom && allowed(hit) && group.contains(hit)) return { x, y };
      }
    }
    const bounds = group.getBoundingClientRect();
    for (let y = Math.min(bounds.bottom - 12, viewport.bottom - 30); y >= Math.max(bounds.top + 12, viewport.top + 35); y -= 13) {
      for (let x = bounds.right - 30; x > bounds.left + 20; x -= 17) {
        const hit = document.elementFromPoint(x, y);
        if (allowed(hit) && group.contains(hit)) return { x, y };
      }
    }
    return null;
  }, groupId);
}

async function createFromBlank(page, groupId) {
  const before = await catalog(page), beforeIds = before.projects.map(project => project.id);
  const point = await blankPoint(page, groupId);
  assert.ok(point, 'There is usable existing whitespace rather than a dedicated oversized creation card');
  await page.mouse.dblclick(point.x, point.y, { delay: 90 });
  await page.waitForFunction(ids => window.__projects.getState().projects.some(project => !ids.includes(project.id)), beforeIds);
  const after = await catalog(page), added = after.projects.filter(project => !beforeIds.includes(project.id));
  assert.equal(added.length, 1, 'One double-click creates exactly one canvas');
  assert.equal(await main(page).getByText(/已在「.*」中新建画布|Created a canvas in/).count(), 0, 'Creation adds no status message');
  assert.equal(after.activeId, before.activeId, 'Blank creation keeps the working canvas active');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Blank creation remains in the library');
  return added[0];
}

async function checkCreateSlot(page, ids) {
  await folder(page, '').click();
  const grid = main(page).locator('.canvas-library-grid');
  const slot = grid.locator('[data-library-create-slot]');
  const before = await catalog(page);
  await page.mouse.move(1, 1);
  const cards = await cardLayout(page);
  assert.equal(cards.length, 4, 'Start with a complete row of unfiled canvases');
  const gap = await grid.evaluate(el => parseFloat(getComputedStyle(el).rowGap) * el.currentCSSZoom);
  const first = cards[0], empty = await slot.boundingBox();
  nearly(empty.x, first.x, 'The trailing row starts at the first column');
  nearly(empty.y, first.y + first.height + gap, 'A full row leaves a card-height row below');
  nearly(empty.width, first.width, 'The create target matches the card width');
  nearly(empty.height, first.height, 'The create target matches the card height');
  const opacity = value => page.waitForFunction(expected =>
    getComputedStyle(document.querySelector('[data-library-create-slot]')).opacity === expected, value);
  await opacity('0');
  await slot.hover();
  await opacity('1');
  assert.deepEqual(await cardLayout(page), cards, 'Hover never displaces a canvas');
  await page.mouse.move(empty.x + empty.width + 2 * gap, empty.y + empty.height / 2);
  await opacity('0');
  assert.equal((await catalog(page)).projects.length, before.projects.length, 'Hover alone never creates');
  await slot.click();
  await grid.locator('[data-canvas-library-card]').nth(4).waitFor();
  const partial = await slot.boundingBox();
  nearly(partial.x, empty.x + empty.width + gap, 'An incomplete row uses the next column');
  nearly(partial.y, empty.y, 'An incomplete row does not add another row');
  nearly((await grid.boundingBox()).height, 2 * first.height + gap, 'The trailing space is exactly one row');
  await slot.dblclick({ delay: 110 });
  await frames(page, 4);
  const after = await catalog(page);
  assert.equal(after.projects.length, before.projects.length + 2, 'Single and double clicks each add exactly one canvas');
  assert.equal(after.activeId, before.activeId, 'The second click cannot enter the newly created card');
  assert.ok(await library(page).isVisible());
  await folder(page, ids.otherFolder).click();
  const lastAction = grid.locator('[data-library-delete]').last();
  await lastAction.focus();
  await page.keyboard.press('Tab');
  await slot.and(page.locator(':focus-visible')).waitFor();
  await opacity('1');
  await page.keyboard.press('Enter');
  await page.waitForFunction(n => window.__projects.getState().projects.length === n + 1, after.projects.length);
  const created = (await catalog(page)).projects.find(item => !after.projects.some(old => old.id === item.id));
  assert.equal(created.folderId, ids.otherFolder, 'Keyboard creation belongs to the open folder');
  console.log('PASS trailing creation row, adjacent slot, hover, keyboard, double-click and active canvas');
}

/** All gestures target production components; no duplicate library or fake store. */
export async function checkLibraryMagnetic(page, { openLibrary, ready, ids, output }) {
  await page.setViewportSize({ width: 1874, height: 988 });
  await folder(page, 'all').click();
  await frames(page);
  const baselineGraph = await liveGraph(page);
  const initial = await dimensions(page);
  checkDesktopGrid(initial, 'Wide desktop');
  assert.ok(initial.page.right <= 1674, 'At 1874px the working canvas remains visibly exposed to the right');
  nearly(initial.page.right - initial.main.right, (8 + 1) * initial.scale, 'The fixed edge and its border bound the results pane');
  if (output) await page.screenshot({ path: join(output, 'magnetic-desktop.png') });

  await checkAdaptiveLibraryWidth(page, initial);
  await checkFolderStacks(page, ids, initial);
  await checkDragSurfaceIsolation(page, ids, output, openLibrary);
  await checkSidebarDropTargets(page, ids);
  await folder(page, ids.folder).click();
  const sourceBefore = (await catalog(page)).projects.find(project => project.id === ids.source);
  const sourceGraphBefore = await storedGraph(page, ids.source);
  const pendingBefore = await catalog(page);
  const pendingBounds = await card(page, ids.source).locator('.canvas-library-card-open').boundingBox();
  await page.mouse.move(pendingBounds.x + pendingBounds.width / 2, pendingBounds.y + pendingBounds.height * .3);
  await page.mouse.down();
  await frames(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400); // Holding past the old suppression window must still cancel the click.
  await page.mouse.up();
  await frames(page);
  assert.ok(await library(page).isVisible(), 'Escape cancels the pressed card without dismissing its library');
  assert.equal(await page.locator('.canvas-library-drag-preview').count(), 0, 'A sub-threshold press creates no drag avatar');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Cancelling a pending drag suppresses its later click');
  assert.deepEqual(await catalog(page), pendingBefore, 'Cancelling before the threshold never writes an order');
  await card(page, ids.source).locator('[data-library-preview]').click();
  await page.locator(`[data-library-preview-dialog="${ids.source}"]`).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-library-preview-dialog]').waitFor({ state: 'hidden' });
  assert.ok(await library(page).isVisible(), 'A fresh explicit overview click works after cancelling the press');
  const originalGroup = await main(page).locator('[data-canvas-library-card]').evaluateAll(elements =>
    elements.map(element => element.dataset.canvasLibraryCard));
  const targetBounds = await card(page, ids.last).boundingBox();
  assert.ok(targetBounds.y > pendingBounds.y + pendingBounds.height, 'The drag crosses into the second row of the open folder');
  await pointerDrag(page, card(page, ids.source), { x: targetBounds.x + targetBounds.width * .86, y: targetBounds.y + 55 }, { release: false });
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 1, 'Exactly one invisible source slot reserves layout');
  const avatar = await page.locator('.canvas-library-drag-preview').boundingBox();
  nearly(avatar.width, initial.card.width, 'The dragged canvas keeps its real card dimensions', 3);
  nearly(avatar.height, initial.card.height, 'The dragged canvas keeps its full preview and footer height', 3);
  assert.equal(await library(page).locator('aside').getAttribute('data-library-dragging'), null, 'Overview sorting remains owned by the main pane');
  assert.equal(await sidebarCanvas(page, ids.source).evaluate(el => getComputedStyle(el).visibility), 'visible',
    'Dragging an overview card leaves the matching directory row visible');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Pointer dragging does not open a card preview');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  await page.waitForFunction(({ source, last }) => {
    const order = window.__projects.getState().projectOrder;
    return order && order.indexOf(source) > order.indexOf(last);
  }, ids);
  const ordered = await catalog(page);
  const expectedGroup = originalGroup.filter(id => id !== ids.source);
  expectedGroup.splice(expectedGroup.indexOf(ids.last) + 1, 0, ids.source);
  const memberIds = new Set(ordered.projects.filter(project => project.folderId === ids.folder && !project.archived).map(project => project.id));
  assert.deepEqual(ordered.projectOrder.filter(id => memberIds.has(id)), expectedGroup,
    'The magnetic preview commits the exact requested slot after the target');
  assert.equal(ordered.projects.find(project => project.id === ids.source).folderId, ids.folder);
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Releasing a drag suppresses the card-opening click');
  assert.deepEqual(await storedGraph(page, ids.source), sourceGraphBefore, 'Sorting does not rewrite the graph record');

  assert.equal(await main(page).locator('[data-library-card-menu],[data-library-move-earlier],[data-library-move-later]').count(), 0,
    'Card management does not retain the removed menu or up/down commands');
  const overviewButton = card(page, ids.source).locator('[data-library-preview]');
  await overviewButton.focus(); await page.keyboard.press('Enter');
  await page.locator(`[data-library-preview-dialog="${ids.source}"]`).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-library-preview-dialog]').waitFor({ state: 'hidden' });
  await overviewButton.and(page.locator(':focus')).waitFor();
  const renameButton = card(page, ids.source).locator('[data-library-rename]');
  await renameButton.focus(); await page.keyboard.press('Enter');
  await card(page, ids.source).locator('[data-library-rename-input]').waitFor();
  await page.keyboard.press('Escape');
  await card(page, ids.source).locator('[data-library-rename-input]').waitFor({ state: 'hidden' });
  await renameButton.and(page.locator(':focus')).waitFor();
  assert.deepEqual((await catalog(page)).projectOrder, ordered.projectOrder, 'Keyboard access to direct actions preserves the pointer-produced order');

  const beforeCancel = await catalog(page);
  const firstBounds = await card(page, ids.active).boundingBox();
  await pointerDrag(page, card(page, ids.source), { x: firstBounds.x + 10, y: firstBounds.y + 40 }, { release: false });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  assert.deepEqual(await catalog(page), beforeCancel, 'Escape cancels the pending placement without saving');
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 0, 'Cancellation restores the original slot');
  assert.ok(await library(page).isVisible(), 'Drag Escape dismisses only the gesture');

  const destination = library(page).locator(`aside [data-library-folder-row="${ids.otherFolder}"]`);
  const destinationBounds = await destination.boundingBox();
  await pointerDrag(page, sidebarCanvas(page, ids.source), {
    x: destinationBounds.x + destinationBounds.width * .6,
    y: destinationBounds.y + destinationBounds.height / 2,
  });
  await page.waitForFunction(({ source, otherFolder }) =>
    window.__projects.getState().projects.find(project => project.id === source)?.folderId === otherFolder, ids);
  const moved = await catalog(page), sourceAfter = moved.projects.find(project => project.id === ids.source);
  assert.deepEqual(sourceAfter, { ...sourceBefore, folderId: ids.otherFolder, folderPlacementRevision: sourceAfter.folderPlacementRevision },
    'Cross-folder dragging changes only membership and its placement revision');
  assert.deepEqual(await liveGraph(page), baselineGraph, 'Sorting and moving preserve the active graph and its timestamps');
  assert.deepEqual(await storedGraph(page, ids.source), sourceGraphBefore);
  const persistedOrder = clone(moved.projectOrder);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  await openLibrary(page);
  const reloaded = await catalog(page);
  assert.deepEqual(reloaded.projectOrder, persistedOrder, 'Custom UUID order survives a real reload');
  assert.equal(reloaded.projects.find(project => project.id === ids.source).folderId, ids.otherFolder);
  await folder(page, ids.otherFolder).click();
  await card(page, ids.source).waitFor();
  assert.equal(await card(page, ids.source).locator('time').getAttribute('datetime'), new Date(sourceBefore.createdAt).toISOString(),
    'The displayed card date is the original creation date');
  console.log('PASS magnetic slots, pointer sorting, keyboard direct actions, directory-owned cross-folder move, pending/active Escape, UUID/date and reload persistence');

  await page.evaluate(() => {
    window.__magneticClipboard = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.__magneticClipboard.push(text); },
    } });
  });
  const uuid = card(page, ids.source).locator('[data-project-uuid]');
  assert.equal(await uuid.locator('code').innerText(), ids.source.slice(0, 8));
  const restingCode = await uuid.locator('code').boundingBox();
  await uuid.hover();
  assert.ok(await uuid.locator('svg').isVisible(), 'Hovering the short UUID shows the copy action');
  const glyph = await uuid.locator('svg').boundingBox(), hoveredCode = await uuid.locator('code').boundingBox();
  assert.ok(glyph.x + glyph.width < hoveredCode.x, 'The copy icon never covers the short UUID');
  nearly(hoveredCode.x, restingCode.x, 'The code stays still when the copy icon appears', .25);
  await uuid.click();
  assert.deepEqual(await page.evaluate(() => window.__magneticClipboard), [ids.source], 'Compact UUID copies the full identity');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'UUID action does not open the canvas');
  const scopedNew = await createFromBlank(page);
  assert.equal(scopedNew.folderId, ids.otherFolder, 'Folder whitespace creates into the open folder');
  await folder(page, 'all').click();
  const groupedNew = await createFromBlank(page, ids.folder);
  assert.equal(groupedNew.folderId, ids.folder, 'Group gutters create into that exact folder');
  const countBeforeTitle = (await catalog(page)).projects.length;
  await main(page).locator('h1').dblclick();
  await frames(page);
  assert.equal((await catalog(page)).projects.length, countBeforeTitle, 'Double-clicking a title does not create a canvas');
  await folder(page, ids.emptyFolder).click();
  const emptyNew = await createFromBlank(page);
  assert.equal(emptyNew.folderId, ids.emptyFolder, 'An empty folder uses the same whitespace creation path');
  assert.equal((await catalog(page)).activeId, ids.active);
  console.log('PASS full UUID copy and context-aware blank creation without activating a canvas');

  await folder(page, ids.folder).click();
  const beforeCopy = await catalog(page), originalIds = beforeCopy.projects.map(project => project.id);
  const originalResourceGraph = await storedGraph(page, ids.copy);
  const graphBeforeCopy = await liveGraph(page);
  await card(page, ids.copy).locator('[data-library-duplicate]').click();
  await page.waitForFunction(known => window.__projects.getState().projects.length === known.length + 1, originalIds);
  const afterCopy = await catalog(page), duplicate = afterCopy.projects.find(project => !originalIds.includes(project.id));
  assert.ok(duplicate && duplicate.id !== ids.copy, 'Duplicate has a new canvas UUID');
  assert.equal(duplicate.folderId, ids.folder, 'Duplicate stays in its source folder');
  assert.equal(afterCopy.activeId, ids.active, 'Duplicating an inactive canvas does not switch the active graph');
  const copied = await page.evaluate(async ({ original, copy }) => {
    const { readStoredCanvas } = await import('/src/lib/canvas-library-files.ts');
    const { loadAttachmentContent } = await import('/src/lib/attachment-vault.ts');
    const snapshot = async id => {
      const graph = await readStoredCanvas(id);
      return {
        nodes: await Promise.all(graph.nodes.map(async node => ({ id: node.id, question: node.data.question,
          responses: node.data.responses,
          attachments: await Promise.all((node.data.attachments ?? []).map(async attachment => ({
            id: attachment.id, name: attachment.name, type: attachment.type, treePath: attachment.treePath,
            content: await loadAttachmentContent(attachment),
          }))),
        }))),
        edges: graph.edges.map(edge => ({ id: edge.id, source: edge.source, target: edge.target })),
      };
    };
    return { original: await snapshot(original), copy: await snapshot(copy) };
  }, { original: ids.copy, copy: duplicate.id });
  assert.deepEqual(copied.copy, copied.original, 'Native backup/import duplication preserves nodes, edges and vaulted resource bytes');
  assert.ok(copied.copy.nodes.some(node => node.attachments.some(attachment => attachment.content.length > 0)), 'Resource assertion covers actual content');
  assert.deepEqual(await storedGraph(page, ids.copy), originalResourceGraph, 'Duplication leaves the original graph record untouched');
  assert.deepEqual(await liveGraph(page), graphBeforeCopy, 'Duplication leaves the live canvas and metadata untouched');
  console.log('PASS direct duplicate action, native graph/resource fidelity, new UUID and unchanged active graph');

  await library(page).locator('[data-library-archived]').click();
  const archivedCard = card(page, ids.archived);
  await archivedCard.waitFor();
  await expectCursor(archivedCard, 'neutral');
  await expectCursor(archivedCard.locator('.canvas-library-card-open'), 'action');
  assert.equal(await main(page).locator('[data-library-create-slot]').count(), 0, 'Archive never offers creation');
  const archivedBefore = (await catalog(page)).projects.find(project => project.id === ids.archived);
  await archivedCard.locator('[data-library-restore]').click();
  await page.waitForFunction(id => !window.__projects.getState().projects.find(project => project.id === id)?.archived, ids.archived);
  await folder(page, ids.otherFolder).click();
  await card(page, ids.archived).locator('[data-library-archive]').click();
  await page.waitForFunction(id => window.__projects.getState().projects.find(project => project.id === id)?.archived === true, ids.archived);
  const archivedAfter = (await catalog(page)).projects.find(project => project.id === ids.archived);
  assert.equal(archivedAfter.id, archivedBefore.id);
  assert.equal(archivedAfter.createdAt, archivedBefore.createdAt);
  assert.equal((await catalog(page)).activeId, ids.active);
  await library(page).locator('[data-library-archived]').click();
  await card(page, ids.archived).waitFor();
  console.log('PASS existing archive/restore semantics and identity preservation');

  await folder(page, 'all').click();
  // Crossing back from a stacked layout can round a fractional gutter down.
  // The stack and the cards must agree on the number of tracks after resizing.
  for (const [width, columns] of [[280, 1], [1562, 4], [1422, 4], [1320, 4], [1280, 4], [1180, 3], [825, 2], [610, 1], [1050, 3]]) {
    await page.setViewportSize({ width, height: 810 });
    await frames(page, 4);
    const layout = await main(page).locator(`[data-library-section-folder="${ids.folder}"] .canvas-library-grid`).evaluate(grid => ({
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      count: grid.children.length,
      rows: new Set([...grid.children].map(item => item.getBoundingClientRect().top)).size,
    }));
    assert.equal(layout.rows, 1, `${width}px: the folder uses one row`);
    assert.equal(layout.columns, columns, `${width}px: the grid reserves the available columns`);
    assert.equal(layout.columns, layout.count, `${width}px: the stack occupies the last available track`);
    if (columns === 4) {
      const desktop = await dimensions(page);
      assert.ok(desktop.nav.width > 0, `${width}px: directory is docked`);
      checkDesktopGrid(desktop, `${width}px after leaving the stacked layout`);
    }
  }
  for (const [width, columns] of [[1400, 4], [1280, 4], [1100, 3], [825, 2], [700, 1], [610, 1]]) {
    await page.setViewportSize({ width, height: 812 }); await frames(page, 3);
    const measured = await dimensions(page);
    assert.ok(measured.nav.width >= 256 * measured.scale - 1, `${width}px keeps a usable directory`);
    assert.ok(measured.nav.right <= measured.main.x, `${width}px keeps the directory beside the collection`);
    assert.equal(measured.columns, columns, `${width}px: reduce tracks to keep the directory`);
    if (columns === 1) continue;
    assert.equal(measured.mainOverflow || measured.documentOverflow, false, `${width}px has no horizontal scrolling`);
    checkCardGeometry(measured, `${width}px docked`);
  }
  for (const [width, columns] of [[375, 1], [280, 1]]) {
    await page.setViewportSize({ width, height: 812 }); await frames(page, 3);
    assert.ok(await library(page).locator('aside').isVisible(), `${width}px keeps the directory visible`);
    assert.equal(await library(page).getByRole('separator').count(), 0);
    if (width === 375) {
      const section = main(page).locator(`[data-library-section-folder="${ids.folder}"]`);
      assert.equal(await section.locator('[data-canvas-library-card]').count(), 0, 'One-column groups reserve the single slot for the stack');
      await section.locator('[data-library-folder-stack]').click();
      await card(page, ids.copy).waitFor();
    }
    const measured = await dimensions(page);
    assert.equal(measured.columns, columns, `${width}px: cards adapt to the stacked layout`);
    assert.equal(measured.mainOverflow || measured.documentOverflow, false, `${width}px has no horizontal scrolling`);
    assert.ok(measured.card.width <= measured.main.width, 'A narrow viewport contains each full card');
    checkCardGeometry(measured, `${width}px stacked`);
  }
  await page.setViewportSize({ width: 1874, height: 988 });
  console.log('PASS narrow collection containment and responsive card proportions');
  await checkCreateSlot(page, ids);
}

const fixtureIds = {
  active: 'magnetic-active', source: '11223344-5566-4788-99aa-bbccddeeff00', target: 'magnetic-target', copy: '22334455-6677-4899-aabb-ccddeeff0011',
  last: 'magnetic-last', other: 'magnetic-other', unfiled: 'magnetic-unfiled', archived: 'magnetic-archived',
  folder: 'magnetic-folder-a', otherFolder: 'magnetic-folder-b', emptyFolder: 'magnetic-folder-empty',
};

function fixtureGraph(id, attachments = []) {
  const node = (suffix, x) => ({ id: `${id}-${suffix}`, type: 'thought', position: { x, y: 100 }, data: {
    question: `${id} question ${suffix}`, response: `Saved answer ${suffix}`, responses: [`Saved answer ${suffix}`], responseIndex: 0,
    isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0,
    highlights: [], highlightMode: 'off', attachments: suffix === 'one' ? attachments : [], excludedAttachmentIds: [], includedAttachmentIds: [],
  } });
  return { version: 1, state: { nodes: [node('one', 100), node('two', 600)],
    edges: [{ id: `${id}-edge`, source: `${id}-one`, target: `${id}-two`, type: 'thought' }], events: [], lastNodeNumber: 2 } };
}

async function seedFixture(page) {
  const ids = fixtureIds;
  const projects = [
    [ids.active, '当前工作画布', ids.folder], [ids.source, '可拖拽的画布', ids.folder],
    [ids.target, '顺序目标画布', ids.folder], [ids.copy, '包含资源的画布', ids.folder], [ids.last, '第二行画布', ids.folder],
    [ids.other, '另一文件夹的画布', ids.otherFolder], [ids.unfiled, '未归类的画布', undefined],
    ['unfiled-2', '未归类画布 2'], ['unfiled-3', '未归类画布 3'], ['unfiled-4', '未归类画布 4'],
    [ids.archived, '已归档的画布', ids.otherFolder, true],
  ].map(([id, name, folderId, archived], position) => ({ id, name, folderId, archived,
    createdAt: Date.UTC(2026, 10, 1 + position, 8), updatedAt: Date.UTC(2026, 11, 8, 8) - position * 10000 }));
  const attachments = [
    { id: 'magnetic-text', name: 'notes.txt', type: 'text/plain', size: 21, content: 'Portable text content', treePath: 'notes/notes.txt' },
    { id: 'magnetic-resource', name: 'fixture.bin', type: 'application/octet-stream', size: 26, content: '',
      contentInVault: true, opaqueFile: true, treePath: 'assets/fixture.bin' },
  ];
  const graphs = projects.map(project => [project.id, fixtureGraph(project.id, project.id === ids.copy ? attachments : [])]);
  await page.evaluate(async ({ projects, graphs, ids }) => {
    for (const [key, value] of Object.entries({ 'thoughtdag.seeded': 'yes', 'thoughtdag.tutorialDone': '1',
      'thoughtdag.lang': 'zh', 'thoughtdag.lighting': 'dark' })) localStorage.setItem(key, value);
    const request = indexedDB.open('keyval-store', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keyval');
    const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const tx = db.transaction('keyval', 'readwrite'), store = tx.objectStore('keyval');
    store.put({ activeId: ids.active, projects, folders: [
      { id: ids.folder, name: '研究材料' }, { id: ids.otherFolder, name: '项目构思' }, { id: ids.emptyFolder, name: '空文件夹' },
    ] }, 'thoughtdag:projects');
    for (const [id, graph] of graphs) store.put(JSON.stringify(graph), 'thoughtdag:project:' + id);
    store.put(btoa('Portable vaulted resource.'), 'att-content:magnetic-resource');
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, { projects, graphs, ids });
}

async function ready(page) {
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__ui);
  await page.evaluate(() => {
    window.__ui.getState().setReleaseNotesOpen(false); window.__ui.getState().setTutorialOpen(false);
  });
  // Boot normalization may legitimately touch the graph once. Observe the
  // settled baseline before asserting that library gestures preserve it.
  await page.waitForTimeout(1150);
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
}

async function openLibrary(page) {
  await page.locator('[data-project-switcher] .canvas-project-button').click();
  await page.locator('[data-project-menu] [data-open-canvas-library]').click();
  await library(page).waitFor();
}

async function runFixture() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const localTests = join(root, 'local-tests');
  await mkdir(localTests, { recursive: true });
  const output = await mkdtemp(join(localTests, 'library-magnetic-'));
  const executablePath = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  const sqlite = process.argv.includes('--sqlite'), dataRoot = join(output, 'data');
  const vite = await createTestServer({ server: { open: false, hmr: false, watch: null }, logLevel: 'error',
    plugins: sqlite ? [{ name: 'magnetic-isolated-storage', configureServer(server) {
      server.middlewares.use(createBrowserStorage({ dataRoot, database: true }));
    } }] : [],
  });
  let browser, page;
  try {
    await vite.listen();
    const url = vite.resolvedUrls.local[0], origin = new URL(url).origin;
    browser = await chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1874, height: 988 }, locale: 'zh-CN', reducedMotion: 'no-preference', serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const request = new URL(route.request().url());
      if (request.origin !== origin || request.pathname.startsWith('/api/')) return route.abort();
      if (!sqlite && request.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404, body: '' });
      return route.continue();
    });
    page = await context.newPage(); page.setDefaultTimeout(20000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('/favicon.svg', url).href);
    await seedFixture(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready(page); await openLibrary(page);
    await checkLibraryMagnetic(page, { openLibrary, ready, ids: fixtureIds, output });
    if (sqlite) assert.equal((await readFile(join(dataRoot, 'thoughtdag.sqlite'))).toString('ascii', 0, 15), 'SQLite format 3');
    assert.deepEqual(errors, [], 'Production components raised no uncaught browser errors');
    console.log(`PASS focused magnetic library fixture (${sqlite ? 'SQLite' : 'IndexedDB'}). Artifacts: ${output}`);
  } catch (error) {
    await page?.screenshot({ path: join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
    console.error('Magnetic library fixture artifacts:', output);
    throw error;
  } finally { await browser?.close(); await vite.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runFixture();
