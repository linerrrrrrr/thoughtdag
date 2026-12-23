// Exercise real file bindings, both HTML surfaces and linked agent requests.
// Only the external model is substituted. All storage belongs to this test.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const html = String.raw`<!doctype html><html><head><title>�� Report</title><base href="https://invalid.test/"></head>
<body><header><h1>�� Report</h1></header><p>测试原始文件中的中文、表头、公式和独立插图。相对地址指向文件所在的目录。</p>
<p>行内 <math display="inline"><semantics><mi>x</mi><annotation encoding="application/x-tex">x_1</annotation></semantics></math>。</p>
<p><math display="block"><semantics><mi>y</mi><annotation encoding="application/x-tex">\frac{a}{b}</annotation></semantics></math></p>
<table><thead><tr class="header"><th>列名</th><th>数量</th></tr></thead><tbody><tr><td>甲</td><td>1</td></tr></tbody></table>
<figure><img src="./figures/a%20b.png?v=2" alt="插图说明" srcset="https://invalid.test/wrong.png 1x" onerror="window.bad=1">
<figcaption aria-hidden="true">插图说明</figcaption></figure>
<img src="figures/a b.png"><img src="missing.png" alt="缺失图片"><img src="../outside.png">
<img src="https://invalid.test/t.png"><img src="file:///outside.png"><img src="%2e%2e/outside.png"><img src=".thoughtdag/hidden.png">
<script>window.bad=1</script></body></html>`;
const root = await mkdtemp(path.join(tmpdir(), 'td-html-report-'));
process.env.THOUGHTDAG_HOME = root;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
let server, browser;
try {
  server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-html-report-ui', server: { hmr: false, watch: null } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1450, height: 950 } });
  page.setDefaultTimeout(20000);
  const errors = [], external = [], assetRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.hostname === 'invalid.test' || /\/(?:figures|outside\.png|missing\.png)/.test(url.pathname)) external.push(url.href);
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [] } });
    if (url.pathname === '/__thoughtdag_storage' && req.method() === 'POST' && req.headers()['content-type'] === 'application/json') {
      const request = req.postDataJSON()?.request;
      if (request?.op === 'treeHtmlImages') assetRequests.push(request);
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.runs = [];
    window.desktopAgents = {
      models: async runtime => runtime === 'codex' ? { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] } : { installed: false, models: [] },
      onEvent: fn => { window.emitAgentEvent = fn; },
      run: async request => { window.runs.push(request); return 'run-' + window.runs.length; },
      abort: async () => true,
    };
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId, undefined, { timeout: 90000 });
  const copies = await page.evaluate(async () => {
    const { extractHtmlMaterial, buildReaderPages } = await import('/src/lib/html-material.ts');
    const math = '<math><semantics><mi>q</mi><annotation encoding="application/x-tex">q_2</annotation></semantics></math>';
    const layers = '<span class="katex-display"><span class="katex">' + math +
      '<span aria-hidden="true" class="katex-html">duplicate</span></span></span>';
    const report = '<span aria-hidden="true"><math><mi>v</mi></math></span><span class="sr-only">velocity</span>' +
      '<figure><img src="foo.png" alt="Description"><figcaption>Caption</figcaption></figure>';
    const deck = '<div class="slide">' + layers + '</div><div class="slide">Next</div>';
    const remote = await buildReaderPages('<img src="figures/a.png">', {
      baseUrl: 'https://invalid.test/report/', readImages: async () => { throw new Error('Unexpected file access'); },
    });
    const shell = '<div id="app"></div><script src="app.js"></script>';
    const [external] = await buildReaderPages(shell);
    const [snapshot] = await buildReaderPages(shell, { baseUrl: 'https://invalid.test/' });
    return { report: (await extractHtmlMaterial(report)).markdown, deck: await extractHtmlMaterial(deck),
      external: external.scriptOnly, snapshot: snapshot.scriptOnly,
      remote: remote[0].srcdoc.includes('https://invalid.test/report/figures/a.png') };
  });
  assert.match(copies.report, /velocity/);
  assert.doesNotMatch(copies.report, /vvelocity/);
  assert.match(copies.report, /Description[\s\S]*Caption/);
  assert.equal(copies.deck.numPages, 2);
  assert.match(copies.deck.markdown, /\$\$\nq_2\n\$\$/);
  assert.doesNotMatch(copies.deck.markdown, /duplicate/);
  assert.ok(copies.remote);
  assert.equal(copies.external, 'external');
  assert.equal(copies.snapshot, undefined);
  console.log('PASS accessible transcripts, distinct figure descriptions, slide formulas and remote snapshot URLs');
  const fixture = await page.evaluate(async html => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    window.__store.setState({ nodes: [], edges: [], lastNodeNumber: 19 });
    const { canvasFiles } = await import('/src/lib/managed-document-file.ts');
    const { placeTreeFile } = await import('/src/lib/canvas-files.ts');
    const canvasId = window.__projects.getState().activeId;
    const host = request => canvasFiles(canvasId, request);
    const png = width => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = 12;
      return canvas.toDataURL().split(',')[1];
    };
    await host({ op: 'treeRestore', folders: ['report/figures'] });
    const path = 'report/answer.html';
    await host({ op: 'treeUpload', path, base64: btoa(String.fromCharCode(...new TextEncoder().encode(html))) });
    const imagePath = 'report/figures/a b.png';
    await host({ op: 'treeUpload', path: imagePath, base64: png(14) });
    await host({ op: 'treeUpload', path: 'outside.png', base64: png(15) });
    const node = await placeTreeFile(canvasId, path, { x: 0, y: 0 });
    await window.__rf.setViewport({ x: 100, y: 100, zoom: 1 });
    return { id: node.id, md: node.data.attachments[0].extractedText, number: node.data.nodeNumber, replacement: png(17),
      image: (await host({ op: 'treeInfo', path: imagePath })).path, file: (await host({ op: 'treeInfo', path })).path };
  }, html);
  assert.equal(fixture.number, 20);
  assert.match(fixture.md, /列名\s*\|\s*数量/);
  assert.match(fixture.md, /\$x_1\$/);
  assert.match(fixture.md, /\$\$\n\\frac\{a\}\{b\}\n\$\$/);
  assert.equal(fixture.md.split('插图说明').length, 2);
  assert.match(fixture.md, /缺失图片/);
  assert.doesNotMatch(fixture.md, /base64|127\.0\.0\.1|invalid\.test|window\.bad/);
  assert.ok(path.resolve(fixture.file).startsWith(root + path.sep) && path.resolve(fixture.image).startsWith(root + path.sep));
  const waitForImages = (selector, width) => page.waitForFunction(({ selector, width }) => {
    const frame = document.querySelector(selector), doc = frame?.contentDocument;
    return frame?.hasAttribute('data-html-loaded') && doc?.images.length === 8 && [...doc.images].every((im, i) => im.naturalWidth === (i < 2 ? width : 0))
      && !doc.querySelector('script,base,annotation,[onerror],[srcset]') && !doc.defaultView.bad
      && !doc.querySelector('math').textContent.includes('x_1') && doc.querySelectorAll('thead th').length === 2;
  }, { selector, width });
  await waitForImages('.react-flow__node iframe', 14);
  await page.evaluate(id => window.__ui.getState().setReaderNodeId(id), fixture.id);
  const reader = '[data-material-reader] iframe';
  await waitForImages(reader, 14);
  const views = page.locator('[data-material-reader] .reader-heading-views button');
  await views.nth(1).click();
  await page.locator('[data-material-reader] .katex-display').waitFor();
  assert.equal(await page.locator('[data-material-reader] .katex').count(), 2);
  assert.equal(await page.locator('[data-material-reader] .katex-error').count(), 0);
  assert.equal(await page.locator('[data-material-reader] thead th').first().textContent(), '列名');
  await views.first().click();
  await waitForImages(reader, 14);
  assert.ok(assetRequests.some(request => request.version), 'Opening a second surface should revalidate the cached figures');
  assert.ok(assetRequests.every(request => request.paths.filter(p => p === 'figures/a b.png').length === 1));
  await views.nth(1).click();
  await writeFile(fixture.image, Buffer.from(fixture.replacement, 'base64'));
  await views.first().click();
  await waitForImages(reader, 17);
  assert.equal(await readFile(fixture.file, 'utf8'), html, 'The native source must remain untouched');
  assert.deepEqual(external, []);
  console.log('PASS original, text, deduplicated relative figures, replacement and isolation');

  // Use the same single-node reference and two live runs as a progress follow-up.
  await page.evaluate(id => {
    window.__ui.getState().setReaderNodeId(null);
    window.ask = (question, mentions) => window.__store.getState().addQuestion(question, {
      mentions, execution: { executionKind: 'codex', model: 'codex/codex/test' },
    });
    window.first = window.ask('把错误的显示改掉', [id]);
  }, fixture.id);
  await page.waitForFunction(() => window.runs.length === 1);
  const first = await page.evaluate(() => window.runs[0]);
  const context = request => request.codexHistory.items.flatMap(item => item.content?.map(c => c.text) ?? []).join('\n');
  assert.match(context(first), /U\+FFFD/);
  assert.match(context(first), /MathML/);
  assert.match(context(first), /列名/);
  assert.doesNotMatch(context(first), /;base64,/);
  const preview = await page.evaluate(async () => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const canvas = window.__projects.getState().activeId;
    const node = window.__store.getState().nodes.find(n => n.data.nodeNumber === 21);
    const tools = createCanvasNodeTools(canvas, node.id, '#20', []);
    return (await tools.execute('canvas_read_node', { nodeNumber: 20 })).htmlPreview;
  });
  assert.deepEqual(preview, { pages: 1, loadedPages: 1, headingsWithReplacementCharacters: 1,
    mathElements: 2, tables: 1, tablesWithHeaders: 1, imagesLoaded: 2, imagesPending: 0, imagesMissing: 6 });
  await page.evaluate(() => {
    const emit = item => window.emitAgentEvent({ runId: 'run-1', event: { type: 'activity', item: {
      status: 'completed', startedAt: Date.now(), endedAt: Date.now(), ...item,
    } } });
    emit({ id: 'a', kind: 'commentary', text: 'Earlier status' });
    emit({ id: 'b', kind: 'commentary', text: '表头已恢复，正在验证插图。' });
    emit({ id: 'c', kind: 'reasoning', text: 'Hidden reasoning' });
    emit({ id: 'd', kind: 'command', output: 'Private command output' });
  });
  await page.waitForFunction(() => window.__store.getState().nodes.find(n => n.data.nodeNumber === 21)?.data.agentActivity?.length === 4);
  await page.evaluate(() => {
    window.upstream = window.__store.getState().nodes.find(n => n.data.nodeNumber === 21).id;
    window.second = window.ask('现在做到哪一步了，为什么还没好', [window.upstream]);
  });
  await page.waitForFunction(() => window.runs.length === 2);
  const second = await page.evaluate(() => window.runs[1]);
  assert.equal(second.prompt, '现在做到哪一步了，为什么还没好');
  assert.match(context(second), /Node #21 is in progress/);
  assert.match(context(second), /表头已恢复，正在验证插图/);
  assert.doesNotMatch(context(second), /Earlier status|Hidden reasoning|Private command output|answer\.html|列名/);
  assert.equal(second.managedFileDirs, undefined);
  await page.evaluate(async () => {
    window.finish = (runId, text) => window.emitAgentEvent({ runId, event: { type: 'run_end', how: 'end', text } });
    window.finish('run-2', '正在验证插图');
    await window.second;
    window.emitAgentEvent({ runId: 'run-1', event: { type: 'question', id: 'approval', kind: 'confirm',
      title: 'Private approval details', message: 'Private arguments' } });
    window.check = window.ask('＃２１ 还在等什么？', []);
  });
  await page.waitForFunction(() => window.runs.length === 3);
  const waiting = await page.evaluate(() => window.runs[2]);
  assert.match(context(waiting), /Node #21 is waiting for user approval/);
  assert.doesNotMatch(context(waiting), /Private|Hidden reasoning|answer\.html/);
  await page.evaluate(async () => {
    window.finish('run-3', '等待授权');
    await window.check;
    window.unrelated = window.ask('一个无关的问题', []);
  });
  await page.waitForFunction(() => window.runs.length === 4);
  assert.doesNotMatch(context(await page.evaluate(() => window.runs[3])), /Node #21|表头已恢复|Private/);
  await page.evaluate(async () => {
    window.finish('run-4', '无关');
    await window.unrelated;
    window.emitAgentEvent({ runId: 'run-1', event: { type: 'question_answered', id: 'approval', outcome: 'cancelled' } });
    window.finish('run-1', '已经完成');
    await window.first;
    window.third = window.ask('结果是什么', [window.upstream]);
  });
  await page.waitForFunction(() => window.runs.length === 5);
  const third = await page.evaluate(() => window.runs[4]);
  assert.match(context(third), /已经完成/);
  assert.doesNotMatch(context(third), /in progress|正在验证插图/);
  await page.evaluate(async () => { window.finish('run-5', '完成'); await window.third; });
  console.log('PASS linked agent sees the latest public update, pending approval or final answer, with no details in unrelated requests');

  // A title repair should be picked up by mounted pages, file metadata and
  // the extracted text without re-importing or generating a new document.
  await page.evaluate(async id => {
    await window.__rf.setViewport({ x: 100, y: 100, zoom: 1 });
    window.__ui.getState().setReaderNodeId(id);
  }, fixture.id);
  await waitForImages(reader, 17);
  const fixed = html.replaceAll('�� Report', '中文标题');
  await writeFile(fixture.file, fixed);
  await page.waitForFunction(id => {
    const node = window.__store.getState().nodes.find(n => n.id === id);
    const surfaces = [...document.querySelectorAll('[data-html-pages]')].filter(el => el.dataset.htmlNode === id);
    return node?.data.attachments[0].extractedText.includes('中文标题') && surfaces.length >= 2 &&
      surfaces.every(surface => {
        const doc = surface.querySelector('iframe[data-html-loaded]')?.contentDocument;
        return doc?.querySelector('h1')?.textContent === '中文标题' && doc.images[0].naturalWidth === 17;
      });
  }, fixture.id);
  const changed = await page.evaluate(async id => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { agentFileContext } = await import('/src/lib/agents/node-file-context.ts');
    const canvas = window.__projects.getState().activeId;
    const tools = createCanvasNodeTools(canvas, window.upstream, '#20', []);
    const node = window.__store.getState().nodes.find(n => n.id === id);
    const att = node.data.attachments[0];
    const result = await tools.execute('canvas_read_node', { nodeNumber: 20 });
    const { note } = await agentFileContext(window.upstream, '#20', new Set(), false);
    return { current: result.revision === att.nodeFileRevision, warning: note.includes('U+FFFD'), preview: result.htmlPreview };
  }, fixture.id);
  assert.deepEqual(changed, { current: true, warning: false, preview: { ...preview, headingsWithReplacementCharacters: 0 } });
  assert.equal(await readFile(fixture.file, 'utf8'), fixed);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('PASS title-only save refreshes both open originals, the text and the agent preview at the new revision');

  // A client-rendered file has no content after script removal. Both surfaces
  // must wait for a click, even on refresh or a second copy of the same file.
  const app = `<!doctype html><html><head><title>Interactive</title></head><body>
    <div id="app"></div><noscript>Enable scripts</noscript>
    <script>
      const b = document.createElement('button');
      b.textContent = 'Open leads';
      const report = () => top.postMessage({ tag: 'preview-test', label: b.textContent }, '*');
      b.onclick = () => { b.textContent = '8 leads'; report(); };
      b.style.cssText = 'position:fixed;top:0;left:0;width:120px;height:60px';
      document.getElementById('app').append(b);
      report();
      const image = new Image();
      image.src = 'https://invalid.test/preview.png';
    </script></body></html>`;
  const node = page.locator('.react-flow__node[data-id="' + fixture.id + '"]');
  const panel = page.locator('[data-material-reader]');
  const start = '[data-html-run]', live = 'iframe[data-html-interactive]';
  // A sandboxed srcdoc may be rendered in a different process. The fixture
  // reports actual button clicks, without asking the host for DOM access.
  await page.evaluate(() => {
    window.addEventListener('message', event => {
      if (event.origin !== 'null' || event.data?.tag !== 'preview-test') return;
      const frame = [...document.querySelectorAll('iframe[data-html-interactive]')]
        .find(el => el.contentWindow?.[0] === event.source);
      if (frame) frame.dataset.testLabel = event.data.label;
    });
  });
  const exercise = async scope => {
    await scope.locator(start).click();
    const frame = scope.locator(live);
    await scope.locator(live + '[data-test-label="Open leads"]').waitFor();
    const hit = await frame.evaluate(el => {
      const guest = new DOMParser().parseFromString(el.srcdoc, 'text/html').querySelector('iframe');
      return { outer: el.getAttribute('sandbox'), inner: guest.getAttribute('sandbox'),
        scale: el.getBoundingClientRect().width / el.clientWidth };
    });
    assert.equal(hit.outer, 'allow-scripts');
    assert.equal(hit.inner, 'allow-scripts');
    await frame.click({ position: { x: 60 * hit.scale, y: 30 * hit.scale } });
    await scope.locator(live + '[data-test-label="8 leads"]').waitFor();
  };
  await writeFile(fixture.file, app);
  await panel.locator(start).waitFor();
  await node.locator(start).waitFor();
  assert.equal(await page.locator(live).count(), 0);
  assert.equal(await panel.locator('[data-reader-clip-toggle]').count(), 0);
  await exercise(panel);
  assert.equal(await node.locator(live).count(), 0);
  await panel.locator('[data-html-stop]').click();
  assert.equal(await panel.locator(live).count(), 0);
  await page.evaluate(async () => {
    window.__ui.getState().setReaderNodeId(null);
    // Clear the earlier agent selection before testing a click on another node.
    window.__store.getState().setSelectedNodeId(null);
    await window.__rf.setViewport({ x: 100, y: 100, zoom: .5 });
  });
  await exercise(node);
  await writeFile(fixture.file, app.replace('8 leads', '9 leads'));
  await node.locator(start).waitFor();
  assert.equal(await node.locator(live).count(), 0);
  await writeFile(fixture.file, fixed);
  await waitForImages('.react-flow__node iframe', 17);
  assert.equal(await node.locator(start).count(), 0);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('PASS isolated interactive HTML needs a separate click per surface and revision, and stops on return to static content');
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
