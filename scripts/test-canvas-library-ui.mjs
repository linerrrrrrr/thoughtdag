// Exercise the real switcher and library with a pre-folder catalog, optionally migrated to an isolated SQLite database.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { checkConcurrentOrganization, checkLibraryRedesign, checkPreviewFooter, openCardPreview, runCardAction } from './canvas-library-redesign-checks.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = await mkdtemp(join(tmpdir(), 'thoughtdag-library-ui-'));
// Allow four full-size canvases and room to drag the directory divider.
const desktopViewport = { width: 1680, height: 1000 };

function graph(id, question) {
  return { version: 1, nodes: [{ id, type: 'thought', position: { x: 100, y: 120 }, data: {
    question, response: '从这次访谈中提取线索。', responses: ['从这次访谈中提取线索。'], responseIndex: 0,
    isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0,
    highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
  } }], edges: [], events: [], lastNodeNumber: 1 };
}

async function seedLegacyCatalog(page) {
  const existing = [
    ['legacy-active', '工作草稿：用户研究笔记与跨团队产品规划讨论记录（含全部访谈材料）'], ['legacy-research', '访谈提纲'], ['legacy-archive', '前期结论'], ['legacy-other', '版本计划'],
  ].map(([id, name]) => ({ id, name, graph: graph(id + '-node', name + '的原始问题') }));
  await page.evaluate(async projects => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.lighting', 'light');
    const request = indexedDB.open('keyval-store', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keyval');
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('keyval', 'readwrite');
    const store = tx.objectStore('keyval');
    const now = Date.now();
    store.put({
      activeId: projects[0].id,
      projects: projects.map(({ id, name }, index) => ({ id, name, createdAt: now - index * 1000, updatedAt: now - index * 1000 })),
    }, 'thoughtdag:projects');
    for (const { id, graph } of projects) {
      const { version, ...state } = graph;
      store.put(JSON.stringify({ version, state }), 'thoughtdag:project:' + id);
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, existing);
}

const library = page => page.locator('[data-canvas-library]');
const switcher = page => page.locator('[data-project-switcher] .canvas-project-button');
const cards = page => library(page).locator('[data-canvas-library-card]');
const card = (page, id) => library(page).locator('[data-canvas-library-card="' + id + '"]');
const folder = (page, id) => library(page).locator('[data-library-folder="' + id + '"]');
const waitForCards = (page, count) => page.waitForFunction(n =>
  document.querySelectorAll('[data-canvas-library] [data-canvas-library-card]').length === n, count);

async function ready(page) {
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__ui);
  await page.evaluate(() => {
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setTutorialOpen(false);
  });
}

async function openLibrary(page) {
  await switcher(page).click();
  await page.locator('[data-project-menu] [data-open-canvas-library]').click();
  await library(page).waitFor();
}

async function checkLibraryEntryPoints(page) {
  const trigger = switcher(page);
  const menu = page.locator('[data-project-menu]');
  const menuEntry = menu.locator('[data-open-canvas-library]');
  const tip = page.locator('.tdag-tooltip');
  await trigger.click();
  const recent = menu.locator('[data-project-option="legacy-active"]');
  await expectCursor(recent, 'neutral');
  await expectCursor(menu.locator('[data-project-option="legacy-research"]'), 'action');
  const name = recent.locator('button:has([data-project-option-name])');
  await name.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await name.evaluate(el => document.activeElement === el));
  await tip.waitFor();
  assert.equal(await tip.innerText(), await name.getAttribute('aria-label'), 'focus reveals the clipped canvas name');
  await name.press('Tab');
  const rename = recent.getByRole('button', { name: '重命名', exact: true });
  await rename.and(page.locator(':focus-visible')).waitFor();
  await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await rename.elementHandle());
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  for (const startWithMenuOpen of [false, true]) {
    if (startWithMenuOpen) {
      await trigger.click();
      await menuEntry.waitFor();
      assert.equal(await library(page).isVisible(), false, 'A single click opens the recent canvases menu');
    }
    await trigger.dblclick();
    await library(page).waitFor();
    assert.equal(await menu.isVisible(), false, 'Double-click must replace the recent canvases menu');
    await page.keyboard.press('Escape');
    await library(page).waitFor({ state: 'hidden' });
    await trigger.and(page.locator(':focus')).waitFor();
    assert.equal(await menu.isVisible(), false, 'Closing the library must return directly to the canvas');
  }
  await page.keyboard.press('Enter');
  await menuEntry.waitFor();
  await menuEntry.press('Enter');
  await library(page).waitFor();
  await page.locator('.canvas-library-side-dismiss').hover();
  await page.waitForTimeout(450);
  assert.equal(await tip.count(), 0, 'hovering the dismiss area leaves the library unobscured');
  console.log('PASS double-click from either menu state, Escape focus restoration and keyboard menu entry');
}

async function checkPageInsets(page, label, inlineInset, requireScroll = false) {
  const main = library(page).getByRole('main');
  const sample = await main.evaluate(async el => {
    await document.fonts.ready;
    // Allow a changed container width or padding to reach the rendered layout.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scale = el.currentCSSZoom;
    const savedTop = el.scrollTop;
    const scrollTo = top => el.scrollTo({ top, behavior: 'instant' });
    try {
      scrollTo(0);
      const bounds = el.getBoundingClientRect();
      const left = bounds.left + el.clientLeft * scale;
      const top = bounds.top + el.clientTop * scale;
      const right = left + el.clientWidth * scale;
      const bottom = top + el.clientHeight * scale;
      const path = el.querySelector('.canvas-library-path');
      const results = el.querySelector('[data-collection-part="items"], .canvas-library-empty');
      const anchors = [path, el.querySelector('.canvas-library-toolbar')];
      const edges = anchors.map(anchor => {
        const rect = anchor.getBoundingClientRect();
        return { name: anchor.className || anchor.dataset.collectionPart, left: rect.left - left, right: right - rect.right };
      });
      for (const section of el.querySelectorAll('[data-collection-part="section"]')) {
        const box = section.getBoundingClientRect();
        edges.push({ name: 'section', left: box.left - left, right: right - box.right });
        for (const child of section.children) {
          const rect = child.getBoundingClientRect();
          edges.push({ name: child.className, left: rect.left - box.left, right: box.right - rect.right, expected: 0 });
        }
        const first = section.querySelector('[data-canvas-library-card], [data-library-folder-stack]');
        if (first) edges.push({ name: 'first item', left: first.getBoundingClientRect().left - box.left, expected: 0 });
      }
      const firstInset = path.getBoundingClientRect().top - top;
      scrollTo(el.scrollHeight);
      const contentEnd = el.querySelector('[data-collection-part="groups"]')?.lastElementChild;
      const lastBottom = (contentEnd ?? results).getBoundingClientRect().bottom;
      return {
        edges, scale, top: firstInset, bottom: bottom - lastBottom,
        bottomPadding: parseFloat(getComputedStyle(el).paddingBottom) * scale, scrolled: el.scrollTop > 0,
      };
    } finally {
      scrollTo(savedTop);
    }
  });
  const near = (edge, actual, logical) => {
    const expected = logical * sample.scale;
    assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${edge} inset ${actual}px, expected ${expected}px`);
  };
  for (const { name, left, right, expected = inlineInset } of sample.edges) {
    if (left !== undefined) near(name + ' left', left, expected);
    if (right !== undefined) near(name + ' right', right, expected);
  }
  near('top', sample.top, 16);
  if (requireScroll) assert.ok(sample.scrolled, label + ': exercise the actual end of a scrolling collection');
  if (sample.scrolled) near('bottom', sample.bottom, 32);
  else {
    near('bottom padding', sample.bottomPadding, 32);
    assert.ok(sample.bottom >= 32 * sample.scale - 1, label + ': short collections must retain their bottom inset');
  }
  console.log(`PASS ${label}: page insets, horizontal ${inlineInset * sample.scale}px, top ${sample.top}px, bottom ${sample.scrolled ? sample.bottom + 'px at scroll end' : 'minimum ' + sample.bottomPadding + 'px'}`);
}

async function checkCardSpacing(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const samples = await cards(page).evaluateAll(items => items.map(item => {
    const rect = el => el.getBoundingClientRect();
    const title = item.querySelector('.canvas-library-card-name-row');
    const meta = item.querySelector('.canvas-library-card-meta');
    const uuid = item.querySelector('.canvas-library-card-uuid');
    const body = item.querySelector('.canvas-library-card-body');
    const actions = item.querySelector('.canvas-library-card-actions');
    const path = item.querySelector('.canvas-library-card-path');
    const grid = item.closest('[data-collection-part="items"]');
    const scale = item.currentCSSZoom;
    const ruler = document.createElement('div');
    // Read both dimensions in one layout, before any motion rules can interpolate a change.
    ruler.style.width = 'var(--spacing-control-size)';
    ruler.style.height = 'var(--collection-detail-gap)';
    ruler.style.position = 'absolute';
    item.append(ruler);
    const { height: gap, width: controlHeight } = rect(ruler);
    ruler.remove();
    const bodyStyle = getComputedStyle(body);
    const firstTrack = parseFloat(bodyStyle.gridTemplateRows.split(' ')[0]) * scale;
    const firstTrackTop = rect(body).top + (parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.borderTopWidth)) * scale;
    const lastBottom = Math.max(rect(meta).bottom, rect(actions).bottom, path ? rect(path).bottom : 0);
    return {
      id: item.dataset.canvasLibraryCard, top: rect(item).top, bottom: rect(item).bottom,
      group: item.closest('[data-collection-part="section"]').getAttribute('aria-labelledby'),
      gridGap: parseFloat(getComputedStyle(grid).rowGap) * scale, gridWidth: rect(grid).width / scale,
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, scale,
      nameGap: rect(uuid).top - (firstTrackTop + firstTrack), gap,
      titleCenterOffset: rect(title).top + rect(title).height / 2 - (firstTrackTop + firstTrack / 2),
      nameHeight: rect(item.querySelector('[data-library-name]')).height, controlHeight,
      bottomGap: rect(body).bottom - lastBottom,
      cardTail: rect(item).bottom - rect(body).bottom,
      border: parseFloat(getComputedStyle(item).borderBottomWidth) * scale,
      inset: parseFloat(getComputedStyle(body).paddingBottom) * scale,
      hasUuid: !!item.querySelector('[data-project-uuid]'),
      menuCount: item.querySelectorAll('[data-library-card-menu]').length,
      directActions: actions.querySelectorAll('button').length,
      previewCount: item.querySelectorAll('[data-library-preview]').length,
      width: rect(item).width / scale, ratio: rect(item).width / rect(item).height,
      bodyHeight: rect(body).height,
    };
  }));
  let rowTop = null, rowBottom = null, currentGroup = null;
  for (const sample of samples) {
    const { id, nameGap, gap, bottomGap, cardTail, border, inset } = sample;
    assert.ok(Math.abs(nameGap - gap) <= .5,
      `${label} / ${id}: first row → second row ${nameGap}px, expected ${gap}px`);
    assert.ok(Math.abs(sample.titleCenterOffset) <= .5, 'The name remains centered in the first metadata row');
    assert.ok(sample.nameHeight >= sample.controlHeight - .5, 'The interactive name covers a complete control-height hit area');
    assert.equal(sample.hasUuid, true, 'Every canvas card exposes its compact UUID');
    assert.equal(sample.directActions, 5, 'Rename, archive/restore, duplicate, move and delete remain directly reachable');
    assert.equal(sample.previewCount, 1, 'A separate overview entry is visible on every card');
    const rowWidth = sample.columns * sample.width + (sample.columns - 1) * sample.gridGap / sample.scale;
    assert.ok(Math.abs(rowWidth - sample.gridWidth) <= 1, 'Card tracks fill the width shared with the header');
    assert.ok(Math.abs(sample.ratio - 25 / 16) < .015, 'Whole cards retain a 25:16 ratio');
    const expectedBodyHeight = 2 * sample.controlHeight + gap + 2 * inset;
    assert.ok(Math.abs(sample.bodyHeight - expectedBodyHeight) < .75,
      `${label} / ${id}: two control rows, gap and insets measure ${sample.bodyHeight}px, expected ${expectedBodyHeight}px`);
    assert.equal(sample.menuCount, 0, 'Card actions do not require an overflow menu');
    assert.ok(Math.abs(bottomGap - inset) <= .75,
      `${label} / ${id}: bottom inset after visible content ${bottomGap}px, expected ${inset}px`);
    assert.ok(Math.abs(cardTail - border) <= .75,
      `${label} / ${id}: another card must not stretch this card’s content area`);
    if (currentGroup !== sample.group) { rowTop = null; rowBottom = null; currentGroup = sample.group; }
    if (rowTop !== null && Math.abs(rowTop - sample.top) > .5) {
      assert.ok(Math.abs(sample.top - rowBottom - sample.gridGap) <= .75, `${label}: rows retain the grid gap`);
      rowBottom = null;
    }
    rowTop = sample.top;
    rowBottom = Math.max(rowBottom ?? sample.bottom, sample.bottom);
  }
  console.log(`PASS ${label}: ${samples.length} cards, compact text hierarchy, card insets and direct actions`);
}

async function checkCollectionHierarchy(page, label) {
  await page.mouse.move(0, 0);
  const main = library(page).getByRole('main');
  const section = main.getByRole('region').first();
  const title = main.getByRole('heading', { level: 1 });
  const sectionTitle = section.getByRole('heading', { level: 2 });
  assert.equal(await main.getAttribute('aria-labelledby'), await title.getAttribute('id'));
  assert.equal(await section.getAttribute('aria-labelledby'), await sectionTitle.getAttribute('id'));
  const item = cards(page).first();
  const name = item.locator('.canvas-library-card-name');
  const meta = item.locator('.canvas-library-card-meta');
  const typography = await Promise.all([title, sectionTitle, name, meta].map(target => target.evaluate(el => {
    const css = getComputedStyle(el);
    return { role: el.dataset.collectionPart, size: parseFloat(css.fontSize), weight: Number(css.fontWeight) };
  })));
  assert.deepEqual(typography.map(text => text.role), ['title', 'section-title', 'item-title', 'metadata']);
  assert.deepEqual(typography.map(text => text.weight), [600, 600, 600, 400]);
  const sizes = typography.map(text => text.size);
  assert.deepEqual(sizes, [24, 20, 16, 12], 'Compact geometry keeps the collection type roles at full size');
  assert.ok(sizes.every((size, i) => i === 0 || sizes[i - 1] > size),
    `${label}: page, section, item and metadata must descend in size; got ${sizes}`);

  const header = main.locator('header:has(h1)');
  const primary = main.locator('[data-library-new-canvas]');
  const utility = main.locator('[data-library-upload]');
  assert.ok(await header.locator('[data-library-new-canvas]').isVisible(), 'New canvas belongs to the page heading group');
  const scale = await main.evaluate(el => el.currentCSSZoom);
  const options = { scale, scroll: main };
  const heading = section.locator('.canvas-library-group-heading');
  const { gap: groupGap } = await visualGap(header, heading, options);
  const { gap: headingGap } = await visualGap(heading, item, options);
  const { gap: detailGap } = await visualGap(name, item.locator('.canvas-library-card-uuid'), options);
  // Preserving only the order would also accept a uniformly compressed page.
  assertVisualGap(label + ' page header to group', { gap: groupGap }, 39, 2);
  assertVisualGap(label + ' group to first card', { gap: headingGap }, 26, 2);
  assertVisualGap(label + ' card title to identifier', { gap: detailGap }, 23, 2);
  await main.evaluate(el => { el.scrollTop = 0; });
  await checkCardSpacing(page, label);
  assert.ok(groupGap > headingGap && headingGap > detailGap && detailGap > 0,
    `${label}: visible gaps must distinguish sections, their contents and related details; got ${[groupGap, headingGap, detailGap]}`);

  const colors = await primary.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--color-action)';
    el.append(probe);
    const action = getComputedStyle(probe).color;
    probe.remove();
    return { actual: getComputedStyle(el).backgroundColor, action };
  });
  assert.equal(colors.actual, colors.action, 'The page action must have the filled action color');
  const filledCommands = await main.getByRole('button').evaluateAll((buttons, actionColor) =>
    buttons.filter(button => getComputedStyle(button).backgroundColor === actionColor)
      .map(button => button.hasAttribute('data-library-new-canvas')), colors.action);
  assert.deepEqual(filledCommands, [true], 'Only New canvas should use the filled action color at rest');
  const utilityBackground = () => utility.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    return getComputedStyle(el).backgroundColor;
  });
  assert.equal(await utilityBackground(), 'rgba(0, 0, 0, 0)', 'Import has a neutral resting surface');
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['{}'], 'example.json', { type: 'application/json' }));
    return data;
  });
  try {
    await main.dispatchEvent('dragenter', { dataTransfer });
    await page.waitForFunction(() => document.querySelector('[data-canvas-library] main')?.dataset.dragActive === 'true');
    assert.equal(await main.getAttribute('data-drag-active'), 'true', 'External file drag visibly marks the main collection target');
    await main.dispatchEvent('dragleave', { dataTransfer });
    await page.waitForFunction(() => document.querySelector('[data-canvas-library] main')?.dataset.dragActive !== 'true');
    assert.equal(await utilityBackground(), 'rgba(0, 0, 0, 0)', 'Drag feedback clears when files leave');
  } finally {
    await dataTransfer.dispose();
  }
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${label}: content must fit the available width`);
  console.log(`PASS ${label}: type ${sizes.join(' / ')} logical px, rendered gaps ${[groupGap, headingGap, detailGap].join(' / ')} px, primary and utility states`);
  return headingGap;
}

async function checkLongFolderHeader(page, folderName) {
  const main = library(page).getByRole('main', { name: folderName, exact: true });
  const title = main.getByRole('heading', { name: folderName, level: 1 });
  const create = main.locator('[data-library-new-canvas]');
  const exportFolder = main.locator('[data-library-export]');
  const viewportWidth = page.viewportSize().width;
  const boxes = await Promise.all([title, create, exportFolder].map(target => target.boundingBox()));
  for (const [i, box] of boxes.entries()) {
    assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= viewportWidth, 'Header content must fit the viewport');
    for (const peer of boxes.slice(i + 1)) {
      assert.ok(peer && (box.y + box.height <= peer.y + 0.5 || peer.y + peer.height <= box.y + 0.5 ||
        box.x + box.width <= peer.x + 0.5 || peer.x + peer.width <= box.x + 0.5), 'Header title and actions must not overlap');
    }
  }
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'A long unbroken folder name must not cause horizontal scrolling');
  await create.click();
  await library(page).locator('[data-library-dialog="new-canvas"]').waitFor();
  await page.keyboard.press('Escape');
  await library(page).locator('[data-library-dialog="new-canvas"]').waitFor({ state: 'hidden' });
  assert.ok(await title.isVisible(), 'Dismissing the command returns to the same folder');
  console.log(`PASS long folder title and both header actions at ${viewportWidth}px`);
}

async function createNamed(page, action, name) {
  await library(page).locator(action).click();
  const input = page.locator('[data-library-dialog] input[data-library-name]');
  await input.fill(name);
  for (const key of ['Enter', 'Escape']) {
    await input.dispatchEvent('keydown', { key, bubbles: true, isComposing: true, keyCode: 229 });
    assert.ok(await input.isVisible(), 'IME candidate selection keeps the create form open');
  }
  await page.locator('[data-library-create]').click();
  await input.waitFor({ state: 'hidden' });
}

async function move(page, projectId, destination) {
  await folder(page, '').click();
  await runCardAction(page, projectId, /^移动画布/);
  await page.locator('[data-library-move-to="' + destination + '"]').click();
}

async function checkFolderStack(page, id, name, count) {
  const before = await activeGraph(page);
  const section = library(page).locator(`main section[data-library-section-folder="${id}"]`);
  const stack = section.locator(`button[data-library-folder-stack="${id}"]`);
  await stack.waitFor();
  const previews = section.locator('[data-canvas-library-card]');
  const firstIds = await previews.evaluateAll(items => items.map(el => el.dataset.canvasLibraryCard));
  assert.equal(firstIds.length, 3, 'Only three canvases precede the folder stack');
  const row = await section.locator('[data-canvas-library-card], [data-library-folder-stack]')
    .evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
  assert.equal(row.length, 4);
  assert.ok(row.every((box, i) => Math.abs(box.y - row[0].y) < 1 && (!i || box.x > row[i - 1].right)),
    'The stack occupies the fourth slot on the same row');
  assert.ok(row.every(box => Math.abs(box.width - row[0].width) < 1 && Math.abs(box.height - row[0].height) < 1),
    'The stack and ordinary cards have matching dimensions');
  if (id) await stack.click();
  else await stack.press('Enter');
  await library(page).getByRole('heading', { level: 1, name, exact: true }).waitFor();
  await waitForCards(page, count);
  assert.equal(await library(page).locator('[data-library-folder-stack]').count(), 0);
  const expanded = await cards(page).evaluateAll(items => items.map(el => ({
    id: el.dataset.canvasLibraryCard, ...el.getBoundingClientRect().toJSON(),
  })));
  assert.deepEqual(expanded.slice(0, 3).map(item => item.id), firstIds, 'Opening the folder preserves its preview order');
  assert.ok(expanded.slice(0, 4).every((box, i) => Math.abs(box.y - expanded[0].y) < 1 && (!i || box.x > expanded[i - 1].right)),
    'The opened folder shows four canvases across');
  if (count > 4) assert.ok(expanded[4].y > expanded[0].bottom && Math.abs(expanded[4].x - expanded[0].x) < 1,
    'The fifth canvas starts the next row');
  assert.deepEqual(await activeGraph(page), before, 'Entering a folder does not switch the active canvas');
  console.log(`PASS ${name}: stack opens all ${count} canvases in a four-column grid`);
}

async function checkFolderRows(page, researchId, longFolderName) {
  await folder(page, 'all').click();
  await waitForCards(page, 4);
  await checkPageInsets(page, 'Folder rows', 40);
  const sections = library(page).locator('main section[data-library-section-folder]');
  const rows = await sections.evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
  assert.equal(rows.length, 3);
  assert.ok(rows.every((box, i) => !i || box.y > rows[i - 1].bottom), 'Small folders and unfiled canvases each occupy their own row');

  // The empty end of the second row belongs to that folder.
  const source = await card(page, 'legacy-active').boundingBox();
  const second = sections.nth(1);
  const grid = await second.locator('.canvas-library-grid').boundingBox();
  await page.mouse.move(source.x + 40, source.y + 32);
  await page.mouse.down();
  await page.mouse.move(grid.x + grid.width - 24, grid.y + 40, { steps: 10 });
  await second.locator('.is-drag-placeholder').waitFor({ state: 'attached' });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await sections.locator('.is-drag-placeholder').waitFor({ state: 'detached' });
  assert.ok(await sections.last().locator('[data-canvas-library-card="legacy-active"]').isVisible());

  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1400, height: viewport.height });
  await library(page).locator('aside').waitFor();
  await checkPageInsets(page, 'Folder rows with docked directory', 35);
  await page.setViewportSize({ width: 700, height: viewport.height });
  await library(page).locator('aside').waitFor();
  await checkPageInsets(page, 'Single column with side directory', 17.5);
  await page.setViewportSize({ width: 375, height: viewport.height });
  const research = library(page).locator(`main section[data-library-section-folder="${researchId}"]`);
  await research.locator('[data-library-folder-stack]').waitFor();
  assert.equal(await research.locator('[data-canvas-library-card]').count(), 0, 'A single available slot holds the entire two-canvas folder');
  assert.equal(await cards(page).count(), 2, 'A single canvas still uses an ordinary card');
  await checkPageInsets(page, 'Single-column folder rows', 16);
  const longName = sections.getByRole('button', { name: longFolderName, exact: true });
  await longName.hover();
  await page.locator('.tdag-tooltip').waitFor();
  assert.equal(await page.locator('.tdag-tooltip').innerText(), longFolderName);
  await page.setViewportSize(viewport);
  await waitForCards(page, 4);
  await research.locator('.canvas-library-group-open').press('Enter');
  await waitForCards(page, 2);
  console.log('PASS one row per folder, trailing drop area, narrow stacks, clipped title hint and keyboard entry');
}

function file(name, backup) {
  return { name, type: 'application/json', text: typeof backup === 'string' ? backup : JSON.stringify(backup) };
}

async function pickFiles(page, files) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    library(page).locator('[data-library-upload]').click(),
  ]);
  assert.ok(await chooser.element().evaluate(input => input.hasAttribute('data-library-file-input')));
  assert.ok(chooser.isMultiple());
  await chooser.setFiles(files.map(({ name, type, text }) => ({ name, mimeType: type, buffer: Buffer.from(text, 'utf8') })));
}

async function dropFiles(page, files) {
  await library(page).getByRole('main').evaluate((target, files) => {
    const transfer = new DataTransfer();
    for (const { name, type, text } of files) transfer.items.add(new File([text], name, { type }));
    for (const eventName of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(eventName, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }
  }, files);
}

const activeGraph = page => page.evaluate(() => ({
  id: window.__projects.getState().activeId,
  questions: window.__store.getState().nodes.map(node => [node.id, node.data.question]),
}));

async function checkPreviewRenameFailure(page, dialog, id) {
  if (!sqlite) return;
  const draft = '保存失败后仍保留的概览名称';
  const original = await page.evaluate(id => window.__projects.getState().projects.find(project => project.id === id).name, id);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const routePattern = '**/__thoughtdag_storage';
  const isRename = request => {
    const body = request.method() === 'POST' ? request.postDataJSON() : null;
    return body?.op === 'compareSet' && body.key === 'thoughtdag:projects' && typeof body.value === 'string' && body.value.includes(draft);
  };
  const failRename = async route => {
    if (!isRename(route.request())) return route.fallback();
    await held;
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Intentional rename write failure' }) });
  };
  await page.route(routePattern, failRename);
  try {
    await dialog.locator('[data-library-rename]').click();
    const input = dialog.locator('[data-library-rename-input]');
    await input.fill(draft);
    await Promise.all([page.waitForRequest(isRename), page.locator('[data-library-preview-backdrop]').click({ position: { x: 2, y: 2 } })]);
    await input.and(page.locator('[readonly]')).waitFor();
    assert.ok(await dialog.isVisible(), 'An outside click cannot close the overview during its pending name save');
    release();
    await input.and(page.locator(':not([readonly])')).waitFor();
    assert.equal(await input.inputValue(), draft, 'A failed overview name write preserves the editable draft');
    assert.equal(await page.evaluate(id => window.__projects.getState().projects.find(project => project.id === id).name, id), original);
    await page.keyboard.press('Escape');
    await input.waitFor({ state: 'hidden' });
    assert.ok(await dialog.isVisible(), 'Escape after a failed save cancels editing without dismissing the overview');
  } finally {
    release();
    await page.unroute(routePattern, failRename);
  }
  console.log('PASS pending overview rename blocks outer dismissal and preserves the draft after a failed SQLite write');
}

async function checkBackgroundCardActions(page) {
  const before = await activeGraph(page);
  const name = '版本计划';
  await dropFiles(page, [file('重复名称.json', { ...graph('disposable-node', '待删除的测试内容'), name })]);
  await waitForCards(page, 5);
  const id = await page.evaluate(name => window.__projects.getState().projects.find(p => p.name === name && p.id !== 'legacy-other').id, name);
  const target = card(page, id);
  await page.evaluate(() => {
    window.libraryClipboard = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.libraryClipboard.push(text); },
    } });
  });
  for (const copyId of ['legacy-other', id]) {
    const dialog = await openCardPreview(page, copyId);
    const uuid = dialog.getByRole('button', { name: '复制画布 UUID ' + copyId, exact: true });
    assert.equal(await uuid.locator('code').innerText(), copyId);
    await uuid.click();
    if (copyId === 'legacy-other') {
      const box = await uuid.boundingBox();
      await page.mouse.click(box.x + 5, box.y - .75);
    }
    const metadata = dialog.locator('.canvas-library-preview-meta');
    const hitIsUuid = await metadata.evaluate(el => {
      const box = el.getBoundingClientRect();
      return !!document.elementFromPoint(box.left + 5, box.bottom - .5)?.closest('[data-project-uuid]');
    });
    assert.equal(hitIsUuid, false, 'The UUID hit area must not cover the preview metadata');
    await dialog.locator('[data-library-preview-dismiss]').click();
  }
  assert.deepEqual(await page.evaluate(() => window.libraryClipboard), ['legacy-other', 'legacy-other', id]);
  assert.deepEqual(await activeGraph(page), before, 'Identity inspection and copying cannot enter a canvas');

  let overview = await openCardPreview(page, id);
  await checkPreviewRenameFailure(page, overview, id);
  const overviewName = overview.locator('[data-library-name]');
  await overviewName.click();
  assert.deepEqual(await activeGraph(page), before, 'A first overview-name click does not enter the canvas');
  await overviewName.dblclick();
  const overviewEditor = overview.locator('[data-library-rename-input]');
  await overviewEditor.fill('概览内重命名');
  await overviewEditor.press('Enter');
  await overviewName.filter({ hasText: '概览内重命名' }).waitFor();
  await overview.locator('[data-library-rename]').click();
  await overviewEditor.fill(name);
  await overviewEditor.press('Enter');
  await overviewName.filter({ hasText: name }).waitFor();
  await page.screenshot({ path: join(output, 'light-zh-overview-actions.png') });
  const originalIds = await page.evaluate(() => window.__projects.getState().projects.map(project => project.id));
  await overview.locator('[data-library-duplicate]').click();
  await page.waitForFunction(ids => window.__projects.getState().projects.some(project => !ids.includes(project.id)), originalIds);
  const duplicateId = await page.evaluate(ids => window.__projects.getState().projects.find(project => !ids.includes(project.id)).id, originalIds);
  assert.notEqual(duplicateId, id, 'Overview duplication creates a new canvas identity');
  assert.ok(await overview.isVisible(), 'Duplication keeps the original overview open');
  assert.deepEqual(await activeGraph(page), before, 'Overview duplication does not enter either canvas');
  await overview.locator('[data-library-preview-dismiss]').click();
  overview = await openCardPreview(page, duplicateId);
  await overview.locator('[data-library-archive]').click();
  await page.waitForFunction(id => window.__projects.getState().projects.find(project => project.id === id)?.archived, duplicateId);
  await overview.locator('[data-library-restore]').waitFor();
  assert.ok(await overview.isVisible(), 'Archive keeps its overview available for restore');
  await overview.locator('[data-library-restore]').click();
  await page.waitForFunction(id => !window.__projects.getState().projects.find(project => project.id === id)?.archived, duplicateId);
  await overview.locator('[data-library-delete]').click();
  const previewConfirm = page.getByRole('alertdialog');
  await previewConfirm.getByRole('button', { name: '取消' }).click();
  await previewConfirm.waitFor({ state: 'hidden' });
  assert.ok(await overview.isVisible(), 'Cancelling overview deletion returns to the same overview');
  await overview.locator('[data-library-delete]').click();
  await previewConfirm.getByRole('button', { name: '删除', exact: true }).click();
  await overview.waitFor({ state: 'hidden' });
  await page.waitForFunction(id => !window.__projects.getState().projects.some(project => project.id === id), duplicateId);
  assert.ok(await target.isVisible(), 'Managing the duplicate never deletes its same-name original');
  assert.deepEqual(await activeGraph(page), before, 'Overview rename, copy, archive, restore and delete preserve the working canvas');
  console.log('PASS overview name double-click and direct rename, duplicate, archive, restore and confirmed delete');

  const rename = () => runCardAction(page, id, /^重命名画布/);
  const renameButton = target.locator('[data-library-rename]');
  const editor = target.getByRole('textbox', { name: '画布名称' });
  const title = target.locator('[data-collection-part="item-title"]');
  await rename();
  await editor.fill('不保存');
  for (const key of ['Enter', 'Escape']) {
    await editor.dispatchEvent('keydown', { key, bubbles: true, isComposing: true, keyCode: 229 });
    assert.ok(await editor.isVisible(), 'Choosing an IME candidate keeps the name editor open');
  }
  await editor.press('Escape');
  await renameButton.and(page.locator(':focus')).waitFor();
  assert.equal(await title.innerText(), name);
  await rename();
  await editor.fill('   ');
  await editor.press('Enter');
  await editor.waitFor({ state: 'hidden' });
  assert.equal(await title.innerText(), name);
  await rename();
  await editor.fill('另一份计划');
  await editor.press('Tab');
  await target.getByRole('button', { name: '保存' }).and(page.locator(':focus')).waitFor();
  await library(page).getByRole('heading', { level: 1 }).click();
  await target.getByText('另一份计划', { exact: true }).waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  await openLibrary(page);
  await folder(page, '').click();
  assert.equal(await title.innerText(), '另一份计划');
  await rename();
  await editor.fill(name);
  await editor.press('Enter');
  await target.getByText(name, { exact: true }).waitFor();
  await renameButton.and(page.locator(':focus')).waitFor();

  const remove = () => runCardAction(page, id, '删除画布「' + name + '」');
  const confirm = page.getByRole('alertdialog');
  await remove();
  assert.ok((await confirm.innerText()).includes('UUID ' + id));
  await confirm.getByRole('button', { name: '删除', exact: true }).and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Tab');
  await confirm.getByRole('button', { name: '取消' }).and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await confirm.waitFor({ state: 'hidden' });
  assert.ok(await target.isVisible());
  await remove();
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });
  assert.ok(await target.isVisible());
  await remove();
  await confirm.waitFor();
  await page.keyboard.press('Enter');
  await target.waitFor({ state: 'detached' });
  assert.ok(await card(page, 'legacy-other').isVisible());
  assert.deepEqual(await activeGraph(page), before);
  assert.equal(await page.evaluate(async id => (await import('/src/lib/disk-storage.ts')).get('thoughtdag:project:' + id), id), undefined);
  console.log('PASS preview UUIDs, same-name targeting, inline rename, IME, cancellation, persisted names and confirmed background deletion');
}

async function checkLastActiveCardActions(page) {
  const before = await activeGraph(page);
  await page.evaluate(async () => {
    const { setProjectArchived, useProjects } = await import('/src/store/projects.ts');
    const { projects, activeId } = useProjects.getState();
    for (const p of projects.filter(p => p.id !== activeId && !p.archived)) await setProjectArchived(p.id, true);
  });
  await page.setViewportSize(desktopViewport);
  await openLibrary(page);
  await folder(page, 'all').click();
  await runCardAction(page, before.id, /^Archive canvas/);
  await card(page, before.id).waitFor({ state: 'detached' });
  const replacement = await activeGraph(page);
  assert.notEqual(replacement.id, before.id);
  assert.deepEqual(replacement.questions, []);
  await runCardAction(page, replacement.id, /^Delete canvas/);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await card(page, replacement.id).waitFor({ state: 'detached' });
  await waitForCards(page, 1);
  const next = await activeGraph(page);
  assert.ok(next.id !== before.id && next.id !== replacement.id);
  assert.deepEqual(next.questions, []);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  assert.deepEqual(await activeGraph(page), next);
  await switcher(page).click();
  const menu = page.locator('[data-project-menu]');
  await menu.locator('[data-archived-canvases]').click();
  const archived = menu.getByRole('button', { name: 'Copy canvas UUID ' + before.id, exact: true }).locator('..');
  await archived.locator('[data-restore-canvas]').click();
  await page.waitForFunction(id => window.__projects.getState().activeId === id, before.id);
  assert.deepEqual(await activeGraph(page), before);
  console.log('PASS archive and delete the last active canvas, reload and restore the original graph by UUID');
}

async function checkExistingFileEntries(page, folderId) {
  await page.setViewportSize(desktopViewport);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  const before = await activeGraph(page);
  await openLibrary(page);
  await folder(page, folderId).click();
  await pickFiles(page, [file('sample.thoughtdag.json', { ...graph('sample-canvas', 'A saved question'),
    name: 'Acceptance canvas' })]);
  await page.waitForFunction(folderId => window.__projects.getState().projects.some(project =>
    project.name === 'Acceptance canvas' && project.folderId === folderId), folderId);
  assert.deepEqual(await activeGraph(page), before, 'A library import keeps the old editor active');
  await page.keyboard.press('Escape');
  await library(page).waitFor({ state: 'hidden' });
  const more = page.locator('[data-toolbar-more]');
  if (await page.evaluate(() => 'showDirectoryPicker' in window)) {
    await more.click();
    await page.locator('[data-menu-backup]').click();
    const autoBackup = page.locator('[data-backup-dialog]');
    await autoBackup.waitFor();
    await page.keyboard.press('Escape');
    await autoBackup.waitFor({ state: 'hidden' });
  }
  await more.click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-menu-export]').click()]);
  const saved = await readFile(await download.path());
  assert.deepEqual(JSON.parse(saved).nodes.map(node => [node.id, node.data.question]), before.questions);
  await switcher(page).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-project-menu]').getByRole('button', { name: 'Import backup', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'restored.thoughtdag.json', mimeType: 'application/json', buffer: saved });
  await page.waitForFunction(id => window.__projects.getState().activeId !== id, before.id);
  assert.deepEqual((await activeGraph(page)).questions, before.questions, 'Switcher backup import restores the exported graph');
  console.log('PASS canvas import into current scope, existing single-canvas export and switcher backup import');
}

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const sqlite = process.argv.includes('--sqlite');
const dataRoot = join(output, 'data');
const vite = await createTestServer({
  server: { open: false, hmr: false, watch: null }, logLevel: 'error',
  plugins: sqlite ? [{ name: 'isolated-library-storage', configureServer(server) {
    server.middlewares.use(createBrowserStorage({ dataRoot, database: true }));
  } }] : [],
});
let browser, page;
try {
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const origin = new URL(url).origin;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({
    viewport: desktopViewport, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: true,
  });
  await context.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin !== origin || request.pathname.startsWith('/api/')) return route.abort();
    if (!sqlite && request.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404, body: '' });
    const owner = route.request().frame().page();
    return route.continue().catch(error => {
      // The concurrent-catalog peer can close while its final font/module
      // route is resolving. Only that completed-page race is harmless.
      if (owner.isClosed() && error.message.includes('Route is already handled')) return;
      throw error;
    });
  });
  page = await context.newPage();
  const errors = [], downloads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('download', download => downloads.push(download));
  page.setDefaultTimeout(20000);
  await page.goto(new URL('/favicon.svg', url).href);
  await seedLegacyCatalog(page);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await ready(page);
  await checkLibraryEntryPoints(page);
  const path = library(page).locator('.canvas-library-breadcrumb');
  await path.getByRole('heading', { name: '画布库', level: 1, exact: true }).waitFor();
  assert.equal(await library(page).locator('main header').getByText(/全部画布|\d+ 张画布/).count(), 0);
  await checkFolderStack(page, '', '未归类', 4);
  await path.getByRole('heading', { name: '未归类', level: 1, exact: true }).waitFor();
  await path.getByRole('button', { name: '画布库', exact: true }).click();
  await path.getByRole('heading', { name: '画布库', level: 1, exact: true }).waitFor();
  await folder(page, '').click();
  await waitForCards(page, 4);
  const populatedHeadingGap = await checkCollectionHierarchy(page, 'Chinese light desktop');
  await checkPageInsets(page, 'Chinese light desktop', 40);
  await page.screenshot({ path: join(output, 'light-zh-collection.png') });
  await checkBackgroundCardActions(page);

  await createNamed(page, '[data-library-new-folder]', '用户研究');
  const emptySection = library(page).getByRole('region', { name: '文件夹内的画布', exact: true });
  const emptyMessage = emptySection.getByText('这里还没有画布。', { exact: true });
  await emptyMessage.waitFor();
  await checkPageInsets(page, 'Empty folder', 40);
  await page.setViewportSize({ ...desktopViewport, height: 150 });
  await checkPageInsets(page, 'Empty folder, short window', 40, true);
  await page.setViewportSize(desktopViewport);
  const { gap: emptyHeadingGap } = await visualGap(emptySection.locator('.canvas-library-group-heading'),
    emptySection.locator('.canvas-library-empty'), { scale: await emptySection.evaluate(el => el.currentCSSZoom) });
  assert.ok(Math.abs(emptyHeadingGap - populatedHeadingGap) <= 2,
    `Empty and populated headings keep the same painted spacing: ${emptyHeadingGap} vs ${populatedHeadingGap}`);
  console.log('PASS named section and heading gap for a newly created empty folder');
  const researchButton = library(page).locator('[data-library-folder]').filter({ hasText: '用户研究' });
  const researchId = await researchButton.getAttribute('data-library-folder');
  const longFolderName = 'ProductPlanningAndCustomerFeedbackResearchArchiveForTheUpcomingDevelopmentCycle';
  await createNamed(page, '[data-library-new-folder]', longFolderName);
  const otherButton = library(page).locator('[data-library-folder]').filter({ hasText: longFolderName });
  const otherId = await otherButton.getAttribute('data-library-folder');
  assert.ok(researchId && otherId && researchId !== otherId);
  await move(page, 'legacy-research', researchId);
  await move(page, 'legacy-archive', researchId);
  await move(page, 'legacy-other', otherId);
  await checkFolderRows(page, researchId, longFolderName);
  await runCardAction(page, 'legacy-archive', /^归档画布/);
  await folder(page, researchId).click();
  await waitForCards(page, 1);
  assert.match(await cards(page).innerText(), /访谈提纲/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  await openLibrary(page);
  await folder(page, researchId).click();
  await waitForCards(page, 1);
  assert.equal(await cards(page).first().getAttribute('data-canvas-library-card'), 'legacy-research');
  console.log('PASS old catalog, one-level folders and saved membership after refresh');
  await checkLibraryRedesign(page, { activeGraph, openLibrary, researchId, otherId });
  await checkConcurrentOrganization(page, { researchId, otherId, sqlite });

  await createNamed(page, '[data-library-new-canvas]', '观察笔记');
  if (!(await library(page).isVisible())) await openLibrary(page);
  await folder(page, researchId).click();
  await waitForCards(page, 2);
  const beforeImport = await activeGraph(page);
  const named = '研究纪要';
  const empty = file('空白.thoughtdag.json', { version: 1, name: '空白画布', nodes: [], edges: [] });
  const interview = graph('first-interview', '点选加入的第一份');
  interview.nodes.push({ ...interview.nodes[0], id: 'related-interview', position: { x: 750, y: 100 } });
  interview.nodes.push({ ...interview.nodes[0], id: 'peer-interview', position: { x: 750, y: 650 } });
  interview.edges.push({ id: 'related', source: 'first-interview', target: 'related-interview', data: { isAssociation: true } });
  interview.edges.push({ id: 'shared', source: 'first-interview', target: 'peer-interview', data: { isBidirectional: true } });
  interview.edges.push({ id: 'next', source: 'related-interview', target: 'peer-interview' });
  const first = file('第一份.thoughtdag.json', { ...interview, name: named });
  await pickFiles(page, [empty, first]);
  await waitForCards(page, 4);
  // The last card can render before the picker finishes writing its files.
  await library(page).locator('[data-library-upload][aria-busy="false"]:enabled').waitFor();
  const second = file('第二份.json', { ...graph('second-interview', '拖入加入的第二份'), name: named });
  await dropFiles(page, [second, file('损坏.thoughtdag.json', '{')]);
  await waitForCards(page, 5);
  await library(page).getByText(/损坏\.thoughtdag\.json/).first().waitFor();
  assert.equal(await cards(page).filter({ hasText: named }).count(), 2);
  assert.deepEqual(await activeGraph(page), beforeImport, 'Background imports must preserve the active canvas and graph');
  console.log('PASS multi-file picker, empty canvas, mixed-validity drag/drop and unchanged active canvas');

  await library(page).locator('[data-library-back]').click();
  await library(page).waitFor({ state: 'hidden' });
  assert.deepEqual(await activeGraph(page), beforeImport);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  await openLibrary(page);
  await folder(page, researchId).click();
  await waitForCards(page, 5);
  const related = library(page).locator('.canvas-library-map-edge[data-relation="association"]');
  await related.nth(1).waitFor({ state: 'attached' });
  assert.equal(await related.count(), 2, 'The old two-way conversation link becomes an association');
  for (const link of await related.all()) {
    assert.equal(await link.getAttribute('marker-start'), null);
    assert.equal(await link.getAttribute('marker-end'), null);
  }
  const directed = library(page).locator('.canvas-library-map-edge[data-relation="continue"]');
  assert.equal(await directed.getAttribute('marker-start'), null);
  assert.match(await directed.getAttribute('marker-end'), /^url\(#/);
  await page.screenshot({ path: join(output, 'light-zh-desktop.png') });
  const openExport = () => library(page).locator('[data-library-export]').click();
  await openExport();
  await page.locator('[data-library-download]').waitFor();
  const archivedRow = page.locator('[data-library-dialog="export"] li').filter({ hasText: '前期结论' });
  assert.match(await archivedRow.innerText(), /已归档/);
  await page.keyboard.press('Escape');
  await page.locator('[data-library-download]').waitFor({ state: 'hidden' });
  assert.ok(await library(page).isVisible(), 'Esc must only close the export preview');
  assert.equal(downloads.length, 0, 'Previewing or cancelling must not download');
  await openExport();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-library-download]').click()]);
  assert.equal(await download.failure(), null);
  assert.equal(download.suggestedFilename(), '用户研究.zip');
  const zip = await JSZip.loadAsync(await readFile(await download.path()), { checkCRC32: true });
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  assert.equal(entries.length, 6);
  assert.ok(entries.every(entry => entry.name.endsWith('.thoughtdag.json')));
  const payloads = await Promise.all(entries.map(async entry => JSON.parse(await entry.async('string'))));
  assert.deepEqual(payloads.find(record => record.nodes[0]?.id === 'first-interview').edges,
    interview.edges.map(e => e.id === 'shared' ? { ...e, animated: false, data: { isAssociation: true } } : e));
  assert.deepEqual(payloads.map(record => record.name).sort(), ['访谈提纲','前期结论','观察笔记','空白画布',named,named].sort());
  assert.deepEqual(payloads.filter(record => record.name === named).map(record => record.nodes[0].data.question).sort(),
    ['点选加入的第一份','拖入加入的第二份'].sort(), 'Both different same-name canvases must survive as separate archive entries');
  assert.equal(payloads.find(record => record.name === '前期结论').nodes[0].data.question, '前期结论的原始问题');
  assert.deepEqual(payloads.find(record => record.name === '空白画布').nodes, []);
  assert.equal(downloads.length, 1);
  assert.deepEqual(await activeGraph(page), beforeImport);
  console.log('PASS explicit folder export, archived contents, duplicate filenames and no unrelated canvases');

  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.setViewportSize({ width: 1920, height: 1000 });
  await folder(page, 'all').click();
  await page.locator('[data-toaster] > *').first().waitFor({ state: 'hidden' });
  await checkFolderStack(page, researchId, '用户研究', 5);
  await folder(page, 'all').click();
  await checkCardSpacing(page, 'Chinese dark desktop');
  await page.screenshot({ path: join(output, 'dark-zh-desktop.png') });
  await page.setViewportSize({ width: 1920, height: 600 });
  await checkPageInsets(page, 'Chinese dark desktop, short window', 40, true);
  const scrollport = library(page).getByRole('main');
  for (const edge of ['top', 'right', 'bottom', 'left']) {
    const property = 'padding-' + edge;
    await scrollport.evaluate((el, name) => el.style.setProperty(name, '0px'), property);
    try {
      await assert.rejects(() => checkPageInsets(page, 'Missing ' + edge, 40, true), new RegExp(edge + ' inset'));
    } finally {
      await scrollport.evaluate((el, name) => el.style.removeProperty(name), property);
    }
  }
  console.log('PASS removing each of the four page insets fails the rendered check');
  await page.evaluate(async () => (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en'));
  await page.setViewportSize({ width: 375, height: 812 });
  const nav = library(page).locator('aside');
  await nav.waitFor();
  await folder(page, otherId).click();
  await waitForCards(page, 1);
  assert.match(await cards(page).innerText(), /版本计划/);
  const home = path.getByRole('button', { name: 'Canvas library', exact: true });
  await home.focus();
  assert.ok(await home.locator('span').isHidden(), 'Narrow paths retain a named root icon');
  await home.press('Enter');
  await path.getByRole('heading', { name: 'Canvas library', level: 1 }).waitFor();
  await folder(page, otherId).click();
  await waitForCards(page, 1);
  await page.setViewportSize({ width: 320, height: 812 });
  await checkLongFolderHeader(page, longFolderName);
  await checkPageInsets(page, '320px, long folder name', 16);
  await page.setViewportSize({ width: 280, height: 812 });
  // Wait for the compact container query before measuring the visible edges.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.canvas-library-main')).paddingInlineStart === '12px',
    undefined, { timeout: 4000 });
  await checkPageInsets(page, '280px, compact page', 12);
  await checkCardSpacing(page, '280px, compact card');
  const compactControls = cards(page).first().locator('[data-library-preview], [data-project-uuid], .canvas-library-card-actions button');
  assert.equal(await compactControls.count(), 7, 'The narrowest card keeps its overview, UUID and five direct actions');
  for (const control of await compactControls.all()) await control.click({ trial: true });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await nav.isVisible(), 'Directory remains visible after opening a folder');
  await folder(page, researchId).click();
  await waitForCards(page, 5);
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.ok(await library(page).evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1));
  await page.locator('[data-toaster] > *').first().waitFor({ state: 'hidden' });
  await checkCollectionHierarchy(page, 'English dark mobile');
  await page.setViewportSize({ width: 375, height: 600 });
  await checkPageInsets(page, 'English dark mobile', 16, true);
  await page.setViewportSize({ width: 375, height: 812 });
  const mobileCard = card(page, 'legacy-research');
  const mobileMove = mobileCard.locator('[data-library-move]');
  await mobileMove.scrollIntoViewIfNeeded();
  const moveBox = await mobileMove.boundingBox();
  await page.mouse.click(moveBox.x + moveBox.width / 2, moveBox.y + 1);
  await page.locator('[data-library-dialog="move"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-library-dialog="move"]').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.libraryClipboard = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.libraryClipboard.push(text); },
    } });
  });
  const mobilePreview = await openCardPreview(page, 'legacy-research');
  const mobileUuid = mobilePreview.locator('[data-project-uuid]');
  const uuidBox = await mobileUuid.boundingBox();
  await page.mouse.click(uuidBox.x + 5, uuidBox.y - .75);
  await page.mouse.click(uuidBox.x + 5, uuidBox.y + uuidBox.height + 1.5);
  assert.deepEqual(await page.evaluate(() => window.libraryClipboard), ['legacy-research', 'legacy-research']);
  assert.deepEqual(await activeGraph(page), beforeImport, 'Mobile UUID copy does not activate the previewed canvas');
  await checkPreviewFooter(page, mobilePreview);
  console.log('PASS expanded preview UUID copy target, overview footer and direct mobile actions');
  await page.screenshot({ path: join(output, 'dark-en-mobile-preview.png') });
  const paintedScrims = () => library(page).evaluate(root => [root, ...root.querySelectorAll('[data-scrim]')]
    .filter(el => getComputedStyle(el, '::before').content !== 'none')
    .map(el => el.hasAttribute('data-library-preview-backdrop') ? 'preview' : el.firstElementChild?.dataset.libraryDialog));
  assert.deepEqual(await paintedScrims(), ['preview']);
  await mobilePreview.locator('[data-library-move]').click();
  await page.locator('[data-library-dialog="move"]').waitFor();
  assert.deepEqual(await paintedScrims(), ['move'], 'The move dialog owns the only scrim in the library');
  await page.keyboard.press('Escape');
  await page.locator('[data-library-dialog="move"]').waitFor({ state: 'hidden' });
  assert.deepEqual(await paintedScrims(), ['preview']);
  await mobilePreview.locator('[data-library-preview-dismiss]').click();
  await page.screenshot({ path: join(output, 'dark-en-mobile.png') });
  const enterPreview = await openCardPreview(page, 'legacy-research');
  await enterPreview.locator('[data-library-enter="legacy-research"]').click();
  await library(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.__projects.getState().activeId === 'legacy-research');
  assert.equal((await activeGraph(page)).questions[0][1], '访谈提纲的原始问题');
  await checkLastActiveCardActions(page);
  await checkExistingFileEntries(page, researchId);
  if (sqlite) assert.equal((await readFile(join(dataRoot, 'thoughtdag.sqlite'))).toString('ascii', 0, 15), 'SQLite format 3');
  assert.deepEqual(errors, []);
  console.log('PASS localized mobile navigation and opening the selected canvas. Screenshots:', output);
} catch (error) {
  if (page) await page.screenshot({ path: join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
  console.error('Canvas library UI artifacts:', output);
  throw error;
} finally {
  await browser?.close();
  await vite.close();
}
