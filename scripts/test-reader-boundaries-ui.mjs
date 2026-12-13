// Cross-surface regression for reading ownership, drafts and pointer cancellation.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

await withInteractionApp(async (page, settle) => {
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 450; canvas.height = 225;
    canvas.getContext('2d').fillRect(15, 15, 240, 105);
    const png = canvas.toDataURL().split(',')[1];
    const textFiles = ['alpha', 'red'].map(id => ({ id, name: id + '.txt', type: 'text/plain', size: 32, content: id + ' evidence in this file.' }));
    const node = (id, index, patch) => ({ id, type: 'thought', width: 450,
      position: { x: 100 + index % 2 * 480, y: 100 + Math.floor(index / 2) * 410 },
      data: { question: 'A test question', response: 'Answer', responses: ['Answer'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isLoading: false, isEditingResponse: false, highlights: [], attachments: [],
        highlightMode: 'tag', excludedAttachmentIds: [], includedAttachmentIds: [], detailLevel: 'full', tokenCount: 42, ...patch } });
    const nodes = [
      node('origin', 0, { question: 'A test question with shared token.\n\nAnother shared token.',
        agentActivities: [[{ id: 'supplement', kind: 'user', sourceType: 'userMessage', status: 'completed', text: 'Another shared token.', startedAt: 1 }]],
        highlights: [{ id: 'a1', source: 'question', text: 'test question' }] }),
      node('files', 1, { attachments: textFiles }),
      node('reply', 2, { promptVersions: ['v1'], promptGuidance: [
        { id: 'g', target: { versionKey: 'v1' }, text: 'Extra observation', receivedAt: '2026-01-01', attachments: [] },
        { id: 'g2', target: { versionKey: 'v2' }, text: 'Hidden instruction', receivedAt: '2026-01-01', attachments: [] }],
        highlights: [{ id: 'g1', source: 'question', guidanceId: 'g', text: 'Extra observation' },
          { id: 'g2', source: 'question', guidanceId: 'g2', text: 'Hidden instruction' }] }),
      node('picture', 3, { stepKind: 'file', response: '', responses: [], question: '',
        attachments: [{ id: 'p', name: 'p.png', content: png, type: 'image/png', size: png.length }] }),
      node('html', 4, { stepKind: 'file', response: '', responses: [], question: '',
        attachments: [{ id: 'h', name: 'h.html', type: 'text/html', content: '<div style="height:245px;background:lightblue">Document</div>', size: 84 }] }),
    ];
    const edges = [{ id: 'l', source: 'files', target: 'reply' }];
    window.reruns = [];
    window.__store.setState({ nodes, edges, selectedNodeId: 'origin', selectedNodeIds: ['origin'],
      history: [{ nodes, edges }], historyIndex: 0, rerunNode: id => window.reruns.push(id) });
  });
  const shared = await page.evaluate(async () => {
    const { buildViewerLink, decodeViewerHash } = await window.__importLive('/src/lib/viewer.ts');
    const original = window.__store.getState().nodes.find(n => n.id === 'reply');
    const file = id => ({ id, name: id + '.pdf', type: 'application/pdf', size: 8,
      content: 'Zml4dHVyZQ==', pdfFileContent: 'converted', pageImages: ['image'],
      contentVaultId: 'private-reference', contentInVault: true, extractedText: 'Readable ' + id });
    const payload = { ...original, data: { ...original.data, attachments: [file('first')],
      promptGuidance: original.data.promptGuidance.map(g => ({ ...g, attachments: [file(g.id)] })) } };
    const link = await buildViewerLink([payload], []);
    const { nodes } = await decodeViewerHash(new URL(link).hash);
    const { attachments, promptGuidance, highlights } = nodes[0].data;
    return { files: [...attachments, ...promptGuidance.flatMap(g => g.attachments)],
      guidanceIds: highlights.map(h => h.guidanceId) };
  });
  assert.deepEqual(shared.guidanceIds, ['g', 'g2']);
  assert.deepEqual(shared.files.map(f => f.id), ['first', 'g', 'g2']);
  for (const file of shared.files) {
    assert.equal(file.content, '');
    assert.equal(file.extractedText, 'Readable ' + file.id);
    for (const key of ['pdfFileContent', 'pageImages', 'contentVaultId', 'contentInVault']) assert.ok(!(key in file), key);
  }
  console.log('PASS local viewer keeps text and marks but strips PDF bytes, images and vault handles across prompt versions');
  const open = async (mode, id, jump) => {
    await page.evaluate(([mode, id, jump]) => {
      const ui = window.__ui.getState();
      ui.setReaderMode(mode);
      ui.setReaderNodeId(id, jump);
    }, [mode, id, jump]);
    await settle();
  };
  const close = () => open('full', null);
  const select = async (root, needle) => {
    await root.evaluate((element, needle) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && !node.data.includes(needle)) { /* seek passage */ }
      if (!node) throw new Error('Missing fixture passage ' + needle);
      const range = document.createRange(), start = node.data.indexOf(needle);
      range.setStart(node, start); range.setEnd(node, start + needle.length);
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      node.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    }, needle);
  };
  const card = page.locator('.react-flow__node[data-id="origin"]');
  const pen = card.locator('[data-highlighter-toggle]');
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await settle();
  await card.locator('.activity-user-message').waitFor();
  await select(card.locator('.activity-user-message'), 'shared token');
  await pen.click();
  assert.deepEqual(await card.locator('[data-conversation-question] mark').allTextContents(), ['test question']);
  assert.deepEqual(await card.locator('.activity-user-message mark').allTextContents(), ['shared token']);
  await pen.click();
  const rendered = await page.evaluate(async () => {
    const { renderNodeReadingHtml } = await window.__importLive('/src/lib/canvas-html-content.tsx');
    const { canvasHtmlAssets } = await window.__importLive('/src/lib/canvas-html-assets.ts');
    const { buildContext, referenceBlockContent } = await window.__importLive('/src/store/context-builder.ts');
    const [node, target, reply] = window.__store.getState().nodes;
    const template = document.createElement('template');
    template.innerHTML = await renderNodeReadingHtml(node, false, canvasHtmlAssets(false));
    const quoted = template.content.querySelectorAll('[data-reading-question] mark');
    const edges = [{ id: 'context', source: node.id, target: target.id }];
    return { reply: await renderNodeReadingHtml(reply, false, canvasHtmlAssets(false)),
      body: Array.from(quoted, el => [el.textContent, !!el.closest('[data-prompt-guidance-turn]')]),
      message: buildContext(target.id, [node, target], edges).messages[0].content,
      reference: referenceBlockContent({ source: node }) };
  });
  assert.deepEqual(rendered.body, [['test question', false], ['shared token', true]]);
  assert.match(rendered.reply, /Extra observation/);
  assert.doesNotMatch(rendered.reply, /Hidden instruction/);
  for (const text of [rendered.message, rendered.reference]) {
    assert.ok(text.includes('with shared token.\n\nAnother [Important] shared token [/Important].'));
  }
  console.log('PASS manual instructions have an independent highlight in the canvas, offline HTML, chain and reference');

  const file = page.locator('[data-reader-attachment-select]');
  const quote = page.locator('[data-reader-askbar] textarea');
  const body = id => page.locator('[data-reader-highlight-content][data-reading-attachment="' + id + '"]');
  const ask = async (id, expected, value) => {
    await file.selectOption(id);
    await select(body(id), 'evidence');
    await quote.waitFor();
    assert.equal(await quote.inputValue(), expected);
    await quote.fill(value);
    await quote.press('Escape');
    await quote.waitFor({ state: 'hidden' });
  };
  await open('dock', 'files', { attachmentId: 'alpha' });
  await ask('alpha', '', 'only-for-alpha');
  await ask('red', '', 'for-red');
  await ask('alpha', 'only-for-alpha', '');
  await ask('red', 'for-red', '');
  await ask('alpha', '', '');
  const whole = page.locator('[data-reader-wholeask]');
  for (const [id, expected] of [['alpha', ''], ['red', ''], ['alpha', 'whole-alpha']]) {
    await file.selectOption(id);
    await page.locator('[data-reader-compose-toggle]').click();
    assert.equal(await whole.inputValue(), expected);
    if (id === 'alpha') await whole.fill('whole-alpha');
    await whole.press('Escape');
    await whole.waitFor({ state: 'hidden' });
  }
  console.log('PASS selection and whole-document drafts remain private to each attachment, including an empty draft');

  const guardedKeys = async element => {
    assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['origin']);
    for (const key of ['r', 'Backspace', 'Delete', 'Control+a', 'ArrowDown']) {
      await element.focus();
      assert.equal(await element.evaluate(el => el === document.activeElement), true);
      await page.keyboard.press(key);
      await settle();
      assert.equal(await page.evaluate(() => window.__ui.getState().confirmRequest), null, key);
      assert.deepEqual(await page.evaluate(() => window.reruns), [], key);
      assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['origin'], key);
    }
  };
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('origin'));
  await guardedKeys(file);
  await close();
  await page.evaluate(() => window.__ui.getState().setCondenseDialogOpen(true));
  const model = page.locator('[data-condense-model]');
  await guardedKeys(model);
  await model.press('Escape');
  await model.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await card.click({ button: 'right' });
  const nodeMenu = page.locator('[data-node-context-menu]');
  await guardedKeys(nodeMenu);
  await nodeMenu.press('Escape');
  await nodeMenu.waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    const { showFilePanel } = await window.__importLive('/src/lib/canvas-files.ts');
    window.desktopAgents = { managedDocument: async ({ op }) => {
      if (op !== 'treeList') throw Error('Unexpected file operation');
      return { version: 'fixture', root: '/sample', bindings: [], entries: [
        { path: 'a', folder: true }, { path: 'b', folder: true }] };
    } };
    showFilePanel();
  });
  const tree = page.locator('[data-canvas-files-panel] [role="tree"]');
  await tree.getByRole('treeitem').last().waitFor();
  await guardedKeys(tree);
  await tree.press('End');
  assert.match(await tree.locator('[aria-selected="true"]').innerText(), /b/);
  await tree.press('Escape');
  await tree.waitFor({ state: 'hidden' });
  await page.evaluate(() => { delete window.desktopAgents; });
  console.log('PASS dropdowns, node context menu and file tree consume their keys while a canvas node stays selected');
  await pen.focus();
  await open('full', 'files', { attachmentId: 'alpha', threadId: 'reply' });
  const rail = page.locator('[data-reader-rail]');
  const menu = page.locator('[data-reader-highlight-menu]');
  assert.deepEqual(await rail.locator('[data-prompt-guidance-turn] mark').allTextContents(), ['Extra observation']);
  await rail.locator('[data-reader-highlight-menu-toggle]').click();
  assert.match(await menu.innerText(), /Extra observation/);
  assert.doesNotMatch(await menu.innerText(), /Hidden instruction/);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await file.focus();
  await page.keyboard.press('Escape');
  await rail.waitFor({ state: 'hidden' });
  assert.ok(await page.evaluate(() => document.activeElement.closest('[data-material-reader]') !== null));
  await close();
  await open('dock', 'files', { attachmentId: 'alpha', threadId: 'reply' });
  await rail.locator('[data-reader-highlight-menu-toggle]').click();
  await guardedKeys(menu);
  await page.keyboard.press('Escape');
  const setReplyVersion = index => page.evaluate(index => window.__store.setState(state => ({
    nodes: state.nodes.map(node => node.id !== 'reply' ? node : { ...node, data: {
      ...node.data, responses: ['Answer', 'Answer'], promptVersions: ['v1', 'v2'], responseIndex: index,
    } }),
  })), index);
  const answer = rail.locator('[data-turn-answer="reply"]');
  await select(answer, 'Answer');
  await quote.fill('for-first-version');
  await setReplyVersion(1);
  await settle();
  assert.equal(await quote.count(), 0, 'An identical passage in a different version invalidates the old selection');
  await select(answer, 'Answer');
  await quote.waitFor();
  assert.equal(await quote.inputValue(), '');
  await quote.press('Escape');
  await setReplyVersion(0);
  await settle();
  await select(answer, 'Answer');
  await quote.waitFor();
  assert.equal(await quote.inputValue(), 'for-first-version');
  await quote.press('Escape');
  await close();
  console.log('PASS reader controls own local keys, only current guidance is shown, Escape keeps focus in the parent modal');

  await page.evaluate(() => window.__ui.getState().setHighlightsOverviewOpen(true));
  const modal = page.locator('[data-highlights-overview-dialog]');
  const item = modal.getByRole('listitem', { name: /test question$/ });
  await item.getByRole('checkbox').check();
  assert.doesNotMatch(await modal.innerText(), /Hidden instruction/);
  assert.equal(await modal.locator('input[type=text] + button:enabled').count(), 1);
  await item.hover();
  await item.locator('button').last().click();
  await item.waitFor({ state: 'hidden' });
  assert.equal(await modal.locator('input[type=checkbox]:checked').count(), 0);
  assert.equal(await modal.locator('input[type=text] + button:enabled').count(), 0);
  await page.evaluate(() => window.__ui.getState().setHighlightsOverviewOpen(false));
  await settle();
  console.log('PASS overview actions ignore deleted and hidden marks');

  const count = () => page.evaluate(() => window.__store.getState().nodes.length);
  const untilCount = n => page.waitForFunction(value => window.__store.getState().nodes.length === value, n);
  for (const [kind, attachmentId] of [['picture', 'p'], ['html', 'h']]) {
    await open('full', kind, { attachmentId });
    const clip = page.locator('[data-clip-overlay]').first();
    const toggle = page.locator('[data-reader-clip-toggle]');
    const before = await count();
    for (const action of ['right', 'cancel', 'escape', 'lost', 'leave', 'inside']) {
      if (!await clip.isVisible()) await toggle.click();
      await clip.waitFor();
      await page.waitForFunction(() => document.querySelector('[data-clip-overlay]')?.getBoundingClientRect().height > 100);
      const b = await clip.boundingBox();
      const button = action === 'right' ? 'right' : 'left';
      await clip.evaluate(el => el.addEventListener('pointerdown', e => { el.dataset.testPointer = String(e.pointerId); }, { once: true }));
      await page.mouse.move(b.x + 30, b.y + 30);
      await page.mouse.down({ button });
      await page.mouse.move(b.x + 100, b.y + 90, { steps: 5 });
      await settle();
      if (action === 'escape') await page.keyboard.press('Escape');
      if (action === 'cancel' || action === 'lost') {
        await clip.evaluate((el, action) => {
          const pointerId = Number(el.dataset.testPointer);
          if (!el.hasPointerCapture(pointerId)) throw new Error('Expected capture during drag');
          if (action === 'lost') el.releasePointerCapture(pointerId);
          else el.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }));
        }, action);
        await page.mouse.move(b.x + 101, b.y + 91);
      }
      if (action === 'leave') await page.mouse.move(b.x - 15, b.y + 90);
      await settle();
      assert.equal(await count(), before, kind + ' ' + action + ' should not commit before release');
      assert.ok(await clip.isVisible(), 'Cancel the drag before leaving clipping mode');
      await page.mouse.up({ button });
      await settle();
      if (!['leave', 'inside'].includes(action)) {
        assert.equal(await count(), before);
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
        continue;
      }
      await untilCount(before + 1);
      await clip.waitFor({ state: 'hidden' });
      const checkClip = async () => {
        const data = await page.evaluate(() => window.__store.getState().nodes.at(-1).data);
        assert.equal(data.stepKind, 'file');
        assert.match(data.attachments[0].content, /^iVBORw/);
        assert.match(data.attachments[0].thumbnailUrl, /^data:image\/jpeg/);
        assert.equal(data.anchor.attId, attachmentId);
        const [x, y, w, h] = data.anchor.rects[0];
        assert.ok(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1 && w > 0 && h > 0);
        assert.equal(x === 0, action === 'leave');
      };
      await checkClip();
      await page.evaluate(() => window.__store.getState().undo());
      await untilCount(before);
      await page.evaluate(() => window.__store.getState().redo());
      await untilCount(before + 1);
      await checkClip();
      await page.evaluate(() => window.__store.getState().undo());
      await untilCount(before);
      await settle();
    }
    await close();
    console.log('PASS ' + kind + ' clipping filters non-primary and interrupted drags, clamps on release, undoes in one step');
  }

  await open('full', 'files', { attachmentId: 'alpha' });
  const setPreview = value => page.evaluate(async value => {
    const { fileEditPreview } = await window.__importLive('/src/lib/document-edit-preview.ts');
    fileEditPreview(window.__projects.getState().activeId ?? 'default', 'files', 'alpha', value);
  }, value);
  await select(body('alpha'), 'evidence');
  await quote.fill('text before replacement');
  await setPreview({ before: 'evidence', after: 'preview excerpt' });
  const preview = page.locator('[data-material-reader] [data-file-preview-original]');
  await preview.waitFor();
  assert.equal(await quote.count(), 0, 'A pending passage must not survive when the preview replaces its text');
  const readerPen = page.locator('[data-reader-heading] [data-highlighter-toggle]');
  assert.ok(!await readerPen.isVisible() || !await readerPen.isEnabled());
  await select(preview, 'preview excerpt');
  await settle();
  assert.equal(await quote.count(), 0);
  const saved = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'files').data.highlights);
  assert.equal((await saved()).length, 0);
  await setPreview(null);
  await preview.waitFor({ state: 'hidden' });
  const setReaderState = patch => page.evaluate(patch => window.__store.setState(state => ({
    nodes: state.nodes.map(node => node.id !== 'files' ? node : { ...node, data: { ...node.data, ...patch } }),
  })), patch);
  for (const key of ['isLoading', 'isEditingResponse']) {
    await setReaderState({ [key]: true });
    await settle();
    assert.ok(!await readerPen.isVisible() || !await readerPen.isEnabled(), 'No writable pen while ' + key);
    await setReaderState({ [key]: false });
  }
  await select(body('alpha'), 'evidence');
  await quote.waitFor();
  assert.equal(await quote.inputValue(), 'text before replacement');
  await readerPen.click();
  assert.deepEqual((await saved()).map(mark => [mark.text, mark.attachmentId]), [['evidence', 'alpha']]);
  await close();
  console.log('PASS streaming preview is transient and the restored attachment supports select-first marking');

  const versions = await page.evaluate(async () => {
    const { visibleHighlights } = await window.__importLive('/src/lib/highlight-match.ts');
    const { overviewRulerMarks } = await window.__importLive('/src/lib/overview-ruler.ts');
    const get = window.__store.getState;
    const nodes = get().nodes.map(node => node.id !== 'reply' ? node : { ...node, data: {
      ...node.data, questions: ['A test question', 'A test question', 'A test question'],
      responses: ['Answer', 'Answer', 'Other'], promptVersions: ['v1', 'v2', 'v3'],
      summaries: ['One', 'Two', 'Three'], summaryTypes: ['insight', 'ruleout', 'insight'],
      summaryTypeConfidences: [0.2, 0.6, 0.9], summaryConclusiveness: [0, 1, 2],
      summaryTopics: ['A', 'B', 'C'], gatewaySearches: [false, true, false], generatedEfforts: ['low', 'high', 'medium'],
    } });
    window.__store.setState({ nodes, history: [{ nodes, edges: get().edges }], historyIndex: 0 });
    const snapshot = () => {
      const data = get().nodes.find(n => n.id === 'reply').data;
      const i = data.responseIndex;
      return { index: i, text: data.response, key: data.promptVersions[i],
        records: data.highlights.map(mark => mark.id), shown: visibleHighlights(data).map(mark => mark.id),
        ticks: overviewRulerMarks(data).map(mark => mark.id),
        metadata: [data.summaries[i], data.summaryTypes[i], data.summaryTypeConfidences[i],
          data.summaryConclusiveness[i], data.summaryTopics[i], data.gatewaySearches[i], data.generatedEfforts[i]] };
    };
    const first = snapshot();
    get().navigateVersion('reply', 'next');
    const second = snapshot();
    get().navigateVersion('reply', 'prev');
    const returned = snapshot();
    get().deleteVersion('reply', 2);
    const noFuture = snapshot();
    get().navigateVersion('reply', 'next');
    get().deleteVersion('reply', 0);
    const noPast = snapshot();
    get().undo();
    const restored = snapshot();
    get().redo();
    const redone = snapshot();
    get().editResponse('reply', 'Edited answer');
    const edited = snapshot();
    return { first, second, returned, noFuture, noPast, restored, redone, edited };
  });
  assert.deepEqual(versions.first.shown, ['g1']);
  assert.deepEqual(versions.second.shown, ['g2']);
  assert.equal(versions.first.ticks.length, 1);
  assert.equal(versions.second.ticks.length, 1);
  assert.notDeepEqual(versions.first.ticks, versions.second.ticks);
  assert.deepEqual(versions.returned, versions.first);
  assert.deepEqual(versions.noFuture, versions.first);
  assert.deepEqual(versions.noPast, { ...versions.second, index: 0, records: ['g2'] });
  assert.deepEqual(versions.restored, versions.second);
  assert.deepEqual(versions.redone, versions.noPast);
  assert.deepEqual(versions.edited.shown, ['g2']);
  assert.deepEqual(versions.edited.metadata, [undefined, undefined, undefined, undefined, undefined, true, 'high']);
  console.log('PASS version navigation, deletion in both directions, undo and redo preserve only the matching guidance and metadata');
});
