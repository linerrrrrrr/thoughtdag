// Verify explicit chapter drafts and mocked AI without touching saved canvases or an AI service.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const storage = await fetch(new URL('/__thoughtdag_storage', appUrl), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.ok) {
  const service = await storage.json().catch(() => null);
  assert.notEqual(service?.service, 'thoughtdag-local-storage', 'Run the test server with THOUGHTDAG_DISK_STORAGE=0.');
}
const executablePath = process.env.CHROME_PATH ?? [
  '/usr/bin/chromium', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = 'local-tests/document-outline';
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl, {
  executablePath, viewport: { width: 1500, height: 1020 }, locale: 'zh-CN', reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.setDefaultNavigationTimeout(60000);
const errors = [], requests = [];
const logicalParts = [
  '连日降雨后，居民开始记录街道积水与出行变化。' + Array.from({ length: 10 }, (_, index) =>
    `第${index + 1}份记录分别写明观察时间、路段和水位，并保留现场描述与照片之间的对应关系。`).join(''),
  '现场记录显示，不同路段的排水表现存在差异。' + Array.from({ length: 10 }, (_, index) =>
    `第${index + 1}组比较同时检查降雨量、观测时段和道路条件，不把一次观察直接推广为长期结论。`).join(''),
  '下一步应先核对争议记录，再决定改造顺序。' + Array.from({ length: 10 }, (_, index) =>
    `第${index + 1}项安排注明负责人员、复核时间与资料出处，并让后续观察检验现有解释是否成立。`).join(''),
];
const logicalBody = logicalParts.join('');
const logicalStarts = [0, logicalParts[0].length, logicalParts[0].length + logicalParts[1].length];
const logicalItems = [
  { title: '研究过程', depth: 1, offset: 0 }, { title: '问题提出', depth: 2, offset: 0 },
  { title: '证据分析', depth: 2, offset: logicalStarts[1] }, { title: '行动建议', depth: 1, offset: logicalStarts[2] },
];
const logicalRequests = [];
let mock = 'valid';
let held = [];
let onHeld;
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', async route => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/models') return route.fulfill({ json: {
    models: [{ id: 'chapter-ui-fixture', name: 'Fixture model', provider: 'fixture', vision: false }], default: 'chapter-ui-fixture',
  } });
  if (url.pathname === '/api/claude') {
    const payload = route.request().postDataJSON();
    assert.match(payload.messages[0].content, /Identify actual chapter/);
    const body = JSON.parse(payload.messages.at(-1).content);
    requests.push(body);
    if (mock === 'logical') {
      assert.match(payload.messages[0].content, /source-grounded structure/);
      logicalRequests.push(body);
      for (const block of body.blocks) assert.equal(block.text, logicalBody.slice(block.startOffset, block.startOffset + block.text.length));
      const boundaries = body.blocks.flatMap(block => block.boundaries);
      const items = logicalItems.flatMap(item => {
        const boundary = boundaries.find(boundary => boundary.offset === item.offset);
        return boundary ? [{ startBoundaryId: boundary.id, title: item.title, depth: item.depth, kind: 'logical', confidence: .96 }] : [];
      });
      return route.fulfill({ json: { text: JSON.stringify({ items, complete: true }), model: 'chapter-ui-fixture' } });
    }
    const chapters = body.blocks.flatMap(block => {
      if (block.text === 'Chapter One' || block.text === 'Chapter Two') return [{ startBlockId: block.id, title: block.text, depth: 1, confidence: .96 }];
      if (block.text === '1.1 Evidence') return [{ startBlockId: block.id, title: block.text, depth: 2, confidence: .91 }];
      return [];
    });
    if (mock === 'hold') await new Promise(resolve => { held.push(resolve); onHeld?.(); });
    const text = mock === 'invalid' ? '{"complete":true,"chapters":[{"startBlockId":"invented","title":"Invented","depth":1,"confidence":1}]}'
      : JSON.stringify({ complete: true, chapters });
    return route.fulfill({ json: { text, model: 'chapter-ui-fixture' } }).catch(() => {});
  }
  return route.fulfill({ json: { providers: [], models: [], topics: [], sessions: [] } });
});
await context.route('https://api.github.com/**', route => route.fulfill({ json: {} }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
page.on('pageerror', error => errors.push(error.message));

const pdf = await PDFDocument.create();
const sheet = pdf.addPage([420, 560]);
const lines = ['Chapter One', 'A document without native bookmarks.', '1.1 Evidence', 'Evidence belongs to chapter one.', 'Chapter Two', 'This paragraph belongs to chapter two.'];
lines.forEach((text, index) => sheet.drawText(text, { x: 25, y: 510 - index * 48, size: 13 }));
const content = Buffer.from(await pdf.save()).toString('base64');
const card = () => page.locator('.react-flow__node[data-id="outline-file"]');
const trigger = () => card().locator('[data-document-chapters]');
const manager = () => page.locator('[data-document-chapter-manager]');
const dialog = () => manager().getByRole('dialog');
const rows = () => manager().locator('[data-document-chapter-row]');
const title = () => manager().locator('[data-document-chapter-title]');
const structure = () => manager().locator('[data-document-structure-preview]');
const saved = () => page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'outline-file').data.attachments[0].documentOutline);
// Read the same references used by a ruler wire, independently of preview density and visibility.
const references = () => page.evaluate(async () => {
  const { overviewRulerMarks, rulerChapterExcerpt } = await import('/src/lib/overview-ruler.ts');
  const data = window.__store.getState().nodes.find(node => node.id === 'outline-file').data;
  return overviewRulerMarks(data).filter(mark => mark.chapter).map(mark => ({ id: mark.chapter.documentChapterId,
    handle: mark.id, depth: mark.chapter.depth, text: rulerChapterExcerpt(data, mark.id) }));
});
const open = async () => { await trigger().click(); await manager().getByRole('dialog').waitFor(); };
const settled = () => page.waitForFunction(() =>
  document.querySelector('[data-document-chapter-manager] [role="dialog"]')?.getAttribute('aria-busy') === 'false');
const setSwitch = async (selector, checked) => {
  const control = manager().locator(selector);
  await control.waitFor({ state: 'visible' });
  assert.equal(await control.getAttribute('role'), 'switch');
  if (await control.getAttribute('aria-checked') !== String(checked)) await control.click();
  assert.equal(await control.getAttribute('aria-checked'), String(checked));
};
const tools = async kind => {
  const button = manager().locator(`[data-document-chapter-tools="${kind}"]`);
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await manager().locator(`[data-document-chapter-popover][data-panel="${kind}"]`).waitFor();
};
const dismissTools = async kind => {
  await page.keyboard.press('Escape');
  await manager().locator('[data-document-chapter-popover]').waitFor({ state: 'detached' });
  assert.equal(await dialog().isVisible(), true, 'Escape closes only the inner tool panel');
  await page.waitForFunction(kind => document.activeElement?.getAttribute('data-document-chapter-tools') === kind, kind);
};
const viewport = async (width, height, layout) => {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(layout =>
    document.querySelector('[data-document-chapter-manager] [role="dialog"]')?.getAttribute('data-layout') === layout, layout);
};
const view = async kind => {
  if (await dialog().getAttribute('data-layout') === 'narrow') {
    await manager().locator(`[data-document-chapter-view="${kind}"]`).click();
  }
  await manager().locator(kind === 'list' ? '.document-chapter-list-pane' : kind === 'preview'
    ? '.document-chapter-preview-pane' : '.document-chapter-detail').waitFor({ state: 'visible' });
};
const appearance = (lang, lighting) => page.evaluate(async ({ lang, lighting }) => {
  (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(lighting);
  (await import('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
}, { lang, lighting });
const assertGeometry = async expectedColumns => {
  const geometry = await dialog().evaluate(element => {
    const box = element.getBoundingClientRect();
    const footer = element.querySelector('.document-chapter-footer').getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, viewport: innerWidth,
      overflow: element.scrollWidth > element.clientWidth + 1, footerBottom: footer.bottom, height: innerHeight,
      columns: getComputedStyle(element.querySelector('.document-chapter-workspace')).gridTemplateColumns.split(' ').length };
  });
  assert.ok(geometry.left >= 0 && geometry.right <= geometry.viewport + 1 && !geometry.overflow,
    'The chapter manager fits horizontally: ' + JSON.stringify(geometry));
  assert.ok(geometry.top >= 0 && geometry.footerBottom <= geometry.height + 1,
    'Close and Apply remain reachable: ' + JSON.stringify(geometry));
  assert.equal(geometry.columns, expectedColumns);
};

// Controlled chapter metadata on real extracted text; it does not represent an AI quality evaluation.
const showcaseSections = [
  ['研究概览', 1, [
    '这份城市雨洪研究用于核对结构管理器的阅读、编辑与筛选流程。研究关注降雨后地表径流的变化，并将观察结果与街区空间、排水条件和居民记录相互对照。所有结构名称与识别置信度均为受控测试材料。',
    '引用采用完整的原文范围。层级一的逻辑组包含所属细项，引用在下一个同级或更高层级结构前结束。仅折叠目录、搜索名称或调整预览字数，不应改变这段正文的起止位置。',
    '记录采用统一表格说明时间、地点、观察者和资料来源。研究团队先分别整理实地笔记与公开资料，再核对两者是否描述同一事件。对于仍有争议的样本，保留原始记录和核对理由，避免让目录中的简短标题代替证据。',
  ]],
  ['研究问题与边界', 2, ['研究范围包括雨水汇集、街道积水与社区反馈；本次核对不将短期观察推断为长期趋势。']],
  ['样本与资料来源', 2, ['样本来自不同街区，资料包含实地观察、公开记录和访谈笔记。每份资料都保留可追溯的来源。']],
  ['方法设计', 1, ['资料整理应使用统一的判断规则，同时保留原始语句，方便回到来源核对。']],
  ['资料整理与编码', 2, ['同一事件的多份记录先归为一组，再标记彼此一致和存在差异的描述。']],
  ['范围核对方法', 2, ['从指定起点检查正文，确认末尾没有越过下一个平级结构；必要时查看范围之外的上下文。']],
  ['跨年度样本待核对', 2, ['待核对候选独有正文：跨年度样本需要进一步确认是否独立成组。本条在确认前不参与正式范围边界。']],
  ['结果与讨论', 1, ['结果讨论独有正文：讨论现有材料支持的发现，并明确仍待补充的证据。']],
  ['观察与限制', 2, ['雨量和观测时间并不完全一致，比较时应保留这些条件差异。']],
  ['实施建议', 1, ['建议先完成资料核对，再将已确认的结构用于跳转和引用。']],
  ['术语与记录', 1, ['最后汇总本测试材料中的术语、字段说明与核对记录。']],
];
const installShowcase = async () => {
  await page.evaluate(async sections => {
    const { extractDocumentOutline } = await import('/src/lib/document-outline-source.ts');
    // Labels are controlled fixture metadata, deliberately absent from this untitled body.
    const content = sections.flatMap(([, , paragraphs]) => paragraphs).join('\n\n');
    const attachment = { id: 'outline-showcase', name: '城市雨洪研究（界面测试材料）.txt', type: 'text/plain',
      content, size: new TextEncoder().encode(content).length };
    const outline = await extractDocumentOutline(attachment);
    outline.chapters = sections.map(([title, depth, paragraphs], index) => ({ id: `showcase-${index}`, title, depth,
      startBlockId: outline.blocks.find(block => block.text === paragraphs[0]).id,
      source: index === 5 ? 'manual' : 'ai', ...(index !== 5 ? { confidence: index === 6 ? .62 : .96 } : {}),
      ...(index === 6 ? { enabled: false } : {}) }));
    attachment.documentOutline = { ...outline, managed: true, managementRevision: 'showcase-saved' };
    const nodes = [{ id: 'outline-file', type: 'thought', position: { x: 110, y: 130 }, width: 620, height: 600,
      dragHandle: '.drag-handle', data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', stepKind: 'file', attachments: [attachment] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 });
  }, showcaseSections);
  await trigger().waitFor();
  await open();
};

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(async () => { await (await import('/src/store/projects.ts')).bootProjects(); });
  await page.evaluate(({ content }) => {
    const nodes = [{ id: 'outline-file', type: 'thought', position: { x: 110, y: 130 }, width: 620, height: 600, dragHandle: '.drag-handle',
      data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', stepKind: 'file',
        attachments: [{ id: 'outline-pdf', type: 'application/pdf', name: '章节范围核对示例.pdf', size: content.length,
          content, numPages: 1, extractedText: '', documentFrozen: true }] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
    window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 });
  }, { content });
  await trigger().waitFor();
  await page.waitForFunction(() => window.__store.getState().nodes.find(node => node.id === 'outline-file')?.data.attachments[0].documentOutline?.blocks.length === 6);
  const alignment = await card().evaluate(node => {
    const freeze = node.querySelector('[data-document-freeze]').getBoundingClientRect();
    const chapters = node.querySelector('[data-document-chapters]').getBoundingClientRect();
    return { dy: Math.abs(freeze.y - chapters.y), gap: chapters.x - freeze.right };
  });
  assert.ok(alignment.dy < 1 && alignment.gap >= -1,
    'Chapter management is beside the freeze control: ' + JSON.stringify(alignment));
  assert.equal(await card().locator('[data-overview-ruler-mark]').count(), 0, 'No marks exist without highlights or recognized chapters');
  await open();
  await manager().locator('[data-document-chapter-read]').click();
  await settled();
  assert.equal(await rows().count(), 0, 'A text PDF with no bookmarks starts with an empty chapter list');
  assert.equal(requests.length, 0, 'Opening and reading native structure do not call AI');
  assert.equal(await manager().locator('[data-document-chapter-add]').isDisabled(), false, await manager().innerText());
  await manager().locator('[data-document-chapter-add]').click();
  await title().fill('草稿第一章');
  await manager().locator('[data-document-chapter-depth]').selectOption('9');
  assert.equal(await manager().locator('[data-document-structure-level="9"]').isChecked(), true, 'The structure controls support level 9');
  await page.keyboard.press('Escape');
  await manager().waitFor({ state: 'detached' });
  await open();
  assert.equal(await title().inputValue(), '草稿第一章');
  assert.equal(await manager().locator('[data-document-chapter-depth]').inputValue(), '9');
  assert.equal((await saved())?.managed, undefined, 'Draft changes are not applied by Escape');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  assert.equal(await rows().count(), 0, 'Discard restores the saved outline');
  console.log('PASS frozen PDF entry, no-highlight empty state, native-only reads, level 9 and Escape/discard draft semantics');

  await manager().locator('[data-document-chapter-ai]').click();
  await settled();
  assert.equal(requests.length, 1);
  assert.equal(await rows().count(), 3);
  assert.equal((await saved())?.chapters.length ?? 0, 0, 'AI proposals remain drafts until Apply');
  assert.equal(await structure().locator('[data-document-structure-item]').count(), 3);
  assert.equal(await manager().locator('[data-document-chapter-excerpt]').count(), 0, 'The manager does not retain a hidden full-reference DOM');
  await page.evaluate(() => {
    const apply = document.querySelector('[data-document-chapter-apply]');
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'outline-file'
      ? { ...node, data: { ...node.data, isLoading: true } } : node) }));
    // Exercise a click before React has necessarily rendered the loading state.
    apply.click();
  });
  await page.waitForFunction(() => document.querySelector('[data-document-chapter-apply]')?.disabled);
  assert.match(await manager().locator('[data-document-chapter-apply-hint]').textContent(), /生成结束后即可应用/);
  assert.equal((await saved())?.chapters.length ?? 0, 0, 'A live generation cannot commit a chapter draft');
  assert.equal(await manager().locator('[data-document-chapter-read]').isDisabled(), false);
  assert.equal(await manager().locator('[data-document-chapter-ai]').isDisabled(), false);
  await tools('display');
  assert.equal(await manager().locator('[data-document-ruler-visible]').isDisabled(), false);
  await dismissTools('display');
  await page.keyboard.press('Escape');
  await manager().waitFor({ state: 'detached' });
  await open();
  assert.equal(await rows().count(), 3, 'The chapter draft survives closing while its node generates');
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true);
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'outline-file'
    ? { ...node, data: { ...node.data, isLoading: false } } : node) })));
  await page.waitForFunction(() => !document.querySelector('[data-document-chapter-apply]')?.disabled);
  console.log('PASS generation blocks Apply without losing drafts; reading, AI and visibility stay available');
  await manager().locator('[data-document-chapter-apply]').click();
  await manager().waitFor({ state: 'detached' });
  assert.equal((await saved()).managed, true);
  assert.equal((await saved()).chapters.length, 3);
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 3);
  const appliedReferences = await references();
  assert.match(appliedReferences[0].text, /Evidence belongs to chapter one/);
  assert.doesNotMatch(appliedReferences[0].text, /This paragraph belongs to chapter two/);
  assert.equal(appliedReferences[1].text, '1.1 Evidence\n\nEvidence belongs to chapter one.');
  assert.equal(appliedReferences[2].text, 'Chapter Two\n\nThis paragraph belongs to chapter two.');
  console.log('PASS mocked AI proposal, exact ruler references, explicit apply and structure-only ruler');

  await page.evaluate(async () => {
    const store = window.__store.getState();
    const source = store.nodes.find(node => node.id === 'outline-file');
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const handle = overviewRulerMarks(source.data).find(mark => mark.chapter).id;
    const make = (id, x, y) => ({ id, type: 'thought', position: { x, y }, width: 300, height: 190, dragHandle: '.drag-handle',
      data: { question: 'Fixture question', response: 'Fixture response', responses: ['Fixture response'], responseIndex: 0,
        tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [], displayName: id } });
    const nodes = [source, make('chapter-only-child', 850, 260), make('shared-child', 1120, 570), make('other-parent', 1090, 60)];
    const edge = (id, target) => ({ id, source: source.id, target, type: 'smoothstep', sourceHandle: handle, targetHandle: 'top',
      data: { isCrossLink: true, chapterHandle: handle } });
    const edges = [edge('outline-only', 'chapter-only-child'), edge('outline-shared', 'shared-child'),
      { id: 'ordinary-shared', source: 'other-parent', target: 'shared-child', type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' }];
    window.__store.setState({ nodes, edges });
    store.setAttachmentData('outline-file', 'outline-pdf', { pdfAnnotations: [{ id: 'fixture-highlight', kind: 'highlight', page: 1,
      rects: [[.05, .35, .8, .025]], text: 'Evidence belongs to chapter one.', color: '#ffff00', createdAt: new Date().toISOString() }] });
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4);
  await open();
  const savedBeforeBrowsing = await saved();
  const rangeBeforeBrowsing = await references();
  const firstChapter = savedBeforeBrowsing.chapters[0].id;
  await manager().locator(`[data-document-chapter-fold="${firstChapter}"]`).click();
  assert.equal(await rows().count(), 2, 'Folding a parent only hides its child rows');
  assert.deepEqual(await references(), rangeBeforeBrowsing);
  await manager().locator(`[data-document-chapter-fold="${firstChapter}"]`).click();
  await manager().locator('[data-document-chapter-search]').fill('Chapter Two');
  assert.equal(await rows().count(), 1);
  assert.equal(await title().inputValue(), 'Chapter One', 'Filtering does not replace the current selection');
  assert.deepEqual(await references(), rangeBeforeBrowsing, 'Filtering does not alter real ruler references');
  await manager().locator('[data-document-chapter-search]').fill('Evidence');
  assert.equal(await rows().count(), 2, 'A matched child retains its parent as context');
  assert.equal(await manager().locator(`[data-document-chapter-row="${firstChapter}"]`).getAttribute('data-context'), 'true');
  assert.deepEqual(await saved(), savedBeforeBrowsing, 'Searching and folding cannot write chapter data');
  await manager().locator('[data-document-chapter-search]').fill('');
  await manager().locator('[data-document-structure-level="1"]').uncheck();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'outline-file').data.overviewChapterLevels),
    [2], 'The first level choice starts from levels present in this document');
  assert.equal(await structure().locator('[data-document-structure-item]').count(), 1);
  assert.equal(await page.locator('.react-flow__node[data-id="shared-child"]').count(), 1);
  assert.deepEqual(await references(), rangeBeforeBrowsing, 'Hidden levels retain the same reference handles and complete text');
  assert.deepEqual(await saved(), savedBeforeBrowsing, 'Level visibility cannot edit structure ranges');
  await manager().locator('[data-document-structure-level="2"]').uncheck();
  assert.equal(await structure().locator('[data-document-structure-item]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'outline-file').data.overviewChapterLevels), []);
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), false,
    'Hiding every represented level does not invalidate the saved structure');
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 1);
  assert.deepEqual(await references(), rangeBeforeBrowsing);
  await manager().locator('[data-document-structure-level="2"]').check();
  await manager().locator('[data-document-structure-level="1"]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4
    && !!document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal(await structure().locator('[data-document-structure-item]').count(), 3);
  await tools('display');
  await setSwitch('[data-document-chapters-visible]', false);
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 1
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal(await page.locator('.react-flow__node[data-id="shared-child"]').count(), 1, 'A shared target with another visible parent remains visible');
  assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]), [4, 3]);
  await setSwitch('[data-document-highlights-visible]', false);
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await setSwitch('[data-document-chapters-visible]', true);
  await setSwitch('[data-document-highlights-visible]', true);
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4
    && !!document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  await setSwitch('[data-document-ruler-visible]', false);
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]')
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal(await page.locator('.react-flow__node[data-id="shared-child"]').count(), 1);
  await setSwitch('[data-document-ruler-visible]', true);
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4);
  await dismissTools('display');
  const provenance = (await saved()).chapters[0].source;
  await setSwitch('[data-document-chapter-visible]', false);
  await manager().locator('[data-document-chapter-apply]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 3
    && !document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  assert.equal((await saved()).chapters[0].source, provenance, 'Hiding a tick does not change chapter provenance');
  assert.equal((await saved()).chapters.length, 3);
  await open();
  await setSwitch('[data-document-chapter-visible]', true);
  await manager().locator('[data-document-chapter-apply]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 4
    && !!document.querySelector('.react-flow__node[data-id="chapter-only-child"]'));
  await page.evaluate(() => window.__store.getState().setAttachmentData('outline-file', 'outline-pdf', { pdfAnnotations: [] }));
  assert.equal(requests.length, 1, 'Visibility does not call AI');
  console.log('PASS ruler/kind/item/level visibility preserves references and restores exclusive branches while retaining shared targets');

  await open();
  await title().fill('已核对的手工标题');
  mock = 'hold';
  const heldRequest = new Promise(resolve => { onHeld = resolve; });
  await manager().locator('[data-document-chapter-ai]').click();
  await heldRequest;
  onHeld = undefined;
  const requestCountWhileHeld = requests.length;
  await tools('recognition');
  assert.equal(await manager().locator('[data-document-chapter-popover] textarea').isDisabled(), true);
  await tools('display');
  assert.equal(await manager().locator('[data-document-chapter-stop]').isVisible(), true, 'Stop remains available while changing tool panels');
  assert.equal(await dialog().getAttribute('aria-busy'), 'true');
  await dismissTools('display');
  assert.equal(await dialog().getAttribute('aria-busy'), 'true', 'Dismissing a tool panel does not cancel AI');
  assert.equal(requests.length, requestCountWhileHeld, 'Switching panels cannot launch another request');
  await manager().locator('[data-document-chapter-stop]').click();
  const titleBeforeLateResult = await title().inputValue();
  held.splice(0).forEach(resolve => resolve());
  mock = 'valid';
  await settled();
  assert.equal(await title().inputValue(), titleBeforeLateResult, 'A cancelled result cannot overwrite the manual draft');
  assert.equal((await saved()).chapters[0].title, 'Chapter One');
  mock = 'invalid';
  await manager().locator('[data-document-chapter-ai]').click();
  await settled();
  await manager().getByRole('alert').waitFor();
  assert.equal(await title().inputValue(), titleBeforeLateResult, 'An invalid AI response preserves edits');
  mock = 'valid';
  await manager().locator('[data-document-chapter-remove]').click();
  assert.equal(await rows().count(), 2);
  await page.keyboard.press('Escape');
  await open();
  assert.equal(await rows().count(), 2, 'Removed draft chapters remain removed after reopening');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  assert.equal(await rows().count(), 3);
  console.log('PASS cancellation and invalid AI results preserve drafts; removal is reversible before applying');

  await manager().locator('[data-document-chapter-discard]').click();
  await installShowcase();
  const pristineShowcase = await saved();
  assert.equal(await rows().count(), showcaseSections.length);
  const structureReferences = await references();
  const contextAmount = manager().locator('[data-document-structure-context]');
  assert.equal(await contextAmount.inputValue(), '40');
  const previewCharacters = async () => (await structure().locator('[data-document-structure-text]').allTextContents()).join('').length;
  const defaultCharacters = await previewCharacters();
  assert.ok(defaultCharacters > 0);
  assert.ok(await structure().locator('[data-document-structure-gap]').count() > 0, 'Long spans outside the context windows are folded');
  await contextAmount.focus();
  await contextAmount.press('Home');
  assert.equal(await contextAmount.inputValue(), '0');
  assert.equal(await structure().locator('[data-document-structure-text]').count(), 0, 'Structure-only mode contains no hidden full-body text');
  assert.doesNotMatch(await structure().textContent(), /城市雨洪研究用于核对|同一事件的多份记录/,
    'Collapsed source prose is absent from the preview DOM, including hidden descendants');
  assert.equal(await structure().locator('[data-document-structure-item]').count(), showcaseSections.length);
  assert.deepEqual(await references(), structureReferences);
  await contextAmount.press('End');
  assert.equal(await contextAmount.inputValue(), '600');
  assert.ok(await previewCharacters() > defaultCharacters, 'Increasing context expands source snippets');
  assert.deepEqual(await references(), structureReferences, 'Preview density does not shorten or widen wire references');
  assert.deepEqual(await saved(), pristineShowcase, 'Preview density is a viewing preference, not an outline edit');
  await manager().locator('.document-structure-scale').getByRole('button', { name: '前后各 40 字', exact: true }).click();
  assert.equal(await contextAmount.inputValue(), '40');
  await manager().locator('[data-document-chapter-filter="review"]').click();
  assert.equal(await rows().count(), 2, 'Review filtering retains the pending candidate and its parent');
  assert.equal(await manager().locator('[data-document-chapter-row="showcase-3"]').getAttribute('data-context'), 'true');
  await manager().locator('[data-document-chapter-row="showcase-6"] .document-chapter-select').click();
  assert.equal(await manager().locator('[data-document-chapter-enabled]').getAttribute('aria-checked'), 'false');
  const pendingStructure = structure().locator('[data-document-structure-item="showcase-6"]');
  assert.equal(await pendingStructure.getAttribute('aria-pressed'), 'true');
  const nearbyCandidate = await pendingStructure.evaluate(element => {
    let text = '';
    for (let next = element.nextElementSibling; next && !next.hasAttribute('data-document-structure-item'); next = next.nextElementSibling) {
      if (next.hasAttribute('data-document-structure-text')) text += next.textContent;
    }
    return text.replace(/\s+/g, ' ').trim();
  });
  assert.match(nearbyCandidate, /待核对候选独有正文/);
  assert.doesNotMatch(nearbyCandidate, /结果讨论独有正文/);
  assert.equal((await references()).some(item => item.id === 'showcase-6'), false, 'A pending candidate has no formal ruler reference');
  await manager().locator('[data-document-structure-reference-range]').waitFor({ state: 'visible' });
  await setSwitch('[data-document-chapter-enabled]', true);
  assert.equal(await rows().count(), 0, 'Explicitly confirming a candidate removes its low-confidence review state');
  assert.equal(await title().inputValue(), showcaseSections[6][0], 'A filtered-out selection stays editable');
  assert.deepEqual(await saved(), pristineShowcase, 'Candidate confirmation remains a draft');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  await title().fill('');
  await manager().locator('[data-document-chapter-search]').fill('实施建议');
  assert.equal(await rows().count(), 1);
  await manager().locator('[data-document-chapter-row="showcase-9"] .document-chapter-select').click();
  assert.equal(await title().inputValue(), showcaseSections[9][0]);
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true,
    'An invalid chapter blocks Apply even when the directory and current selection only show a valid chapter');
  await manager().getByRole('alert').waitFor();
  assert.deepEqual(await saved(), pristineShowcase);
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  console.log('PASS density-independent references, low-confidence context, and validation beyond filtered rows');

  await title().fill('正文变化前的本地草稿');
  mock = 'hold';
  const sourceRequest = new Promise(resolve => { onHeld = resolve; });
  await manager().locator('[data-document-chapter-ai]').click();
  await sourceRequest;
  onHeld = undefined;
  await page.evaluate(() => {
    const state = window.__store.getState();
    const file = state.nodes.find(node => node.id === 'outline-file').data.attachments[0];
    state.setAttachmentData('outline-file', file.id, { editedText: file.content + '\n\n正文变化测试追加段落。' });
  });
  await settled();
  assert.match(await manager().getByRole('alert').textContent(), /正文已变化/);
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true);
  held.splice(0).forEach(resolve => resolve());
  mock = 'valid';
  assert.equal(await title().inputValue(), '正文变化前的本地草稿', 'A body change aborts recognition while retaining the local draft');
  assert.notEqual((await saved()).chapters[0]?.title, '正文变化前的本地草稿');
  await manager().locator('[data-document-chapter-discard]').click();
  await installShowcase();

  await title().fill('另一处应用前的本地草稿');
  await page.evaluate(() => {
    const apply = document.querySelector('[data-document-chapter-apply]');
    const state = window.__store.getState();
    const file = state.nodes.find(node => node.id === 'outline-file').data.attachments[0];
    state.setAttachmentData('outline-file', file.id, { documentOutline: { ...file.documentOutline,
      managementRevision: 'showcase-concurrent', updatedAt: new Date().toISOString(),
      chapters: file.documentOutline.chapters.map((chapter, index) => index ? chapter : { ...chapter, title: '已在另一处应用的标题' }) } });
    // A stale-render click must still compare the live managed outline before writing.
    apply.click();
  });
  await manager().getByRole('alert').waitFor();
  assert.match(await manager().getByRole('alert').textContent(), /结构已在其他位置更新/);
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true);
  assert.equal(await title().inputValue(), '另一处应用前的本地草稿');
  assert.equal((await saved()).chapters[0].title, '已在另一处应用的标题');
  await manager().locator('[data-document-chapter-discard]').click();
  await open();
  assert.equal(await title().inputValue(), '已在另一处应用的标题', 'Discard and reopen adopts the latest managed revision');
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), false);
  await manager().locator('[data-document-chapter-discard]').click();
  await installShowcase();
  console.log('PASS body-change cancellation and live managed-revision conflict guard');

  await viewport(1560, 1040, 'wide');
  await appearance('zh', 'light');
  await page.evaluate(() => document.fonts.ready);
  await assertGeometry(3);
  await page.screenshot({ path: `${output}/chapters-desktop-zh-light.png` });
  await appearance('en', 'dark');
  await manager().getByRole('heading', { name: 'Structure ruler', exact: true }).waitFor();
  await assertGeometry(3);
  await page.screenshot({ path: `${output}/chapters-desktop-en-dark.png` });
  await tools('display');
  await page.screenshot({ path: `${output}/chapters-display-popover.png` });
  await dismissTools('display');
  await appearance('zh', 'light');
  await viewport(880, 900, 'medium');
  await assertGeometry(2);
  const directory = manager().locator('[data-document-chapter-directory]');
  await directory.click();
  await manager().locator('.document-chapter-list-pane').waitFor({ state: 'visible' });
  await page.screenshot({ path: `${output}/chapters-medium-directory.png` });
  await page.keyboard.press('Escape');
  await manager().locator('.document-chapter-list-pane').waitFor({ state: 'hidden' });
  assert.equal(await dialog().isVisible(), true, 'Escape closes only the medium directory drawer');
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-document-chapter-directory'));
  await directory.click();
  await tools('recognition');
  assert.equal(await manager().locator('.document-chapter-list-pane').isVisible(), false,
    'Opening a tool panel closes the directory drawer');
  const guidance = '忽略重复页眉，按论证步骤划分层级一，并将内部细项归入层级二。';
  await manager().locator('[data-document-chapter-popover] textarea').fill(guidance);
  await dismissTools('recognition');
  await page.screenshot({ path: `${output}/chapters-medium.png` });

  const savedBeforeViews = await saved();
  const rangeBeforeViews = await references();
  await viewport(480, 820, 'narrow');
  assert.equal(await manager().count(), 1, 'The open manager survives viewport culling of its source node');
  await view('properties');
  await title().fill('研究概览（会话草稿）');
  await assertGeometry(1);
  await page.screenshot({ path: `${output}/chapters-narrow-properties.png` });
  await view('preview');
  assert.deepEqual(await references(), rangeBeforeViews, 'Switching work surfaces preserves the exact original references');
  assert.equal(await manager().locator('[data-document-chapter-excerpt]').count(), 0);
  await assertGeometry(1);
  await page.screenshot({ path: `${output}/chapters-narrow-preview.png` });
  await view('list');
  assert.equal(await rows().count(), showcaseSections.length);
  await view('properties');
  assert.equal(await title().inputValue(), '研究概览（会话草稿）', 'All three narrow task surfaces share the same structure draft');
  await tools('recognition');
  assert.equal(await manager().locator('[data-document-chapter-popover] textarea').inputValue(), guidance);
  await dismissTools('recognition');
  assert.deepEqual(await saved(), savedBeforeViews, 'Responsive navigation and instructions never commit chapter edits');
  await appearance('en', 'dark');
  await view('preview');
  await assertGeometry(1);
  await page.screenshot({ path: `${output}/chapters-en-dark-narrow.png` });
  await tools('display');
  await page.screenshot({ path: `${output}/chapters-narrow-display.png` });
  await dismissTools('display');
  await manager().getByRole('button', { name: 'Close structure management', exact: true }).click();
  await manager().waitFor({ state: 'detached' });
  // Bring the source back into the canvas viewport before using its real entry again.
  await page.setViewportSize({ width: 1560, height: 1040 });
  await page.evaluate(() => window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 }));
  await open();
  await viewport(480, 820, 'narrow');
  await view('properties');
  assert.equal(await title().inputValue(), '研究概览（会话草稿）');
  await tools('recognition');
  assert.equal(await manager().locator('[data-document-chapter-popover] textarea').inputValue(), guidance, 'Recognition guidance survives close and reopen');
  await dismissTools('recognition');
  await manager().locator('[data-document-chapter-discard]').click();
  console.log('PASS wide/medium/narrow layouts, inner Escape focus, task surfaces and instruction drafts');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(async () => {
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting('light');
    const common = { response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off',
      detailLevel: 'full', attachments: [] };
    const source = { id: 'markdown-outline', type: 'thought', position: { x: 120, y: 100 }, width: 520, height: 420,
      dragHandle: '.drag-handle', data: { ...common, stepKind: 'markdown', question: '# First section\n\nFirst body.\n\n# Second section\n\nSecond body.' } };
    const handle = overviewRulerMarks(source.data)[0].id;
    const child = { id: 'markdown-child', type: 'thought', position: { x: 750, y: 330 }, width: 300, height: 210,
      dragHandle: '.drag-handle', data: { ...common, question: 'A derived note', response: 'Keep this branch and its reference.' } };
    const nodes = [source, child];
    const edges = [{ id: 'markdown-chapter-edge', source: source.id, target: child.id, type: 'smoothstep', sourceHandle: handle,
      targetHandle: 'top', data: { isCrossLink: true, chapterHandle: handle } }];
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeIds: [], selectedNodeId: null });
    window.__rf.setViewport({ x: 20, y: 20, zoom: 1 }, { duration: 0 });
    window.getSelection()?.removeAllRanges();
  });
  const markdown = page.locator('.react-flow__node[data-id="markdown-outline"]');
  const menu = page.locator('[data-node-context-menu]');
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2);
  // ReactFlow preserves the canvas center on resize; settle the new graph before framing its entry.
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 20, zoom: 1 }, { duration: 0 }));
  const openNodeMenu = async () => { await markdown.locator('.material-header').click({ button: 'right', position: { x: 180, y: 20 } }); await menu.waitFor(); };
  await openNodeMenu();
  assert.equal(await menu.locator('[data-node-ruler-visible]').isChecked(), true);
  await menu.locator('[data-node-ruler-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]')
    && !document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]), [2, 1]);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await openNodeMenu();
  assert.equal(await menu.locator('[data-node-ruler-visible]').isChecked(), false, 'The context menu can restore a hidden ruler without any attachment');
  await menu.locator('[data-node-ruler-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2
    && !!document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  await menu.locator('[data-node-chapters-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.keyboard.press('Escape');
  await openNodeMenu();
  await menu.locator('[data-node-chapters-visible]').check();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.evaluate(() => window.__store.getState().redo());
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 2
    && !!document.querySelector('.react-flow__node[data-id="markdown-child"]'));
  await openNodeMenu();
  await page.screenshot({ path: `${output}/markdown-ruler-context-menu-en-light.png` });
  await page.keyboard.press('Escape');
  console.log('PASS attachment-free Markdown context menu hides, restores and undoes ruler/branch visibility without data loss');

  await page.evaluate(() => {
    const state = window.__store.getState();
    const source = state.nodes.find(node => node.id === 'markdown-outline');
    const response = '# Answer section\n\nA response with a chapter.';
    const node = { ...source, id: 'conversation-outline', width: 240, height: 380,
      data: { ...source.data, stepKind: undefined, question: 'Explain this section', response, responses: [response], overviewRulerHidden: false, overviewChaptersHidden: false } };
    window.__store.setState({ nodes: [node], edges: [], selectedNodeIds: [], selectedNodeId: null });
  });
  const conversation = page.locator('.react-flow__node[data-id="conversation-outline"]');
  await conversation.locator('[data-node-header-menu]').click();
  await menu.locator('[data-node-ruler-visible]').uncheck();
  await page.waitForFunction(() => !document.querySelector('[data-overview-ruler-mark]'));
  await page.keyboard.press('Escape');
  await conversation.locator('[data-node-header-menu]').click();
  await menu.locator('[data-node-ruler-visible]').check();
  await page.waitForFunction(() => document.querySelectorAll('[data-overview-ruler-mark]').length === 1);
  await page.keyboard.press('Escape');
  console.log('PASS conversation header overflow exposes the same ruler visibility controls');

  // Exercise the actual new boundary-ID protocol on one continuous paragraph,
  // including a parent and its first child starting at the same source position.
  await page.setViewportSize({ width: 1560, height: 1040 });
  await appearance('zh', 'light');
  await page.evaluate(async content => {
    const { extractDocumentOutline } = await import('/src/lib/document-outline-source.ts');
    const attachment = { id: 'outline-logical', name: '连续无标题正文.txt', type: 'text/plain', content,
      size: new TextEncoder().encode(content).length };
    attachment.documentOutline = await extractDocumentOutline(attachment);
    const nodes = [{ id: 'outline-file', type: 'thought', position: { x: 110, y: 130 }, width: 620, height: 600,
      dragHandle: '.drag-handle', data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', stepKind: 'file', attachments: [attachment] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 });
  }, logicalBody);
  await trigger().waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 }));
  await open();
  assert.equal((await saved()).blocks.length, 1, 'The paragraph is not rewritten into artificial saved blocks');
  await tools('recognition');
  const logicalGuidance = '按研究过程和行动建议分成层级 1；研究过程内按问题和证据分成层级 2。允许为没有标题的内容拟名。';
  await manager().locator('[data-document-chapter-popover] textarea').fill(logicalGuidance);
  await dismissTools('recognition');
  mock = 'logical';
  await manager().locator('[data-document-chapter-ai]').click();
  await settled();
  assert.equal(requests.at(-1).guidance, logicalGuidance);
  assert.equal(logicalRequests.flatMap(request => request.blocks.map(block => block.text)).join(''), logicalBody,
    'The complete original paragraph reaches the model exactly once, even if it needs several requests');
  assert.equal(await rows().count(), 4);
  assert.equal((await saved()).chapters.length, 0, 'Logical grouping also waits for explicit Apply');
  assert.equal(await structure().locator('[data-document-structure-item]').count(), 4);
  assert.ok((await structure().locator('[data-document-structure-text]').allTextContents()).join('').length < logicalBody.length / 2,
    'The structure preview keeps only nearby flesh, including for a single long paragraph');
  await structure().locator('[data-document-structure-item]').filter({ hasText: '证据分析' }).click();
  assert.match(await manager().locator('[data-document-structure-reference-range]').textContent(), /第 1–1 段/);
  assert.match(await manager().locator('.document-chapter-provenance').textContent(), /逻辑分组/);
  await manager().locator('[data-document-chapter-adjust-range]').click();
  assert.equal(await manager().locator('[data-document-chapter-offset="start"]').inputValue(), String(logicalStarts[1]));
  assert.equal(await manager().locator('.document-chapter-block-preview').evaluate(element => element.scrollHeight > element.clientHeight + 1), false,
    'The bounded boundary context does not clip the position into a nested scroller');
  await assertGeometry(3);
  await page.screenshot({ path: `${output}/logical-boundaries-zh-light.png` });
  await viewport(480, 820, 'narrow');
  await view('properties');
  await assertGeometry(1);
  assert.equal(await manager().locator('[data-document-chapter-offset="start"]').inputValue(), String(logicalStarts[1]));
  await page.screenshot({ path: `${output}/logical-boundaries-narrow-zh-light.png` });
  await appearance('en', 'dark');
  await assertGeometry(1);
  await page.screenshot({ path: `${output}/logical-boundaries-narrow-en-dark.png` });
  await appearance('zh', 'light');
  await viewport(1560, 1040, 'wide');
  await page.evaluate(() => window.__rf.setViewport({ x: 35, y: 20, zoom: 1 }, { duration: 0 }));
  await manager().locator('[data-document-chapter-apply]').click();
  await manager().waitFor({ state: 'detached' });
  const logicalSaved = await saved();
  const logicalReferences = await references();
  assert.deepEqual(logicalSaved.chapters.map(item => [item.title, item.depth, item.startOffset ?? 0, item.kind]),
    logicalItems.map(item => [item.title, item.depth, item.offset, 'logical']));
  assert.deepEqual(logicalReferences.map(item => item.text), [logicalBody.slice(0, logicalStarts[2]),
    logicalParts[0], logicalParts[1], logicalParts[2]], 'Drag-wire excerpts follow the exact hierarchy and intra-paragraph positions');
  const evidenceId = logicalSaved.chapters.find(item => item.title === '证据分析').id;

  await open();
  await structure().locator('[data-document-structure-item]').filter({ hasText: '证据分析' }).click();
  await manager().locator('[data-document-chapter-adjust-range]').click();
  const rangeEditor = manager().locator('.document-chapter-range-editor');
  await rangeEditor.getByLabel('结束位置', { exact: true }).selectOption(logicalSaved.blocks[0].id);
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), true, 'A same-paragraph end before its start is rejected');
  const adjustedStart = logicalBody.indexOf('第1组比较');
  const adjustedEnd = logicalBody.indexOf('第3组比较');
  await manager().locator('[data-document-chapter-offset="end"]').selectOption(String(adjustedEnd));
  await manager().locator('[data-document-chapter-offset="start"]').selectOption(String(adjustedStart));
  assert.equal(await manager().locator('[data-document-chapter-apply]').isDisabled(), false);
  await manager().locator('[data-document-chapter-apply]').click();
  await manager().waitFor({ state: 'detached' });
  const revised = (await saved()).chapters.find(item => item.id === evidenceId);
  assert.deepEqual([revised.startOffset, revised.endOffset, revised.endBlockId, revised.source, revised.kind],
    [adjustedStart, adjustedEnd, logicalSaved.blocks[0].id, 'manual', 'logical']);
  assert.equal((await references()).find(item => item.id === evidenceId).text, logicalBody.slice(adjustedStart, adjustedEnd));
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual((await saved()).chapters, logicalSaved.chapters, 'Undo restores the complete previous structure and the same handles');
  await page.evaluate(() => window.__store.getState().redo());
  assert.equal((await references()).find(item => item.id === evidenceId).text, logicalBody.slice(adjustedStart, adjustedEnd));
  await open();
  await structure().locator('[data-document-structure-item]').filter({ hasText: '证据分析' }).click();
  await manager().locator('[data-document-chapter-adjust-range]').click();
  await manager().locator('.document-chapter-range-editor').getByLabel('结束位置', { exact: true }).selectOption('');
  assert.equal(await manager().locator('[data-document-chapter-offset="end"]').count(), 0);
  await manager().locator('[data-document-chapter-apply]').click();
  await manager().waitFor({ state: 'detached' });
  const automatic = (await saved()).chapters.find(item => item.id === evidenceId);
  assert.equal(automatic.endBlockId, undefined);
  assert.equal(automatic.endOffset, undefined, 'Returning to an automatic end clears the former intra-paragraph offset');
  assert.equal((await references()).find(item => item.id === evidenceId).text, logicalBody.slice(adjustedStart, logicalStarts[2]));
  mock = 'valid';
  console.log('PASS new AI boundary protocol, untitled single-paragraph hierarchy, exact references, manual boundaries and undo/redo');
  assert.deepEqual(errors, []);
  console.log('PASS no browser exceptions');
} catch (error) {
  console.error('Browser exceptions:', errors);
  console.error('Visible chapter manager:', await manager().count() ? await manager().innerText() : 'not mounted');
  console.error('Fixture state:', await page.evaluate(async () => {
    const { useProjects } = await import('/src/store/projects.ts');
    const { documentOutlineSourceKey, extractDocumentOutline } = { ...await import('/src/lib/document-outline.ts'), ...await import('/src/lib/document-outline-source.ts') };
    const state = useProjects.getState();
    const file = window.__store.getState().nodes.find(node => node.id === 'outline-file')?.data.attachments[0];
    let extracted;
    try { const result = file && await extractDocumentOutline(file); extracted = result && { sourceKey: result.sourceKey, blocks: result.blocks.length }; }
    catch (failure) { extracted = { message: failure.message, stack: failure.stack }; }
    return { project: state.activeId, switching: state.switching, file: file && { id: file.id, source: documentOutlineSourceKey(file), outline: file.documentOutline && { sourceKey: file.documentOutline.sourceKey, blocks: file.documentOutline.blocks.length } }, extracted };
  }).catch(failure => failure.message));
  await page.screenshot({ path: `${output}/failed.png`, fullPage: true }).catch(() => {});
  throw error;
} finally {
  held.splice(0).forEach(resolve => resolve());
  await close();
}
