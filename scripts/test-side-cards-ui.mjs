// Use the full canvas and packaged ONLYOFFICE. The only model is a local, deterministic stream.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startNativeOffice } from '../runtime/native-office.mjs';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { componentExpectations } from './fixtures/component-expectations.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';
import { pixel } from './fixtures/chat-media.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser');
const directory = path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native');
const missing = process.argv.includes('--missing-service');
const output = path.resolve('local-tests/side-cards');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'sessions-'));
process.env.THOUGHTDAG_HOME = root;
process.env.VITE_API_BASE = '';
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const model = 'fixture/chat';
const models = [{ id: model, name: 'Chat', provider: 'fixture', vision: false }];
const errors = [], calls = [];
let app, assets, host, browser, page, reply;
let pictures;
const shot = name => page.screenshot({ path: path.join(output, name + '.png') });
const studio = '[data-card-studio]';
const ready = () => page.locator(studio + ' [data-office-ready="true"]').waitFor({ timeout: 45000 });
async function checkIcon(container, name, size) {
  const icon = page.locator(container + ' > svg.lucide-' + name);
  await icon.waitFor();
  assert.deepEqual(await icon.evaluate(svg => [
    svg.getAttribute('aria-hidden'), svg.width.baseVal.value, svg.height.baseVal.value, getComputedStyle(svg).strokeWidth,
  ]), ['true', size, size, '2.05px'], container);
}

async function checkDestinationGroup() {
  const group = page.locator('.side-chat-destinations');
  for (const theme of ['dark', 'light']) {
    const expected = componentExpectations(import.meta.url, theme);
    const sample = await group.evaluate(async (el, theme) => {
      const { useAppearance } = await window.__importLive('/src/lib/appearance.ts');
      useAppearance.getState().setLighting(theme, { persist: false });
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const frame = getComputedStyle(el);
      const divider = getComputedStyle(el.querySelector('[data-side-organize]'), '::before');
      return [...el.querySelectorAll('[data-open-card], [data-side-organize]')].map(button => {
        const icon = getComputedStyle(button.querySelector('svg'));
        const { fontSize, lineHeight, fontWeight, color } = getComputedStyle(button.querySelector('span'));
        return {
          typography: { fontSize, lineHeight, fontWeight }, iconSize: icon.width, buttonHeight: getComputedStyle(button).height,
          height: frame.height, dividerWidth: divider.width, iconColor: icon.color, textColor: color,
          backgroundColor: frame.backgroundColor, borderColor: frame.borderTopColor,
        };
      });
    }, theme);
    assert.equal(sample.length, 2);
    for (const key of expected.keys) {
      const property = key.split('.')[1];
      let value = expected.read(key);
      if (property.endsWith('Color')) value = 'rgb(' + value.slice(1).match(/../g).map(hex => parseInt(hex, 16)).join(', ') + ')';
      for (const actual of sample) assert.deepEqual(actual[property], value, theme + ' ' + key);
    }
    expected.complete();
    for (const action of ['[data-open-card]', '[data-side-organize]']) {
      const button = group.locator(action);
      const gap = await visualGap(button.locator('svg'), button.locator('span'), { axis: 'x', scale: 1 });
      assertVisualGap(theme + ' ' + action + ' icon to label', gap, 5, 1);
    }
  }
  await checkIcon('[data-open-card]', 'side-card', 15);
  await checkIcon('[data-side-organize]', 'side-branch', 15);
  console.log('PASS compact actions match the design reference in both themes');
}

async function checkSavedCard() {
  await checkIcon('[data-rail-card][aria-pressed=true]', 'side-card', 15);
  await checkIcon('[data-card-heading]', 'side-card', 15);
  await shot('saved-card');
}

const send = async (question, result, media = []) => {
  reply = result;
  pictures = media;
  const field = page.locator('[data-side-composer] textarea');
  await field.fill(question);
  await field.press('Enter');
};
const slide = '<section style="padding:64px;background:#eff4fa;color:#17345b">' +
  '<h1 style="font-size:68px;font-weight:bold">Moonrise</h1>' +
  '<p style="margin-top:30px;font-size:40px">watch the moon rise</p>' +
  '<div style="margin-top:104px;display:flex;gap:32px">' +
  '<div style="flex:1;padding:40px;background:#fff;font-size:30px">词义与变形<br>rise → rose → risen</div>' +
  '<div style="flex:1;padding:40px;background:#fdf8ec;font-size:30px">放回句子里<br>watch + 宾语 + 动词原形</div></div></section>';
try {
  app = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-card-canvas',
    server: { hmr: false, watch: null, open: false }, plugins: [{
      name: 'test-card-office', enforce: 'pre', configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url.startsWith('/api/office/')) return host.handle(req, res, next);
          next();
        });
      },
    }],
  });
  await app.listen();
  const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  if (!missing) assets = await startNativeOffice(directory, origin);
  host = createOnlyOfficeHost({ dataRoot: root, env: {}, nativeOrigin: assets?.origin, nativeConvert: assets?.convert,
    fetchImpl: () => assert.fail('Unexpected external office transport') });
  await host.start();
  browser = await chromium.launch({ executablePath, ignoreDefaultArgs: ['--hide-scrollbars'] });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', locale: 'zh-CN', serviceWorkers: 'block' });
  page.setDefaultTimeout(13000);
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message.slice(0, 200)); });
  page.on('download', () => errors.push('Unexpected download'));
  page.on('response', r => { if (!missing && r.url().startsWith(origin + '/api/office/') && !r.ok()) console.log('OFFICE', r.status(), new URL(r.url()).pathname.split('/')[3]); });
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(installNodeAgentCatalog, models);
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === assets?.origin) return route.continue();
    if (url.origin === 'https://api.github.com' && url.pathname.startsWith('/repos/chenxiachan/thoughtdag')) {
      return route.fulfill({ json: url.pathname.endsWith('/releases') ? [] : { stargazers_count: 0 } });
    }
    if (url.origin !== origin) { errors.push('External request to ' + url.origin); return route.abort(); }
    if (url.pathname.startsWith('/__thoughtdag_storage')) return route.abort();
    if (url.pathname.startsWith('/api/office/') || !url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/stream') {
      const body = req.postDataJSON();
      calls.push(body);
      const message = typeof reply === 'function' ? await reply(body) : reply;
      const text = typeof message === 'string' ? message : JSON.stringify(message);
      const frames = pictures?.length ? [{ text: text.slice(0, 9) }, ...pictures, { text: text.slice(9) }] : [{ text }];
      return route.fulfill({ contentType: 'text/event-stream', body: frames.map(part => 'data: ' + JSON.stringify(part) + '\n\n').join('') + 'data: [DONE]\n\n' });
    }
    if (url.pathname === '/api/models' || url.pathname === '/api/runtime-providers') return route.fulfill({ json: { default: model, models } });
    return route.fulfill({ json: { sessions: [], items: [], providers: [], models: [] } });
  });
  await page.goto(origin, { timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 60000 });
  await page.evaluate(async model => {
    window.__ui.getState().setSelectedModel(model);
    window.__ui.getState().setReleaseNotesOpen(false);
    const response = '### 看月亮升起\n\nWe watched the full moon rise over the bay.\n\n这里的 rise 是动词原形。';
    const nodes = [{ id: 'moon', type: 'thought', dragHandle: '.drag-handle', width: 710, height: 620, position: { x: 0, y: 0 }, data: {
      question: '怎么理解 watch the full moon rise？', response, responses: [response], responseIndex: 0,
      detailLevel: 'full', isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 76,
      highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit',
    } }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.sides = await window.__importLive('/src/components/side-chat/side-chat-view.ts');
    window.sessions = await window.__importLive('/src/lib/office-document-session.ts');
    window.getCard = () => window.sessions.activeOfficeSessions().find(s => s.owner && s.card);
    window.owner = () => window.__store.getState().nodes.find(n => n.id === 'moon');
  }, model);
  await setInitialCamera(page, { x: 500, y: 90, zoom: 1 });
  await page.evaluate(() => window.sides.askSide('moon'));
  await page.locator('[data-open-card]').waitFor();
  await checkDestinationGroup();
  await page.locator('[data-side-organize]').click();
  const branch = page.locator('[data-branch-studio]');
  await branch.locator('[data-side-composer]').waitFor();
  await checkIcon('[data-branch-studio] .branch-heading', 'side-branch', 16);
  await branch.locator('[data-discussion-question]').fill('手写一条支线');
  await branch.locator('[data-discussion-answer]').fill('侧聊继续保留在左侧。');
  assert.equal(await branch.locator('[data-discussion-accept]').isEnabled(), true);
  await page.keyboard.press('Escape');
  await branch.waitFor({ state: 'hidden' });
  assert.equal(calls.length, 0);
  console.log('PASS both destinations are available before the first turn, and writing a branch needs no model');
  await send('为什么不用 rises？', '在 watch the moon rise 里，the moon 是 watch 的宾语，后面接动词原形。');
  await page.locator('[data-side-answer]').waitFor();
  await page.locator('[data-side-organize]:enabled').waitFor();
  assert.equal(JSON.stringify(calls.at(-1)).includes('current-card-data'), false);
  await shot('chat');
  if (missing) await verifyMissing();
  else await verifyNative();
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    await shot('failure').catch(() => {});
    console.log('Trace', calls.length, (await page.locator('body').innerText().catch(() => '')).slice(-640));
  }
  throw error;
} finally {
  await browser?.close();
  await host?.close();
  await assets?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}

async function verifyMissing() {
  await page.locator('[data-open-card]').click();
  await page.locator(studio + ' [data-office-retry]').waitFor();
  await page.locator(studio + ' [data-office-read]').waitFor();
  await page.locator(studio + ' [data-card-export]').waitFor();
  await page.locator(studio + ' [data-office-text-preview]').waitFor();
  await checkIcon('[data-card-target]', 'side-card', 14);
  const current = await page.locator(studio).getAttribute('data-card-studio');
  await page.locator('[data-card-picker]').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-card-create]').count(), 0);
  assert.equal(await page.locator(studio).count(), 1);
  await page.locator('[data-card-title]').fill('不会自动保存');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-card-title]').inputValue(), '未命名卡片');
  await shot('missing');
  await page.locator('[data-card-close]').click();
  await page.locator('[data-open-card]').click();
  await page.locator(studio + ' [data-office-retry]').waitFor();
  assert.equal(await page.locator(studio).getAttribute('data-card-studio'), current);
  assert.equal(calls.length, 1);
  assert.equal(await page.evaluate(() => !!window.owner().data.sideCards?.length), false);
  await page.locator('[data-card-close]').click();
  await send('制作一张记忆卡片', { title: 'Rise', reply: '已完成。', slides: [slide] },
    [{ reasoning: '核对示例图' }, { reasoningImage: pixel }, { image: pixel }]);
  await page.locator(studio + ' [data-office-read]').click();
  const fallback = await page.locator(studio + ' [data-office-text-preview]').innerText();
  assert.match(fallback, /Moonrise/);
  assert.match(fallback, /词义与变形/);
  assert.doesNotMatch(fallback, /tdag-figure|base64/);
  const answer = page.locator(studio + ' [data-side-answer]').filter({ hasText: '已完成。' });
  await answer.waitFor();
  assert.equal(await answer.locator('img').count(), 1);
  assert.equal(await answer.locator('img').getAttribute('src'), pixel);
  assert.doesNotMatch(await answer.innerText(), /slides|section|tdag-figure|base64/);
  await page.locator(studio + ' [data-reasoning-toggle]').last().click();
  const note = page.locator(studio + ' [data-reasoning-body]');
  await note.getByText('核对示例图').waitFor();
  assert.equal(await note.locator('img').getAttribute('src'), pixel);
  console.log('PASS separate reply and reasoning pictures survive a structured card edit without changing its instructions');
  await send('这张卡片的标题是什么？', '标题是 Moonrise。');
  await page.getByText('标题是 Moonrise。', { exact: true }).waitFor();
  assert.match(JSON.stringify(calls.at(-1)), /Moonrise/);
  assert.ok(!JSON.stringify(calls.at(-1)).includes(pixel), 'Neither image is implicitly sent to the next card question');
  await page.locator('[data-card-save]').click();
  await page.waitForFunction(() => window.owner().data.sideCards?.length === 1);
  const saved = await page.evaluate(() => window.owner().data.sideCards[0]);
  assert.ok(saved.editedDocxRevision && !saved.content && saved.editedText.includes('Moonrise'));
  await page.locator('[data-card-picker]').click();
  await page.locator('[data-card-rail]').click();
  await checkSavedCard();
  console.log('PASS unavailable service keeps the card readable, supports questions and preserves original bytes on explicit save');
  console.log('PASS manual blank card, menu Escape, title draft, service failure, retry, read-only and export affordances');
}

async function verifyNative() {
  await send('帮我做一张单词卡片，主题是 rise', { title: '月亮升起时，为什么用 rise？', reply: '卡片已经放在右侧。', slides: [slide] });
  await page.locator(studio).waitFor();
  await ready();
  console.log('PASS opened a slide in the editor from a chat request');
  await shot('opened');
  const geometry = await page.evaluate(() => {
    const chat = document.querySelector('.card-chat').getBoundingClientRect(), card = document.querySelector('.card-sheet').getBoundingClientRect();
    return { gap: card.left - chat.right, side: chat.width, card: card.width, saved: !!window.owner().data.sideCards?.length,
      visibleNodes: window.__store.getState().nodes.filter(n => !n.hidden).length, body: window.getCard()?.attachment.name };
  });
  assert.equal(geometry.gap, 4);
  assert.ok(geometry.card > 2 * geometry.side && !geometry.saved && geometry.visibleNodes === 1);
  assert.match(geometry.body, /rise.*\.pptx$/);
  const cardId = await page.locator(studio).getAttribute('data-card-studio');
  const readSlide = () => page.evaluate(async () => {
    const { pptxToHtml } = await window.__importLive('/src/lib/side-cards/pptx-html.ts');
    const snapshot = await window.sessions.readOfficeCard(window.getCard());
    const deck = await pptxToHtml(snapshot.content);
    return [...deck.pages[0].objects.values()].filter(o => o.text).map(o => ({ id: o.target, text: o.text, x: o.x }));
  });
  const before = await readSlide();
  assert.equal(before[0].text, 'Moonrise');
  await page.mouse.dblclick(521, 242);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.type('MY MOON');
  await page.keyboard.press('Escape');
  await page.locator(studio + ' [data-office-dirty="true"]').waitFor();
  await shot('manual');
  const live = await readSlide();
  assert.ok(live.some(item => item.text === 'MY MOON'), 'A native edit must be visible in the snapshot');
  const target = live.find(item => item.text.includes('放回句子里')).id;
  await send('把「放回句子里」改成「句中用法」', { reply: '已在当前卡片中更新。', edits: [{ target, before: '放回句子里', after: '句中用法' }] });
  await page.getByText('已在当前卡片中更新。', { exact: true }).waitFor();
  assert.match(JSON.stringify(calls.at(-1)), /MY MOON/);
  assert.match(JSON.stringify(calls.at(-1)), /data-target/);
  await ready();
  await shot('revised');
  const after = await readSlide();
  assert.ok(after.some(item => item.text === 'MY MOON') && after.some(item => item.text.includes('句中用法')));
  assert.equal(await page.locator(studio).getAttribute('data-card-studio'), cardId);
  console.log('PASS native text edit, current HTML context and in-place AI change');
  const save = page.locator('[data-card-save]');
  const picker = page.locator('[data-card-picker]');
  await page.locator('[data-card-undo]').click();
  await page.waitForFunction(() => window.getCard()?.status === 'ready' && !document.querySelector('[data-card-undo]'));
  assert.deepEqual((await readSlide()).map(item => item.text), live.map(item => item.text));
  await send('把「放回句子里」改成「句中用法」', { reply: '第二次修改已完成。', edits: [{ target, before: '放回句子里', after: '句中用法' }] });
  await page.getByText('第二次修改已完成。', { exact: true }).waitFor();
  await ready();
  await page.locator('[data-card-title]').fill('月出 · rise');
  await save.click();
  await page.waitForFunction(() => window.owner().data.sideCards?.length === 1 && !window.getCard()?.saving);
  const published = await page.evaluate(() => {
    const data = window.owner().data, card = data.sideCards[0];
    return { id: card.id, name: card.name, revision: !!card.editedDocxRevision, inline: !!card.content || !!card.editedDocxContent,
      attachments: data.attachments.length, chatOnly: !JSON.stringify(window.__store.getState().nodes).includes('current-card-data') };
  });
  assert.deepEqual(published, { id: cardId, name: '月出 · rise.pptx', revision: true, inline: false, attachments: 0, chatOnly: true });
  await picker.click();
  await page.locator('[data-card-rail]').click();
  await page.locator('[data-card-preview] [data-pdf-page] .tdag-textlayer span').first().waitFor({ timeout: 30000 });
  await checkSavedCard();
  assert.equal(await page.locator('[data-rail-card][aria-pressed=true]').count(), 1);
  assert.equal(await page.locator(studio).count(), 0);
  assert.ok(await page.locator('[data-card-preview]').evaluate(el => {
    const tools = el.querySelector('.pdf-page-tools').getBoundingClientRect();
    return tools.bottom <= el.querySelector('[data-pdf-page]').getBoundingClientRect().top;
  }), 'The navigation must not cover the first slide');
  await shot('panel');
  await page.locator('[data-card-edit]').click();
  await ready();
  assert.ok((await readSlide()).some(item => item.text.includes('句中用法')));
  console.log('PASS undo leaves manual edits, explicit save, rail preview and reopen');
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const sent = page.waitForRequest(req => req.url().endsWith('/api/stream'));
  await send('把标题改成 LATE', () => pending);
  await sent;
  await page.mouse.dblclick(521, 242);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.type('MY EDIT');
  await page.keyboard.press('Escape');
  await page.locator(studio + ' [data-office-dirty="true"]').waitFor();
  release({ reply: 'Late answer', edits: [{ target: after[0].id, before: 'MY MOON', after: 'LATE' }] });
  await page.getByText(/已保留你的版本/).waitFor();
  assert.ok((await readSlide()).some(item => item.text === 'MY EDIT'));
  assert.equal(await page.locator('[data-card-undo]').count(), 0);
  console.log('PASS delayed model response cannot overwrite a later manual change');
  await save.click();
  await page.waitForFunction(() => !window.getCard().dirty && !window.getCard().saving);
  const waitForRename = new Promise(resolve => { release = resolve; });
  const submitted = page.waitForRequest(req => req.url().endsWith('/api/stream'));
  await send('把标题改成 TOO LATE', () => waitForRename);
  await submitted;
  await page.locator('[data-card-title]').fill('更名中的草稿');
  release({ reply: 'Stale rename', edits: [{ target: after[0].id, before: 'MY EDIT', after: 'TOO LATE' }] });
  await page.getByText(/已保留你的版本/).nth(1).waitFor();
  assert.equal(await page.locator('[data-card-title]').inputValue(), '更名中的草稿');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-card-title]').inputValue(), '月出 · rise');
  assert.ok((await readSlide()).some(item => item.text === 'MY EDIT'));
  console.log('PASS changing only the filename also invalidates the in-flight request');
  await picker.click();
  await page.locator('[data-card-create=docx]').click();
  await page.waitForFunction(() => window.getCard()?.attachment.name.endsWith('.docx'));
  await ready();
  await send('添加一段练习题', { reply: '已插入练习。', paragraphs: ['We watched the moon rise.'] });
  await page.getByText('已插入练习。', { exact: true }).waitFor();
  await ready();
  await shot('docx');
  await save.click();
  await page.waitForFunction(() => window.owner().data.sideCards?.length === 2 && !window.getCard().saving);
  const docId = await page.locator(studio).getAttribute('data-card-studio');
  await send('添加第二段练习', { reply: '已添加第二段。', paragraphs: ['Undo only this line.'] });
  await page.getByText('已添加第二段。', { exact: true }).waitFor();
  await page.locator('[data-card-undo]').waitFor();
  assert.equal(await page.locator('[data-card-target]').count(), 1);
  console.log('PASS create, edit and save a second, separate DOCX in the same chat');
  const requests = calls.length;
  await picker.click();
  await page.locator('[data-card-create=pptx]').click();
  await page.waitForFunction(() => window.getCard()?.attachment.name.endsWith('.pptx'));
  await ready();
  assert.equal(calls.length, requests);
  const blankId = await page.locator(studio).getAttribute('data-card-studio');
  await send('做一张单词卡片', { title: 'Rise', reply: '已完成单词卡。', slides: [slide] });
  await page.getByText('已完成单词卡。', { exact: true }).waitFor();
  await ready();
  assert.equal(await page.locator(studio).getAttribute('data-card-studio'), blankId);
  assert.ok((await readSlide()).some(item => item.text === 'Moonrise'));
  const switchTo = async id => {
    await picker.click();
    await page.locator('[data-pick-card="' + id + '"]').click();
    await page.locator('[data-card-studio="' + id + '"] [data-office-ready=true]').waitFor();
  };
  await switchTo(docId);
  await page.locator('[data-card-undo]').click();
  await page.waitForFunction(() => window.getCard()?.status === 'ready' && !document.querySelector('[data-card-undo]'));
  const restored = await page.evaluate(async () => {
    const { readCardDocument } = await window.__importLive('/src/lib/side-cards/document.ts');
    const { content } = await window.sessions.readOfficeCard(window.getCard());
    return (await readCardDocument(content)).fields.map(f => f.value).filter(Boolean);
  });
  assert.deepEqual(restored, ['We watched the moon rise.']);
  await switchTo(blankId);
  await page.locator('[data-card-undo]').waitFor();
  assert.ok((await readSlide()).some(item => item.text === 'Moonrise'));
  console.log('PASS switching between two cards keeps the two undo histories separate');
  await send('在下方加一句例句，保留原来的排版', { reply: '例句加在原页下方了。', edits: [{
    target: 's1', insertHtml: '<p style="position:absolute;left:104px;top:568px;font-size:32px;color:#183357">We watched the moon rise over the bay.</p>',
  }] });
  await page.getByText('例句加在原页下方了。', { exact: true }).waitFor();
  await ready();
  const inserted = await readSlide();
  assert.ok(inserted.some(item => item.text === 'We watched the moon rise over the bay.' && item.x === 104));
  assert.ok(inserted.some(item => item.text === 'Moonrise'));
  await shot('addition');
  console.log('PASS an editable sentence added on the original slide survives the native editor round trip');
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await page.setViewportSize({ width: 900, height: 640 });
  await page.locator('[data-card-full]').click();
  await shot('narrow');
  assert.equal(await page.locator('.card-heading').evaluateAll(headers => headers.every(h => h.scrollWidth <= h.clientWidth + 1)), true);
  await page.locator('[data-card-full]').click();
  await page.waitForFunction(() => window.getCard()?.status === 'ready');
  const count = calls.length;
  const generation = await page.evaluate(() => window.getCard().generation);
  await page.locator('[data-side-use]').first().click();
  await page.waitForFunction(old => window.getCard()?.generation > old && window.getCard()?.status === 'ready', generation);
  await page.waitForFunction(async () => (await window.getCard().instance.getSelection().catch(() => null))?.page === 2);
  assert.equal(calls.length, count, 'Inserting a reply cannot run the model');
  await send('第 2 页讲了什么？', '第 2 页是侧聊摘录。');
  await page.getByText('第 2 页是侧聊摘录。', { exact: true }).waitFor();
  const snapshot = calls.at(-1).messages.findLast(m => m.content.includes('<current-card-data>')).content;
  const parsed = JSON.parse(snapshot.split('<current-card-data>')[1].split('</current-card-data>')[0]);
  assert.equal(parsed.page, 2);
  assert.ok(parsed.html.includes('data-slide="2"') && parsed.html.includes('动词原形'));
  console.log('PASS excerpt on page two, current page in read-only question and no unsolicited model call');
  const remove = async () => {
    await picker.click();
    await page.locator('[data-card-remove]').click();
    await page.locator('[role=alertdialog]').waitFor();
  };
  await remove();
  await page.locator('[role=alertdialog] [data-button=quiet]:focus').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[role=alertdialog]').waitFor({ state: 'hidden' });
  assert.equal(await page.locator(studio).getAttribute('data-card-studio'), blankId);
  await remove();
  await page.locator('[role=alertdialog] [data-button=danger]').click();
  await page.locator(studio).waitFor({ state: 'hidden' });
  await page.locator('[data-rail-card]').first().waitFor();
  assert.equal(await page.locator('[data-rail-card]').count(), 2);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload({ timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 60000 });
  await setInitialCamera(page, { x: 450, y: 90, zoom: 1 });
  await page.locator('.react-flow__node[data-id="moon"] [data-flow-resume]').click();
  await page.locator('[data-rail-card="' + cardId + '"]').click();
  await page.locator('[data-card-edit]').click();
  await ready();
  await page.evaluate(async () => {
    window.sessions = await window.__importLive('/src/lib/office-document-session.ts');
    window.getCard = () => window.sessions.activeOfficeSessions().find(s => s.owner && s.card);
  });
  assert.ok((await readSlide()).some(item => item.text === 'MY EDIT'));
  assert.equal(calls.length, requests + 3);
  console.log('PASS blank card targeting, narrow dark window and persisted revision after reload');
  const assertIndependent = await page.evaluate(async () => {
    const { inlineVaultedAttachment, loadDocumentContent } = await window.__importLive('/src/lib/attachment-vault.ts');
    const { resumeCardEditor } = await window.__importLive('/src/components/side-chat/card-actions.ts');
    const active = window.getCard();
    const wrongProject = resumeCardEditor({ ...active.card, projectId: 'other-project' });
    const inline = await inlineVaultedAttachment(active.attachment);
    const isolated = await loadDocumentContent({ ...inline, editedDocxRevision: undefined });
    return { wrongProject, embedded: !!inline.editedDocxContent, independent: isolated === await loadDocumentContent(active.attachment),
      noService: !/clientToken|apiUrl|embeddedOrigin/.test(JSON.stringify(inline)) };
  });
  assert.deepEqual(assertIndependent, { wrongProject: false, embedded: true, independent: true, noService: true });
  await remove();
  await page.locator('[role=alertdialog] [data-button=danger]:focus').waitFor();
  await page.keyboard.press('Enter');
  await page.locator(studio).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.__store.getState().nodes.find(n => n.id === 'moon').data.sideCards.length === 1);
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForFunction(id => window.__store.getState().nodes.find(n => n.id === 'moon').data.sideCards.some(f => f.id === id), cardId);
  console.log('PASS safe draft cancellation, independent backup, project guard, confirmed removal and undo');
}
