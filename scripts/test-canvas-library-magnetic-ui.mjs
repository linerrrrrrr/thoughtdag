// Exercise the production library and storage boundary with an isolated catalog.
// Run directly for a focused fixture; importing this file only exports the checks.
import assert from 'node:assert/strict';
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
  return main(page).evaluate(el => {
    const page = el.closest('.canvas-library-page'), nav = page.querySelector('.canvas-library-nav');
    const firstCard = el.querySelector('[data-canvas-library-card]');
    const grid = el.querySelector('.canvas-library-grid');
    const rect = element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const css = getComputedStyle(el), scale = el.getBoundingClientRect().width / el.offsetWidth;
    return {
      page: rect(page), main: rect(el), nav: rect(nav), card: firstCard && rect(firstCard),
      columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      gap: grid ? parseFloat(getComputedStyle(grid).columnGap) * scale : 0,
      scale, inset: (parseFloat(css.paddingLeft) + parseFloat(css.paddingRight)) * scale,
      scrollbar: (el.offsetWidth - el.clientWidth) * scale,
      mainOverflow: el.scrollWidth > el.clientWidth + 1,
      documentOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
}

async function pointerDrag(page, source, destination, { release = true, hold = 0 } = {}) {
  const bounds = await source.boundingBox();
  assert.ok(bounds, 'The real drag source has a rendered rectangle');
  const start = { x: bounds.x + bounds.width * .45, y: bounds.y + Math.min(bounds.height * .3, 55) };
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
  const before = await catalog(page), mainBefore = await cardLayout(page);
  const row = sidebarCanvas(page, ids.source).locator('..');
  const sourceBounds = await row.boundingBox();
  const targetBounds = await sidebarCanvas(page, ids.target).boundingBox();
  const target = { x: targetBounds.x + targetBounds.width * .55, y: targetBounds.y + targetBounds.height * .85 };
  await pointerDrag(page, sidebarCanvas(page, ids.source), target, { release: false, hold: 400 });
  await checkSidebarAvatar(page, sourceBounds, row);
  assert.equal(await nav.getAttribute('data-library-dragging'), ids.source, 'The directory owns its active pointer gesture');
  assert.equal(await main(page).getAttribute('data-library-dragging'), null, 'The main pane does not adopt a directory gesture');
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 0, 'A directory preview does not hide any overview card');
  assert.deepEqual(await cardLayout(page), mainBefore, 'A directory preview does not rearrange the main pane');
  assert.deepEqual(await catalog(page), before, 'Directory magnetic previews do not save until release');
  if (output) await page.screenshot({ path: join(output, 'magnetic-sidebar-drag.png') });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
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

  // A short viewport makes both panes genuinely scrollable. Hovering at the
  // other pane's bottom must neither auto-scroll it nor accept the placement.
  await page.setViewportSize({ width: 1874, height: 360 });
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
  assert.equal(await nav.evaluate(el => el.scrollTop), 0, 'A main-pane gesture cannot auto-scroll the directory');
  assert.equal(await nav.getAttribute('data-library-dragging'), null, 'The directory does not adopt a main-pane gesture');
  assert.equal(await nav.locator('.is-drag-placeholder,[data-library-drop]').count(), 0, 'A main-pane gesture creates no directory placeholder or target');
  assert.equal(await sidebarCanvas(page, ids.source).evaluate(el => getComputedStyle(el).visibility), 'visible');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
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
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await frames(page);
}

async function checkAdaptiveLibraryWidth(page) {
  const nav = library(page).locator('aside');
  const navResize = library(page).locator('.canvas-library-resize');
  const panelResize = library(page).locator('.canvas-library-panel-resize');
  const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem('thoughtdag:canvas-library:layout:v1') ?? '{}'));
  const assertThreeColumns = async label => {
    await frames(page, 3);
    const layout = await dimensions(page);
    assert.equal(layout.columns, 3, `${label}: sufficient width keeps three complete columns`);
    assert.equal(layout.mainOverflow || layout.documentOverflow, false, `${label}: no horizontal overflow`);
    assert.ok(layout.main.width - layout.inset - layout.scrollbar >= 3 * layout.card.width + 2 * layout.gap - 2,
      `${label}: measured grid space accommodates its three cards and actual gaps`);
  };
  await resizeDrag(page, navResize, 45);
  const savedNav = await preference();
  assert.equal(typeof savedNav.navWidth, 'number', 'A directory resize persists the changed boundary');
  assert.equal(savedNav.panelWidth, undefined, 'A directory resize does not freeze the automatic outer-panel width');
  await navResize.dblclick();
  assert.equal((await preference()).navWidth, undefined, 'Directory reset clears its fixed-width preference');

  // A browser zoom changes the effective CSS viewport. Resetting while that
  // viewport is narrow must not freeze the narrower width after it expands.
  await page.setViewportSize({ width: 1562, height: 988 });
  await frames(page, 3);
  await panelResize.dblclick();
  assert.equal((await preference()).panelWidth, undefined, 'Panel reset restores automatic width instead of storing the current viewport limit');
  await page.setViewportSize({ width: 1874, height: 988 });
  await assertThreeColumns('Returning from a narrower CSS viewport');
  await nav.locator('.canvas-library-desktop-only').click();
  await nav.waitFor({ state: 'hidden' });
  await assertThreeColumns('Collapsed directory');
  await library(page).locator('[data-library-nav-toggle]').click();
  await nav.waitFor();
  await assertThreeColumns('Reopened directory');

  const beforeZoom = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio }));
  await page.keyboard.press('Control+Shift+Equal');
  await frames(page, 3);
  const afterZoom = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio }));
  if (afterZoom.width !== beforeZoom.width || afterZoom.dpr !== beforeZoom.dpr) {
    try {
      assert.ok(afterZoom.width < beforeZoom.width, 'The native zoom accelerator actually reduces the CSS viewport');
      await panelResize.dblclick();
      assert.equal((await preference()).panelWidth, undefined, 'Reset during native browser zoom preserves automatic width');
    } finally { await page.keyboard.press('Control+0'); }
    await page.waitForFunction(expected => innerWidth === expected.width && devicePixelRatio === expected.dpr, beforeZoom);
    await assertThreeColumns('Native Ctrl+Shift++ then Ctrl+0');
  } else {
    console.log('SKIP native browser zoom accelerator: this Chromium renderer has no browser-level shortcut handler; CSS viewport and UI-density paths are tested separately');
  }

  const priorScale = await page.evaluate(() => document.documentElement.style.getPropertyValue('--ui-scale'));
  try {
    await page.setViewportSize({ width: 2600, height: 1200 });
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-scale', '1'));
    await assertThreeColumns('UI density 100% in a sufficiently wide viewport');
    nearly((await dimensions(page)).scale, 1, 'The UI-density regression changes the real rendered scale', .01);
    await resizeDrag(page, panelResize, -300);
    await panelResize.dblclick();
    await assertThreeColumns('Panel reset at UI density 100%');
    assert.equal((await preference()).panelWidth, undefined);
  } finally {
    await page.evaluate(value => {
      if (value) document.documentElement.style.setProperty('--ui-scale', value);
      else document.documentElement.style.removeProperty('--ui-scale');
    }, priorScale);
    await page.setViewportSize({ width: 1874, height: 988 });
  }
  await assertThreeColumns('Restored UI density and viewport');
  console.log('PASS independent width preferences, adaptive three-column reset, collapse/reopen and actual UI-density changes');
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
  assert.equal(after.activeId, before.activeId, 'Blank creation keeps the working canvas active');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Blank creation remains in the library');
  return added[0];
}

/** All gestures target production components; no duplicate library or fake store. */
export async function checkLibraryMagnetic(page, { openLibrary, ready, ids, output }) {
  await page.setViewportSize({ width: 1874, height: 988 });
  await folder(page, 'all').click();
  await frames(page);
  const baselineGraph = await liveGraph(page);
  const initial = await dimensions(page);
  assert.equal(initial.columns, 3, 'The default maximum presents exactly three screenshot-sized cards');
  nearly(initial.card.width / initial.card.height, 5 / 3, 'The complete card keeps the requested 5:3 ratio', .015);
  nearly(initial.card.height, 227, 'Wide-screen card height stays at the screenshot scale', 2);
  assert.ok(initial.page.right <= 1674, 'At 1874px the working canvas remains visibly exposed to the right');
  const fixedChrome = initial.nav.width + initial.inset + initial.scrollbar + (6 + 8 + 1) * initial.scale;
  assert.ok(initial.page.width <= fixedChrome + initial.card.width * 3 + initial.gap * 2 + 3,
    'The panel cap includes at most three cards, two gaps, and actual chrome');
  assert.equal(initial.mainOverflow || initial.documentOverflow, false, 'The collection has no horizontal overflow');
  if (output) await page.screenshot({ path: join(output, 'magnetic-desktop.png') });
  console.log('PASS maximum panel width, exposed canvas, 5:3 cards and horizontal containment');

  const navResize = library(page).locator('.canvas-library-resize');
  const panelResize = library(page).locator('.canvas-library-panel-resize');
  await resizeDrag(page, navResize, 48);
  const wider = await dimensions(page);
  nearly(wider.nav.width, initial.nav.width + 48, 'Navigation resizes in screen coordinates', 3);
  nearly(wider.card.width, initial.card.width, 'Navigation resizing does not enlarge the cards');
  const navPreference = await page.evaluate(() => localStorage.getItem('thoughtdag:canvas-library:layout:v1'));
  await resizeDrag(page, navResize, -45, { cancel: true });
  nearly((await dimensions(page)).nav.width, wider.nav.width, 'Escape restores the navigation width');
  assert.equal(await page.evaluate(() => localStorage.getItem('thoughtdag:canvas-library:layout:v1')), navPreference,
    'Cancelled resizing does not overwrite the saved layout');
  assert.ok(await library(page).isVisible(), 'Resize Escape does not dismiss the library');
  await navResize.dblclick();
  nearly((await dimensions(page)).nav.width, initial.nav.width, 'Double-click restores default navigation width');
  await resizeDrag(page, navResize, -250);
  nearly((await dimensions(page)).nav.width, 224, 'Navigation enforces its screen-space minimum', 3);
  await resizeDrag(page, navResize, 800);
  nearly((await dimensions(page)).nav.width, 360, 'Navigation enforces its screen-space maximum', 3);
  await navResize.dblclick();
  await resizeDrag(page, panelResize, -initial.card.width * .8);
  const compact = await dimensions(page);
  assert.ok(compact.page.width < initial.page.width - 100, 'The panel divider reduces the actual panel');
  assert.equal(compact.columns, 2, 'Reduced width lays out two complete cards');
  nearly(compact.card.width, initial.card.width, 'Panel resizing preserves card width');
  assert.equal(compact.mainOverflow, false, 'Two-column layout stays horizontally contained');
  await resizeDrag(page, panelResize, -70, { cancel: true });
  nearly((await dimensions(page)).page.width, compact.page.width, 'Escape restores the panel width');
  await panelResize.dblclick();
  nearly((await dimensions(page)).page.width, initial.page.width, 'Double-click restores maximum panel width', 3);
  await resizeDrag(page, panelResize, 200);
  nearly((await dimensions(page)).page.width, initial.page.width, 'Panel expansion stops at three-card cap', 3);
  await resizeDrag(page, panelResize, -1000);
  const minimum = await dimensions(page);
  assert.ok(minimum.columns >= 1, 'Panel minimum retains a complete card');
  nearly(minimum.card.width, initial.card.width, 'Minimum panel does not squeeze the card');
  assert.equal(minimum.mainOverflow, false, 'Minimum panel has no horizontal overflow');
  await panelResize.dblclick();
  console.log('PASS navigation and panel resizing, bounds, cancel and reset');

  await checkAdaptiveLibraryWidth(page);
  await checkDragSurfaceIsolation(page, ids, output, openLibrary);
  await checkSidebarDropTargets(page, ids);
  await folder(page, ids.folder).click();
  const sourceBefore = (await catalog(page)).projects.find(project => project.id === ids.source);
  const sourceGraphBefore = await storedGraph(page, ids.source);
  const pendingBefore = await catalog(page);
  const pendingBounds = await card(page, ids.source).locator('.canvas-library-card-open').boundingBox();
  await page.mouse.move(pendingBounds.x + pendingBounds.width / 2, pendingBounds.y + 35);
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
  const targetBounds = await card(page, ids.target).boundingBox();
  await pointerDrag(page, card(page, ids.source), { x: targetBounds.x + targetBounds.width * .86, y: targetBounds.y + 55 }, { release: false });
  assert.equal(await main(page).locator('.is-drag-placeholder').count(), 1, 'Exactly one invisible source slot reserves layout');
  const avatar = await page.locator('.canvas-library-drag-preview').boundingBox();
  nearly(avatar.width, initial.card.width, 'The dragged canvas keeps its real card dimensions', 3);
  assert.equal(await library(page).locator('aside').getAttribute('data-library-dragging'), null, 'Overview sorting remains owned by the main pane');
  assert.equal(await sidebarCanvas(page, ids.source).evaluate(el => getComputedStyle(el).visibility), 'visible',
    'Dragging an overview card leaves the matching directory row visible');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'Pointer dragging does not open a card preview');
  await page.mouse.up();
  await page.locator('.canvas-library-drag-preview').waitFor({ state: 'hidden' });
  await page.waitForFunction(({ source, target }) => {
    const order = window.__projects.getState().projectOrder;
    return order && order.indexOf(source) > order.indexOf(target);
  }, ids);
  const ordered = await catalog(page);
  const expectedGroup = originalGroup.filter(id => id !== ids.source);
  expectedGroup.splice(expectedGroup.indexOf(ids.target) + 1, 0, ids.source);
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
  await card(page, ids.source).locator('[data-project-uuid]').click();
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
  assert.equal(await archivedCard.getAttribute('data-cursor'), 'neutral', 'Archived cards do not advertise dragging');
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
  for (const viewport of [{ width: 1050, height: 800 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport); await frames(page);
    const measured = await dimensions(page);
    assert.equal(measured.mainOverflow || measured.documentOverflow, false, `${viewport.width}px has no horizontal scrolling`);
    assert.ok(measured.card.width <= measured.main.width, 'A narrow viewport contains each full card');
    nearly(measured.card.width / measured.card.height, 5 / 3, 'Responsive cards preserve their aspect ratio', .02);
  }
  await page.setViewportSize({ width: 1874, height: 988 });
  console.log('PASS narrow collection containment and responsive card proportions');
}

const fixtureIds = {
  active: 'magnetic-active', source: '11223344-5566-4788-99aa-bbccddeeff00', target: 'magnetic-target', copy: '22334455-6677-4899-aabb-ccddeeff0011',
  other: 'magnetic-other', unfiled: 'magnetic-unfiled', archived: 'magnetic-archived',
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
    [ids.target, '顺序目标', ids.folder], [ids.copy, '包含资源的画布', ids.folder],
    [ids.other, '另一文件夹的画布', ids.otherFolder], [ids.unfiled, '未归类的画布', undefined],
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
