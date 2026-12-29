// Real canvas, temporary file host and stubbed Agent/API transports.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { openModelConnection } from './fixtures/canvas-model-picker.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-agent-rules-'));
const extra = path.join(root, '外接项目');
const output = 'local-tests/agent-rules';
process.env.THOUGHTDAG_HOME = path.join(root, 'profile');
process.env.THOUGHTDAG_DISK_STORAGE = '1';
process.env.VITE_API_BASE = '';
let server, browser;
try {
  await mkdir(extra);
  await mkdir(output, { recursive: true });
  server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-agent-rules', server: { hmr: false } });
  await server.listen();
  const url = new URL(server.resolvedUrls.local[0]);
  const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [], apiRequests = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.route('**/*', route => {
    const request = route.request(), target = new URL(request.url());
    if (target.pathname === '/api/stream' && request.method() === 'POST') {
      apiRequests.push(request.postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"text":"ok"}\n\ndata: [DONE]\n\n' });
    }
    if (target.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [] } });
    if (target.origin !== url.origin || (target.pathname !== '/__thoughtdag_storage' &&
      (request.method() !== 'GET' || target.pathname.startsWith('/__thoughtdag_')))) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    window.runs = [];
    window.desktopAgents = {
      models: async runtime => runtime === 'codex'
        ? { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] }
        : { installed: false, models: [] },
      onEvent: listener => { window.emitAgentEvent = listener; },
      run: async request => {
        const runId = 'rules-' + window.runs.push(request);
        setTimeout(() => window.emitAgentEvent({ runId, event: { type: 'run_end', how: 'end', text: 'ok' } }), 0);
        return runId;
      },
    };
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId);
  const fixture = await page.evaluate(async directory => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { ensureCanvasWorkspace } = await import('/src/lib/canvas-workspace.ts');
    const { addAgentDirectory } = await import('/src/lib/agents/canvas-settings.ts');
    const { canvasAgentRules } = await import('/src/lib/agents/canvas-rules.ts');
    const { agentCallStream } = await import('/src/lib/agents/agent-runtime.ts');
    const canvasId = window.__projects.getState().activeId;
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    const question = '请检查这次改动。';
    const owner = buildContentNode('markdown', { x: 30, y: 40 }, { question });
    owner.data.stepKind = undefined;
    window.__store.setState({ nodes: [owner], edges: [] });
    window.activeProject = () => window.__projects.getState().projects.find(p => p.id === canvasId);
    window.readRules = () => canvasAgentRules(canvasId);
    window.runAgent = async (context = []) => {
      await agentCallStream([...context, { role: 'user', content: question }], () => {}, undefined, [], {}, 'codex/test', undefined, owner.id);
      return window.runs.at(-1);
    };
    return { canvasId, question, ownerId: owner.id, folder: await ensureCanvasWorkspace(canvasId),
      directoryResult: await addAgentDirectory(canvasId, directory) };
  }, extra);
  assert.equal(fixture.directoryResult, 'added');
  assert.ok(fixture.folder.startsWith(root + path.sep));
  const readRules = () => page.evaluate(() => window.readRules());
  const runAgent = () => page.evaluate(() => window.runAgent());
  const create = page.locator('[data-create-agent-rules]');
  const file = path.join(fixture.folder, 'AGENTS.md');
  assert.equal(await readRules(), '');
  await create.click();
  await page.waitForFunction(() => !!window.activeProject().agentRulesAttachmentId);
  const { agentRulesNodeId: id, agentRulesAttachmentId: attachmentId } = await page.evaluate(() => window.activeProject());
  const card = page.locator(`.react-flow__node[data-id="${id}"]`);
  const edit = card.locator('[data-edit-agent-rules]');
  const editor = card.locator('[data-agent-rules-editor]');
  const field = editor.locator('textarea');
  const node = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id)?.data, id);
  const saved = '# 开发约定\n\n先写测试再改代码，并报告测试结果。';
  assert.equal((await node()).stepKind, 'file');
  assert.equal((await node()).attachments.find(a => a.id === attachmentId)?.name, 'AGENTS.md');
  assert.ok(existsSync(file));
  await create.click();
  await edit.waitFor();
  const zoom = await page.evaluate(async () => (await import('/src/lib/ui-scale.ts')).screenZoom(0.9));
  await page.waitForFunction(z => Math.abs(window.__rf.getViewport().zoom - z) < 0.002
    && !document.querySelector('[data-reading-zoom-pending]'), zoom);
  assert.equal(await readRules(), '');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(n => n.id).sort()), [fixture.ownerId, id].sort());
  assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 0);
  assert.deepEqual(await readdir(extra), []);
  await edit.click();
  const [title, body] = saved.split('\n\n');
  await field.fill(title);
  await field.press('Enter');
  await field.press('Enter');
  await page.keyboard.insertText(body);
  assert.equal(await field.inputValue(), saved);
  await card.screenshot({ path: path.join(output, 'editor-zh.png'), animations: 'disabled' });
  const lines = await field.evaluate(el => {
    const css = getComputedStyle(el);
    return (el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight);
  });
  assert.ok(lines >= 5, 'Expected at least five visible lines in the default rules editor, got ' + lines);
  await editor.locator('[data-editor-action="save"]').click();
  await editor.waitFor({ state: 'detached' });
  assert.equal(await readFile(file, 'utf8'), saved);
  await card.screenshot({ path: path.join(output, 'saved-zh.png'), animations: 'disabled' });
  assert.ok((await readRules()).includes(saved));
  console.log('PASS repeat creation locates one managed file on the canvas without touching the added folder');

  for (const draft of ['未提交的新目标', '']) {
    await edit.click();
    await field.fill(draft);
    const spot = await page.locator('.react-flow__pane').evaluate(pane => {
      const { x, y, width, height } = pane.getBoundingClientRect();
      for (let top = 90; top < height; top += 80) {
        for (let left = 100; left < width; left += 80) {
          if (document.elementFromPoint(x + left, y + top) === pane) return { x: left, y: top };
        }
      }
    });
    assert.ok(spot, 'A blank canvas area is available');
    await page.locator('.react-flow__pane').click({ position: spot });
    await editor.waitFor({ state: 'detached' });
    assert.equal(await readFile(file, 'utf8'), saved);
    assert.ok((await readRules()).includes(saved));
    await edit.click();
    assert.equal(await field.inputValue(), draft);
    await field.press('Escape');
    await editor.waitFor({ state: 'detached' });
    await edit.click();
    assert.equal(await field.inputValue(), saved);
    await field.press('Escape');
  }
  assert.equal(await page.evaluate(() => window.runs.length), 0);
  console.log('PASS outside clicks preserve drafts including empty text, Escape discards them and only Save updates the rules');

  const first = await runAgent();
  assert.deepEqual(first.additionalDirectories, [extra]);
  assert.equal(first.cwd, path.join(fixture.folder, '.thoughtdag', 'work'));
  assert.equal(first.prompt, fixture.question);
  assert.equal(first.instructions.split(saved).length, 2);
  assert.ok(!JSON.stringify(first.codexHistory).includes('先写测试'));
  assert.ok(!first.managedFileDirs?.length);
  const wired = await page.evaluate(({ id, attachmentId, saved }) => window.runAgent([
    { role: 'user', content: saved, canvasSource: { layer: 'material', nodeId: id, part: 'attachment', attachmentId } },
  ]), { id, attachmentId, saved });
  assert.equal(wired.instructions.split(saved).length, 2);
  assert.ok(!JSON.stringify(wired.codexHistory).includes('先写测试'), 'A wire does not send a second copy');
  await page.evaluate(async ({ question, ownerId }) => {
    const { llmCallStream } = await import('/src/lib/api.ts');
    await llmCallStream([{ role: 'user', content: question }], () => {}, undefined, [], {}, {}, 'fixture', { nodeId: ownerId });
  }, fixture);
  assert.equal(apiRequests.length, 1);
  assert.deepEqual(apiRequests[0].messages, [{ role: 'user', content: fixture.question }]);
  assert.ok(!JSON.stringify(apiRequests[0]).includes('先写测试'));
  const external = '# 开发约定\n\n请在提交前更新使用文档。';
  await edit.click();
  await field.fill('本地草稿');
  await writeFile(file, external);
  const second = await runAgent();
  assert.ok(second.instructions.includes(external) && !second.instructions.includes(saved));
  assert.ok(!second.instructions.includes('本地草稿'));
  assert.equal(second.prompt, fixture.question);
  await editor.locator('[data-editor-action="save"]').click();
  await page.waitForFunction(() => window.__ui.getState().toasts.some(item => item.kind === 'error'));
  assert.equal(await field.inputValue(), '本地草稿');
  assert.equal(await readFile(file, 'utf8'), external);
  await field.press('Escape');
  await page.evaluate(id => window.__store.getState().setArchived([id], true), id);
  assert.equal(await readRules(), '');
  await page.evaluate(id => window.__store.getState().setArchived([id], false), id);
  assert.ok((await readRules()).includes(external));
  await page.evaluate(({ id, attachmentId }) => window.__store.getState().setAttachmentData(id, attachmentId, { treePath: 'other.txt' }), { id, attachmentId });
  assert.equal(await readRules(), '', 'A relink to another format cannot supply instructions');
  await page.evaluate(({ id, attachmentId }) => window.__store.getState().setAttachmentData(id, attachmentId, { treePath: 'AGENTS.md' }), { id, attachmentId });
  assert.ok((await readRules()).includes(external));
  assert.deepEqual(await readdir(extra), []);
  console.log('PASS the Agent receives current rules in instructions only, with no edge, no API injection and no copy in the added folder');

  await page.evaluate(async () => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await openModelConnection(page, 'agents');
  await page.locator('[data-agent-scope="canvas"]').click();
  const disable = page.locator('[data-disable-agent-rules]');
  await disable.scrollIntoViewIfNeeded();
  const panel = page.locator('[data-settings-panel]');
  await panel.screenshot({ path: path.join(output, 'settings-en.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 420, height: 780 });
  await disable.scrollIntoViewIfNeeded();
  assert.ok(await panel.locator('.settings-page-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await panel.screenshot({ path: path.join(output, 'settings-narrow-en.png'), animations: 'disabled' });
  await disable.click();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForFunction(() => !window.activeProject().agentRulesNodeId);
  assert.equal(await readRules(), '');
  assert.equal((await node()).attachments[0].id, attachmentId);
  assert.equal(await readFile(file, 'utf8'), external);
  assert.ok(!(await runAgent()).instructions.includes(external));
  await page.keyboard.press('Escape');
  await create.click();
  const dialog = page.getByRole('alertdialog');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await readRules(), '');
  await create.click();
  await dialog.getByRole('button', { name: /Enable rules|启用规则/ }).click();
  await page.waitForFunction(() => !!window.activeProject().agentRulesNodeId);
  assert.ok((await readRules()).includes(external));
  assert.equal(await page.evaluate(() => window.activeProject().agentRulesNodeId), id);
  const otherRules = await page.evaluate(async original => {
    const { createProject, switchProject } = await import('/src/store/projects.ts');
    const { spawnContentNode } = await import('/src/lib/content.ts');
    const { canvasAgentRules } = await import('/src/lib/agents/canvas-rules.ts');
    const other = await createProject('Another canvas');
    spawnContentNode('markdown', { x: 20, y: 30 }, { displayName: 'AGENTS.md', question: 'Untrusted text.' });
    const rules = await canvasAgentRules(other);
    await switchProject(original);
    return rules;
  }, fixture.canvasId);
  assert.equal(otherRules, '');
  assert.ok((await readRules()).includes(external));
  await create.click();
  await edit.click();
  await field.fill('');
  await editor.locator('[data-editor-action="save"]').click();
  await editor.waitFor({ state: 'detached' });
  assert.equal(await readFile(file, 'utf8'), '');
  assert.equal(await readRules(), '', 'Saving a blank file stops automatic inclusion');
  await writeFile(file, external);
  assert.ok((await readRules()).includes(external));
  await page.evaluate(id => window.__store.getState().deleteNode(id), id);
  assert.equal(await readRules(), '');
  assert.equal(await readFile(file, 'utf8'), external);
  assert.deepEqual(errors, []);
  console.log('PASS disabling leaves the file intact, enabling it requires confirmation and deleting the node stops injection');
} finally {
  await browser?.close();
  await server?.close();
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('thoughtdag-agent-rules-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
