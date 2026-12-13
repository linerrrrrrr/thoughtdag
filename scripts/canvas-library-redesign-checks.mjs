// Browser checks shared by the real library fixture. No mock library implementation.
import assert from 'node:assert/strict';

const library = page => page.locator('[data-canvas-library]');
const card = (page, id) => library(page).locator(`[data-canvas-library-card="${id}"]`);
const sidebarCanvas = (page, id) => library(page).locator(`aside [data-library-sidebar-canvas="${id}"]`);
const preview = (page, id) => library(page).locator(`[data-library-preview-dialog="${id}"]`);

export async function openCardPreview(page, id) {
  await card(page, id).locator('[data-library-preview]').click();
  await preview(page, id).waitFor();
  return preview(page, id);
}

export async function runCardAction(page, id, name) {
  await card(page, id).locator('.canvas-library-card-actions').getByRole('button', { name }).click();
}

export async function checkPreviewFooter(page, dialog) {
  const nameHit = await dialog.locator('[data-library-name]').evaluate(button => ({
    height: button.getBoundingClientRect().height,
    minimum: parseFloat(getComputedStyle(button).getPropertyValue('--spacing-control-size')) * button.currentCSSZoom,
  }));
  assert.ok(nameHit.height >= nameHit.minimum - .5, 'The overview name has a complete control-height hit area');
  const manage = dialog.locator('.canvas-library-preview-manage');
  const actionNames = await manage.locator('button').evaluateAll(buttons => buttons.map(button =>
    ['delete', 'move', 'duplicate', 'archive', 'restore', 'rename'].find(action => button.hasAttribute(`data-library-${action}`))));
  assert.deepEqual(actionNames, ['delete', 'move', 'duplicate', 'archive', 'rename'], 'The overview exposes the requested management action order');
  const layout = await dialog.locator('.canvas-library-preview-actions').evaluate(footer => {
    const rect = element => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return { footer: rect(footer), manage: rect(footer.querySelector('.canvas-library-preview-manage')), enter: rect(footer.querySelector('[data-library-enter]')) };
  });
  assert.ok(Math.abs(layout.manage.left - layout.footer.left) < 2, 'Overview management starts at the footer left edge');
  assert.ok(Math.abs(layout.enter.right - layout.footer.right) < 2, 'Enter canvas stays at the footer right edge');
  assert.ok(layout.manage.right <= layout.enter.left || layout.manage.bottom <= layout.enter.top,
    'Overview management and canvas entry have separate hit areas, including wrapped mobile footers');
  await manage.locator('[data-library-rename]').focus();
  await page.keyboard.press('Enter');
  const editor = dialog.locator('[data-library-rename-input]');
  await editor.waitFor();
  await editor.fill('Cancelled overview name');
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  assert.ok(await dialog.isVisible(), 'Name-edit Escape leaves the overview open');
  await manage.locator('[data-library-rename]').and(page.locator(':focus')).waitFor();
}

async function inspectCatalog(page) {
  return page.evaluate(() => {
    const { projects, folders, activeId } = window.__projects.getState();
    return { projects: projects.map(project => ({ ...project })), folders: folders.map(folder => ({ ...folder })), activeId };
  });
}

async function waitForPlacement(page, id, destination) {
  await page.waitForFunction(({ id, destination }) =>
    (window.__projects.getState().projects.find(project => project.id === id)?.folderId ?? null) === destination,
  { id, destination });
}

async function nativeDrag(page, source, target, placement = 'inside') {
  const bounds = await target.boundingBox();
  assert.ok(bounds);
  await source.dragTo(target, { targetPosition: {
    x: Math.max(4, bounds.width / 2),
    y: placement === 'before' ? 3 : placement === 'after' ? bounds.height - 3 : bounds.height / 2,
  } });
}

export async function checkLibraryRedesign(page, { activeGraph, openLibrary, researchId, otherId }) {
  let before = await activeGraph(page);
  const folder = id => library(page).locator(`[data-library-folder="${id}"]`);
  const row = id => library(page).locator(`aside [data-library-folder-row="${id}"]`);
  await folder('all').click();

  const name = card(page, 'legacy-research').locator('[data-library-name]');
  await name.click();
  assert.ok(await library(page).isVisible(), 'A first name click does not enter before a possible double-click');
  assert.deepEqual(await activeGraph(page), before);
  await name.dblclick();
  const nameEditor = card(page, 'legacy-research').locator('[data-library-rename-input]');
  await nameEditor.waitFor();
  assert.deepEqual(await activeGraph(page), before, 'Both clicks of name editing keep the working canvas active');
  await nameEditor.press('Escape');
  await nameEditor.waitFor({ state: 'hidden' });
  await card(page, 'legacy-research').locator('.canvas-library-card-open').click();
  await library(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.__projects.getState().activeId === 'legacy-research');
  assert.equal(await page.locator('[data-library-preview-dialog]').count(), 0, 'One ordinary card click enters without opening an overview');
  assert.equal((await activeGraph(page)).questions[0][1], '访谈提纲的原始问题');
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), before.id);
  await openLibrary(page);
  await folder('all').click();
  assert.equal(await library(page).locator('[data-library-card-menu],[data-library-move-earlier],[data-library-move-later]').count(), 0,
    'Cards expose direct actions without a more menu or up/down ordering commands');
  console.log('PASS single-click canvas entry, protected name clicks, double-click inline naming and direct card actions');

  // A graph is not switched merely to obtain a larger preview.
  let dialog = await openCardPreview(page, 'legacy-research');
  assert.deepEqual(await activeGraph(page), before, 'Preview must not activate or hydrate another canvas');
  assert.equal(await dialog.locator('[data-library-enter]').getAttribute('data-library-enter'), 'legacy-research');
  assert.equal(await dialog.locator('[data-library-enter]').innerText(), '进入画布');
  await checkPreviewFooter(page, dialog);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await library(page).isVisible(), 'Esc closes only the preview layer');
  assert.deepEqual(await activeGraph(page), before);

  const previewButton = card(page, 'legacy-research').locator('[data-library-preview]');
  await previewButton.and(page.locator(':focus')).waitFor();
  dialog = await openCardPreview(page, 'legacy-research');
  const previewMove = dialog.locator('[data-library-move]');
  await previewMove.click();
  const moveDialog = library(page).locator('[data-library-dialog="move"]');
  await moveDialog.waitFor();
  await page.keyboard.press('Escape');
  await moveDialog.waitFor({ state: 'hidden' });
  await previewMove.and(page.locator(':focus')).waitFor();
  const viewport = page.viewportSize();
  await page.mouse.click(viewport.width - 2, viewport.height / 2);
  await dialog.waitFor({ state: 'hidden' });
  await previewButton.and(page.locator(':focus')).waitFor();
  assert.deepEqual(await activeGraph(page), before, 'Clicking outside the preview only dismisses that layer');

  // A failed hydration must leave the chosen preview available to retry.
  // The isolated fixture is restored in finally; no user's storage is touched.
  dialog = await openCardPreview(page, 'legacy-research');
  await page.evaluate(async () => {
    const storage = await import('/src/lib/disk-storage.ts');
    window.__libraryHydrationBackup = await storage.get('thoughtdag:project:legacy-research');
    // The adapter treats malformed JSON as an old empty record. A valid
    // envelope with invalid nodes reaches the real merge failure instead.
    await storage.set('thoughtdag:project:legacy-research', JSON.stringify({ version: 1, state: { nodes: {}, edges: [] } }));
  });
  try {
    await dialog.locator('[data-library-enter]').click();
    await page.waitForFunction(() => !window.__projects.getState().switching);
    await dialog.locator('[data-library-enter]:not(:disabled)').waitFor();
    assert.ok(await dialog.isVisible(), 'Failed entry keeps the selected preview open');
    assert.equal((await activeGraph(page)).id, before.id);
    const failureText = await page.evaluate(async () => (await import('/src/i18n/index.ts')).t('library.loadFailed'));
    await page.locator('[data-toaster]').getByText(failureText, { exact: true }).waitFor();
  } finally {
    await page.evaluate(async () => {
      const storage = await import('/src/lib/disk-storage.ts');
      await storage.set('thoughtdag:project:legacy-research', window.__libraryHydrationBackup);
      delete window.__libraryHydrationBackup;
    });
  }
  await page.evaluate(async () => {
    const { beforeSwitchHooks } = await import('/src/store/projects.ts');
    const gate = new Promise(resolve => { window.releaseLibrarySwitch = resolve; });
    const hold = async () => {
      window.librarySwitchAttempts++;
      await gate;
    };
    window.librarySwitchAttempts = 0;
    beforeSwitchHooks.push(hold);
    window.finishLibrarySwitch = () => {
      beforeSwitchHooks.splice(beforeSwitchHooks.indexOf(hold), 1);
      window.releaseLibrarySwitch();
    };
    // Leave the real persistence debounce pending when entry starts.
    window.__store.setState(state => ({
      nodes: state.nodes.map(node => ({ ...node, data: { ...node.data, question: node.data.question + '（待保存）' } })),
    }));
  });
  before = await activeGraph(page);
  const enter = dialog.locator('[data-library-enter]');
  try {
    await enter.click();
    await enter.and(page.locator(':disabled')).waitFor();
    await page.waitForFunction(() => window.librarySwitchAttempts === 1);
    await enter.dispatchEvent('click');
    await page.keyboard.press('Escape');
    assert.ok(await dialog.isVisible(), 'An in-flight switch keeps its preview open');
    assert.equal(await page.evaluate(() => window.librarySwitchAttempts), 1, 'Repeated activation must not start another switch');
  } finally {
    await page.evaluate(() => window.finishLibrarySwitch());
  }
  await library(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.__projects.getState().activeId === 'legacy-research');
  assert.equal((await activeGraph(page)).questions[0][1], '访谈提纲的原始问题');
  const savedQuestions = await page.evaluate(async id => {
    const { readStoredCanvas } = await import('/src/lib/canvas-library-files.ts');
    return (await readStoredCanvas(id)).nodes.map(node => [node.id, node.data.question]);
  }, before.id);
  assert.deepEqual(savedQuestions, before.questions, 'Entry flushes the old live graph before restoring the previewed canvas');
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), before.id);
  await openLibrary(page);
  await folder('all').click();
  console.log('PASS nested preview focus, outside dismissal, failed entry retry, pending graph save, and single entry by UUID');

  // Filtering changes the collection, never the active graph or membership.
  const search = library(page).locator('[data-library-search]');
  await search.fill('访谈提纲');
  await card(page, 'legacy-research').waitFor();
  assert.equal(await library(page).locator('[data-canvas-library-card]').count(), 1);
  await search.fill('no-result-canvas-name');
  await page.waitForFunction(() => !document.querySelector('[data-canvas-library-card]'));
  assert.ok(await library(page).locator('.canvas-library-empty').isVisible());
  await search.fill('');
  await library(page).locator('[data-library-view="flat"]').click();
  const flat = await library(page).locator('[data-canvas-library-card]').evaluateAll(items => items.map(item => item.dataset.canvasLibraryCard));
  const custom = await page.evaluate(async () => {
    const { orderLibraryProjects, useProjects } = await import('/src/store/projects.ts');
    const { projects, projectOrder } = useProjects.getState();
    return orderLibraryProjects(projects, projectOrder).filter(project => !project.archived).map(project => project.id);
  });
  assert.deepEqual(flat, custom, 'Flat and grouped views share the saved custom order');
  assert.ok(await card(page, 'legacy-research').locator('.canvas-library-card-path').isVisible(), 'Flat view retains directory context');
  await library(page).locator('[data-library-view="folders"]').click();
  await folder(otherId).click();
  await search.fill('访谈提纲');
  await library(page).locator('[data-library-empty]').waitFor();
  assert.equal(await card(page, 'legacy-research').count(), 0, 'Search does not leave the selected folder');
  await folder('all').click();
  assert.equal(await search.inputValue(), '', 'Changing scope clears the previous query');
  assert.deepEqual(await activeGraph(page), before);

  // Directory assignment stays inside the sidebar. Native folder ordering
  // retains its own gesture; neither route changes the active graph.
  const original = await inspectCatalog(page);
  const originalUpdated = original.projects.find(project => project.id === 'legacy-research').updatedAt;
  const sourceToggle = row(researchId).locator('button[aria-expanded]').first();
  if (await sourceToggle.getAttribute('aria-expanded') !== 'true') await sourceToggle.click();
  await nativeDrag(page, sidebarCanvas(page, 'legacy-research'), row(otherId));
  await waitForPlacement(page, 'legacy-research', otherId);
  const undo = library(page).locator('[data-library-undo]');
  await undo.waitFor();
  assert.equal((await inspectCatalog(page)).projects.find(project => project.id === 'legacy-research').updatedAt, originalUpdated);
  assert.equal(await folder(otherId).locator('.canvas-library-nav-count').innerText(), '2');
  // The global switching lock also covers organization controls and native drag sources.
  await page.evaluate(() => window.__projects.setState({ switching: true }));
  try {
    await page.waitForFunction(() => document.querySelector('[data-library-undo]')?.disabled === true);
    assert.equal(await card(page, 'legacy-research').getAttribute('draggable'), 'false');
    assert.equal(await card(page, 'legacy-research').locator('[data-library-move]').isDisabled(), true);
    assert.equal(await row(otherId).getAttribute('draggable'), 'false');
  } finally {
    await page.evaluate(() => window.__projects.setState({ switching: false }));
  }
  await undo.click();
  await waitForPlacement(page, 'legacy-research', researchId);
  await nativeDrag(page, sidebarCanvas(page, 'legacy-research'), row(''));
  await waitForPlacement(page, 'legacy-research', null);
  await library(page).locator('[data-library-sidebar-canvas="legacy-research"]').waitFor();
  await undo.click();
  await waitForPlacement(page, 'legacy-research', researchId);
  const folderOrder = (await inspectCatalog(page)).folders.map(item => item.id);
  await nativeDrag(page, row(otherId), row(researchId), 'before');
  await page.waitForFunction(({ source, target }) => {
    const ids = window.__projects.getState().folders.map(folder => folder.id);
    return ids.indexOf(source) < ids.indexOf(target);
  }, { source: otherId, target: researchId });
  await undo.click();
  await page.waitForFunction(expected => JSON.stringify(window.__projects.getState().folders.map(folder => folder.id)) === JSON.stringify(expected), folderOrder);
  await nativeDrag(page, row(researchId), row(otherId), 'after');
  await page.waitForFunction(({ source, target }) => {
    const ids = window.__projects.getState().folders.map(folder => folder.id);
    return ids.indexOf(source) > ids.indexOf(target);
  }, { source: researchId, target: otherId });
  await undo.click();
  await page.waitForFunction(expected => JSON.stringify(window.__projects.getState().folders.map(folder => folder.id)) === JSON.stringify(expected), folderOrder);
  const folderMenu = id => library(page).locator(`[data-library-folder-menu="${id}"]`);
  await folderMenu(otherId).click();
  const moveUp = page.getByRole('menuitem', { name: '向上移动', exact: true });
  await page.keyboard.press('ArrowDown');
  await moveUp.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => window.__projects.getState().folders[0].id === id, otherId);
  await folderMenu(otherId).click();
  await page.getByRole('menuitem', { name: '向下移动', exact: true }).click();
  await page.waitForFunction(expected => JSON.stringify(window.__projects.getState().folders.map(folder => folder.id)) === JSON.stringify(expected), folderOrder);

  const renameFolder = async () => {
    await folderMenu(researchId).click();
    await page.getByRole('menuitem', { name: '重命名文件夹', exact: true }).click();
    return library(page).locator('[data-library-dialog="rename-folder"] [data-library-name]');
  };
  const originalFolderName = original.folders.find(item => item.id === researchId).name;
  let folderInput = await renameFolder();
  await folderInput.fill('改名草稿');
  for (const key of ['Enter', 'Escape']) {
    await folderInput.dispatchEvent('keydown', { key, bubbles: true, isComposing: true, keyCode: 229 });
    assert.ok(await folderInput.isVisible(), 'IME candidate selection leaves the folder name editor open');
  }
  await folderInput.press('Escape');
  await folderMenu(researchId).and(page.locator(':focus')).waitFor();
  assert.equal((await inspectCatalog(page)).folders.find(item => item.id === researchId).name, originalFolderName);
  folderInput = await renameFolder();
  await folderInput.fill('访谈记录');
  await library(page).locator('[data-library-dialog-backdrop]').click({ position: { x: 2, y: 2 } });
  await folder(researchId).getByText('访谈记录', { exact: true }).waitFor();
  folderInput = await renameFolder();
  await folderInput.fill(originalFolderName);
  await folderInput.press('Enter');
  await folder(researchId).getByText(originalFolderName, { exact: true }).waitFor();
  assert.deepEqual(await activeGraph(page), before);
  console.log('PASS drag assignment, unfiled drop, folder order by pointer and keyboard, conditional undo, and folder rename with IME');

  // Width has pointer, keyboard, reset, and cancellation routes.
  const resize = library(page).locator('[data-library-resize]');
  const nav = library(page).locator('.canvas-library-nav');
  const collection = library(page).getByRole('main');
  const collectionWidth = (await collection.boundingBox()).width;
  const checkCollectionWidth = async () => {
    assert.ok(Math.abs((await collection.boundingBox()).width - collectionWidth) <= 1,
      'The four-column collection keeps its width while the directory changes');
  };
  const initialWidth = (await nav.boundingBox()).width;
  const waitForWidth = (growth = 0) => page.waitForFunction(({ initialWidth, growth }) => {
    const current = document.querySelector('.canvas-library-nav').getBoundingClientRect().width;
    return growth ? current >= initialWidth + growth - 1 : Math.abs(current - initialWidth) <= 1;
  }, { initialWidth, growth });
  const bounds = await resize.boundingBox();
  const dragDistance = 45;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + dragDistance, bounds.y + 45, { steps: 6 });
  await checkCollectionWidth();
  await page.mouse.up();
  // Pointer dispatch can finish before React commits the last move to the grid.
  await waitForWidth(dragDistance);
  await checkCollectionWidth();
  await resize.dblclick();
  await waitForWidth();
  await resize.focus();
  await resize.press('ArrowRight');
  await waitForWidth(2);
  await checkCollectionWidth();
  await resize.dblclick();
  await waitForWidth();
  const cancelBounds = await resize.boundingBox();
  await page.mouse.move(cancelBounds.x + cancelBounds.width / 2, cancelBounds.y + 45);
  await page.mouse.down();
  await page.mouse.move(cancelBounds.x + cancelBounds.width / 2 + 35, cancelBounds.y + 45, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.ok(await library(page).isVisible(), 'Escape cancels resizing before dismissing the library');
  await waitForWidth();
  await resize.evaluate(el => el.addEventListener('pointerdown', event => {
    el.dataset.cancelTestPointer = String(event.pointerId);
  }, { once: true }));
  await page.mouse.move(cancelBounds.x + cancelBounds.width / 2, cancelBounds.y + 45);
  await page.mouse.down();
  await page.mouse.move(cancelBounds.x + cancelBounds.width / 2 + 35, cancelBounds.y + 45, { steps: 5 });
  await waitForWidth(2);
  await resize.dispatchEvent('pointercancel', { pointerId: Number(await resize.getAttribute('data-cancel-test-pointer')) });
  await page.mouse.up();
  await waitForWidth();
  await nav.locator('.canvas-library-desktop-only').click();
  await nav.waitFor({ state: 'hidden' });
  await checkCollectionWidth();
  const navToggle = library(page).locator('[data-library-nav-toggle]');
  await navToggle.and(page.locator(':focus')).waitFor();
  await navToggle.press('Enter');
  await nav.waitFor();
  await checkCollectionWidth();
  console.log('PASS sidebar collapse, pointer and keyboard sizing, reset, Escape and pointer cancellation');

  // Foreign text/forged MIME never moves a canvas. A real internal drag never imports a file.
  const stable = await inspectCatalog(page);
  await library(page).getByRole('main').evaluate(target => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'legacy-research');
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  assert.deepEqual(await inspectCatalog(page), stable);
  await row(otherId).evaluate(target => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('application/x-thoughtdag-library', JSON.stringify({ kind: 'canvas', id: 'legacy-research' }));
    for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  });
  assert.deepEqual(await inspectCatalog(page), stable, 'A foreign MIME payload alone does not authorize an internal move');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  try {
    await row(researchId).dispatchEvent('dragstart', { dataTransfer: transfer });
    await transfer.evaluate(data => data.items.add(new File([
      JSON.stringify({ version: 1, name: 'Must not import during internal drag', nodes: [], edges: [] }),
    ], 'internal-drag-must-not-import.json', { type: 'application/json' })));
    await library(page).getByRole('main').dispatchEvent('drop', { dataTransfer: transfer });
    await row(researchId).dispatchEvent('dragend', { dataTransfer: transfer });
    await page.waitForFunction(() => document.querySelector('[data-library-upload]')?.getAttribute('aria-busy') !== 'true');
    assert.notEqual(await library(page).getByRole('main').getAttribute('data-drag-active'), 'true');
    assert.deepEqual(await inspectCatalog(page), stable, 'Internal organization and external file importing are distinct routes');
  } finally { await transfer.dispose(); }
  await folder(researchId).click();
  console.log('PASS foreign drag rejection and internal-drag/file-import isolation');
}

export async function checkConcurrentOrganization(page, { researchId, otherId, sqlite }) {
  const peer = await page.context().newPage();
  const projectId = 'legacy-research';
  const catalog = await inspectCatalog(page);
  const originalName = catalog.projects.find(project => project.id === projectId).name;
  const renamed = '访谈提纲（另一窗口编辑）';
  const undo = library(page).locator('[data-library-undo]');
  const chooseFolder = library(page).locator(`[data-library-move-to="${otherId}"]`);
  const renameInPeer = name => peer.evaluate(async ({ projectId, name }) => {
    await (await import('/src/store/projects.ts')).renameProject(projectId, name);
  }, { projectId, name });
  let compareRejected = false;
  let releaseCompare;
  const peerFinished = new Promise(resolve => { releaseCompare = resolve; });
  let firstCompare = true;
  const storageRoute = '**/__thoughtdag_storage';
  const isCatalogCompare = request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/__thoughtdag_storage')) return false;
    const body = request.postDataJSON();
    return body?.op === 'compareSet' && body.key === 'thoughtdag:projects';
  };
  const interceptCompare = async route => {
    if (!firstCompare || !isCatalogCompare(route.request())) return route.fallback();
    firstCompare = false;
    await peerFinished;
    const response = await route.fetch();
    compareRejected = (await response.json()).applied === false;
    await route.fulfill({ response });
  };
  try {
    await peer.goto(page.url(), { waitUntil: 'domcontentloaded' });
    await peer.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
    await page.bringToFront();
    await runCardAction(page, projectId, /^移动画布/);
    if (sqlite) {
      // Stop the library's first compare-and-set after its read, then commit
      // a genuine catalog write from a second renderer on the same database.
      await page.route(storageRoute, interceptCompare);
      await Promise.all([page.waitForRequest(isCatalogCompare), chooseFolder.click()]);
      await renameInPeer(renamed);
      releaseCompare();
    } else {
      await Promise.all([chooseFolder.click(), renameInPeer(renamed)]);
    }
    await waitForPlacement(page, projectId, otherId);
    if (sqlite) assert.ok(compareRejected, 'SQLite must reject the stale write and retry against the new catalog');
    await undo.click();
    await waitForPlacement(page, projectId, researchId);
    assert.equal((await inspectCatalog(page)).projects.find(project => project.id === projectId).name, renamed);

    await runCardAction(page, projectId, /^移动画布/);
    await chooseFolder.click();
    await waitForPlacement(page, projectId, otherId);
    await peer.evaluate(async ({ projectId, researchId, otherId }) => {
      const { moveProjectToFolder } = await import('/src/store/projects.ts');
      await moveProjectToFolder(projectId, researchId);
      await moveProjectToFolder(projectId, otherId);
    }, { projectId, researchId, otherId });
    await undo.click();
    const conflict = await page.evaluate(async () => (await import('/src/i18n/index.ts')).t('library.undoConflict'));
    await library(page).getByRole('status').getByText(conflict, { exact: true }).waitFor();
    await waitForPlacement(page, projectId, otherId);
    assert.equal(await undo.count(), 0, 'A conflicting receipt is consumed');

    await peer.evaluate(async ({ projectId, researchId }) => {
      await (await import('/src/store/projects.ts')).moveProjectToFolder(projectId, researchId);
    }, { projectId, researchId });
    await renameInPeer(originalName);
    await page.evaluate(async () => (await import('/src/store/projects.ts')).refreshProjectIndex());
    await waitForPlacement(page, projectId, researchId);
    console.log(`PASS ${sqlite ? 'SQLite compare-and-set retry' : 'IndexedDB concurrent transactions'}, preserving a peer rename and rejecting an ABA undo`);
  } finally {
    releaseCompare();
    if (sqlite) await page.unroute(storageRoute, interceptCompare);
    await peer.close();
  }
}
