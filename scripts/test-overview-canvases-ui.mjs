import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

await withInteractionApp(async (page, settle) => {
  // The fixture blocks the disk backend and network. Use the real backup writer
  // for the file upload, and compare the live source throughout the exercise.
  const backup = await page.evaluate(async () => {
    const { makeNode } = await window.__importLive('/src/lib/import-chat.ts');
    const { buildCanvasBackup } = await window.__importLive('/src/lib/export.ts');
    const { flushPendingWrites } = await window.__importLive('/src/lib/persistence.ts');
    const a = makeNode('Source question', 'Current answer');
    const b = makeNode('Connected question', 'Second answer');
    a.data.responses = ['prior-answer-only', a.data.response];
    a.data.responseIndex = 1;
    a.data.attachments = [{ id: 'note', name: 'note.txt', type: 'text/plain', size: 4, content: 'note' }];
    b.position = { x: 550, y: 50 };
    const nodes = [a, b];
    const edges = [{ id: 'original-edge', source: a.id, target: b.id, type: 'smoothstep', data: { label: 'Link' } }];
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    await flushPendingWrites();
    return buildCanvasBackup({ id: null, name: 'Portable graph' }, { nodes, edges });
  });
  const original = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return {
      activeId: window.__projects.getState().activeId,
      nodes: nodes.map(({ id, position, data }) => [id, position, data.question, data.response, data.responses,
        data.attachments.map(file => [file.id, file.name, file.content])]),
      edges: edges.map(({ id, source, target }) => [id, source, target]),
    };
  });
  const before = await original();
  const panel = page.locator('[data-demo-canvas-preferences]');
  const list = panel.locator('[data-group="overview"]');
  const library = panel.locator('[data-group="library"]');
  const card = '[data-grid] [data-overview-card]';
  const copies = list.locator(card);
  const sources = library.locator(card);
  const active = library.locator(`[data-overview-card="project:${before.activeId}"]`);
  const add = active.locator('[data-overview-action="copy"]');
  const viewer = page.locator('[data-overview-viewer]');
  const avatar = page.locator('.magnetic-drag-preview.overview-drag');
  const ids = locator => locator.evaluateAll(els => els.map(el => el.dataset.overviewCard));
  const open = async () => {
    await openSettingsSection(page, 'demoCanvas');
    await panel.locator('[data-overview-upload]:enabled').waitFor();
    await add.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await settle();
  };
  await open();
  const sourceIds = await ids(sources);
  assert.deepEqual(await ids(copies), [], 'Fresh profile must not seed placeholder canvases');
  await list.locator('.overview-upload').waitFor();
  assert.equal(await panel.locator('[data-edit-visual-scene], [data-save-visual-scene]').count(), 0);
  const idle = async () => {
    await avatar.waitFor({ state: 'detached' });
    await panel.locator('[data-magnetic-dragging]').waitFor({ state: 'detached' });
    await panel.locator('[data-overview-upload]:enabled').waitFor();
    await settle();
  };
  const check = async expected => {
    await idle();
    assert.deepEqual(await ids(copies), expected);
    assert.deepEqual(await ids(sources), sourceIds);
    assert.deepEqual(await original(), before);
    assert.equal(await viewer.count(), 0);
  };
  let order = [];
  async function appended() {
    await copies.nth(order.length).waitFor();
    await idle();
    const next = await ids(copies);
    assert.equal(next.length, order.length + 1);
    assert.deepEqual(next.slice(0, -1), order, 'Only append when copying or uploading');
    assert.equal(new Set(next).size, next.length);
    order = next;
    await check(order);
  }
  await add.click();
  await appended();
  await add.click();
  await appended();
  assert.notEqual(await copies.first().locator('.overview-name').textContent(), await copies.last().locator('.overview-name').textContent());

  // The pointer starts in the image. The insertion rule uses the center of
  // the whole card, so preserve that offset when aiming left of the first item.
  async function dragBeforeFirst(source) {
    await panel.locator('.overview-scroll').evaluate(el => { el.scrollTop = 0; });
    await settle();
    const body = await source.boundingBox();
    const handle = await source.locator('.overview-open').boundingBox();
    const target = await copies.first().boundingBox();
    assert.ok(body && handle && target);
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    const dx = x - body.x - body.width / 2, dy = y - body.y - body.height / 2;
    assert.ok(await source.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y }), 'Drag source is clipped');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y, { steps: 3 });
    await avatar.waitFor({ state: 'attached' });
    await page.mouse.move(target.x + target.width * .24 + dx, target.y + target.height * .55 + dy, { steps: 24 });
    await settle();
  }
  await dragBeforeFirst(active);
  await panel.locator('[data-group="overview"][data-receiving="true"]').waitFor();
  assert.ok(await avatar.getAttribute('data-copy-label'));
  assert.deepEqual(await ids(copies), order, 'Hovering over an existing overview must not shuffle it');
  assert.deepEqual(await ids(sources), sourceIds);
  assert.equal(await list.locator('[data-magnetic-placeholder]').count(), 0);
  await page.mouse.up();
  await appended();
  console.log('PASS empty overview, independent copies, drag over an existing item appends without moving originals');

  const chooser = page.waitForEvent('filechooser');
  await panel.locator('[data-overview-upload]').click();
  await (await chooser).setFiles({
    name: 'portable.thoughtdag.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await appended();
  assert.match(await copies.last().locator('.overview-name').textContent(), /Portable graph/);

  const previous = order;
  const dropped = await copies.first().evaluate((el, content) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([content], 'portable.thoughtdag.json', { type: 'application/json' }));
    const dispatch = type => el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    dispatch('dragenter');
    return [dispatch('dragover'), dispatch('drop')];
  }, JSON.stringify(backup));
  assert.deepEqual(dropped, [false, false], 'Native file drop must not open the file in the browser');
  await appended();
  assert.notEqual(await copies.nth(3).locator('.overview-name').textContent(), await copies.last().locator('.overview-name').textContent());
  await panel.locator('[data-overview-undo]').click();
  await copies.nth(previous.length).waitFor({ state: 'detached' });
  order = previous;
  await check(order);
  console.log('PASS repeated file drop appends a distinct copy and undo restores the previous list');

  const geometry = () => panel.evaluate(el => [...el.querySelectorAll('[data-overview-card], .overview-image, .overview-info')]
    .map(item => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return [x, y, width, height];
    }));
  const rows = await copies.evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
  assert.equal(rows.filter(top => Math.abs(top - rows[0]) < 2).length, 3, 'Desktop overview should have three columns');
  assert.ok(rows[3] > rows[0] + 2);
  const dimensions = await geometry();
  const savedStyles = await panel.evaluate(el => {
    const saved = el.getAttribute('style');
    for (const [key, value] of Object.entries({
      'card-width': '83px', 'card-aspect': '1 / 2', 'card-inset': '40px', 'card-copy-height': '135px',
      'card-padding-block': '35px', 'grid-gap': '60px', columns: '1',
    })) el.style.setProperty('--library-' + key, value);
    return saved;
  });
  try {
    await settle();
    assert.deepEqual(await geometry(), dimensions, 'Library sizing changes must not affect either overview grid');
  } finally {
    await panel.evaluate((el, saved) => saved === null ? el.removeAttribute('style') : el.setAttribute('style', saved), savedStyles);
    await settle();
  }
  async function reorder(cancel) {
    const expected = [order[3], ...order.slice(0, 3)];
    await dragBeforeFirst(copies.nth(3));
    assert.deepEqual(await ids(copies), expected, 'The first card on row two should snap before row one');
    assert.deepEqual(await ids(list.locator('[data-magnetic-placeholder] [data-overview-card]')), [expected[0]]);
    if (cancel) {
      await page.keyboard.press('Escape');
      await check(order);
    }
    await page.mouse.up();
    if (!cancel) order = expected;
    await check(order);
  }
  await reorder(false);
  await reorder(true);
  console.log('PASS upload, independent three-column layout, cross-row magnetic reorder and Escape');

  await copies.first().locator('.overview-open').click();
  await viewer.locator('[data-overview-review]:enabled').waitFor({ timeout: 30000 });
  const frame = viewer.frameLocator('[data-visual-frame]');
  const canvas = frame.locator('.react-flow');
  const snapshot = () => canvas.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return {
      nodes: nodes.map(n => [n.id, n.position, n.data.question, n.data.response]),
      locked: nodes.every(n => n.draggable === false && n.connectable === false && !n.data.isEditing && !n.data.isEditingResponse),
      edges: edges.map(e => [e.source, e.target]),
    };
  });
  const readOnly = await snapshot();
  assert.ok(readOnly.locked);
  assert.deepEqual(readOnly.nodes, before.nodes.map(n => n.slice(0, 4)));
  assert.deepEqual(readOnly.edges, before.edges.map(e => e.slice(1)));
  assert.equal(await frame.locator('[data-settings-entry], [data-settings-panel], [data-edit-visual-scene]').count(), 0);
  const node = frame.locator('.react-flow__node').first();
  const box = await node.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 55, box.y + 54, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Delete');
  await settle();
  assert.deepEqual(await snapshot(), readOnly, 'Dragging or deleting in the viewer cannot edit the graph');

  await viewer.locator('[data-overview-review]').click();
  const approve = viewer.locator('[data-overview-approve]');
  const publish = viewer.locator('[data-overview-export]');
  await approve.waitFor({ timeout: 30000 });
  await viewer.locator('.overview-frame [role="status"]').waitFor({ state: 'hidden', timeout: 30000 });
  assert.equal(await approve.isChecked(), false);
  assert.ok(await publish.isDisabled());
  await viewer.locator('details summary').click();
  assert.deepEqual(await viewer.locator('details li').allTextContents(), ['note.txt']);
  await approve.check();
  await viewer.locator('[data-overview-export]:enabled').waitFor();
  const downloading = page.waitForEvent('download');
  await publish.click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'overview.default.json');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  assert.doesNotMatch(raw, /prior-answer-only|original-edge/);
  const sample = JSON.parse(raw);
  assert.equal(sample.format, 'thoughtdag-overview');
  assert.equal(sample.id, 'overview.default');
  assert.equal(sample.graph.nodes.length, 2);
  assert.equal(sample.graph.edges.length, 1);
  assert.deepEqual(sample.graph.nodes[0].data.responses, ['Current answer']);
  assert.deepEqual((await snapshot()).nodes.map(n => n[0]), sample.graph.nodes.map(n => n.id));
  await viewer.locator('[data-overview-back]').click();
  await viewer.locator('[data-overview-review]:enabled').waitFor({ timeout: 30000 });
  await canvas.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  await check(order);
  console.log('PASS read-only viewer, explicit approval, sanitized download and unchanged active graph');

  const remove = copies.last().locator('[data-overview-action="remove"]');
  const dialog = page.getByRole('alertdialog');
  await remove.click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await check(order);
  await remove.click();
  await dialog.locator('[data-button="danger"]').click();
  order = order.slice(0, -1);
  await copies.nth(order.length).waitFor({ state: 'detached' });
  await check(order);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 60000 });
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
  });
  await page.evaluate(() => { location.hash = '#settings/demo-canvas'; });
  await panel.locator('[data-overview-upload]:enabled').waitFor();
  await check(order);
  assert.match(await copies.first().locator('.overview-name').textContent(), /Portable graph/);
  console.log('PASS confirmed removal and reload preserve overview order and original canvas');
});
