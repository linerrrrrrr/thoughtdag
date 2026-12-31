// Run with node scripts/test-side-discussion-ui.mjs. Use a dedicated child
// preview so the interactive demo and the user's project are never touched.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { assertControlLayout } from './fixtures/control-layout.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const server = spawn(process.execPath, ['scripts/preview-side-discussion.mjs'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, THOUGHTDAG_DEMO_PORT: process.env.SIDE_DISCUSSION_TEST_PORT || '6192' },
});
function previewUrl() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview startup timed out')), 30000);
    let output = '';
    server.stdout.on('data', bytes => {
      output += bytes;
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error('Preview exited with code ' + code)); });
    server.once('error', error => { clearTimeout(timer); reject(error); });
  });
}

let browser;
try {
  const url = await previewUrl();
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const endpoint = new URL(request.url());
    if (/^https?:/.test(endpoint.protocol) && (endpoint.origin !== new URL(url).origin || endpoint.pathname.startsWith('/api/'))) {
      errors.push('Unexpected network request to ' + endpoint.origin + endpoint.pathname);
    }
  });
  await page.goto(url, { timeout: 60000 });
  const frame = page.frameLocator('iframe');
  const get = attribute => frame.locator('[data-' + attribute + ']');
  const organize = get('side-organize');
  const revise = get('side-revise');
  const undo = get('toaster').getByRole('button', { name: '撤销', exact: true });
  const options = get('side-options');
  const panel = get('side-discussion-editor');
  const dock = frame.locator('.side-chat-window[data-side-placement]');
  const branch = get('branch-studio');
  const adjust = get('discussion-adjust');
  const question = panel.locator('[data-discussion-question]');
  const answer = panel.locator('[data-discussion-answer]');
  const accept = panel.locator('[data-discussion-accept]');
  const inspect = fn => page.frame({ url: url + 'canvas.html' }).evaluate(fn);
  const visible = () => inspect(() => window.__store.getState().nodes.filter(n => !n.hidden).map(n => ({
    id: n.id, width: n.width, question: n.data.question, answer: n.data.response, versions: n.data.responses,
  })));
  const downstream = () => inspect(() => {
    const { nodes, edges } = window.__store.getState();
    return window.__buildContext('prior', nodes, edges).messages.map(({ role, content }) => ({ role, content }));
  });
  const graphSize = () => inspect(() => {
    const { nodes, edges } = window.__store.getState();
    return { nodes: nodes.length, edges: edges.length };
  });

  // The fixture intercepts /api/stream before the browser's network layer.
  // Count requests at that boundary without replacing the local reply logic.
  async function watchRequests() {
    await organize.waitFor({ timeout: 60000 });
    await get('side-composer').waitFor();
    await inspect(() => {
      const mock = window.fetch;
      window.__streamCount = 0;
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname === '/api/stream') {
          window.__streamCount++;
          window.__latestPrompt = JSON.parse(init.body).messages.findLast(m => m.role === 'user')?.content;
          if (window.__holdResult) {
            const response = mock(input, init);
            return new Promise(resolve => { window.__releaseResult = () => resolve(response); });
          }
          if (window.__distillReply) {
            const text = JSON.stringify(window.__distillReply);
            return Promise.resolve(new Response('data: ' + JSON.stringify({ text }) + '\n\ndata: [DONE]\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } }));
          }
          if (window.__waitForStop) {
            return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
              window.__aborted = true;
              reject(init.signal.reason);
            }, { once: true }));
          }
        }
        return mock(input, init);
      };
    });
  }
  const requests = () => inspect(() => window.__streamCount);
  async function checkInitialSize() {
    await page.locator('#theme:enabled').waitFor();
    // Measure in canvas units before zoom, and check visibility in screen pixels.
    const size = await dock.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const host = el.closest('.react-flow__node');
      const next = document.querySelector('.react-flow__node[data-id="prior"]');
      const box = host.getBoundingClientRect();
      const chat = el.getBoundingClientRect();
      return {
        node: host.offsetWidth, chat: el.offsetWidth, custom: host.style.getPropertyValue('--side-custom-width'),
        fits: chat.left >= 0 && chat.right <= box.left && box.right <= innerWidth,
        separate: next.getBoundingClientRect().left > box.right,
      };
    });
    assert.deepEqual(size, { node: 800, chat: 320, custom: '', fits: true, separate: true });
  }
  async function checkControls() {
    const surface = await branch.isVisible() ? branch : dock;
    assert.ok(await surface.evaluate(el => [...el.querySelectorAll('.side-chat-head, footer, .discussion-content')]
      .every(row => row.scrollWidth <= row.clientWidth && new Set([...row.querySelectorAll(':scope > button')].filter(button => button.offsetWidth)
        .map(button => button.offsetTop)).size <= 1)), 'The discussion fits and its actions stay on one row');
    if (await organize.isVisible()) {
      await assertControlLayout(dock.locator('.side-chat-head'), 'Direct actions remain clickable on the same row', {
        selector: 'button', singleRow: 'button', required: ['[data-open-card]', '[data-side-revise]', '[data-side-organize]', '[data-side-options]'],
      });
      for (const action of [get('open-card'), organize]) {
        const label = action.locator('span');
        assert.ok(await label.isVisible() || await action.locator('svg').isVisible(), 'A collapsed label must leave its icon visible');
        assert.deepEqual(await label.evaluate(el => {
          const { fontSize, lineHeight, fontWeight } = getComputedStyle(el);
          return [fontSize, lineHeight, fontWeight];
        }), ['10px', '15px', '500']);
      }
    } else if (await accept.isVisible()) {
      await assertControlLayout(panel.locator('.side-chat-head'), 'Adopt the draft in the preview header', {
        selector: 'button', singleRow: 'button', required: ['[data-discussion-back]', '[data-discussion-accept]'],
      });
      await assertControlLayout(panel.locator('footer'), 'Draft tools remain clickable', {
        selector: 'button', singleRow: 'button', required: ['[data-discussion-adjust]', '[data-discussion-generate]'],
      });
    }
  }
  async function checkDraft(count) {
    await panel.locator('[data-discussion-answer]:enabled').waitFor();
    assert.equal(await requests(), count);
    if (await branch.isVisible()) {
      const bounds = await branch.evaluate(el => {
        const chat = el.querySelector('.card-chat').getBoundingClientRect();
        const editor = el.querySelector('.card-sheet').getBoundingClientRect();
        return { gap: editor.left - chat.right, primary: editor.width > chat.width, aligned: editor.top === chat.top };
      });
      assert.deepEqual(bounds, { gap: 4, primary: true, aligned: true });
      assert.equal(await branch.locator('[data-side-composer]').count(), 1);
      assert.equal(await branch.locator('[data-side-discussion-editor]').count(), 1);
    } else {
      assert.ok(await panel.evaluate(el => !!el.closest('.side-chat-window')), 'Revise in the original side chat');
    }
    assert.equal(await panel.count(), 1);
    assert.equal(await get('discussion-switch').count(), 0);
    assert.equal(await get('discussion-settings').isVisible(), false);
    assert.ok(await accept.isVisible());
  }
  async function escapeDraft() {
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await organize.waitFor();
  }
  await watchRequests();
  await checkInitialSize();
  await checkControls();
  for (const action of [get('open-card'), revise, organize]) {
    assert.ok(await action.locator('svg[aria-hidden="true"]').isVisible());
  }
  assert.ok(await get('chat-locate').isVisible());
  await get('chat-dock').click();
  await frame.locator('[data-side-placement="passage"]').waitFor();
  await checkControls();
  assert.equal(await get('chat-locate').count(), 0);
  await options.click();
  await get('discussion-locate').click();
  await get('chat-dock').click();
  await get('chat-locate').waitFor();
  assert.equal(await requests(), 0);
  const original = await visible();
  const originalSize = await graphSize();
  const originalDownstream = await downstream();
  assert.ok(originalDownstream.some(message => message.content.includes('购买方式')));
  async function checkUnchanged() {
    assert.deepEqual(await visible(), original);
    assert.deepEqual(await graphSize(), originalSize);
    assert.deepEqual(await downstream(), originalDownstream);
  }
  async function checkPreview(count) {
    await checkDraft(count);
    await checkControls();
    assert.ok(await answer.isEditable());
    assert.ok(await accept.isEnabled());
    assert.equal(await undo.count(), 0);
    const evidence = panel.locator('.discussion-evidence summary');
    assert.ok(await evidence.isVisible());
    assert.deepEqual((await evidence.innerText()).match(/\d+/g), ['2', '3', '4']);
    await evidence.click();
    assert.match(await panel.locator('.discussion-evidence').innerText(), /海外先别定/);
    await evidence.click();
    await checkUnchanged();
  }
  assert.equal(original.length, 2);
  assert.equal(await get('side-move').count(), 0);
  assert.equal(await revise.innerText(), '更新回答');
  assert.equal(await organize.innerText(), '分出支线');
  await options.click();
  await get('side-custom').waitFor();
  assert.equal(await get('side-preview-revise').count(), 0);
  assert.equal(await get('side-preview').count(), 0);
  await page.keyboard.press('Escape');
  await get('side-custom').waitFor({ state: 'hidden' });
  assert.ok(await organize.isVisible());

  // Hold one response until cancellation so this test is independent of animation and CI timing.
  await inspect(() => { window.__waitForStop = true; });
  await organize.click();
  await branch.locator('[data-side-composer]').waitFor();
  await get('discussion-stop').click();
  assert.equal(await inspect(() => { window.__waitForStop = false; return window.__aborted; }), true);
  assert.equal(await requests(), 1);
  await checkUnchanged();
  assert.equal(await panel.count(), 0);

  await revise.click();
  await checkPreview(2);
  const proposedChange = panel.locator('[data-discussion-change="after"]').filter({ hasText: '79 元' });
  assert.ok(await proposedChange.evaluate(el => {
    const box = el.getBoundingClientRect(), view = el.closest('.discussion-content').getBoundingClientRect();
    return box.top >= view.top && box.bottom <= view.bottom;
  }), 'Show the changed passage without having to find it in the full answer');
  assert.equal(await question.isEditable(), false);
  assert.equal(await question.inputValue(), original[0].question);
  const edit = (await answer.inputValue()) + '\n\n价格说明已核对。';
  await answer.fill(edit);
  await get('discussion-compare').click();
  assert.equal(await answer.isEditable(), false);
  assert.equal(await answer.inputValue(), original[0].answer);
  await get('discussion-compare').click();
  assert.ok(await answer.isEditable());
  assert.equal(await answer.inputValue(), edit);
  await checkUnchanged();
  await accept.click();
  await undo.waitFor();
  const revised = await visible();
  assert.equal(await requests(), 2);
  assert.equal(await panel.count(), 0);
  assert.ok(await organize.isVisible());
  assert.equal(await get('selection-properties').count(), 0);
  assert.match(revised[0].answer, /买断价为 79 元/);
  assert.equal(revised[0].answer, edit);
  assert.ok((await downstream()).some(message => message.content.includes('价格说明已核对。')));
  assert.deepEqual(revised, [
    { ...original[0], answer: revised[0].answer, versions: [original[0].answer, revised[0].answer] }, original[1],
  ]);
  await undo.click();
  await revise.waitFor();
  await checkUnchanged();

  await organize.click();
  await checkPreview(3);
  await branch.locator('.card-chat .side-chat-turn').first().waitFor();
  await frame.locator('[data-card-layer]').screenshot({ path: 'local-tests/side-cards/branch.png' });
  assert.ok(await question.isEditable());
  assert.equal(await get('discussion-compare').count(), 0);
  await accept.click();
  await undo.waitFor();
  const branched = await visible();
  assert.equal(await requests(), 3);
  assert.equal(await panel.count(), 0);
  assert.equal(branched.length, 3);
  assert.deepEqual(branched.slice(0, 2), original);
  assert.deepEqual(await downstream(), originalDownstream);
  assert.equal(branched[2].width, 800);
  assert.match(branched[2].question, /买断价/);
  assert.match(branched[2].answer, /79 元.*国内学生[\s\S]*12 美元仅为候选/);
  assert.doesNotMatch(branched[2].answer, /99 元|Shift/);
  assert.equal(await inspect(() => window.__store.getState().selectedNodeId), branched[2].id);
  await frame.locator('.react-flow__node[data-id="' + branched[2].id + '"]').waitFor();
  await inspect(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await get('selection-properties').count(), 0);
  await undo.click();
  await organize.waitFor();
  assert.equal(await dock.getAttribute('data-side-owner'), 'home');
  assert.equal(await dock.locator('.side-chat-turn').count(), 5);
  await checkUnchanged();

  // The toast belongs to this change only. It must never roll back a later edit.
  await revise.click();
  await checkDraft(4);
  await accept.click();
  await undo.waitFor();
  await inspect(() => window.__store.getState().editResponse('prior', '后续独立编辑'));
  const later = await visible();
  assert.equal(later[1].answer, '后续独立编辑');
  if (await undo.isVisible() && await undo.isEnabled()) await undo.click();
  assert.deepEqual(await visible(), later);
  assert.equal(await requests(), 4);
  console.log('PASS preview before adoption, compare without losing edits, stop, undo, and protect later edits');

  await page.reload({ timeout: 60000 });
  await watchRequests();
  // Re-read the source when a late response arrives. An old revision must
  // never replace the edit, and must require review before adoption.
  await inspect(() => { window.__holdResult = true; });
  await revise.click();
  await get('discussion-stop').waitFor();
  await inspect(() => {
    window.__store.getState().editResponse('home', '生成期间手动改过的回答');
    window.__releaseResult();
  });
  await checkDraft(1);
  assert.ok(await accept.isDisabled());
  assert.equal((await visible())[0].answer, '生成期间手动改过的回答');
  await escapeDraft();

  await inspect(() => {
    window.__holdResult = false;
    window.__distillReply = { status: 'needs_focus', question: '', answer: '', sourceIds: [], reviewNotes: [], topics: ['定价', '键盘'] };
  });
  const beforeUnclear = await visible();
  await organize.click();
  await get('discussion-settings').getByRole('button', { name: '定价', exact: true }).waitFor();
  assert.equal(await requests(), 2);
  assert.deepEqual(await visible(), beforeUnclear);
  await escapeDraft();
  await inspect(() => {
    window.__distillReply = { status: 'insufficient', question: '', answer: '', sourceIds: [], reviewNotes: ['缺少定价决定'], topics: [] };
  });
  await revise.click();
  await get('discussion-settings').getByText('缺少定价决定').waitFor();
  assert.equal(await requests(), 3);
  assert.deepEqual(await visible(), beforeUnclear);
  await escapeDraft();
  console.log('PASS stale replies, unclear topics and insufficient evidence never change the canvas');
  await page.reload({ timeout: 60000 });
  await watchRequests();
  // IME keys must not dismiss the inline editor or commit a manual draft.
  await options.click();
  await get('side-manual').click();
  await checkDraft(0);
  assert.ok(await accept.isDisabled());
  await question.fill('手写问题');
  await answer.fill('手写回答');
  for (const key of ['Enter', 'Escape']) {
    await answer.dispatchEvent('keydown', { key, isComposing: true, bubbles: true });
    assert.ok(await panel.isVisible());
  }
  await escapeDraft();
  assert.equal(await requests(), 0);
  assert.deepEqual(await visible(), original);

  // Copying a turn opens an editable pair without a model request or an insertion.
  const last = get('side-use').last();
  await frame.locator('.side-chat-turn').last().hover();
  await last.click();
  await checkDraft(0);
  assert.equal(await question.inputValue(), '美元符号怎么输入？');
  assert.match(await answer.inputValue(), /Shift \+ 4/);
  await escapeDraft();
  assert.deepEqual(await visible(), original);
  console.log('PASS menu dismissal, use one turn without generation, and return to the same chat');

  // The fifth question is a digression. Selecting it explicitly changes scope.
  await options.click();
  await get('side-custom').click();
  await get('discussion-settings').locator('select').first().selectOption({ index: 5 });
  assert.equal(await requests(), 0);
  await get('discussion-generate').click();
  await checkDraft(1);
  assert.match(await question.inputValue(), /美元符号/);
  assert.match(await answer.inputValue(), /Shift \+ 4/);
  await escapeDraft();
  assert.deepEqual(await visible(), original);
  await organize.click();
  await checkDraft(2);
  await checkControls();
  assert.equal(await adjust.innerText(), '调整');
  assert.match(await question.inputValue(), /买断价/);
  assert.match(await answer.inputValue(), /79 元.*国内学生[\s\S]*12 美元仅为候选/);
  assert.doesNotMatch(await answer.inputValue(), /99 元|Shift/);
  assert.deepEqual(await visible(), original);
  console.log('PASS custom last turn and branch preview beside the live chat');

  const q = '「拾页」的定价是什么？', v1 = '国内买断 79 元，国内学生半价。', v2 = '国内买断 79 元，海外待定。';
  await question.fill('');
  await get('discussion-back').click();
  await revise.click();
  await checkDraft(3);
  assert.equal(await question.isEditable(), false);
  await answer.fill('更新回答的草稿');
  await get('discussion-back').click();
  await organize.click();
  await checkDraft(3);
  assert.equal(await question.inputValue(), '');
  assert.ok(await accept.isDisabled());
  await question.fill(q);
  await answer.fill(v1);
  await frame.locator('[data-card-layer]').click({ position: { x: 4, y: 4 } });
  await panel.waitFor({ state: 'detached' });
  await checkUnchanged();
  await revise.click();
  await checkDraft(3);
  assert.equal(await answer.inputValue(), '更新回答的草稿');
  await escapeDraft();
  await checkUnchanged();
  await organize.click();
  await checkDraft(3);
  assert.equal(await question.inputValue(), q);
  assert.equal(await answer.inputValue(), v1);
  await accept.click();
  await panel.waitFor({ state: 'detached' });
  const created = await visible();
  assert.deepEqual(created.slice(0, 2), original);
  assert.equal(created.length, 3);
  assert.equal(created[2].width, 800);
  assert.equal(created[2].question, q);
  assert.deepEqual(created[2].versions, [v1]);
  assert.equal(await get('discussion-edit').count(), 0);
  const card = frame.locator('.react-flow__node[data-id="' + created[2].id + '"]');
  await card.locator('.side-chat-actions [data-flow-resume]').click();
  assert.equal(await organize.innerText(), '更新问答');
  assert.equal(await revise.count(), 0);
  await organize.click();
  await checkDraft(4);
  assert.deepEqual(await visible(), created);
  await question.fill(q);
  await answer.fill(v2);
  await accept.click();
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(await visible(), [...original, { ...created[2], versions: [v1, v2], answer: v2 }]);
  console.log('PASS return and outside click preserve edits without re-sending, one visible card, two versions');

  // Start from an adopted, focused branch with a previously authorized attachment.
  // Reopening its scope must not send anything until the user approves the file list.
  await inspect(() => {
    const state = window.__store.getState();
    state.setNodes(state.nodes.map(n => {
      if (n.id === 'turn-2') return { ...n, data: { ...n.data, attachments: [
        { id: 'supplement', type: 'text/plain', name: '摘录.txt', size: 4, content: 'test', editedText: '一次性参考资料' },
      ] } };
      if (!n.data.sideDiscussion) return n;
      return { ...n, data: { ...n.data, sideDiscussion: {
        ...n.data.sideDiscussion, focus: '海外定价', focusNodeId: 'turn-3', materialIds: ['supplement'],
      } } };
    }));
  });
  await organize.waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
  const beforeScope = await requests();
  await organize.click();
  const settings = get('discussion-settings');
  await settings.waitFor();
  assert.equal(await requests(), beforeScope);
  assert.equal(await get('discussion-focus').inputValue(), '海外定价');
  assert.equal(await settings.locator('select').first().inputValue(), 'turn-3');
  await settings.getByRole('checkbox', { name: '摘录.txt' }).uncheck();
  await get('discussion-generate').click();
  await checkDraft(beforeScope + 1);
  const payload = await inspect(() => JSON.parse(window.__latestPrompt));
  assert.equal(payload.task.focusTurnId, 'T3');
  assert.equal(payload.task.focus, '海外定价');
  assert.deepEqual(payload.materials, []);
  assert.doesNotMatch(JSON.stringify(payload), /一次性参考资料/);
  await escapeDraft();
  console.log('PASS preserve the branch focus and review attachments before sending');

  const follow = await inspect(async () => {
    const state = window.__store.getState();
    const card = state.nodes.find(n => n.data.sideDiscussion);
    const messages = window.__buildContext(card.id, state.nodes, state.edges).messages.map(({ role, content }) => ({ role, content }));
    await state.addQuestion('根据定价写一句话。', { parentId: card.id });
    return { messages, answer: window.__store.getState().nodes.at(-1).data.response };
  });
  assert.deepEqual(follow.messages, [{ role: 'user', content: q }, { role: 'assistant', content: v2 }]);
  assert.ok(follow.answer.endsWith(v2));
  console.log('PASS downstream receives the adopted version without the source or side turns');

  await page.reload({ timeout: 60000 });
  await watchRequests();
  await page.locator('#theme').click();
  await checkControls();
  await revise.click();
  await checkDraft(1);
  assert.equal(await question.inputValue(), original[0].question);
  assert.equal(await question.isEditable(), false);
  const revision = await answer.inputValue();
  assert.equal(revision.split('### 购买方式')[0], original[0].answer.split('### 购买方式')[0]);
  assert.match(revision, /买断价为 79 元/);
  assert.deepEqual(await visible(), original);
  await accept.click();
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(await visible(), [
    { ...original[0], answer: revision, versions: [original[0].answer, revision] }, original[1],
  ]);
  console.log('PASS revise only the current answer and keep the existing downstream card');

  await page.setViewportSize({ width: 863, height: 900 });
  await page.goto(url + '#en');
  await page.reload({ timeout: 60000 });
  await watchRequests();
  await checkInitialSize();
  await checkControls();
  await revise.click();
  await checkDraft(1);
  await get('discussion-generate').click();
  await checkDraft(2);
  assert.ok(await panel.getByRole('button', { name: 'Restore previous draft' }).isVisible());
  assert.equal(await adjust.innerText(), 'Adjust');
  await checkControls();
  const resize = get('side-width');
  for (let i = 0; i < 7; i++) await resize.press('Shift+ArrowRight');
  assert.equal(await dock.evaluate(el => el.offsetWidth), 256);
  await checkControls();
  assert.equal(await adjust.innerText(), '');
  const hint = frame.getByRole('tooltip').filter({ hasText: 'Adjust' });
  await adjust.hover();
  await hint.waitFor({ timeout: 3000 });
  await answer.hover();
  await hint.waitFor({ state: 'hidden' });
  await get('discussion-generate').press('Shift+Tab');
  await hint.waitFor({ timeout: 3000 });
  await adjust.click();
  await checkControls();
  await get('discussion-back').click();
  await get('discussion-back').click();
  await organize.waitFor();
  await checkControls();
  await resize.press('Home');
  assert.equal(await dock.evaluate(el => el.offsetWidth), 320);
  assert.equal(await requests(), 2);
  assert.deepEqual(errors, []);
  console.log('PASS default 800-wide nodes, automatic 320-wide dock, and compact English actions at 256');
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}
