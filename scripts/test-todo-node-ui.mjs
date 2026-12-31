import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { pixel } from './fixtures/chat-media.mjs';

// Exercise the actual canvas, reader, history and editor. No personal data or real model calls.
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const pages = ['Linear equations and coordinates.', 'Orthogonal projections.'];
for (const text of pages) pdf.addPage([420, 500]).drawText(text, { font, x: 20, y: 370, size: 13 });
const bytes = Buffer.from(await pdf.save());
const file = { id: 'algebra-book', name: 'Algebra.pdf', type: 'application/pdf', numPages: pages.length,
  size: bytes.length, content: bytes.toString('base64'), extractedText: pages.join('\f'), pdfHighlightsIndexed: true };
const requests = [];
let planReply = 'initial';
const models = ['first', 'second'].map(name => ({ id: 'test/' + name, name, provider: 'test', vision: false }));
async function onApi(route, path) {
  if (path === '/api/models') {
    await route.fulfill({ json: { models, default: models[0].id } });
    return true;
  }
  if (path !== '/api/claude' && path !== '/api/stream') return false;
  const { messages, model, explicitContextOnly, webSearch, scholarSearch, mcpTools } = route.request().postDataJSON();
  const input = JSON.parse(messages.at(-1).content);
  requests.push({ messages, model, input });
  const reply = { answer: 'Projections appear on **page two**.' };
  if (planReply === 'media') reply.answer = '![Data](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=)\n\n~~~html\n<p>Check the data first.</p>\n~~~';
  if (input.mode === 'list') reply.proposal = { title: 'Algebra', groups: [
    { title: 'Projections', items: [{ title: 'Find a projection', file: 0, page: 2, done: true }] },
  ] };
  if (input.mode === 'list' && planReply === 'replacement') reply.proposal = { groups: [
    { title: 'Data', items: [{ title: 'Center the data' }, { title: 'Compare two fits' }] },
    { title: 'Validation', items: [{ title: 'Check the results' }, { title: 'Write the conclusion' }] },
  ] };
  if (input.mode === 'list' && planReply === 'invalid') reply.proposal = { groups: [
    { title: 'Bad source', items: [{ title: 'Invalid page', file: 0, page: 5000 }] },
  ] };
  if (planReply === 'wrong-scope') reply.proposal = { target: { kind: 'item', id: 'unknown' },
    groups: [{ title: 'Wrong', items: [{ title: 'Replace the whole list' }] }] };
  if (planReply === 'split') reply.proposal = {
    target: { kind: 'item', id: input.current.find(group => group.title === 'Data').items[0].id }, groups: [
    { items: [{ title: 'Compute column means', file: 0, page: 1 }, { title: 'Subtract means', done: true }] },
  ] };
  if (planReply === 'chat-edit') {
    const group = input.draft.find(group => group.title === 'Data');
    const first = group.items[0];
    reply.proposal = { target: { kind: 'item', id: first.id }, groups: [
      { items: [{ title: 'Calculate the means by hand' }] },
    ] };
  }
  if (planReply === 'reorder') reply.proposal = { target: { kind: 'list' },
    groups: [input.current[0], input.current[2], input.current[1]] };
  if (path === '/api/stream') {
    assert.deepEqual([explicitContextOnly, webSearch, scholarSearch, mcpTools], [true, false, false, false]);
    const text = JSON.stringify(reply);
    const frames = planReply === 'media'
      ? [{ reasoning: 'Read **labels** first.', reasoningImage: pixel }, { text: text.slice(0, 7) }, { image: pixel }, { text: text.slice(7) }]
      : [{ text }];
    frames.push({ model, finishReason: 'stop' });
    await route.fulfill({ contentType: 'text/event-stream', body: frames.map(f => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n' });
  } else await route.fulfill({ json: { text: JSON.stringify(reply), model } });
  return true;
}

await withInteractionApp(async (page, settle) => {
  const click = async selector => { await page.locator(selector).first().click(); await settle(); };
  const node = page.locator('[data-todo-node]').first();
  const data = () => page.evaluate(() => {
    const s = window.__store.getState();
    const n = s.nodes.find(n => n.data.stepKind === 'todo');
    return { id: n.id, todo: n.data.todo, title: n.data.displayName,
      files: n.data.attachments.map(f => f.id), count: s.nodes.length, edges: s.edges.map(e => e.id) };
  });
  await page.evaluate(async file => {
    const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
    const { internAttachment } = await window.__importLive('/src/lib/attachment-vault.ts');
    const book = buildContentNode('file', { x: 0, y: 0 });
    book.id = 'book';
    book.width = 420;
    book.data.attachments = [await internAttachment(file)];
    window.__store.setState({ nodes: [book], edges: [], selectedNodeId: null, selectedNodeIds: [] });
    await window.__rf.setViewport({ x: 100, y: 90, zoom: .85 });
  }, file);
  await settle();
  const book = page.locator('.react-flow__node[data-id="book"]');
  await book.click({ button: 'right', position: { x: 32, y: 15 } });
  await click('[data-context-todo]');
  await node.waitFor();
  // Leave room for several rounds below the initially short, empty card.
  await page.waitForFunction(() => window.__rf.getViewport().x < 300);
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 90, zoom: .85 }));
  await settle();
  const initial = await data();
  assert.equal(initial.count, 2);
  assert.equal(await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).width, initial.id), 800);
  assert.deepEqual(initial.files, [file.id]);
  assert.deepEqual(initial.edges, [], 'Creating from a file requires no wire');
  assert.equal(await node.locator('[data-plan-kind]').innerText(), 'To-Do List');
  assert.equal(await node.locator('[data-plan-kind]').evaluate(el => getComputedStyle(el).fontWeight), '700');
  const stacked = await node.evaluate(el => {
    const body = el.querySelector('.todo-body');
    const style = body.getAttribute('style');
    const fixed = el.hasAttribute('data-thought-resized');
    el.setAttribute('data-thought-resized', 'true');
    body.style.cssText = 'width:520px; height:389px; flex:none;';
    const box = selector => body.querySelector(selector).getBoundingClientRect();
    const layout = {
      separate: box('.todo-composer').bottom <= box('[data-bar=list]').top + 1,
      rowsVisible: box('.todo-groups').height > 50,
      reachable: body.scrollHeight >= body.querySelector('.todo-panes').offsetHeight,
    };
    if (!fixed) el.removeAttribute('data-thought-resized');
    if (style == null) body.removeAttribute('style');
    else body.setAttribute('style', style);
    return layout;
  });
  assert.deepEqual(stacked, { separate: true, rowsVisible: true, reachable: true });
  assert.equal(await node.locator('.todo-body').getAttribute('data-layout'), 'split');
  assert.deepEqual(await node.locator('[data-bar]').evaluateAll(bars => bars.map(b => b.dataset.bar)), ['files', 'talk', 'list']);
  assert.deepEqual(await node.locator('[data-bar] .font-medium').allTextContents(), ['所选资料', '对话记录', '待办清单']);
  assert.deepEqual(await node.locator('[data-bar]').allTextContents(), ['所选资料', '对话记录', '待办清单']);
  const generate = node.locator('.todo-foot [data-generate-list]');
  const modify = node.locator('.todo-foot [data-modify-list]');
  const footer = node.locator('.todo-foot');
  assert.deepEqual(await footer.locator('button').allTextContents(), ['AI 生成', 'AI 修改']);
  assert.equal(await generate.locator('svg').count(), 1);
  assert.equal(await modify.locator('svg').count(), 1);
  const addGroup = node.locator('[data-bar="list"] > [data-add-group]:last-child');
  assert.equal(await addGroup.getAttribute('aria-label'), '添加分组');
  const footerLayout = () => footer.evaluate(bar => {
    const actions = [...bar.querySelectorAll('button')];
    const boxes = actions.map(action => action.getBoundingClientRect());
    return {
      start: boxes[0].left - bar.getBoundingClientRect().left, end: bar.getBoundingClientRect().right - boxes.at(-1).right,
      row: boxes.every(box => Math.abs(box.y - boxes[0].y) < 1),
      separate: boxes.every((box, i) => !i || box.y >= boxes[i-1].bottom || box.left >= boxes[i-1].right),
      fits: actions.every(button => button.scrollWidth <= button.clientWidth) && bar.scrollWidth <= bar.clientWidth,
    };
  });
  const geometry = await footerLayout();
  assert.ok(geometry.start > geometry.end && geometry.end < 22 && geometry.row && geometry.separate && geometry.fits, JSON.stringify(geometry));
  const note = node.locator('.todo-list-note');
  const explanation = await note.innerText();
  const tip = page.getByRole('tooltip');
  const toggleList = node.locator('[data-toggle="list"]');
  await generate.hover();
  await page.waitForTimeout(450);
  assert.equal(await tip.count(), 0, 'The empty list already explains generation beside the button');
  const description = await note.getAttribute('id');
  assert.ok(description);
  assert.equal(await generate.getAttribute('aria-describedby'), description);
  await toggleList.press('Tab');
  assert.ok(await addGroup.evaluate(button => button === document.activeElement));
  await addGroup.press('Tab');
  await settle();
  assert.ok(await generate.evaluate(button => button === document.activeElement));
  assert.equal(await tip.count(), 0, 'Keyboard focus does not repeat the inline description');

  // Keep the footer in view while moving the explanation above the window.
  const view = await page.evaluate(() => window.__rf.getViewport());
  const box = await generate.boundingBox();
  await page.evaluate(v => window.__rf.setViewport(v),
    { ...view, y: view.y - box.y + 6 });
  await settle();
  await addGroup.press('Tab');
  await tip.waitFor();
  assert.equal(await tip.innerText(), explanation);
  assert.equal(await generate.getAttribute('aria-describedby'), description, 'The same description is announced once');
  const below = await tip.boundingBox();
  assert.ok(below.y > (await generate.boundingBox()).y + box.height);
  await page.evaluate(v => window.__rf.setViewport(v), view);
  await tip.waitFor({ state: 'hidden' });
  await toggleList.click();
  assert.equal(await footer.count(), 0, 'Folding the tasks hides both AI buttons');
  await toggleList.click();
  await modify.hover();
  await tip.waitFor();
  assert.ok((await tip.innerText()).includes('先添加分组和待办'), 'An empty list explains how to add the first task');
  const themes = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate(async value => (await window.__importLive('/src/lib/appearance.ts'))
      .useAppearance.getState().setLighting(value, { persist: false }), theme);
    await settle();
    themes.push(await tip.evaluate(el => {
      const style = getComputedStyle(el);
      return { ink: style.color, fill: style.backgroundColor, size: [el.offsetWidth, el.offsetHeight] };
    }));
  }
  assert.deepEqual(themes[0].size, themes[1].size);
  assert.notEqual(themes[0].ink, themes[1].ink);
  assert.notEqual(themes[0].fill, themes[1].fill);
  await page.mouse.move(4, 4);
  await tip.waitFor({ state: 'hidden' });
  await modify.click();
  assert.equal(await node.locator('[data-list-mode="modify"]').count(), 1);
  assert.ok(await node.locator('[data-submit-instruction]').isDisabled(), 'Modification needs a list or a draft');
  await node.locator('[data-message]').press('Escape');
  assert.equal(await node.locator('[data-first-turn], [data-last-turn]').count(), 0);
  await click('[data-exclude]');
  assert.deepEqual((await data()).files, []);
  await page.evaluate(id => window.__store.getState().addCrossLink('book', id), initial.id);
  await settle();
  const linked = await data();
  assert.deepEqual(linked.files, [file.id]);
  assert.equal(linked.edges.length, 1);
  await page.evaluate(ids => window.__store.getState().deleteEdges(ids), linked.edges);
  await settle();
  assert.deepEqual((await data()).files, [file.id]);
  await click('[data-file-picker]');
  await click('[data-include]');
  await click('[data-include]');
  await click('[data-file-picker]');
  assert.deepEqual((await data()).edges, []);
  assert.deepEqual((await data()).files, [file.id]);
  assert.equal(requests.length, 0);

  await click('[data-rename-plan]');
  const title = node.locator('.todo-inline input');
  await title.fill('Not saved');
  await title.press('Escape');
  assert.notEqual((await data()).title, 'Not saved');
  await click('[data-rename-plan]');
  await title.fill('My plan');
  await title.press('Enter');
  assert.equal((await data()).title, 'My plan');
  await click('[data-reflow]');
  assert.equal(await node.locator('.todo-body').getAttribute('data-layout'), 'stack');
  await click('[data-reflow]');
  const send = async question => {
    const next = (await data()).todo.turns.length + 1;
    await node.locator('[data-message]').fill(question);
    await click('[data-send-message]');
    await node.locator('[data-turn-number="' + next + '"] [data-model-answer]').waitFor();
  };
  await click('[data-todo-node] [data-model-picker-trigger]');
  await click('[data-draft-model-option="test/second"]');
  await send('Plan');
  assert.equal(await node.locator('[data-model-answer].markdown-body strong').innerText(), 'page two');
  assert.equal((await data()).todo.draft, undefined);
  assert.equal(requests[0].input.mode, 'chat');
  assert.equal(requests[0].model, 'test/second');
  await node.locator('[data-message]').fill('Unsent text');
  await click('[data-todo-settings]');
  await node.locator('[data-todo-settings-body]').waitFor();
  const prompt = await node.locator('[data-todo-prompt] p').textContent();
  const format = await node.locator('[data-todo-prompt] pre').textContent();
  assert.equal(await node.locator('[data-todo-result]').count(), 0);
  await click('[data-todo-context] summary');
  const preview = JSON.parse(await node.locator('[data-todo-context] pre').textContent());
  assert.equal(preview.mode, 'list');
  await page.keyboard.press('Escape');
  await node.locator('[data-todo-settings-body]').waitFor({ state: 'hidden' });
  assert.equal(await node.locator('[data-message]').inputValue(), 'Unsent text');
  assert.equal(requests.length, 1, 'Opening the prompt is local');
  await click('[data-generate-list]');
  assert.equal(requests.length, 1, 'Choosing a list action opens the instruction field without sending');
  assert.equal(await node.locator('[data-message]').inputValue(), '');
  await node.locator('[data-message]').fill('Draft requirement');
  await modify.click();
  assert.equal(await generate.getAttribute('aria-pressed'), 'false');
  assert.equal(await modify.getAttribute('aria-pressed'), 'true');
  assert.equal(await node.locator('[data-message]').inputValue(), '');
  await node.locator('[data-message]').fill('Separate edit request');
  await generate.click();
  assert.equal(await node.locator('[data-message]').inputValue(), 'Draft requirement');
  assert.equal(await generate.getAttribute('aria-pressed'), 'true');
  assert.equal(await modify.getAttribute('aria-pressed'), 'false');
  assert.equal(requests.length, 1, 'Changing mode must not send');
  await node.locator('[data-message]').press('Escape');
  assert.equal(await node.locator('[data-message]').inputValue(), 'Unsent text');
  await click('[data-generate-list]');
  assert.equal(await node.locator('[data-message]').inputValue(), 'Draft requirement');
  await node.locator('[data-message]').fill('');
  await click('[data-submit-instruction]');
  await node.locator('[data-list-draft]').waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].model, 'test/second');
  assert.equal(requests[1].input.operation, 'generate');
  assert.equal(requests[1].messages[0].content, prompt + '\n' + format);
  assert.deepEqual(requests[1].input, preview);
  assert.equal(requests[1].messages[1].content, 'Plan');
  assert.equal(requests[1].messages[2].content, 'Projections appear on **page two**.');
  assert.ok(!JSON.stringify(requests[1]).includes('Unsent text'));
  assert.equal(await node.locator('[data-message]').inputValue(), 'Unsent text');
  assert.equal(requests[1].input.files[0].name, file.name);
  assert.ok(requests[1].input.files[0].samples.length);
  assert.deepEqual(requests[1].input.files[0].samples.map(p => p.page), [1, 2]);
  assert.equal((await data()).todo.turns.length, 1, 'No synthetic conversation turn');
  assert.equal((await data()).todo.groups.length, 0, 'Generating leaves the current list intact');
  assert.equal(await node.locator('[data-tick]').count(), 0, 'No progress checkboxes before approval');
  await node.locator('[data-message]').fill('');
  const answerStart = await node.locator('[data-model-answer]').boundingBox();
  const tools = await node.locator('[data-answer-actions] button').first().boundingBox();
  assert.ok(Math.abs(tools.x - answerStart.x) < 2 && tools.y >= answerStart.y, 'Tools align beneath the answer');
  await click('[data-todo-settings]');
  await click('[data-todo-result] summary');
  const result = JSON.parse(await node.locator('[data-todo-result] pre').textContent());
  assert.equal(result.proposal.groups[0].items[0].title, 'Find a projection');
  await click('[data-close-todo-settings]');
  await click('[data-toggle-draft]');
  assert.equal(await node.locator('[data-item]').count(), 0);
  await click('[data-toggle-draft]');
  await click('[data-todo-node] [data-detail]');
  await click('[data-item-actions]');
  await click('[data-todo-row-menu] [data-task-edit]');
  await node.locator('.todo-inline input').fill('Find a projection manually');
  await node.locator('.todo-inline input').press('Enter');
  assert.equal((await data()).todo.draft.groups[0].items[0].title, 'Find a projection manually');
  assert.equal((await data()).todo.groups.length, 0);
  await click('[data-apply-todo]');
  assert.equal((await data()).todo.draft, undefined);
  assert.equal((await data()).todo.groups[0].items[0].title, 'Find a projection manually');
  assert.equal(await generate.innerText(), 'AI 生成');
  assert.equal(await modify.innerText(), 'AI 修改');
  await modify.click();
  assert.equal(await node.locator('[data-message]').inputValue(), 'Separate edit request');
  await node.locator('[data-message]').fill('');
  assert.equal(await node.locator('[data-submit-instruction]').innerText(), '预览修改');
  await node.locator('[data-message]').press('Escape');
  assert.equal((await data()).title, 'My plan');
  const tick = node.locator('[data-tick]');
  assert.ok(!await tick.isChecked(), 'A model cannot complete a task');
  await tick.check();
  await page.keyboard.press('Control+z');
  assert.ok(!await tick.isChecked());
  await tick.check();
  await click('[data-todo-node] [data-detail]');
  await click('[data-open-ref]');
  await page.locator('[data-material-reader] [data-pdf-page][data-page="2"] .tdag-textlayer span').first().waitFor();
  await click('[data-material-reader-close]');
  await click('[data-edit-question]');
  const edit = node.locator('[data-command-edit]');
  await edit.fill('Explain');
  await click('[data-chat-editor] [data-model-picker-trigger]');
  await page.keyboard.press('Escape');
  assert.equal(await edit.inputValue(), 'Explain', 'Esc only closes the model popup');
  await click('[data-show-question-bubble]');
  await click('[data-resume-command]');
  assert.equal(await edit.inputValue(), 'Explain');
  await edit.fill('');
  await tick.click();
  await click('[data-resume-command]');
  assert.equal(await edit.inputValue(), '', 'Empty drafts survive outside clicks');
  await edit.press('Escape');
  await click('[data-edit-response]');
  await node.locator('[data-answer-edit]').fill('My explanation');
  await click('[data-save-text="reply"]');
  assert.equal(requests.length, 2, 'Local edits do not trigger the model');
  await click('[data-old-version]');
  assert.equal((await data()).todo.turns[0].index, 0);
  await click('[data-new-version]');
  await send('Next');
  assert.equal(requests[2].messages[2].content, 'My explanation');
  await click('[data-edit-question]');
  await edit.fill('Edited question');
  await click('[data-edit-submit]');
  await node.locator('[data-context-changed]').waitFor();
  assert.equal(requests[3].input.question, 'Edited question');
  assert.equal(requests[3].messages.length, 2, 'Revising the first turn cannot carry future replies');
  planReply = 'invalid';
  await click('[data-modify-list]');
  await click('[data-submit-instruction]');
  await node.locator('[data-submit-instruction]:enabled').waitFor();
  assert.equal(requests.at(-1).input.operation, 'modify');
  assert.equal(await node.locator('[data-list-draft]').count(), 0);
  assert.ok(!await tick.isChecked());
  planReply = 'replacement';
  await click('[data-generate-list]');
  await click('[data-submit-instruction]');
  await node.locator('[data-list-draft]').waitFor();
  assert.equal((await data()).todo.groups.length, 1);
  assert.equal(await node.locator('[data-removed-item]').count(), 1);
  assert.equal(await node.locator('[data-added-item]').count(), 4);
  await click('[data-toggle-draft]');
  await tick.check();
  await click('[data-toggle-draft]');
  assert.equal(await node.locator('[data-apply-todo]').isDisabled(), true, 'A stale draft cannot undo manual changes');
  await click('[data-generate-list]');
  await click('[data-submit-instruction]');
  await node.locator('[data-stale-proposal]').waitFor({ state: 'hidden' });
  assert.equal((await data()).todo.draft.groups[0].items[0].done, true, 'Omitted completed tasks are kept');
  assert.equal(requests[6].input.draft, undefined, 'A stale draft is not used as input');
  await send('Another question');
  assert.equal(requests[7].input.draft[0].items[0].done, true, 'Send the visible draft for further discussion');
  assert.ok(await node.locator('[data-list-draft]').count());

  const copy = await page.evaluate(async id => {
    const { copyNodeData } = await window.__importLive('/src/lib/node-copy.ts');
    const { normalizeConversationNode } = await window.__importLive('/src/lib/normalize-graph.ts');
    const n = window.__store.getState().nodes.find(n => n.id === id);
    const restored = normalizeConversationNode(JSON.parse(JSON.stringify(n)));
    const data = copyNodeData(restored.data, new Map());
    return { kind: restored.data.stepKind, copiedFile: data.attachments[0].id,
      taskRef: data.todo.groups[0].items[0].refs[0].fileId,
      turnFile: data.todo.turns[0].versions[0].files[0],
      proposedFile: data.todo.draft.groups[0].items[0].refs[0].fileId, draftFile: data.todo.draft.files[0] };
  }, initial.id);
  assert.equal(copy.kind, 'todo');
  assert.notEqual(copy.copiedFile, file.id);
  for (const ref of [copy.taskRef, copy.turnFile, copy.proposedFile, copy.draftFile]) assert.equal(ref, copy.copiedFile);
  await click('[data-apply-todo]');
  assert.equal((await data()).todo.groups[0].items[0].done, true);
  await click('[data-todo-node] .todo-collapse[aria-expanded=true]');
  await click('[data-todo-node] .todo-collapse[aria-expanded=true]');
  for (const level of ['compact', 'summary', 'full']) {
    await page.evaluate(async ({ id, level }) => {
      const { setNodeDetail } = await window.__importLive('/src/lib/node-detail.ts');
      setNodeDetail(id, level);
    }, { id: initial.id, level });
    await settle();
    assert.equal(await node.getAttribute('data-node-detail-level'), level);
    assert.equal(await node.locator('[data-bar]').count(), level === 'full' ? 3 : 0);
    if (level === 'compact') assert.equal(await node.locator('[data-node-name]').innerText(), 'My plan');
    if (level === 'summary') {
      assert.match(await node.locator('[data-todo-overview]').innerText(), /1\s*\/\s*5/);
      assert.deepEqual(await node.locator('[data-overview-task]').allTextContents(),
        ['Center the data', 'Compare two fits', 'Check the results'], 'Use pending tasks in list order across collapsed groups');
    }
  }
  assert.equal(requests.length, 8);
  const overview = await page.evaluate(async id => {
    const { todoMessages } = await window.__importLive('/src/lib/todo-dialogue.ts');
    const { data } = window.__store.getState().nodes.find(n => n.id === id);
    const file = { ...data.attachments[0], extractedText:
      'Chapter 1 ...... 3 Chapter 2 ...... 5 Chapter 3 ...... 6 Chapter 4 ...... 12\fPage two.' };
    const questions = ['Learn PCA', 'Old discussion', 'Study OLS first'];
    const turns = questions.map((question, index) => ({
      id: 'turn-' + index, index: 0, versions: [{
        id: 'answer-' + index, question, answer: index === 1 ? 'x'.repeat(62000) : 'OK',
        files: [file.id], parents: [],
      }],
    }));
    const list = { groups: [], turns, revision: 0 };
    const request = todoMessages(id, { ...data, attachments: [file] }, list, { mode: 'list' });
    const removed = todoMessages(id, { ...data, attachments: [] }, list, { mode: 'list' });
    turns[1].versions[0].answer = 'Before ![result](data:image/png;base64,' + 'A'.repeat(64000) + ') after';
    const pictures = todoMessages(id, { ...data, attachments: [file] }, list, { mode: 'list' });
    const payload = JSON.parse(request.messages.at(-1).content);
    return {
      first: request.messages[1].content, last: request.messages.at(-3).content,
      shortened: payload.conversationShortened, contents: payload.files[0].contents,
      pictures: pictures.messages[4].content,
      afterRemoval: removed.messages.length,
    };
  }, initial.id);
  assert.equal(overview.first, 'Learn PCA');
  assert.equal(overview.last, 'Study OLS first');
  assert.equal(overview.shortened, true);
  assert.equal(overview.pictures, 'Before ![result](#image) after');
  assert.equal(overview.afterRemoval, 2, 'Do not resend messages using a removed source');
  assert.equal(overview.contents[0].page, 1);
  assert.ok(overview.contents[0].text.includes('Chapter 4'));
  const entry = async generationEntry => {
    await page.evaluate(async ({ id, generationEntry }) => {
      const { changeTodo } = await window.__importLive('/src/lib/todo-canvas.ts');
      changeTodo(id, doc => ({ ...doc, generationEntry }));
    }, { id: initial.id, generationEntry });
    await settle();
  };
  // Imported canvases from older layouts now share the same footer and conversation modes.
  for (const legacy of ['composer', 'answer', 'list', 'instruction']) {
    await entry(legacy);
    assert.deepEqual(await footer.locator('button').allTextContents(), ['AI 生成', 'AI 修改']);
    assert.equal(await node.locator('[data-compose-list], [data-generate-through], [data-bar] [data-generate-list]').count(), 0);
  }
  await node.locator('[data-message]').fill('Do not include this');
  await modify.click();
  await node.locator('[data-message]').fill('Use 30-minute sessions');
  await click('[data-submit-instruction]');
  await node.locator('[data-list-draft]').waitFor();
  const savedTurns = (await data()).todo.turns;
  assert.equal(requests.at(-1).input.operation, 'modify');
  assert.ok(requests.at(-1).input.question.endsWith('Use 30-minute sessions'));
  assert.equal(savedTurns.at(-1).versions[0].command.operation, 'modify');
  assert.equal(await node.locator('[data-message]').inputValue(), 'Do not include this');
  assert.equal(await node.locator('[data-bar="list"] [data-apply-todo]').count(), 1);
  assert.deepEqual(await footerLayout(), geometry);
  const previewOperation = async button => {
    await button.click();
    await click('[data-todo-settings]');
    await click('[data-todo-context] summary');
    const preview = JSON.parse(await node.locator('[data-todo-context] pre').textContent());
    await click('[data-close-todo-settings]');
    return preview;
  };
  const amend = await previewOperation(modify);
  assert.equal(amend.operation, 'modify');
  assert.ok(amend.draft.length, 'Editing includes the visible working copy');
  const fresh = await previewOperation(generate);
  assert.equal(fresh.operation, 'generate');
  assert.equal(fresh.draft, undefined, 'Generating a fresh list does not silently reuse a draft');
  assert.equal(requests.length, 9, 'Switching and previewing leave the model idle');
  await click('[data-submit-instruction]');
  await node.locator('[data-list-mode]').waitFor({ state: 'hidden' });
  assert.deepEqual(requests.at(-1).input, fresh);
  assert.ok(!JSON.stringify(requests.at(-1)).includes('Do not include this'));
  assert.equal(await node.locator('[data-message]').inputValue(), 'Do not include this');
  assert.deepEqual((await data()).todo.turns, savedTurns);
  assert.equal(requests.length, 10);
  const earlier = await page.evaluate(async id => {
    const { todoMessages } = await window.__importLive('/src/lib/todo-dialogue.ts');
    const { data } = window.__store.getState().nodes.find(n => n.id === id);
    const { messages } = todoMessages(id, data, data.todo, { mode: 'list', throughId: data.todo.turns[0].id });
    return { count: messages.length, draft: JSON.parse(messages.at(-1).content).draft };
  }, initial.id);
  assert.equal(earlier.count, 4);
  assert.equal(earlier.draft, undefined, 'A saved cutoff must not expose a later draft');
  await click('[data-toggle-draft]');
  const base = (await data()).todo;
  const section = base.groups.find(group => group.title === 'Data');
  const groupSelector = '[data-group="' + section.id + '"]';
  if (section.folded) await click(groupSelector + ' .todo-collapse');
  await click(groupSelector + ' [data-detail]');
  assert.equal(await node.locator('[data-instruct-row], [data-discuss-item], .todo-details select, .todo-tools').count(), 0);
  await modify.click();
  const field = node.locator('[data-message]');
  assert.equal(await field.inputValue(), '');
  await field.fill('Split “Center the data” in two');
  await click('[data-todo-settings]');
  await click('[data-todo-context] summary');
  const targetPreview = JSON.parse(await node.locator('[data-todo-context] pre').textContent());
  assert.equal(targetPreview.target.kind, 'list', 'The instruction uses the whole list for context');
  assert.equal(targetPreview.operation, 'modify');
  assert.ok(targetPreview.question.endsWith('Split “Center the data” in two'));
  await click('[data-close-todo-settings]');
  assert.equal(requests.length, 10, 'Reviewing a pending edit must not submit it');
  planReply = 'wrong-scope';
  await click('[data-submit-instruction]');
  await node.locator('[data-submit-instruction]:enabled').waitFor();
  assert.equal(await field.inputValue(), 'Split “Center the data” in two');
  assert.equal((await data()).todo.turns.length, savedTurns.length);
  assert.ok((await data()).todo.draft.hidden, 'A missing target cannot overwrite the saved draft');
  planReply = 'split';
  await click('[data-submit-instruction]');
  await node.locator('[data-list-draft]').waitFor();
  const split = (await data()).todo;
  assert.equal(requests.at(-1).input.target.kind, 'list');
  assert.equal(split.draft.target.id, section.items[0].id);
  assert.equal(split.turns.at(-1).versions[0].question, 'Split “Center the data” in two');
  assert.equal(await field.inputValue(), 'Do not include this');
  assert.deepEqual(split.draft.groups[0], base.groups[0], 'Keep completed work outside the target');
  assert.deepEqual(split.draft.groups[2], base.groups[2]);
  assert.equal(split.draft.groups[1].items[1].done, false);
  assert.deepEqual(split.draft.groups[1].items[2], section.items[1]);
  assert.equal(split.groups[1].items.length, 2);
  await click('[data-instruct-list]');
  assert.equal(await field.inputValue(), '');
  await click('[data-cancel-instruction]');
  planReply = 'chat-edit';
  await send('Make the first exercise in Data a hand calculation');
  const revised = (await data()).todo;
  assert.equal(requests.at(-1).input.draft[1].items[0].title, 'Compute column means');
  assert.equal(requests.at(-1).input.draft[1].items[0].file, 0);
  assert.equal(requests.at(-1).input.draft[1].items[0].page, 1);
  assert.equal(revised.draft.groups[1].items[0].title, 'Calculate the means by hand');
  assert.equal(revised.draft.groups[1].items[0].id, split.draft.groups[1].items[0].id);
  assert.deepEqual(revised.draft.groups[1].items[0].refs, split.draft.groups[1].items[0].refs);
  assert.equal(revised.groups[1].items[0].title, 'Center the data');
  assert.deepEqual(revised.draft.groups[1].items.slice(1), split.draft.groups[1].items.slice(1));
  await click('[data-apply-todo]');
  assert.deepEqual((await data()).todo.groups, revised.draft.groups);
  const beforeStop = (await data()).todo;
  await page.evaluate(image => {
    const original = window.fetch;
    window.fetch = async function (resource, init) {
      if (!String(resource).endsWith('/api/stream')) return original(resource, init);
      window.fetch = original;
      return new Response(new ReadableStream({
        start(controller) {
          for (const frame of [{ reasoning: 'Compare **labels**', reasoningImage: image },
            { text: '{"answer":"Still receiving' }, { image }]) {
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
          }
          init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
  }, pixel);
  await field.fill('Stop before the end');
  await click('[data-send-message]');
  await node.locator('[data-todo-stream] img').waitFor();
  await node.locator('[data-live-reasoning] img').waitFor();
  assert.doesNotMatch(await node.locator('[data-todo-stream]').innerText(), /answer|Still receiving|base64/);
  await click('[data-stop-message]');
  await node.locator('[data-todo-stream]').waitFor({ state: 'detached' });
  assert.deepEqual((await data()).todo, beforeStop, 'A stopped image-bearing turn never changes the draft, accepted list or history');
  assert.equal(await field.inputValue(), 'Stop before the end');
  planReply = 'media';
  await send('Why work on the data first?');
  const mediaAnswer = node.locator('[data-model-answer]').last();
  assert.equal(await mediaAnswer.locator('img[alt="Data"]').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1);
  await mediaAnswer.locator('iframe[data-chat-html]').contentFrame().getByText('Check the data first.').waitFor();
  assert.equal(await mediaAnswer.locator('img').count(), 2, 'A separate image arriving inside the structured payload survives alongside inline Markdown');
  const item = (await data()).todo.turns.at(-1).versions[0];
  assert.deepEqual(item.figures, [pixel]);
  assert.deepEqual(item.reasoningFigures, [pixel]);
  await node.locator('[data-reasoning-toggle]').last().click();
  assert.equal(await node.locator('[data-reasoning-body] strong').innerText(), 'labels');
  assert.equal(await node.locator('[data-reasoning-body] img').getAttribute('src'), pixel);
  await node.locator('[data-reasoning-toggle]').last().click();
  assert.equal((await data()).todo.draft, undefined, 'A plain answer creates no proposed changes');
  planReply = 'reorder';
  await send('Move Validation before Data');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /base64,|Read \*\*labels\*\*/);
  console.log('PASS live and saved to-do figures, public notes, HTML, JSON integrity, stop and text-only follow-ups');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /base64|iVBOR/);
  const swapped = (await data()).todo;
  assert.equal(swapped.groups[1].title, 'Data');
  assert.equal(swapped.draft.groups[1].title, 'Validation');
  assert.equal(await node.locator('[data-revised-item]').count(), 2);
  assert.ok((await node.locator('[data-revised-item]').first().innerText()).includes('第 3 组 → 第 2 组'));
  assert.equal(await node.locator('[data-removed-item], [data-added-item]').count(), 0);
  await click('[data-apply-todo]');
  assert.equal((await data()).todo.groups[1].title, 'Validation');

  // The actual node and list share the canvas viewport. Reordering may change
  // the displayed ID projection, but only release writes to the store.
  const modelCalls = requests.length;
  const list = node.locator('.todo-groups');
  for (const folded of await list.locator('.todo-collapse[aria-expanded=false]').all()) await folded.click();
  await settle();
  const ordered = (await data()).todo.groups;
  const [firstGroup, secondGroup, thirdGroup] = ordered;
  const first = firstGroup.items[0], second = secondGroup.items[0];
  const taskButton = id => list.locator('[data-detail="' + id + '"]');
  const groupButton = id => list.locator('[data-group="' + id + '"] .todo-collapse');
  const ellipsis = id => list.locator('[data-item-actions="' + id + '"]');
  const menu = page.locator('[data-todo-row-menu]');
  const drag = async (from, to, fraction = .8) => {
    const a = await from.boundingBox(), b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 3, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 3, b.y + b.height * fraction, { steps: 10 });
    await page.locator('.magnetic-drag-preview').waitFor();
    await settle();
    assert.equal(await list.locator('[data-magnetic-placeholder]').count(), 1);
  };
  const drop = async () => {
    await page.mouse.up();
    await page.locator('.magnetic-drag-preview').waitFor({ state: 'hidden' });
    await settle();
  };
  const undo = async () => {
    await page.keyboard.press('Control+z');
    await settle();
    assert.deepEqual((await data()).todo.groups, ordered);
  };
  const pos = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).position, initial.id);
  const originalPosition = await pos();
  await drag(taskButton(first.id), taskButton(second.id));
  assert.deepEqual((await data()).todo.groups, ordered);
  await drop();
  const moved = (await data()).todo.groups;
  assert.deepEqual(moved[1].items[1], first, 'Keep the completion state, ID and PDF reference when crossing groups');
  assert.equal(moved[0].items.length, firstGroup.items.length - 1);
  await undo();
  await drag(groupButton(firstGroup.id), groupButton(secondGroup.id));
  await drop();
  assert.deepEqual((await data()).todo.groups, [secondGroup, firstGroup, thirdGroup]);
  await undo();
  await drag(taskButton(second.id), taskButton(secondGroup.items[1].id));
  await page.keyboard.press('Escape');
  await drop();
  assert.deepEqual((await data()).todo.groups, ordered, 'Escape discards the preview');
  await drag(taskButton(second.id), taskButton(secondGroup.items[1].id));
  await drop();
  assert.deepEqual((await data()).todo.groups[1].items, [secondGroup.items[1], second]);
  await undo();
  await taskButton(second.id).press('Alt+ArrowDown');
  await settle();
  assert.deepEqual((await data()).todo.groups[1].items, [secondGroup.items[1], second]);
  await undo();
  assert.deepEqual(await pos(), originalPosition);
  assert.equal(await list.locator('[data-task-details]').count(), 0, 'Dropping never opens the item');

  await groupButton(secondGroup.id).click();
  await settle();
  const foldedOrder = (await data()).todo.groups;
  await drag(taskButton(first.id), groupButton(secondGroup.id), .56);
  await taskButton(second.id).waitFor({ timeout: 3500 });
  assert.deepEqual((await data()).todo.groups, foldedOrder, 'Hovering temporarily reveals a folded group');
  await page.keyboard.press('Escape');
  await drop();
  assert.equal(await groupButton(secondGroup.id).getAttribute('aria-expanded'), 'false');
  assert.deepEqual((await data()).todo.groups, foldedOrder);
  await groupButton(secondGroup.id).click();
  await settle();
  const reopened = (await data()).todo.groups;
  assert.equal(reopened[1].folded, false);
  await drag(taskButton(first.id), node.locator('[data-message]'));
  await drop();
  assert.deepEqual((await data()).todo.groups, reopened, 'Releasing over the composer cancels the drag');

  const log = node.locator('[data-chat-log]');
  const composerGap = await log.evaluate(el => {
    el.scrollTop = 0;
    return el.closest('.todo-chat').querySelector('.todo-input').getBoundingClientRect().top
      - el.getBoundingClientRect().bottom;
  });
  await settle();
  assert.ok(composerGap > 6, 'Separate the visible scroll edge from the composer');
  assert.equal(await log.getAttribute('data-more-below'), 'true');
  await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await settle();
  assert.equal(await log.getAttribute('data-more-below'), null, 'The last message must not fade');

  await list.locator('[data-group-actions]').first().click();
  assert.deepEqual(await menu.locator('button').allTextContents(), ['重命名', '删除']);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await taskButton(first.id).click();
  await ellipsis(first.id).click();
  assert.deepEqual(await menu.locator('button').allTextContents(), ['重命名', '编辑说明', '删除']);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await ellipsis(first.id).evaluate(el => document.activeElement === el));
  assert.equal(await list.locator('[data-task-details] [data-open-ref]').count(), 1);
  assert.equal(await list.locator('[data-task-details] button:not([data-open-ref]), [data-task-details] select').count(), 0);
  const openDescription = async () => {
    await ellipsis(first.id).click();
    await click('[data-edit-detail]');
  };
  const descriptionField = node.locator('[data-todo-detail-editor] textarea');
  await openDescription();
  await descriptionField.fill('Write down the residual.');
  await descriptionField.press('Enter');
  await page.keyboard.type('Check the projection.');
  const paragraph = await descriptionField.inputValue();
  assert.ok(paragraph.includes('\n'));
  await click('[data-message]');
  assert.deepEqual((await data()).todo.groups, reopened);
  await openDescription();
  assert.equal(await descriptionField.inputValue(), paragraph);
  await click('[data-save-detail]');
  assert.deepEqual((await data()).todo.groups[0].items[0], { ...first, detail: paragraph });
  await openDescription();
  await descriptionField.fill('');
  await descriptionField.press('Escape');
  await openDescription();
  assert.equal(await descriptionField.inputValue(), '', 'Keep even an empty description draft');
  await click('[data-todo-detail-editor] [data-editor-action="cancel"]');
  assert.equal((await data()).todo.groups[0].items[0].detail, paragraph);

  await addGroup.click();
  await title.fill('Practice');
  await title.press('Enter');
  const created = (await data()).todo.groups.at(-1);
  assert.equal(created.title, 'Practice');
  await click('[data-add-task="' + created.id + '"]');
  await title.fill('Do it again');
  await title.press('Enter');
  const addedTask = (await data()).todo.groups.at(-1).items[0];
  assert.equal(addedTask.title, 'Do it again');
  await ellipsis(addedTask.id).click();
  await click('[data-task-delete]');
  await page.keyboard.press('Escape');
  await settle();
  assert.deepEqual((await data()).todo.groups.at(-1).items, [addedTask]);
  await click('[data-group-actions="' + created.id + '"]');
  await click('[data-task-delete]');
  await page.keyboard.press('Enter');
  await settle();
  assert.equal((await data()).todo.groups.length, ordered.length);
  assert.equal(requests.length, modelCalls, 'Moving or editing rows never sends a request');
}, onApi);
console.log('To-Do List materials, chat, approval, magnetic sorting, row menus and description drafts passed.');
