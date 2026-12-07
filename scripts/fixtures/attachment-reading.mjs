import assert from 'node:assert/strict';
import { createSuperdocFixture } from './superdoc-fixture.mjs';

export async function checkAttachmentReading(page, { png, pdf, output }) {
  const docx = await createSuperdocFixture('Attachment session');
  await page.evaluate(({ png, pdf, docx }) => {
    const file = (id, name, type, content, extra = {}) => ({ id, name, type, content, size: content.length, ...extra });
    const node = (id, x, attachments) => ({ id, type: 'thought', position: { x, y: 60 }, width: 520, height: 540,
      dragHandle: '.drag-handle', data: { question: id, response: 'Saved answer', responses: ['Saved answer'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 2, detailLevel: 'full',
        highlights: [], highlightMode: 'tag', attachments } });
    const photo = file('photo', 'capture.png', ' IMAGE/PNG ', png, { extractedText: 'Stored caption' });
    const note = file('text', 'same.txt', 'text/plain', 'First original');
    const report = file('pdf', 'report.pdf', 'application/pdf', pdf, { extractedText: 'Report', numPages: 2,
      thumbnailUrl: 'data:image/png;base64,' + png, pdfAnnotations: [{ id: 'mark', page: 2, rects: [[.1,.1,.3,.05]],
        kind: 'highlight', comment: 'Saved annotation', createdAt: new Date().toISOString() }] });
    const owner = node('owner', 50, [photo, note, file('duplicate', 'same.txt', 'text/plain', 'Second original'), report]);
    const origin = node('origin', 670, [file('own-photo', 'local.png', 'image/png', png), file('own-text', 'local.txt', 'text/plain', 'Local')]);
    const document = node('native', 40, [file('docx', 'word.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx)]);
    document.data.stepKind = 'file';
    document.position.y = 850;
    const nodes = [owner, origin, document];
    const edges = [{ id: 'flow', source: 'owner', target: 'origin', type: 'smoothstep', data: {} }];
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
    window.__ui.getState().setPanelOpen(true, 'origin');
  }, { png, pdf, docx: docx.buffer.toString('base64') });

  const details = page.locator('[data-attachment-details]');
  const image = page.locator('[data-question-attachment-dialog]');
  const owner = page.locator('.react-flow__node[data-id="owner"]');
  const sent = id => owner.locator(`[data-question-attachment="${id}"] [data-attachment-open]`);
  const materials = page.locator('[data-focus-node-id="origin"] [role="tabpanel"].focus-panel-inspect');
  const row = id => materials.locator(`[data-attachment-open="${id}"]`);
  const overview = async id => {
    await page.evaluate(() => window.__ui.getState().setMaterialsOverviewOpen(true));
    await page.locator(`[data-overview-file="${id}"]`).click();
    await page.locator('[data-materials-overview-dialog]').waitFor({ state: 'detached' });
  };
  const goBack = async () => {
    await details.locator('[data-attachment-back]').click();
    await details.waitFor({ state: 'detached' });
  };
  const checkImage = async () => {
    await image.waitFor();
    assert.equal(await image.locator('textarea,input,[data-attachment-save]').count(), 0);
    await page.keyboard.press('Escape');
    await image.waitFor({ state: 'detached' });
  };
  const camera = (x = 80, y = 35, zoom = .85) => page.evaluate(camera => window.__rf.setViewport(camera, { duration: 0 }), { x, y, zoom });
  await owner.waitFor();
  await page.waitForTimeout(650); // Let the initial graph fit finish before setting the test viewport.
  await camera(230);
  await sent('photo').click();
  await checkImage();
  await sent('duplicate').click();
  assert.equal(await details.locator('pre').innerText(), 'Second original');
  assert.equal(await details.getAttribute('aria-modal'), null);
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
  await goBack();

  // Save an empty editor draft, read the stored caption via an inherited row, then reopen the editor.
  await owner.locator('[data-edit-question]').click();
  await sent('photo').click();
  await image.locator('[data-attachment-text]').fill('');
  await image.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[data-focus-node-id="origin"] [data-focus-tab="materials"]').click();
  await row('photo').click();
  assert.match(await image.innerText(), /Stored caption/);
  await checkImage();
  const editButton = owner.locator('[data-edit-question]');
  if (await editButton.isVisible()) await editButton.click();
  await sent('photo').click();
  assert.equal(await image.locator('[data-attachment-text]').inputValue(), '');
  await image.locator('[data-editor-action="cancel"]').click();
  console.log('PASS sent and inherited image reading preserves a writable empty draft and canvas selection');

  await page.setViewportSize({ width: 1240, height: 460 });
  await row('pdf').scrollIntoViewIfNeeded();
  // Capture the position at activation, after the browser has focused and revealed the button.
  await row('pdf').evaluate(button => button.addEventListener('click', () => {
    window.routingMaterialsScroll = button.closest('[role="tabpanel"]').scrollTop;
  }, { once: true }));
  const history = await page.evaluate(() => window.__store.getState().historyIndex);
  await row('pdf').click();
  const target = await page.evaluate(() => window.__ui.getState().attachmentTarget);
  assert.deepEqual(target.source, { kind: 'node', ownerNodeId: 'owner', originNodeId: 'origin' });
  assert.equal(await page.locator('[data-hidden-reading-panel]').getAttribute('aria-hidden'), 'true');
  assert.equal(await details.locator('[data-pdf-save],[data-pdf-mode],textarea').count(), 0);
  await details.locator('[data-pdf-page][data-page="2"]').scrollIntoViewIfNeeded();
  await details.locator('[data-page="2"] canvas').waitFor();
  assert.ok(await details.locator('[data-reader-body]').evaluate(el => el.scrollTop > 0));
  await details.locator('[data-pdf-annotation="mark"]').click();
  const annotation = details.locator('[data-pdf-comment-editor]');
  await annotation.waitFor();
  assert.equal(await annotation.locator('textarea,[data-editor-action="save"]').count(), 0);
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Escape');
  await annotation.waitFor({ state: 'detached' });
  assert.ok(await details.isVisible());
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'detached' });
  const scroll = await page.evaluate(() => window.routingMaterialsScroll);
  assert.ok(scroll > 0);
  assert.equal(await materials.evaluate(el => el.scrollTop), scroll);
  assert.equal(await page.evaluate(() => window.__store.getState().historyIndex), history);
  console.log('PASS inherited PDF opens original pages, scrolls and reads annotations with nested Escape and unchanged history');

  await overview('photo');
  await checkImage();
  await overview('text');
  assert.equal(await details.locator('pre').innerText(), 'First original');
  await overview('duplicate');
  assert.equal(await details.locator('pre').innerText(), 'Second original');
  await goBack();
  // Hold a real vault read until a second file has already rendered.
  await page.evaluate(async () => {
    const storage = await window.__importLive('/src/lib/disk-storage.ts');
    await storage.set('att-content:delayed-html', '<p>Late HTML</p>');
    window.__store.getState().addAttachment('owner', {
      id: 'delayed-html', name: 'slow.html', type: 'text/html', content: '', size: 16, contentInVault: true,
    });
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (key === 'att-content:delayed-html') {
        IDBObjectStore.prototype.get = get;
        request.addEventListener('success', event => {
          event.stopImmediatePropagation();
          window.finishAttachmentRead = () => request.onsuccess.call(request, event);
        }, { once: true });
      }
      return request;
    };
  });
  await overview('delayed-html');
  await page.waitForFunction(() => typeof window.finishAttachmentRead === 'function');
  await overview('duplicate');
  await page.evaluate(() => window.finishAttachmentRead());
  assert.equal(await details.locator('pre').innerText(), 'Second original');
  assert.equal(await details.locator('iframe').count(), 0);
  await goBack();
  await row('own-photo').click();
  await checkImage();
  await row('own-text').click();
  assert.equal(await details.locator('pre').innerText(), 'Local');
  await goBack();
  console.log('PASS materials page and overview open local files by exact ID, including duplicate filenames');

  await page.setViewportSize({ width: 1660, height: 1000 });
  await page.evaluate(async () => {
    window.__ui.getState().setPanelOpen(false);
    (await window.__importLive('/src/lib/connection-layout-preferences.ts')).useConnectionLayoutPreferences.getState().setSettings({ enabled: true, layout: 'top', showAttachments: true });
  });
  await camera(-290, 90, .85);
  const intake = page.locator('[data-node-input-region="origin"]');
  const intakeFile = name => intake.locator('.input-source-open').filter({ hasText: name });
  for (const name of ['local.png', 'capture.png']) {
    await intakeFile(name).click();
    await checkImage();
  }
  await intakeFile('local.txt').click();
  assert.equal(await details.locator('pre').innerText(), 'Local');
  await goBack();
  await intakeFile('report.pdf').click();
  await details.locator('[data-pdf-document="pdf"]').waitFor();
  await goBack();
  console.log('PASS local and inherited input-region files follow their MIME routes');

  // Open native editing in the document card before moving the same dirty session to the right.
  await camera(120, -630);
  const native = page.locator('.react-flow__node[data-id="native"]');
  await native.locator('[data-docx-preview]').click();
  await native.locator('.superdoc-text-run').first().waitFor({ timeout: 60000 });
  await native.locator('[data-superdoc-scroll]').evaluate(el => {
    window.routingSession = el.__docxSession;
    window.routingEngine = window.routingSession.instance;
    window.routingEngine.focus({ preventScroll: true });
  });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('UNSAVED ');
  await page.waitForFunction(() => window.routingSession.dirty && window.routingSession.element.innerText.includes('UNSAVED'));
  await overview('docx');
  await details.locator('[data-superdoc-scroll]').waitFor();
  assert.equal(await details.locator('[data-superdoc-save]').count(), 0);
  assert.ok(await page.evaluate(() => window.routingSession.instance === window.routingEngine && window.routingSession.element.innerText.includes('UNSAVED')));
  await goBack();
  await native.locator('[data-superdoc-scroll]').waitFor();
  assert.ok(await page.evaluate(() => window.routingSession.instance === window.routingEngine && window.routingSession.dirty));
  await native.locator('[data-document-open]').click();
  await page.locator('[data-material-reader] [data-superdoc-scroll]').waitFor();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  console.log('PASS native DOCX dirty session moves to read-only attachment details, back to its card and into the material reader');

  for (const [lang, theme] of [['en', 'dark'], ['zh', 'light']]) {
    await page.setViewportSize({ width: 720, height: 760 });
    await page.evaluate(async ({ lang, theme }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      window.__ui.getState().setPanelWidth(380);
    }, { lang, theme });
    await overview('duplicate');
    for (const button of await details.locator('header button').all()) {
      assert.ok(await button.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.right <= innerWidth && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }));
    }
    await page.screenshot({ path: output + '/attachment-details-' + lang + '-' + theme + '.png' });
    await goBack();
  }
  await overview('text');
  await page.setViewportSize({ width: 719, height: 760 });
  await details.waitFor({ state: 'detached' });
  await overview('text');
  assert.ok(await page.getByText('请扩大窗口以查看附件详情。', { exact: true }).isVisible());
  await page.setViewportSize({ width: 1600, height: 1000 });
  assert.equal(await details.count(), 0);
  await overview('text');
  await page.evaluate(() => window.__store.getState().removeAttachment('owner', 'text'));
  await details.waitFor({ state: 'detached' });
  await overview('duplicate');
  await page.evaluate(() => window.__store.getState().deleteNode('owner'));
  await details.waitFor({ state: 'detached' });
  await overview('docx');
  await page.evaluate(async () => {
    const { createProject, switchProject } = await window.__importLive('/src/store/projects.ts');
    await switchProject(await createProject('Attachment routing test'));
  });
  await details.waitFor({ state: 'detached' });
  console.log('PASS minimum-width headers, both languages and themes, resize, deletion and project invalidation');
}
