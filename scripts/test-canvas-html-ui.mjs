// Export through the application, then read the downloaded file in a fresh, offline browser.
// Run with node scripts/test-canvas-html-ui.mjs; --dark also checks the Chinese dark theme.
// Build with THOUGHTDAG_DISK_STORAGE=0 so --built can read the same IndexedDB fixture.
// Add --native on Windows to check the actual document converter and page colors.
// CHROME_PATH can select a Chromium installation.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Document, Paragraph, Packer, PageBreak, TextRun } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { createOfficeTestServer } from './fixtures/office-test-server.mjs';

const dark = process.argv.includes('--dark');
const native = process.argv.includes('--native');
const output = resolve(process.env.THOUGHTDAG_NODE_DISPLAY_EXPORT_REPORT ?? (dark ? 'local-tests/canvas-html-dark' : 'local-tests/canvas-html'));
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
await mkdir(output, { recursive: true });

const docx = text => Packer.toBase64String(new Document({ sections: [{ children: [
  new Paragraph({ children: [new TextRun({ text, bold: true, color: '8A3418' })] }),
  new Paragraph({ children: [new PageBreak(), new TextRun('Appendix')] }),
] }] }));
const original = 'Superseded document body';
const saved = 'The saved document revision.';
const pdf = await PDFDocument.create();
pdf.addPage([320, 220]).drawText('Static PDF page');
pdf.addPage([320, 220]).drawText('Second PDF page');
const pdfBytes = Buffer.from(await pdf.save()).toString('base64');
const attachments = [
  { id: 'document', name: 'Decision.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content: await docx(original), editedDocxContent: await docx(saved), editedText: saved, documentHtml: '<p>' + original + '</p>' },
  { id: 'empty', name: 'Empty.docx', type: 'text/plain', content: original, editedText: '', extractedText: original },
  { id: 'missing', name: 'Recovered.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content: '', editedDocxRevision: 'absent-vault-entry', editedText: 'Recovered saved text' },
  { id: 'pdf', name: 'Page.pdf', type: 'application/pdf', content: pdfBytes, extractedText: 'Static PDF page',
    pdfAnnotations: [{ id: 'saved-mark', kind: 'note', page: 1, rects: [[0.1, 0.2, 0.3, 0.05]], color: '#ffdd88', comment: 'Existing page annotation' },
      { id: 'passage', kind: 'highlight', page: 1, rects: [[0.1, 0.5, 0.3, 0.05]], color: '#d3ed9b', text: 'Marked PDF passage' }] },
  { id: 'image', name: 'Figure.png', type: 'image/png', content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jac8AAAAASUVORK5CYII=' },
  { id: 'html', name: 'Source.html', type: 'text/html', extractedText: 'Extracted text only',
    content: '<style>p { background: #ccbb99; padding: 30px; }</style><p contenteditable="true">A <strong>formatted</strong> paragraph.</p><form><input type="text"></form>' },
  { id: 'notebook', name: 'Figure.ipynb', type: 'application/x-ipynb+json', extractedText: 'Short model projection',
    content: JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'code', execution_count: 7, source: 'x = 2', outputs: [
      { output_type: 'stream', text: Array.from({ length: 120 }, (_, i) => 'Saved output line ' + i).join('\n') },
      { output_type: 'display_data', data: { 'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30"><circle cx="15" cy="15" r="12"/></svg>' } },
    ] }] }) },
].map(a => ({ ...a, size: a.content.length }));

const server = await createOfficeTestServer({ cacheDir: 'node_modules/.vite-canvas-html-content' + (dark ? '-dark' : ''),
  output, native });
let browser;
try {
  const appUrl = server.origin;
  browser = await chromium.launch({ executablePath, headless: true });
  const editor = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await editor.route('**/*', route => {
    const url = new URL(route.request().url());
    // The dark export must work with the web host's font fetches unavailable.
    if (dark && route.request().resourceType() === 'fetch' && /\.(?:woff2?|ttf)$/i.test(url.pathname)) return route.abort();
    if (native && (url.origin === server.assetOrigin
      || (url.origin === appUrl && url.pathname.startsWith('/api/office/')))) return route.continue();
    if (url.origin === new URL(appUrl).origin && url.pathname === '/export-test-image.png') {
      return route.fulfill({ contentType: 'image/png', body: Buffer.from(attachments.find(a => a.type === 'image/png').content, 'base64') });
    }
    if (url.origin === new URL(appUrl).origin && url.pathname === '/export-test-style.css') {
      return route.fulfill({ contentType: 'text/css',
        body: '.original-layout{height:3300px;display:flex;flex-direction:column;justify-content:space-between}.end-band{height:120px;background:#346b52}' });
    }
    if (url.pathname.startsWith('/api/') || url.origin !== new URL(appUrl).origin) return route.abort();
    return route.continue();
  });
  await editor.addInitScript(dark => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', dark ? 'zh' : 'en');
    localStorage.setItem('thoughtdag.lighting', dark ? 'dark' : 'light');
    localStorage.setItem('thoughtdag.paper', dark ? 'grid' : 'plain');
  }, dark);
  const app = await editor.newPage();
  app.setDefaultTimeout(25000);
  app.on('pageerror', error => console.error('Editor page error:', error.message));
  app.on('console', msg => {
    if (msg.type() === 'error' && msg.text().includes('HTML export failed')) console.error(msg.text());
  });
  await app.goto(appUrl, { waitUntil: 'commit' });
  try {
    await app.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf, undefined, { timeout: 120000 });
  } catch (error) {
    console.error('Editor startup failed', await app.locator('body').innerText());
    throw error;
  }
  await app.evaluate(async attachments => {
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    const { internNodes } = await import('/src/lib/attachment-vault.ts');
    const { renameProject, useProjects } = await import('/src/store/projects.ts');
    await renameProject(useProjects.getState().activeId, localStorage.getItem('thoughtdag.lang') === 'zh' ? '阅读示例 · 问答与材料' : 'Reading example');
    useUiStore.getState().setTutorialOpen(false);
    useUiStore.getState().setReleaseNotesOpen(false);
    function node(id, x, y, width, height, data) {
      return { id, type: 'thought', position: { x, y }, width, height, style: { width, height }, data: {
        question: '', response: '', responses: [], responseIndex: -1, isEditing: false, isLoading: false, isCollapsed: false,
        highlights: [], highlightMode: 'off', tokenCount: 0, attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], ...data,
      } };
    }
    const response = ['First paragraph about the finding.', 'Marked conclusion.', '- [ ] Review the source\n- [x] Gather the evidence',
      '| Metric | Value |\n| --- | ---: |\n| Total | 18 |', '$$\\frac{a}{b}$$',
      '```js\nconst result = 18;\n```', '```mermaid\nflowchart LR\n A[Inputs] --> B[Result]\n```',
      'Evidence. '.repeat(150) + 'End of the complete answer.',
      '![Embedded preview](' + location.origin + '/export-test-image.png)',
      '![Unavailable preview](https://example.invalid/unavailable.png)',
      '## Appendix', '### **Method** details', 'Offline appendix text.',
    ].join('\n\n');
    const question = 'Which finding matters?\n\n1. Disclosure\n1. 信息披露\n2. Ownership\n2. 所有权';
    const previousQuestion = 'Earlier question?\n\n3. Topic\n3. 主题';
    const previousResponse = 'Earlier version.\n\n1. First step\n1. Second step';
    const nodes = await internNodes([
      node('frame', -310, -180, 1060, 530, { stepKind: 'frame', question: 'Review group' }),
      node('qa', -280, -110, 360, 385, { displayName: 'Discussion', question,
        model: 'sample/writing-model', response, responses: [previousResponse, response], responseIndex: 1,
        promptVersions: ['previous', 'current'],
        promptGuidance: [{ id: 'guide', text: 'Include the sources.', attachments: [], receivedAt: new Date().toISOString(),
          target: { projectId: useProjects.getState().activeId, nodeId: 'qa', runId: 'run', versionKey: 'current' } }],
        questions: [previousQuestion, question], highlights: [{ id: 'mark', text: 'Marked conclusion.' },
          { id: 'prompt-mark', text: 'finding', source: 'question' }], highlightMode: 'tag',
        references: [{ title: 'Source document', url: 'https://example.org/source' }] }),
      node('docs', 220, -110, 480, 390, { stepKind: 'file', displayName: 'Evidence', attachments }),
      node('compact-display', -270, 330, 260, 100, { stepKind: 'markdown', displayName: 'Compact note', detailLevel: 'compact', question: 'Sample' }),
    ]);
    window.__store.getState().setNodes(nodes);
    window.__store.getState().setEdges([{ id: 'connection', source: 'docs', sourceHandle: 'ruler/mark/pdf/passage', target: 'qa',
      style: { stroke: '#258373', strokeWidth: 3, strokeDasharray: '7 3' }, data: { label: 'Source', isCrossLink: true } }]);
    await window.__rf.setViewport({ x: 425, y: 280, zoom: 1 });
  }, attachments);
  // Finish the initial fit after node measurement before requesting test cameras.
  await app.waitForFunction(ids => ids.every(id => window.__rf.getNodes().some(node =>
    node.id === id && node.measured?.width > 0 && node.measured?.height > 0)),
  ['frame', 'qa', 'docs', 'compact-display']);
  await app.evaluate(() => window.__rf.fitView({ duration: 0 }));
  // Run the same resolver and projection checks on the rendered app and its offline file.
  const customFunctions = dark || process.argv.includes('--built');
  if (customFunctions) await app.evaluate(async () => {
    const { useCanvasTypographyPreferences } = await import('/src/lib/canvas-typography-preferences.ts');
    useCanvasTypographyPreferences.getState().commitDocument(current => ({ ...current, overrides: {
      edgeStroke: { kind: 'floor', base: 3, threshold: .5 }, edgeHit: { kind: 'expression', source: '42' },
      edgeLabel: { kind: 'expression', source: '17' }, edgeOrder: { kind: 'expression', source: '11' },
      body: { kind: 'expression', source: '16*min(z,1)^0.6' }, summary: { kind: 'expression', source: '12' },
      compact: { kind: 'expression', source: '8 + 3 * z' },
    } }));
  });
  async function checkFunctions(surface, zoom, selected = false) {
    const actual = await surface.locator('[data-graph-edge=connection]').evaluate(group => {
      const path = group.querySelector('.react-flow__edge-path');
      const scale = path.getScreenCTM().a;
      const screen = element => {
        const computed = getComputedStyle(element).strokeWidth;
        const typed = element.computedStyleMap().get('stroke-width');
        const value = typed?.to ? typed.to('px').value : parseFloat(computed);
        if (!Number.isFinite(value)) throw new Error('Unresolved stroke ' + computed + ' on ' + element.outerHTML.slice(0, 240));
        return value * scale;
      };
      const flow = group.closest('.react-flow'), style = getComputedStyle(flow);
      const compact = flow.querySelector('[data-id="compact-display"] .node-overview-name');
      // Restoring the legacy multi-file fixture moves the PDF to its own
      // node. The passage ID remains stable in both the app and the export.
      const passage = flow.querySelector('[data-overview-ruler-mark="ruler/mark/pdf/passage"][data-ruler-kind="highlight"]');
      const weight = Number(style.getPropertyValue('--reading-divider-width'));
      return { stroke: screen(path), hit: screen(group.querySelector('.react-flow__edge-interaction')),
        ruler: passage.getBoundingClientRect().height,
        reading: Number(style.getPropertyValue('--canvas-conversation-scale')) * scale * 16,
        divider: weight * Number(style.getPropertyValue('--canvas-conversation-divider')),
        summaryRule: weight * Number(style.getPropertyValue('--canvas-summary-divider')),
        ...(compact && { compact: parseFloat(getComputedStyle(compact).fontSize) * compact.currentCSSZoom * scale }) };
    });
    const stroke = customFunctions ? 3 * Math.max(.5, zoom) : 2.5 * zoom;
    const reading = Math.min(1, zoom) ** (customFunctions ? .6 : 1);
    const summaryRule = (dark ? .5 : .7) * Math.min(8 / 7, Math.max(6 / 7, zoom ** .2));
    // Independent measurements for the default two-digit drawing in this fixture.
    const rulerScale = 1 / Math.min(1, Math.max(.22, zoom));
    const rulerHeight = zoom <= .22 ? 3.45 * zoom : stroke * (zoom <= .32 ? 1 : 1.04);
    const expected = { stroke: stroke * (selected ? 1 : 3 / 2.5), hit: customFunctions ? 42 : Math.max(20 * zoom, 14),
      ruler: rulerHeight * .6 * rulerScale, reading: 16 * reading, summaryRule, divider: summaryRule / Math.max(.32, reading),
      compact: customFunctions ? 8 + 3 * zoom : 10.5 * Math.min(1, zoom / .22) };
    for (const key of Object.keys(actual)) assert.ok(Math.abs(actual[key] - expected[key]) < .09,
      `${key} at ${zoom}×: ${actual[key]} vs ${expected[key]}`);
  }
  for (const z of [.04, .22, .32, .499, .5, .501, .6, .7, 1, 2, 1]) {
    await app.evaluate(z => window.__rf.setViewport({ x: 425, y: 280, zoom: z }, { duration: 0 }), z);
    try {
      await app.waitForFunction(z => Number(getComputedStyle(document.querySelector('.react-flow')).getPropertyValue('--tdag-zoom')) === z
        && !document.querySelector('[data-reading-zoom-pending]'), z);
    } catch (error) {
      console.error('Canvas HTML zoom did not settle', JSON.stringify(await app.evaluate(requestedZoom => {
        const canvas = document.querySelector('.react-flow'), viewport = document.querySelector('.react-flow__viewport');
        return { requestedZoom, camera: window.__rf?.getViewport(),
          cssZoom: canvas && getComputedStyle(canvas).getPropertyValue('--tdag-zoom'),
          readingScale: canvas && getComputedStyle(canvas).getPropertyValue('--canvas-conversation-scale'),
          transform: viewport && getComputedStyle(viewport).transform,
          pending: canvas?.hasAttribute('data-reading-zoom-pending'),
          nodeIds: window.__rf?.getNodes().map(node => node.id),
        };
      }, z)));
      throw error;
    }
    await checkFunctions(app, z);
  }
  const conversationPalette = async surface => surface.locator('.react-flow__node[data-id="qa"] .conversation-node').evaluate(node => {
    const colors = target => {
      const style = getComputedStyle(target);
      return [style.backgroundColor, style.color];
    };
    return { card: colors(node), question: colors(node.querySelector('.conversation-user-message')),
      answer: colors(node.querySelector('[data-conversation-answer]')), scheme: getComputedStyle(document.documentElement).colorScheme };
  });
  const exportedPalette = await conversationPalette(app);
  assert.equal(exportedPalette.scheme, dark ? 'dark' : 'light');
  assert.notEqual(exportedPalette.question[0], exportedPalette.card[0], 'The user bubble retains its own speaker color');
  await app.evaluate(() => {
    const store = window.__store.getState();
    store.setEdges(store.edges.map(edge => ({ ...edge, selected: true, interactionWidth: 36 })));
  });
  await app.waitForFunction(() => document.querySelector('[data-edge-hit-base="36"]'));
  const explicit = await app.locator('[data-graph-edge=connection]').evaluate(group => [
    group.querySelector('.react-flow__edge-path'), group.querySelector('.react-flow__edge-interaction'),
  ].map(path => path.computedStyleMap().get('stroke-width').to('px').value * path.getScreenCTM().a));
  assert.deepEqual(explicit, [customFunctions ? 3 : 2.5, 36]);
  await app.evaluate(() => {
    const store = window.__store.getState();
    store.setEdges(store.edges.map(edge => ({ ...edge, selected: false, interactionWidth: undefined })));
  });
  await app.evaluate(() => window.__contextInspection.getState().trace('qa', 'connection'));
  await app.locator('[data-context-edge-active=true]').waitFor();
  await checkFunctions(app, 1, true);
  await app.evaluate(() => window.__contextInspection.getState().close());
  async function downloadFromMenu(exporter, archive) {
    await exporter.locator('[data-toolbar-more]').click();
    const exportButton = exporter.locator('[data-menu-export-html]');
    assert.match(await exportButton.innerText(), /\.html/i);
    const [download] = await Promise.all([exporter.waitForEvent('download', { timeout: 90000 }), exportButton.click()])
      .catch(async error => {
        await exporter.screenshot({ path: resolve(output, 'export-failure.png') });
        throw error;
      });
    assert.match(download.suggestedFilename(), /\.html$/i);
    await download.saveAs(archive);
  }
  const authoring = '[data-settings-entry], [data-layout-entry], [data-edit-question], [data-edit-response], [data-edit-submit], [data-office-save], [data-office-open], [data-office-frame]';
  await app.locator('[data-settings-entry]').waitFor();
  await app.locator('.react-flow__node[data-id="qa"] [data-edit-question]').waitFor({ state: 'attached' });
  const productionArchive = resolve(output, 'canvas-production.html');
  if (process.argv.includes('--built')) {
    // Keep the origin and its real IndexedDB fixture. Only the document and
    // application assets switch to the production files, with no dev imports.
    const dist = resolve(process.env.THOUGHTDAG_TEST_BUILD_DIR ?? 'dist');
    assert.ok(existsSync(resolve(dist, 'index.html')), 'Build the production app first');
    console.log('Opening the production build with the saved fixture');
    await app.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
    const exporter = await editor.newPage();
    exporter.setDefaultTimeout(45000);
    exporter.on('pageerror', error => console.error('Production page error:', error.message));
    await exporter.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(appUrl).origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/export-test-')) return route.fallback();
      const file = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(dist + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ path: file });
    });
    await exporter.goto(appUrl);
    // Restoring an old multi-file card splits it into several cards. The
    // fitted overview shows their titles, so zoom in before reading a preview.
    const discussionNode = exporter.locator('.react-flow__node[data-id="qa"]');
    await discussionNode.hover({ trial: true });
    const fitted = await exporter.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
    if (fitted < 1) {
      const { x, y } = await discussionNode.boundingBox();
      await exporter.locator('.react-flow__pane').dispatchEvent('wheel', {
        ctrlKey: true, deltaMode: 0, clientX: x, clientY: y,
        deltaY: -Math.log2(1 / fitted) / (process.platform === 'darwin' ? .02 : .002),
      });
    }
    const workspace = exporter.locator('[data-office-document="document"]');
    if (!native) {
      const preview = workspace.locator('[data-office-text-preview]');
      await preview.waitFor();
      assert.equal(await preview.textContent(), saved, 'Reading must display the saved revision rather than the original text');
    }
    await workspace.locator('[data-office-open]').click();
    if (native) await exporter.locator('[data-office-document="document"][data-office-ready="true"]').waitFor();
    else await workspace.locator('[data-office-retry]').waitFor();
    await exporter.evaluate(() => document.fonts.ready);
    await exporter.mouse.move(8, 380);
    await exporter.screenshot({ path: resolve(output, 'canvas-production-original.png'), animations: 'disabled' });
    await downloadFromMenu(exporter, productionArchive);
    await exporter.close();
    console.log('PASS download from the production build');
  }
  console.log('Checking the HTML export from the More menu');
  const archive = resolve(output, 'canvas.html');
  await downloadFromMenu(app, archive);
  await app.locator('[data-settings-entry]').waitFor();
  assert.equal(await app.locator('.react-flow__node[data-id="qa"] [data-edit-question]').count(), 1);
  assert.doesNotMatch(await readFile(archive, 'utf8'), /Superseded document body/);
  const secondary = resolve(output, 'reading.html');
  const dockArchive = resolve(output, 'input-dock.html');
  await app.evaluate(async () => {
    const { useConnectionLayoutPreferences } = await import('/src/lib/connection-layout-preferences.ts');
    useConnectionLayoutPreferences.getState().setSettings({ enabled: true, layout: 'dock' });
  });
  const sourceRow = '.react-flow__node[data-id="qa"] [data-connection-layout="dock"] [data-input-source-id="docs"] .input-source-name';
  await app.locator(sourceRow).first().waitFor();
  const sourceName = await app.locator(sourceRow).first().textContent();
  await downloadFromMenu(app, dockArchive);
  // Approaching .36 from below keeps the compact view until .4. The offline
  // file needs the same history, plus content that was never on screen.
  const compactArchive = resolve(output, 'automatic-compact.html');
  for (const zoom of [.22, .36]) {
    await app.evaluate(zoom => window.__rf.setViewport({ x: 425, y: 280, zoom }, { duration: 0 }), zoom);
    await app.locator('.react-flow__node[data-id="qa"] [data-node-detail-level="compact"]').waitFor();
  }
  await downloadFromMenu(app, compactArchive);
  const summaryArchive = resolve(output, 'fixed-summary.html');
  await app.evaluate(() => window.__ui.getState().setCanvasDetail('summary'));
  await app.locator('.react-flow__node[data-id="qa"] [data-node-detail-level="summary"]').waitFor();
  await app.evaluate(() => window.__rf.setViewport({ x: 3600, y: 280, zoom: 1 }, { duration: 0 }));
  await app.waitForFunction(() => document.querySelector('.react-flow__node[data-id="docs"]')?.getBoundingClientRect().left > innerWidth);
  await downloadFromMenu(app, summaryArchive);
  await app.evaluate(() => window.__ui.getState().setCanvasDetail('auto'));
  await app.evaluate(async () => {
    const { useConnectionLayoutPreferences } = await import('/src/lib/connection-layout-preferences.ts');
    const { createProject } = await import('/src/store/projects.ts');
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const template = window.__store.getState().nodes.find(n => n.id === 'qa');
    const blank = { ...template, position: { x: 20, y: 40 }, width: 470, height: 290, style: { width: 470, height: 290 },
      data: { question: '', response: '', responses: [], responseIndex: -1, isEditing: false, isLoading: false,
        isCollapsed: false, highlights: [], highlightMode: 'off', tokenCount: 0, attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [] } };
    const node = (id, x, y, data) => ({ ...blank, id, position: { x, y }, data: { ...blank.data, ...data } });
    const evidence = node('evidence', 20, 40, { displayName: '提取要点', question: '提取要点', response: '列出材料中的**关键证据**。', responses: ['列出材料中的**关键证据**。'], responseIndex: 0, detailLevel: 'full' });
    const reviewer = node('reviewer', 580, 40, { displayName: '人工复核', question: '核对表格与原文。', detailLevel: 'summary' });
    const link = node('link', 580, 440, { stepKind: 'link', linkUrl: 'https://example.org/article', linkTitle: '原文快照',
      linkSnapshotHtml: '<link rel="stylesheet" href="' + location.origin + '/export-test-style.css"><article class="original-layout"><p>网页中的<strong>原始段落</strong>。</p><div class="end-band"></div></article>', question: '网页中的原始段落。',
      highlights: [{ id: 'quote', text: '网页中的原始段落。' }] });
    const note = node('offscreen-note', 4200, 40, { stepKind: 'markdown', displayName: '远处的笔记', detailLevel: 'full',
      question: ['# 记录', Array(18).fill('- 事项').join('\n'), '## 数据',
        '| 名称 | 数量 |\n| --- | ---: |\n| 已复核 | 42 |', '补充说明。'.repeat(500)].join('\n\n') });
    note.width = 240;
    const section = overviewRulerMarks(note.data).find(mark => mark.chapter?.kind === 'section');
    const legacy = node('offscreen-document', 4900, 40, { stepKind: 'file', detailLevel: 'full', attachments: [
      { id: 'legacy-text', name: 'Legacy.docx', type: 'text/plain', size: 15, content: '', editedText: 'Saved legacy document text' },
    ] });
    legacy.width = 1040;
    const distantReview = node('offscreen-review', 6100, 40, { question: '复核远处的笔记', detailLevel: 'compact' });
    useConnectionLayoutPreferences.getState().setSettings({ enabled: false });
    await createProject('阅读示例');
    // The canvas centers the newest node. Keep that target in the visible group
    // so the export consistently exercises both distant materials.
    window.__store.getState().setNodes([reviewer, link, note, legacy, distantReview, evidence]);
    window.__store.getState().setEdges([
      { id: 'review', source: evidence.id, target: reviewer.id, data: { label: '复核' } },
      { id: 'source', source: link.id, target: reviewer.id }, { id: 'notes', source: reviewer.id, target: note.id },
      { id: 'distant-source', source: note.id, sourceHandle: section.id, target: distantReview.id, data: { label: '远处的连线', isAssociation: true } },
    ]);
    await window.__rf.setViewport({ x: 36, y: 36, zoom: 1 });
  });
  await app.locator('.react-flow__node[data-id="evidence"]').waitFor();
  // Measure a wrapped section once, then export after both endpoints leave the
  // viewport. Its live reading position differs from its source-text fraction.
  const remoteTick = '.react-flow__node[data-id="offscreen-note"] [data-ruler-kind="section"]';
  await app.evaluate(() => window.__rf.setViewport({ x: -4010, y: 30, zoom: 1 }));
  await app.waitForFunction(selector => {
    const tick = document.querySelector(selector);
    const path = document.querySelector('.react-flow__edge[data-id="distant-source"] .react-flow__edge-path');
    const pane = tick?.closest('.react-flow__node')?.querySelector('[data-content-body]');
    const heading = pane?.querySelector('h2');
    if (!tick || !path || !heading) return false;
    // At 100% the ruler projects the wrapped heading into the scrollable
    // reading area. Its distance from the top depends on the column width.
    const range = document.createRange();
    range.selectNodeContents(heading);
    const text = range.getBoundingClientRect();
    const top = pane.getBoundingClientRect().top + pane.clientTop;
    const expected = top + (text.top + text.height / 2 - top + pane.scrollTop) * pane.clientHeight / pane.scrollHeight;
    const box = tick.getBoundingClientRect(), port = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    return text.height > 0 && Math.abs(box.top + box.height / 2 - expected) < .5
      && Math.hypot(box.right - port.x, box.top + box.height / 2 - port.y) < .5;
  }, remoteTick);
  const positionOnRail = el => {
    const tick = el.getBoundingClientRect(), rail = el.parentElement.getBoundingClientRect();
    return (tick.top + tick.height / 2 - rail.top) / rail.height;
  };
  const liveSectionPosition = await app.locator(remoteTick).evaluate(positionOnRail);
  await app.evaluate(() => window.__rf.setViewport({ x: 36, y: 36, zoom: 1 }));
  await app.waitForFunction(() => ['offscreen-note', 'offscreen-document', 'offscreen-review'].every(id =>
    document.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect().left > innerWidth));
  assert.ok(await app.locator('.react-flow__edge[data-id="distant-source"] .react-flow__edge-path')
    .evaluate(el => el.getBoundingClientRect().left > innerWidth));
  await app.locator('[data-toolbar-more]').click();
  await app.evaluate(() => window.__contextInspection.getState().trace('reviewer', 'review'));
  await app.locator('[data-context-edge-id="review"]').waitFor({ state: 'attached' });
  const [readingDownload] = await Promise.all([app.waitForEvent('download'), app.locator('[data-menu-export-html]').click()]);
  await readingDownload.saveAs(secondary);
  await editor.close();
  console.log('PASS app export and vaulted document revisions');

  const offline = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true,
    colorScheme: dark ? 'light' : 'dark', serviceWorkers: 'block' });
  const page = await offline.newPage();
  const errors = [], externalRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/i.test(request.url())) externalRequests.push(request.url()); });
  await page.goto(pathToFileURL(archive).href);
  await page.evaluate(() => document.fonts.ready);
  await checkFunctions(page, 1);
  await page.screenshot({ path: resolve(output, 'canvas.png') });
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const panel = page.locator('[data-offline-reader]');
  const reader = panel.locator('[data-export-reading-body]');
  const closeReader = async () => {
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  };
  const read = async node => {
    await node.focus();
    await page.keyboard.press('Enter');
    await panel.waitFor();
  };
  const editable = 'input:not(:disabled):not([inert]),textarea:not(:disabled):not([inert]),select:not(:disabled):not([inert]),[contenteditable="true"]:not([inert]),form,[draggable="true"]';
  const templatesWithAuthoring = () => page.evaluate(selector => Array.from(document.querySelectorAll('template'))
    .filter(template => template.content.querySelector(selector))
    .map(template => template.dataset.readingNode ?? template.dataset.readingDock ?? template.dataset.readingDetails), authoring);
  assert.equal(await page.locator('html').getAttribute('lang'), dark ? 'zh-CN' : 'en');
  assert.equal(await page.locator('html').getAttribute('data-theme'), dark ? 'dark' : 'light');
  assert.equal(await page.locator('html').getAttribute('data-paper'), dark ? 'grid' : 'plain');
  assert.deepEqual(await conversationPalette(page), exportedPalette, 'The exported theme wins on an opposite-lighting reader device');
  const discussion = card('qa'), files = card('docs');
  assert.equal(await page.locator(authoring).count(), 0);
  assert.deepEqual(await templatesWithAuthoring(), []);
  assert.equal(await page.locator('.react-flow__node[data-id]').count(), 4);
  assert.equal(await card('frame').locator('[data-frame-node]').count(), 1);
  assert.ok(await discussion.locator('[data-conversation-answer]').getByText(/End of the complete answer/).count());
  const edge = page.locator('.react-flow__edge[data-id="connection"] .react-flow__edge-path');
  assert.equal(await edge.evaluate(el => getComputedStyle(el).stroke), 'rgb(37, 131, 115)');
  assert.equal((await edge.evaluate(el => getComputedStyle(el).strokeDasharray)).replaceAll('px', '').replaceAll(',', ''), '7 3');
  const geometry = node => node.evaluate(el => [el.style.transform, el.offsetWidth, el.offsetHeight]);
  const before = await geometry(discussion);
  async function verifyFocusPanel() {
    const details = discussion.locator('[data-node-details]').first();
    await details.click();
    const focus = page.locator('[data-focus-panel][data-focus-node-id="qa"]');
    await focus.waitFor();
    assert.equal(await focus.locator('[data-reading-node-name]').textContent(), 'Discussion');
    assert.match(await focus.textContent(), /First paragraph about the finding/);
    const conversation = focus.locator('[data-focus-tab="conversation"]');
    const materials = focus.locator('[data-focus-tab="materials"]');
    assert.equal(await conversation.evaluate(el => el.tabIndex), 0);
    assert.equal(await materials.evaluate(el => el.tabIndex), -1);
    const tabColors = () => focus.locator('[data-focus-tab]').evaluateAll(tabs => tabs.map(tab => getComputedStyle(tab).color));
    const initialColors = await tabColors();
    assert.notEqual(initialColors[0], initialColors[1], 'Active and inactive offline tabs must be distinguishable');
    await conversation.press('End');
    assert.equal(await materials.getAttribute('aria-selected'), 'true');
    assert.deepEqual(await tabColors(), initialColors.reverse(), 'The selected style follows the active offline tab');
    assert.ok(await focus.locator('[data-node-info]').isVisible());
    assert.equal(await focus.getByRole('tabpanel').count(), 1);
    await conversation.click();
    assert.ok(await focus.locator('[data-conversation-split-answer]').isVisible());
    await page.keyboard.press('Escape');
    await focus.waitFor({ state: 'detached' });
    assert.ok(await details.evaluate(el => document.activeElement === el));
  }
  await verifyFocusPanel();
  const width = (await discussion.boundingBox()).width;
  await page.locator('.react-flow__controls-zoomin').click();
  assert.ok((await discussion.boundingBox()).width > width);
  await page.locator('.react-flow__controls-fitview').click();
  const zoomControl = page.locator('.react-flow__controls-zoomin');
  const hint = page.getByRole('tooltip');
  await zoomControl.hover();
  await hint.waitFor({ timeout: 3000 });
  assert.equal(await hint.innerText(), await zoomControl.getAttribute('aria-label'));
  assert.ok(await hint.evaluate(el => {
    const box = el.getBoundingClientRect();
    return getComputedStyle(el).position === 'fixed' && box.left >= 12 * Number(getComputedStyle(document.body).zoom) - 1;
  }), 'Offline controls use the app hint surface and viewport inset');
  await page.keyboard.press('Escape');
  await hint.waitFor({ state: 'detached' });
  await zoomControl.focus();
  await page.keyboard.press('Tab');
  await hint.waitFor({ timeout: 3000 });
  assert.equal(await hint.innerText(), await page.locator('.react-flow__controls-zoomout').getAttribute('aria-label'));
  await page.mouse.move(360, 250);
  await hint.waitFor({ state: 'detached' });
  const zoomCursor = () => zoomControl.evaluate(el => getComputedStyle(el).cursor);
  assert.equal(await zoomCursor(), 'pointer');
  await page.mouse.move(82, 135);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(132, 155, { steps: 5 });
  assert.equal(await zoomCursor(), 'grabbing');
  await page.mouse.up({ button: 'middle' });
  assert.equal(await zoomCursor(), 'pointer');
  assert.deepEqual(await geometry(discussion), before, 'Camera navigation leaves the saved node geometry intact');

  // Check the application's visible ruler and edge, using the exported mark ID.
  const pdfTick = files.locator('[data-overview-ruler-mark="ruler/mark/pdf/passage"]');
  assert.equal(await pdfTick.evaluate(el => getComputedStyle(el).backgroundColor),
    dark ? 'rgb(217, 168, 62)' : 'rgb(132, 99, 0)', 'A source-colored PDF highlight uses the export theme’s gold ruler tick');
  const exportCamera = page.locator('.react-flow[data-export-camera]');
  const exportZoom = () => exportCamera.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  const level = id => card(id).locator('[data-node-detail-level]').getAttribute('data-node-detail-level');
  const fittedZoom = await exportZoom();
  const fittedTick = await pdfTick.boundingBox();
  for (const targetZoom of [.16, .25, .32, .4, 1, 2, fittedZoom]) {
    await exportCamera.dispatchEvent('wheel', { ctrlKey: true, deltaMode: 0,
      clientX: fittedTick.x + fittedTick.width / 2, clientY: fittedTick.y + fittedTick.height / 2,
      deltaY: -Math.log2(targetZoom / await exportZoom()) / .002 });
    assert.ok(Math.abs(await exportZoom() - targetZoom) < .001);
    const expected = targetZoom <= .32 ? 'compact' : targetZoom === .4 ? 'summary' : 'full';
    assert.equal(await level('qa'), expected);
    assert.equal(await level('docs'), expected);
    assert.equal(await level('compact-display'), 'compact');
    assert.equal(await page.locator(authoring).count(), 0);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await checkFunctions(page, targetZoom);
    const ruler = await pdfTick.evaluate(el => {
      const tick = el.getBoundingClientRect(), host = el.closest('[data-overview-ruler]');
      const card = host.parentElement.getBoundingClientRect();
      const axis = tick.left + tick.width / 2;
      const path = document.querySelector('.react-flow__edge[data-id="connection"] .react-flow__edge-path');
      const tip = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
      return { width: tick.width, height: tick.height, offset: axis - card.right,
        edgeGap: Math.hypot(tick.right - tip.x, tick.top + tick.height / 2 - tip.y) };
    });
    assert.deepEqual(await pdfTick.evaluate(el => {
      const host = el.closest('[data-overview-ruler]');
      return [host.dataset.rulerStyle, host.hasAttribute('data-ruler-reading'), host.querySelectorAll('[data-ruler-lane]').length];
    }), ['number-line', false, 1]);
    const ticks = targetZoom <= .22, number = !ticks && targetZoom <= .32;
    const inkZoom = expected === 'full' ? targetZoom : Math.min(1, targetZoom / .22);
    const label = ticks ? 'ticks' : number ? 'number' : 'dash';
    assert.equal(await discussion.locator('[data-overview-ruler]').getAttribute('data-ruler-label'), label);
    const width = ticks ? 4.8 : number ? 5 : 15;
    const tip = ticks ? 6 : number ? 17 * 8 / 24 + 2.05 : 17 * 8 / 12 + 1 + 12 * .45;
    for (const [dimension, expected] of Object.entries({ width: width * inkZoom,
      offset: 10 * targetZoom + (tip - width / 2) * inkZoom })) {
      assert.ok(Math.abs(ruler[dimension] - expected) < .1,
        `Exported ruler ${dimension} at ${targetZoom}: ${JSON.stringify(ruler)}`);
    }
    for (const kind of ['chapter', 'section']) {
      const tick = discussion.locator(`[data-ruler-kind="${kind}"]`);
      // A close section can shorten the transparent chapter port. Measure
      // the visible digit itself when the chapter dash has been removed.
      const ink = number && kind === 'chapter' ? tick.locator('.ruler-number') : tick;
      const height = await ink.evaluate(el => el.getBoundingClientRect().height);
      const thickness = (kind === 'chapter' ? (ticks ? 2.85 * .42 : number ? 8 : .56)
        : (ticks ? 1.9 * .42 : .72)) * inkZoom;
      assert.ok(Math.abs(height - thickness) < .04, `Exported ${kind} at ${targetZoom}×: expected ${thickness}px, received ${height}px`);
    }
    assert.ok(ruler.edgeGap < 1, 'The exported reference edge starts at the right tip of its PDF tick: ' + ruler.edgeGap);
  }
  await pdfTick.click();
  const pdfInk = reader.locator('[data-pdf-mark="passage"]');
  await pdfInk.waitFor({ state: 'visible' });
  assert.equal(await reader.locator('[data-pdf-comment-pin="saved-mark"] svg').count(), 1);
  assert.ok(await pdfInk.evaluate(el => {
    const ink = el.getBoundingClientRect(), body = el.closest('[data-reader-body]').getBoundingClientRect();
    return ink.bottom > body.top && ink.top < body.bottom;
  }));
  await reader.locator('[data-pdf-comment-pin="saved-mark"]').click();
  const savedComment = reader.locator('[data-reading-pdf-note="saved-mark"]');
  assert.equal(await savedComment.textContent(), 'Existing page annotation');
  assert.ok(await savedComment.evaluate(el => {
    const note = el.getBoundingClientRect(), body = el.closest('[data-reader-body]').getBoundingClientRect();
    return note.bottom > body.top && note.top < body.bottom;
  }));
  await closeReader();
  assert.ok(await pdfTick.evaluate(el => el === document.activeElement));
  const turnTick = word => discussion.locator('[data-overview-ruler-mark][aria-label*="' + word + '"]');
  await turnTick('finding').press('Enter');
  assert.equal(await reader.locator('[data-reading-question] mark').textContent(), 'finding');
  const guidance = reader.locator('.conversation-question + .conversation-question');
  assert.equal(await guidance.textContent(), 'Include the sources.');
  assert.ok(await guidance.evaluate(el => el.getBoundingClientRect().top > el.previousElementSibling.getBoundingClientRect().bottom));
  assert.deepEqual(await reader.locator('[data-reading-answer] mark').allTextContents(), ['Marked conclusion.']);
  await closeReader();
  const answerTick = turnTick('Marked conclusion.');
  await answerTick.press('Enter');
  assert.equal(await reader.locator('[data-reading-answer] mark').textContent(), 'Marked conclusion.');
  await closeReader();
  const sectionTick = discussion.locator('[data-ruler-kind="section"]');
  await sectionTick.press('Enter');
  const sectionHeading = reader.locator('[data-reading-answer] h3[data-ruler-target]');
  assert.equal(await sectionHeading.textContent(), 'Method details');
  assert.equal(await sectionHeading.locator('mark').count(), 0, 'Section navigation preserves the authored heading formatting');
  assert.ok(await sectionHeading.evaluate(el => {
    const heading = el.getBoundingClientRect(), bounds = el.closest('[data-reader-body]').getBoundingClientRect();
    return heading.top >= bounds.top && heading.bottom <= bounds.bottom;
  }));
  await closeReader();

  async function verifyDockedReading() {
    await page.locator('[data-offline-reader][data-reader-docked]').waitFor();
    assert.equal(await panel.locator('[data-reader-expand], [data-reader-dock]').count(), 0);
  }
  await read(discussion);
  assert.deepEqual(await reader.locator('[data-reading-answer] input[type="checkbox"]').evaluateAll(
    boxes => boxes.map(box => [box.checked, box.disabled])), [[false, true], [true, true]]);
  await verifyDockedReading();
  assert.equal(await panel.locator(authoring).count(), 0);
  const listNumbers = list => {
    let next = list.start;
    return Array.from(list.children, item => {
      if (item.hasAttribute('value')) next = item.value;
      return next++;
    });
  };
  const lists = reader.locator('.conversation-question ol');
  assert.deepEqual(await discussion.locator('[data-conversation-question] ol').first().evaluate(listNumbers), [1, 1, 2, 2]);
  assert.deepEqual(await lists.nth(0).evaluate(listNumbers), [1, 1, 2, 2]);
  assert.deepEqual(await lists.nth(1).evaluate(listNumbers), [3, 3]);
  assert.deepEqual(await reader.locator('.conversation-answer ol').evaluate(listNumbers), [1, 2]);
  assert.equal(await reader.locator('table td').last().textContent(), '18');
  assert.equal(await reader.locator('.katex .katex-html').count(), 1);
  const fonts = await page.evaluate(async () => {
    const result = {};
    for (const family of ['KaTeX_Main', 'Inter Variable', 'JetBrains Mono Variable']) {
      const faces = await document.fonts.load('16px "' + family + '"', 'a');
      result[family] = faces.map(face => face.status);
    }
    return result;
  });
  assert.deepEqual(fonts, {
    KaTeX_Main: ['loaded'], 'Inter Variable': ['loaded'], 'JetBrains Mono Variable': ['loaded'],
  }, 'Each offline glyph has one working font face, without duplicate host sources');
  assert.ok(await reader.locator('code .hljs-keyword').count());
  const diagram = reader.locator('img.reading-diagram');
  await diagram.scrollIntoViewIfNeeded();
  await diagram.evaluate(el => el.decode());
  assert.match(await reader.textContent(), /End of the complete answer/);
  assert.match(await reader.textContent(), /Earlier version/);
  assert.match(await reader.textContent(), /Source document/);
  assert.match(await reader.getByAltText('Embedded preview').getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await reader.getByText('Unavailable preview', { exact: true }).getAttribute('href'), 'https://example.invalid/unavailable.png');
  const highlight = reader.locator('[data-reading-answer] mark');
  await highlight.dblclick();
  await page.keyboard.press('Delete');
  assert.equal(await highlight.textContent(), 'Marked conclusion.');
  await page.screenshot({ path: resolve(output, 'discussion.png') });
  assert.equal(await page.locator(editable).count(), 0);
  await closeReader();

  async function pagePixels(locator, color) {
    await locator.scrollIntoViewIfNeeded();
    return locator.evaluate(async (img, rgb) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const pen = canvas.getContext('2d');
      pen.drawImage(img, 0, 0);
      const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (let p = 0; p < data.length; p += 4) {
        if (data[p + 3] > 220 && rgb.every((channel, i) => Math.abs(data[p + i] - channel) < 25)) count++;
      }
      return count;
    }, color);
  }
  await read(files);
  await verifyDockedReading();
  const file = id => reader.locator('[data-reading-file="' + id + '"]');
  assert.equal(await panel.locator(authoring).count(), 0);
  assert.equal(await file('pdf').locator('.pdf-sheet img').count(), 2);
  assert.equal(await file('document').locator('.pdf-sheet img').count(), native ? 2 : 0);
  if (native) assert.ok(await pagePixels(file('document').locator('.pdf-sheet img').first(), [138, 52, 24]) > 15,
    'The native document page contains the saved run color');
  else assert.equal(await file('document').locator('strong').textContent(), saved, 'Static export retains saved rich text');
  assert.match(await file('document').textContent(), /The saved document revision/);
  assert.equal(await file('empty').count(), 1);
  assert.match(await file('missing').textContent(), /Recovered saved text/);
  assert.match(await file('pdf').textContent(), /Existing page annotation/);
  const figure = file('image').locator('img');
  await figure.scrollIntoViewIfNeeded();
  await figure.evaluate(img => img.decode());
  assert.equal(await file('html').locator('.document-page img').count(), 1);
  assert.ok(await pagePixels(file('html').locator('.document-page img'), [204, 187, 153]) > 300);
  assert.equal(await file('html').locator('strong').textContent(), 'formatted');
  const notebook = file('notebook').locator('[data-notebook]');
  assert.match(await notebook.textContent(), /Saved output line 65/);
  await notebook.locator('img').scrollIntoViewIfNeeded();
  await notebook.locator('img').evaluate(img => img.decode());
  assert.equal(await page.locator(editable).count(), 0);
  assert.equal(await page.locator('iframe, object, embed').count(), 0);
  await closeReader();
  await page.setViewportSize({ width: 390, height: 844 });
  await read(files);
  await panel.getByRole('dialog').waitFor();
  // Capture the settled reading surface. A mid-fade image exposes the canvas
  // through the document even when the final surface is fully opaque.
  await page.waitForFunction(() => {
    const layer = document.querySelector('[data-offline-reader]');
    return layer && getComputedStyle(layer).opacity === '1';
  });
  assert.equal(await panel.getByRole('dialog').evaluate(el => getComputedStyle(el).backgroundColor),
    exportedPalette.card[0], 'The mobile offline reader uses the exported card surface');
  assert.deepEqual(await panel.getByRole('dialog').evaluate(el => {
    const paint = getComputedStyle(el.parentElement, '::before');
    return [el.parentElement.dataset.scrim, paint.content !== 'none', paint.backdropFilter];
  }), ['viewport', true, dark ? 'blur(2.5px)' : 'none'], 'Offline scrims use the exported theme');
  assert.ok(await panel.locator('[data-material-reader-close]').isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: resolve(output, 'mobile-reader.png') });
  await panel.locator('[data-material-reader-close]').click();
  await panel.waitFor({ state: 'detached' });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(dockArchive).href);
  assert.equal(await page.locator(sourceRow).first().textContent(), sourceName);
  assert.equal(await page.locator(editable).count(), 0);
  await page.goto(pathToFileURL(compactArchive).href);
  assert.ok(Math.abs(await exportZoom() - .36) < .001);
  assert.equal(await level('qa'), 'compact');
  const compactDetails = discussion.locator('[data-node-details]').first();
  await compactDetails.click();
  await page.locator('[data-focus-panel]').waitFor();
  for (const [target, expected] of [[.38, 'compact'], [.4, 'summary'], [1, 'full']]) {
    await exportCamera.dispatchEvent('wheel', { ctrlKey: true, deltaY: -Math.log2(target / await exportZoom()) / .002 });
    assert.equal(await level('qa'), expected);
    assert.equal(await level('docs'), expected);
    assert.equal(await level('compact-display'), 'compact');
  }
  await page.keyboard.press('Escape');
  assert.ok(await compactDetails.evaluate(el => el === document.activeElement));
  assert.match(await discussion.locator('[data-conversation-answer]').textContent(), /End of the complete answer/);
  assert.match(await files.locator('[data-document-card="document"]').textContent(), /The saved document revision/);
  assert.equal(await page.locator(authoring).count(), 0);
  await page.goto(pathToFileURL(summaryArchive).href);
  assert.equal(await page.locator('[data-canvas-detail-trigger], [data-canvas-detail-panel]').count(), 0);
  for (const target of [.18, 1.6]) {
    await exportCamera.dispatchEvent('wheel', { ctrlKey: true, deltaY: -Math.log2(target / await exportZoom()) / .002 });
    assert.equal(await level('qa'), 'summary');
    assert.equal(await level('docs'), 'summary');
    assert.equal(await level('compact-display'), 'compact');
  }
  await read(discussion);
  assert.match(await reader.textContent(), /End of the complete answer/);
  await closeReader();
  console.log('PASS shared HTML follows automatic zoom, fixed global detail and individual node locks');
  await page.goto(pathToFileURL(secondary).href);
  const offlineFlow = page.locator('.react-flow[data-export-camera]');
  const association = offlineFlow.locator('.react-flow__edge[data-id="distant-source"]');
  await association.locator('.react-flow__edge-path').waitFor({ state: 'attached' });
  assert.equal(await association.locator('[data-edge-direction]').count(), 0, 'The exported association has no context arrow');
  const review = offlineFlow.locator('[data-graph-edge="review"][data-edge-purpose="continue"]');
  assert.equal(await review.locator('.react-flow__edge-path').count(), 1);
  assert.equal(await review.locator('[data-edge-direction="review"][data-edge-end="target"]').count(), 1);
  const exportedSection = page.locator(remoteTick);
  for (const [id, width] of [['offscreen-note', 240], ['offscreen-document', 1040]]) {
    assert.equal(await card(id).locator('.content-card').evaluate(el => el.offsetWidth), width,
      'An offscreen material keeps its saved width in the exported HTML');
  }
  assert.ok(Math.abs(await exportedSection.evaluate(positionOnRail) - liveSectionPosition) < .002,
    'An offscreen chapter port retains its measured reading position in the exported HTML');
  const exportedTipGap = await exportedSection.evaluate(el => {
    const tick = el.getBoundingClientRect();
    const path = document.querySelector('.react-flow__edge[data-id="distant-source"] .react-flow__edge-path');
    const tip = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    return Math.hypot(tick.right - tip.x, tick.top + tick.height / 2 - tip.y);
  });
  assert.ok(exportedTipGap < .5, 'The exported offscreen reference starts at the right tip of its section tick: ' + exportedTipGap);
  const remoteLabel = offlineFlow.locator('[data-edge-annotation]').filter({ hasText: '远处的连线' });
  const zoom = () => page.locator('.react-flow__viewport').evaluate(world => new DOMMatrix(getComputedStyle(world).transform).a);
  const initialLabel = await remoteLabel.boundingBox();
  const initialLabelScale = Math.min(await zoom(), 1);
  for (const target of [.15, .5, .6, 1, 2]) {
    await offlineFlow.dispatchEvent('wheel', { ctrlKey: true, deltaMode: 0, deltaY: -Math.log2(target / await zoom()) / .002 });
    assert.ok(Math.abs(await zoom() - target) < .001);
    const label = await remoteLabel.boundingBox();
    const labelScale = customFunctions ? 1 : Math.min(target, 1) / initialLabelScale;
    for (const dimension of ['width', 'height']) {
      assert.ok(Math.abs(label[dimension] - initialLabel[dimension] * labelScale) < .1,
        `A virtualized edge label follows the canvas up to its working ${dimension} at ${target * 100}%`);
    }
    const measurements = await page.locator('[data-type-surface="edge-order"][data-context-edge-id="review"]').evaluate(badge => {
      const rect = badge.getBoundingClientRect();
      const path = document.querySelector('.react-flow__edge[data-id="review"] .react-flow__edge-path');
      const matrix = path.getScreenCTM(), length = path.getTotalLength();
      const directed = document.querySelector('[data-graph-edge="source"] .react-flow__edge-path');
      const arrow = document.querySelector('[data-edge-direction="source"][data-edge-end="target"]');
      const tip = new DOMPoint().matrixTransform(arrow.getScreenCTM());
      const directedMatrix = directed.getScreenCTM(), directedLength = directed.getTotalLength();
      let distance = Infinity, arrowGap = Infinity;
      for (let i = 0; i <= 250; i++) {
        const point = directed.getPointAtLength(directedLength * (500 - i) / 500).matrixTransform(directedMatrix);
        arrowGap = Math.min(arrowGap, Math.hypot(point.x - tip.x, point.y - tip.y));
      }
      for (let i = 0; i <= 500; i++) {
        const point = path.getPointAtLength(length * i / 500).matrixTransform(matrix);
        distance = Math.min(distance, Math.hypot(point.x - rect.x - rect.width / 2, point.y - rect.y - rect.height / 2));
      }
      return { width: rect.width, distance, arrowGap, tolerance: directedLength * directedMatrix.a / 1000 + .1 };
    });
    const factor = customFunctions ? 11 / 12 : Math.min(1, target / .6);
    assert.ok(Math.abs(measurements.width - 22 * factor) < .2, 'Offline inspection badge follows its bounded scale');
    assert.ok(Math.abs(measurements.distance - 16 * factor) < 1, 'Offline inspection badge offset follows the same scale');
    assert.equal(await review.locator('[data-edge-direction="review"][data-edge-end="target"]').count(), 1);
    assert.ok(measurements.arrowGap < measurements.tolerance, 'The one-way arrow follows its exported route at each zoom');
  }
  await page.reload();
  const evidence = card('evidence'), reviewer = card('reviewer'), note = card('offscreen-note');
  assert.equal(await page.locator('.react-flow__node[data-id]').count(), 6);
  assert.match(await evidence.textContent(), /提取要点/);
  assert.match(await evidence.textContent(), /列出材料中的关键证据/);
  assert.match(await card('offscreen-document').locator('[data-document-card]').textContent(), /Saved legacy document text/);
  assert.equal(await evidence.locator('[data-node-detail-level]').getAttribute('data-node-detail-level'), 'full');
  assert.equal(await reviewer.locator('[data-node-detail-level]').getAttribute('data-node-detail-level'), 'summary');
  const remoteCompact = card('offscreen-review').locator('.node-overview-name');
  for (const target of [1, .22, 1]) {
    await exportCamera.dispatchEvent('wheel', { ctrlKey: true, deltaMode: 0, clientX: 300, clientY: 250,
      deltaY: -Math.log2(target / await exportZoom()) / .002 });
    const font = await remoteCompact.evaluate(el => parseFloat(getComputedStyle(el).fontSize) * el.currentCSSZoom);
    assert.ok(Math.abs(font * target - (customFunctions ? 8 + 3 * target : 10.5)) < .15,
      'The statically rendered compact title follows export zoom');
  }
  await read(evidence);
  assert.equal(await reader.locator('strong').textContent(), '关键证据');
  await closeReader();
  await read(note);
  assert.equal(await reader.locator('table td').last().textContent(), '42');
  await closeReader();
  await read(card('link'));
  assert.equal(await reader.locator('[data-reading-primary] strong').textContent(), '原始段落');
  assert.equal((await reader.locator('[data-reading-primary] mark').allTextContents()).join(''), '网页中的原始段落。');
  const slices = reader.locator('.document-page img');
  assert.equal(await slices.count(), 3);
  assert.ok(await pagePixels(slices.last(), [52, 107, 82]) > 300);
  await closeReader();

  if (process.argv.includes('--built')) {
    await page.goto(pathToFileURL(productionArchive).href);
    await page.evaluate(() => document.fonts.ready);
    await checkFunctions(page, await zoom());
    await page.screenshot({ path: resolve(output, 'canvas-production.png'), animations: 'disabled' });
    assert.equal(await page.locator(authoring).count(), 0);
    assert.deepEqual(await templatesWithAuthoring(), []);
    const emptyPage = page.locator('[data-document-card="empty"] [data-document-rich-body="empty"]');
    assert.equal(await emptyPage.textContent(), '');
    assert.equal(await emptyPage.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    // The production export starts at the saved camera. Pan back to the
    // discussion before exercising the header button with a real click.
    const origin = await discussion.boundingBox();
    await exportCamera.dispatchEvent('wheel', { deltaX: origin.x - 150, deltaY: origin.y - 180 });
    await verifyFocusPanel();
    await read(discussion);
    await verifyDockedReading();
    assert.match(await reader.textContent(), /End of the complete answer/);
    assert.equal(await reader.locator('.katex .katex-html').count(), 1);
    assert.equal(await reader.locator('img.reading-diagram').count(), 1);
    await closeReader();
    for (const id of ['document', 'pdf']) {
      // Restoring an older graph can split one multi-file node into individual file cards.
      const owner = await page.evaluate(attachment => [...document.querySelectorAll('template[data-reading-node]')]
        .find(template => template.content.querySelector('[data-reading-file="' + attachment + '"]'))?.dataset.readingNode, id);
      assert.ok(owner);
      await read(card(owner));
      assert.equal(await file(id).locator('.pdf-sheet img').count(), id === 'pdf' || native ? 2 : 0);
      if (id === 'document') assert.match(await file(id).textContent(), /The saved document revision/);
      await closeReader();
    }
    assert.equal(await page.locator(editable).count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await read(discussion);
    await panel.getByRole('dialog').waitFor();
    assert.match(await reader.textContent(), /End of the complete answer/);
    await closeReader();
    console.log('PASS production HTML in a fresh offline browser');
  }
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(errors, []);
  console.log('PASS native canvas navigation, saved attachments, rich content, versions, ordered lists and immutable annotation links');
  console.log('PASS distant notes, saved answers, web snapshots, read-only input docks and phone layouts without the network');
} finally {
  await browser?.close();
  await server.close();
}
