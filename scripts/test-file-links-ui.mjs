import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createLocalFileServiceFixture } from './test-local-files-http.mjs';
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5175';
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/file-links';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
let fileService;
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
await page.route('**/api/**', route => route.fulfill({ json: {} }));
await page.addInitScript(() => {
  if (window !== window.top) return;
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1'); localStorage.setItem('thoughtdag.lang', 'zh');
});
try {
  await page.goto(appUrl, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    const React = await import('/node_modules/.vite/deps/react.js');
    const client = await import('/node_modules/.vite/deps/react-dom_client.js');
    const createRoot = client.createRoot ?? client.default.createRoot;
    const { Markdown } = await import('/src/components/Markdown.tsx');
    window.__fileCalls = []; window.__fileCopies = []; window.__outerContext = 0;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => window.__fileCopies.push(value) } });
    window.desktopLocal = {
      read: async path => { window.__fileCalls.push(['read', path]); if (path.includes('missing')) return { ok: false, reason: 'missing' }; if (/\.(pdf|zip)$/i.test(path)) return { ok: false, reason: 'not-text' }; return { ok: true, text: Array.from({ length: 50 }, (_, i) => `const value${i + 1} = ${i + 1};`).join('\n') }; },
      open: async path => { window.__fileCalls.push(['open', path]); return { ok: true }; },
      reveal: async path => { window.__fileCalls.push(['reveal', path]); return { ok: true }; }, image: async path => path.endsWith('/diagram.png') ? document.createElement('canvas').toDataURL() : null,
    };
    const fixture = document.createElement('section');
    fixture.id = 'file-fixture'; fixture.className = 'prose'; fixture.style.cssText = 'position:fixed;inset:100px 150px;background:var(--color-card);color:var(--color-ink);padding:32px;z-index:80;overflow:auto';
    document.body.append(fixture);
    const text = '[windows](C:/work/app/file.ts:12:4 "校对方法")\n\n[uri](file:///C:/work/app/file.ts#L8 "C:/work/app/file.ts:8")\n\n[**relative**](src/hello.ts#L3 "relative")\n\n[unicode](</C:/work/中文 文件.ts:9>)\n\n[web](https://example.com)\n\n[unsafe](javascript:alert(1))\n\n[missing](C:/work/missing.ts)\n\n[archive](C:/work/论文_章节分割_9份.zip)\n\n![架构图](diagram.png "模块之间的调用关系")\n\n![附件](missing.png "附件说明")\n\n摘要 :codex-file-citation{path="C:/work/00_Abstract.pdf" purpose="output"}\n\n示例 `:codex-file-citation{path="C:/work/example.pdf" purpose="output"}`';
    const h = React.createElement ?? React.default.createElement;
    window.__fileFixtureRoot = createRoot(fixture);
    window.__fileFixtureRoot.render(h('div', { onContextMenu: () => window.__outerContext++ }, h(Markdown, { base: 'C:\\work\\app' }, text)));
  });
  const link = name => page.locator('#file-fixture a').filter({ hasText: new RegExp(`^${name}$`) });
  await link('windows').waitFor();
  assert.equal(await link('windows').getAttribute('data-local-path'), 'C:/work/app/file.ts');
  assert.equal(await link('windows').getAttribute('data-file-line-ref'), '12');
  assert.equal(await link('uri').getAttribute('data-file-line-ref'), '8');
  assert.equal(await link('relative').getAttribute('data-local-path'), 'C:/work/app/src/hello.ts');
  assert.equal(await link('unicode').getAttribute('data-local-path'), 'C:/work/中文 文件.ts');
  assert.ok(!(await link('unsafe').getAttribute('href')));
  assert.equal(await link('web').getAttribute('target'), '_blank');
  assert.deepEqual(await page.evaluate(() => window.__fileCalls), []);
  assert.match(await link('archive').getAttribute('href'), /^file:\/\/\/C:\//);
  assert.equal(await link('00_Abstract.pdf').getAttribute('data-local-path'), 'C:/work/00_Abstract.pdf');
  assert.match(await page.locator('#file-fixture code').textContent(), /codex-file-citation/);
  console.log('PASS Markdown preserves file URLs and relative cwd without reading files on render');
  const tip = page.locator('.tdag-tooltip');
  for (const [anchor, expected] of [
    [link('windows'), '校对方法\nC:/work/app/file.ts:12:4'],
    [link('uri'), 'C:/work/app/file.ts:8'],
    [link('relative'), 'C:/work/app/src/hello.ts:3'],
    [page.locator('#file-fixture a[data-local-path$="/diagram.png"]'), '模块之间的调用关系\nC:/work/app/diagram.png'],
    [page.locator('#file-fixture a[data-local-path$="/missing.png"]'), '附件说明\nC:/work/app/missing.png'],
  ]) {
    await anchor.hover();
    await tip.waitFor();
    assert.equal(await tip.innerText(), expected);
    assert.equal(await anchor.getAttribute('title'), null);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'detached' });
    await anchor.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await anchor.evaluate(el => el === document.activeElement));
    await tip.waitFor();
    assert.equal(await tip.innerText(), expected);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'detached' });
  }
  assert.equal(await page.locator('#file-fixture a[data-local-path$="/diagram.png"] img').count(), 1);
  console.log('PASS authored local file and image hints retain their paths and line references on hover and focus');
  await link('windows').click();
  const preview = page.locator('[data-file-preview]');
  await preview.waitFor();
  assert.equal(await preview.locator('[data-file-line="12"]').getAttribute('data-selected'), 'true');
  assert.equal(await preview.locator('[data-file-line="12"] code').textContent(), 'const value12 = 12;');
  await page.screenshot({ path: `${output}/file-preview.png` });
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  assert.equal(await link('windows').evaluate(el => el === document.activeElement), true);
  console.log('PASS file click opens text preview at referenced line and Escape restores focus');
  await link('relative').click({ button: 'right' });
  const menu = page.locator('[data-file-menu]');
  await menu.waitFor();
  assert.equal(await page.evaluate(() => window.__outerContext), 0);
  await page.screenshot({ path: `${output}/file-menu.png` });
  await menu.getByRole('menuitem', { name: '复制路径', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__fileCopies), ['C:/work/app/src/hello.ts']);
  await link('relative').focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual((await page.evaluate(() => window.__fileCalls)).at(-1), ['reveal', 'C:/work/app/src/hello.ts']);
  const count = await page.evaluate(() => window.__fileCalls.length);
  await link('windows').click({ button: 'right' });
  await page.mouse.click(20, 700);
  await menu.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__fileCalls.length), count);
  console.log('PASS link context menu owns right-click, supports keyboard/copy/reveal, outside dismiss has no side effects');
  await link('missing').click();
  await page.getByText('找不到这个路径：C:/work/missing.ts', { exact: true }).waitFor();
  assert.equal(await preview.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS missing files show a visible failure; no page errors');
  for (const [name, path] of [['archive', 'C:/work/论文_章节分割_9份.zip'], ['00_Abstract.pdf', 'C:/work/00_Abstract.pdf']]) {
    await page.evaluate(() => { window.__fileCalls = []; });
    await link(name).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(path => window.__fileCalls.at(-1)?.[0] === 'open' && window.__fileCalls.at(-1)?.[1] === path, path);
    assert.deepEqual(await page.evaluate(() => window.__fileCalls), [['open', path]], 'Documents open directly without a text-read round trip');
    assert.equal(await preview.count(), 0);
  }
  assert.equal(page.url().replace(/\/$/, ''), appUrl.replace(/\/$/, ''), 'File clicks never navigate to a frontend route');
  await link('archive').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '复制链接', exact: true }).click();
  assert.match((await page.evaluate(() => window.__fileCopies)).at(-1), /^file:\/\/\/C:\//);
  console.log('PASS citation and ZIP links use the file bridge, keyboard activation and copy preserve local URLs');

  // Verify the same renderer on the actual canvas and narrow reading panel.
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(async () => {
    window.__fileFixtureRoot.unmount();
    document.getElementById('file-fixture').remove();
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    useUiStore.setState({ panelOpen: true, panelNodeId: 'file-citations', panelWidth: 380 });
    const response = '已按章节拆成 **9 份 PDF**，并检查内容与页码。\n\n[下载全部分册（ZIP，含章节目录）](C:/work/论文_章节分割_9份.zip)\n\n' + ['00_Abstract', '01_Introduction', '02_Hypotheses_and_Research_Design', '03_Sample_Selection', '04_Results', '05_Robustness_and_Supplementary_Analysis', '06_Conclusion', '07_Appendix', '08_References'].map((name, i) => `${i === 0 ? '摘要与论文信息' : `第 ${i} 部分`}： :codex-file-citation{path="C:/work/${name}.pdf" purpose="output"}`).join('\n\n');
    window.__store.getState().setNodes([{ id: 'file-citations', type: 'thought', dragHandle: '.drag-handle', position: { x: 0, y: 0 }, width: 600, height: 780, data: {
      question: '识别、分割为数个章节 pdf', response, responses: [response], questions: ['识别、分割为数个章节 pdf'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 300, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit', importSource: { runner: 'codex', sessionId: 'file-fixture', itemIds: [], cwd: 'C:/work' }, detailLevel: 'full',
    } }]);
    window.__store.getState().setEdges([]);
    window.__rf.setViewport({ x: 60, y: 90, zoom: 1 }, { duration: 0 });
  });
  const card = page.locator('.react-flow__node[data-id="file-citations"]');
  const panel = page.locator('[data-focus-panel]');
  for (const surface of [card, panel]) {
    await surface.locator('a[data-local-path$="/08_References.pdf"]').waitFor();
    assert.equal(await surface.locator('a[data-local-path$=".pdf"]').count(), 9);
    assert.ok(!(await surface.textContent()).includes('codex-file-citation'));
    assert.equal(await surface.locator('a[data-local-path$=".zip"]').count(), 1);
  }
  for (const theme of ['dark', 'light']) {
    await page.evaluate(async theme => { const { useAppearance } = await import('/src/lib/appearance.ts'); useAppearance.getState().setLighting(theme); }, theme);
    await page.screenshot({ path: `${output}/citations-${theme}.png` });
    for (const surface of [card, panel]) {
      const overflow = await surface.evaluate(el => [...el.querySelectorAll('.prose')].some(p => p.scrollWidth > p.clientWidth + 1));
      assert.equal(overflow, false, 'Long filenames wrap in the card and the 380px reading panel');
    }
  }
  assert.deepEqual(errors, []);
  console.log('PASS nine chapter citations render on canvas and narrow reading panel in both themes without overflow');

  // Reproduce a download into the current canvas, including a stale imported
  // cwd that must not replace the active agent session's directory.
  const canvasDirectory = 'D:/thoughtdag-dev/local-data/canvases/中文画布%20保留';
  const relativePdf = '指数预测论文/02-ChatGPT-and-DeepSeek 研究.pdf';
  const percentPdf = '指数预测论文/03-字面%20文件名.pdf';
  const citedPdf = '指数预测论文/04-原生%20引用.pdf';
  const expectedPdf = `${canvasDirectory}/${relativePdf}`;
  await page.evaluate(({ cwd, relative, percent, cited }) => {
    const response = `[下载论文](<${relative}>)\n\n[编码链接](${encodeURI(relative)})\n\n[百分号文件](${encodeURI(percent)})\n\n:codex-file-citation{path="${cited}" purpose="output"}`;
    const store = window.__store.getState();
    store.setNodes(store.nodes.map(node => node.id !== 'file-citations' ? node : {
      ...node, data: { ...node.data, response, responses: [response],
        agentSession: { runtime: 'codex', sessionId: 'current-canvas', cwd },
        importSource: { ...node.data.importSource, cwd: 'C:/stale-import' },
      },
    }));
  }, { cwd: canvasDirectory.replace(/\//g, '\\'), relative: relativePdf, percent: percentPdf, cited: citedPdf });
  const clearFeedback = () => page.evaluate(async () => {
    window.__fileCalls = [];
    (await import('/src/lib/ui-store.ts')).useUiStore.setState({ toasts: [] });
  });
  const activateMenu = async (anchor, name) => {
    await anchor.click({ button: 'right' });
    await menu.getByRole('menuitem', { name, exact: true }).click();
  };
  for (const surface of [card, panel]) {
    for (const [name, path] of [['下载论文', expectedPdf], ['编码链接', expectedPdf],
      ['百分号文件', `${canvasDirectory}/${percentPdf}`], ['04-原生%20引用.pdf', `${canvasDirectory}/${citedPdf}`]]) {
      const anchor = surface.getByRole('link', { name, exact: true });
      await anchor.waitFor();
      assert.equal(await anchor.getAttribute('data-local-path'), path);
      for (const action of ['click', '打开文件', '在文件夹中显示']) {
        await clearFeedback();
        if (action === 'click') await anchor.click();
        else await activateMenu(anchor, action);
        await page.waitForFunction(() => window.__fileCalls.length > 0);
        assert.deepEqual(await page.evaluate(() => window.__fileCalls), [[action === '在文件夹中显示' ? 'reveal' : 'open', path]]);
        assert.equal(await preview.count(), 0);
      }
    }
  }
  assert.equal(page.url().replace(/\/$/, ''), appUrl.replace(/\/$/, ''));
  console.log('PASS current-canvas Chinese PDF links preserve literal percent names and open/reveal exact paths on canvas and reading panel');
  await page.evaluate(async () => { (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'); });
  await card.getByRole('link', { name: '下载论文', exact: true }).click({ button: 'right' });
  await menu.waitFor();
  await page.screenshot({ path: `${output}/canvas-pdf-menu.png` });
  await page.keyboard.press('Escape');

  const download = panel.getByRole('link', { name: '下载论文', exact: true });
  const feedback = message => page.locator('[data-toaster]').getByText(message, { exact: false });
  await clearFeedback();
  await page.evaluate(() => { delete window.desktopLocal.reveal; });
  await activateMenu(download, '在文件夹中显示');
  assert.deepEqual(await page.evaluate(() => window.__fileCalls), [], 'Missing reveal capability must never substitute open');
  await feedback(`本机文件服务不可用：${expectedPdf}`).waitFor();
  await clearFeedback();
  await page.evaluate(() => {
    window.desktopLocal.open = async path => {
      window.__fileCalls.push(['open', path]);
      return { ok: false, reason: 'permission', message: 'Access denied by host' };
    };
  });
  await download.click();
  await feedback(`没有权限访问此路径：${expectedPdf}`).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__fileCalls), [['open', expectedPdf]]);
  console.log('PASS unavailable reveal never opens a document and permission failures are visible');

  // Exercise browser -> HTTP bridge -> real filesystem -> native adapter.
  // The launcher alone is simulated; these cases do not replace desktopLocal.
  fileService = await createLocalFileServiceFixture();
  await page.evaluate(async ({ api, path }) => {
    delete window.desktopLocal;
    const { installLocalFilesBridge } = await import('/src/lib/local-files-bridge.ts');
    installLocalFilesBridge(api);
    const response = `[真实 PDF](<${path.replace(/\\/g, '/')}>)`;
    const store = window.__store.getState();
    store.setNodes(store.nodes.map(node => node.id !== 'file-citations' ? node : {
      ...node, data: { ...node.data, response, responses: [response] },
    }));
  }, { api: fileService.api, path: fileService.pdf });
  const realPdf = panel.getByRole('link', { name: '真实 PDF', exact: true });
  const normalizedPdf = fileService.pdf.replace(/\\/g, '/');
  await realPdf.waitFor();
  assert.equal(await realPdf.getAttribute('data-local-path'), normalizedPdf);
  for (const action of ['open', 'reveal']) {
    const response = page.waitForResponse(r => r.url() === `${fileService.api}/local/${action}` && r.request().method() === 'POST');
    if (action === 'open') await realPdf.click();
    else await activateMenu(realPdf, '在文件夹中显示');
    assert.equal((await (await response).json()).ok, true);
    assert.deepEqual(fileService.calls.at(-1), [action, fileService.pdf]);
  }
  assert.deepEqual(fileService.requests.map(request => request.action), ['/local/open', '/local/reveal'], 'PDF actions make no preview-read request');
  assert.ok(fileService.requests.every(request => request.body.path === normalizedPdf));
  for (const [mode, action, prefix] of [
    ['fail-open', 'open', '无法打开此文件：'],
    ['fail-reveal', 'reveal', '无法在文件夹中显示：'],
    ['http-error', 'open', '无法打开此文件：'],
    ['malformed', 'open', '无法打开此文件：'],
  ]) {
    await clearFeedback();
    fileService.mode = mode;
    if (action === 'open') await realPdf.click();
    else await activateMenu(realPdf, '在文件夹中显示');
    await feedback(`${prefix}${normalizedPdf}`).waitFor();
    await page.waitForFunction(() => !document.querySelector('a[aria-busy="true"]'));
    if (mode === 'fail-open') await page.screenshot({ path: `${output}/http-open-failure.png` });
  }
  fileService.mode = 'http-error';
  const rejectedContentReads = await page.evaluate(async path => Promise.all([
    window.desktopLocal.image(path),
    window.desktopLocal.codexVisual({ path, threadId: 'fixture' }),
  ].map(request => request.then(() => false, () => true))), normalizedPdf);
  assert.deepEqual(rejectedContentReads, [true, true], 'Content-read failures reject instead of returning an object as image/HTML content');
  await clearFeedback();
  fileService.mode = 'hang-open';
  const started = Date.now();
  await realPdf.click();
  await feedback(`文件操作超时，请重试：${normalizedPdf}`).waitFor({ timeout: 15000 });
  assert.ok(Date.now() - started < 15000, 'An unresponsive file service must finish with a bounded failure');
  await page.waitForFunction(() => !document.querySelector('a[aria-busy="true"]'));
  await clearFeedback();
  fileService.mode = 'success';
  const retry = page.waitForResponse(r => r.url() === `${fileService.api}/local/open` && r.request().method() === 'POST');
  await realPdf.click();
  assert.equal((await (await retry).json()).ok, true);
  assert.equal(await preview.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS real HTTP open/reveal failures, bad responses, timeout feedback and successful retry');

  const report = resolve(fileService.folder, '03 配置图解.html');
  const reportPath = report.replace(/\\/g, '/');
  await writeFile(report, `<!doctype html>
    <a style="position:fixed;inset:0" href="#A2-01">Next</a><!--${'x'.repeat(1024 * 1024)}-->
    <script>
      function report() { parent.parent.postMessage({ step: location.hash, bridge: !!window.desktopLocal }, '*'); }
      report();
      addEventListener('hashchange', report);
    </script>`);
  await page.evaluate(path => {
    window.addEventListener('message', event => {
      const el = document.querySelector('[data-file-html] iframe');
      if (event.origin !== 'null' || !el?.contentWindow?.length || event.source !== el.contentWindow[0] || !event.data?.step) return;
      el.dataset.step = event.data.step;
      el.dataset.bridge = String(event.data.bridge);
    });
    const response = `[红框图解](<${path}#A1-06>)\n\n[查看源码](<${path}#L2>)`;
    const store = window.__store.getState();
    store.setNodes(store.nodes.map(node => node.id !== 'file-citations' ? node : {
      ...node, data: { ...node.data, response, responses: [response] },
    }));
  }, reportPath);
  const diagram = panel.getByRole('link', { name: '红框图解', exact: true });
  await diagram.waitFor();
  assert.equal(await diagram.getAttribute('data-local-path'), reportPath);
  const href = await diagram.getAttribute('href');
  assert.ok(href.startsWith('file:///') && href.endsWith('.html#A1-06'));
  await activateMenu(diagram, '复制路径');
  assert.equal((await page.evaluate(() => window.__fileCopies)).at(-1), reportPath);
  await activateMenu(diagram, '复制链接');
  assert.equal((await page.evaluate(() => window.__fileCopies)).at(-1), href);
  await activateMenu(diagram, '在文件夹中显示');
  await page.waitForFunction(() => !document.querySelector('a[aria-busy="true"]'));
  assert.deepEqual(fileService.calls.at(-1), ['reveal', report]);
  await diagram.click();
  await preview.locator('[data-html-run]').waitFor();
  assert.deepEqual(fileService.requests.at(-1).body, { path: reportPath, format: 'html' });
  assert.equal(await preview.locator('iframe').count(), 0, 'Opening a file link alone cannot run scripts');
  await preview.locator('[data-html-run]').click();
  const frame = preview.locator('iframe[data-html-interactive]');
  await preview.locator('iframe[data-step="#A1-06"]').waitFor();
  assert.equal(await frame.getAttribute('data-bridge'), 'false');
  assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
  await frame.click();
  await preview.locator('iframe[data-step="#A2-01"]').waitFor();
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  assert.ok(await diagram.evaluate(el => el === document.activeElement));
  assert.equal(page.url().replace(/\/$/, ''), appUrl.replace(/\/$/, ''));
  await panel.getByRole('link', { name: '查看源码' }).click();
  await preview.locator('[data-file-line="2"][data-selected]').waitFor();
  assert.deepEqual(fileService.requests.at(-1).body, { path: reportPath });
  assert.equal(await preview.locator('[data-html-run], iframe').count(), 0);
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS large HTML keeps its step through the file bridge, isolated startup, page navigation, Escape and source-line preview');

  if (process.env.FILE_SERVICE_URL) {
    await page.unroute('**/api/**');
    const result = await page.evaluate(async ({ api, path }) => {
      delete window.desktopLocal;
      const { installLocalFilesBridge } = await import('/src/lib/local-files-bridge.ts');
      installLocalFilesBridge(api);
      return window.desktopLocal.read(path);
    }, { api: process.env.FILE_SERVICE_URL, path: resolve('runtime/local-files.cjs') });
    assert.equal(result.ok, true);
    assert.match(result.text, /function createLocalFiles/);
    console.log('PASS browser HTTP bridge reads the real local service');
    // Opt-in OS handoff: verify the menu against the running service, not a
    // mocked bridge. This catches a backend still caching an older launcher.
    if (process.env.FILE_REVEAL_PATH) {
      const path = process.env.FILE_REVEAL_PATH.replace(/\\/g, '/');
      await page.evaluate(path => {
        const response = `:codex-file-citation{path="${path}" purpose="output"}`;
        const store = window.__store.getState();
        store.setNodes(store.nodes.map(node => node.id !== 'file-citations' ? node : {
          ...node, data: { ...node.data, response, responses: [response] },
        }));
      }, path);
      const fileLink = panel.getByRole('link', { name: path.split('/').at(-1), exact: true });
      await fileLink.click({ button: 'right' });
      const response = page.waitForResponse(r => r.url() === `${process.env.FILE_SERVICE_URL}/local/reveal` && r.request().method() === 'POST');
      await menu.getByRole('menuitem', { name: '在文件夹中显示', exact: true }).click();
      const revealResult = await (await response).json();
      assert.equal(revealResult.ok, true, JSON.stringify(revealResult));
      assert.equal(revealResult.opened, 'finder');
      assert.equal(await page.getByText(`无法打开此文件：${path}`, { exact: true }).count(), 0);
      assert.deepEqual(errors, []);
      console.log('PASS real citation context menu reveals the requested file through the running service');
    }
  }
} finally { await browser.close(); await fileService?.close(); }
