// Run against a loopback Vite server with THOUGHTDAG_DISK_STORAGE=0. Every
// document is generated locally; model and provider endpoints are mocked.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import JSZip from 'jszip';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const folder = 'local-tests/document-outline';
await mkdir(folder, { recursive: true });
const logicalWordText = 'Lead evidence 😀. '.repeat(8) + 'SECOND_UNIT has its own evidence. '
  + 'Supporting facts remain inside this paragraph. '.repeat(3) + 'THIRD_UNIT concludes.';
const logicalPdfText = 'A brief lead. LOGIC_TWO evidence. LOGIC_THREE closes.';

const heading = (text, depth, pageBreakBefore = false) => new Paragraph({ text,
  heading: depth === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, pageBreakBefore });
const sourceDocument = new Document({ sections: [{ children: [
  heading('Chapter Alpha', 1), new Paragraph('ALPHA_BODY stays in the first chapter.'),
  new Paragraph(logicalWordText),
  heading('Shared methods', 2), new Paragraph('ALPHA_METHODS belongs to the first repeated section.'),
  ...Array.from({ length: 10 }, (_, index) => new Paragraph(`Alpha observation ${index + 1}.`)),
  heading('Chapter Beta', 1, true), new Paragraph('BETA_BODY belongs to the second chapter.'),
  new Paragraph(logicalWordText),
  ...Array.from({ length: 12 }, (_, index) => new Paragraph(`Beta observation ${index + 1}.`)),
  heading('Shared methods', 2), new Paragraph('BETA_METHODS belongs to the later repeated section.'),
  new Paragraph('BETA_SECTION_END is the last paragraph of this section.'),
  heading('Chapter Gamma', 1, true), new Paragraph('GAMMA_ONLY must never enter a Beta reference.'),
] }] });
const archive = await JSZip.loadAsync(await Packer.toBuffer(sourceDocument));
const xml = new DOMParser().parseFromString(await archive.file('word/document.xml').async('string'), 'application/xml');
const paragraphNamespace = 'http://schemas.microsoft.com/office/word/2010/wordml';
xml.documentElement.setAttribute('xmlns:w14', paragraphNamespace);
Array.from(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p'))
  .forEach((paragraph, index) => paragraph.setAttributeNS(paragraphNamespace, 'w14:paraId', (index + 1).toString(16).toUpperCase().padStart(8, '0')));
archive.file('word/document.xml', new XMLSerializer().serializeToString(xml));
const docxBytes = await archive.generateAsync({ type: 'nodebuffer' });
await writeFile(`${folder}/native-headings.docx`, docxBytes);

const pdf = await PDFDocument.create();
const pages = Array.from({ length: 3 }, () => pdf.addPage([500, 1400]));
const pdfText = [
  [[1300, 'PDF Alpha'], [1250, 'PDF_ALPHA_BODY'], [900, 'PDF Detail Alpha'], [850, 'PDF_ALPHA_METHODS']],
  [[1300, 'PDF Beta'], [1250, 'PDF_BETA_BODY'], [260, 'PDF Detail Beta'], [210, 'PDF_BETA_METHODS']],
  [[1300, 'PDF Gamma'], [1250, 'PDF_GAMMA_ONLY']],
];
pdfText.forEach((lines, index) => lines.forEach(([y, text]) => pages[index].drawText(text, { x: 40, y, size: 16 })));
pages[1].drawText(logicalPdfText, { x: 40, y: 600, size: 12 });
const root = pdf.context.obj({ Type: 'Outlines' });
const rootRef = pdf.context.register(root);
const bookmark = (title, page, top, parent) => {
  const dictionary = pdf.context.obj({ Title: PDFString.of(title), Parent: parent,
    Dest: [pages[page - 1].ref, 'XYZ', null, top, null] });
  return { dictionary, ref: pdf.context.register(dictionary) };
};
const first = bookmark('PDF Alpha', 1, 1300, rootRef);
const second = bookmark('PDF Beta', 2, 1300, rootRef);
const third = bookmark('PDF Gamma', 3, 1300, rootRef);
const firstSection = bookmark('PDF Detail Alpha', 1, 900, first.ref);
const secondSection = bookmark('PDF Detail Beta', 2, 260, second.ref);
for (const [index, item] of [first, second, third].entries()) {
  const siblings = [first, second, third];
  if (index) item.dictionary.set(PDFName.of('Prev'), siblings[index - 1].ref);
  if (index < 2) item.dictionary.set(PDFName.of('Next'), siblings[index + 1].ref);
}
for (const [parent, child] of [[first, firstSection], [second, secondSection]]) {
  parent.dictionary.set(PDFName.of('First'), child.ref);
  parent.dictionary.set(PDFName.of('Last'), child.ref);
  parent.dictionary.set(PDFName.of('Count'), pdf.context.obj(1));
}
root.set(PDFName.of('First'), first.ref); root.set(PDFName.of('Last'), third.ref);
root.set(PDFName.of('Count'), pdf.context.obj(5)); pdf.catalog.set(PDFName.of('Outlines'), rootRef);
const pdfBytes = Buffer.from(await pdf.save());
await writeFile(`${folder}/native-bookmarks.pdf`, pdfBytes);

const { context, close } = await documentBrowser(appUrl, { executablePath,
  viewport: { width: 1600, height: 1000 }, locale: 'en', reducedMotion: 'reduce' });
const errors = [], modelCalls = [], consoleMessages = [], failedRequests = [];
const pendingRequests = new Map();
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => new URL(route.request().url()).origin === new URL(appUrl).origin
  ? route.continue() : route.abort());
await context.route('**/api/**', route => {
  if (/\/api\/(?:claude|stream)(?:\?|$)/.test(route.request().url())) modelCalls.push(route.request().url());
  return route.fulfill({ json: { providers: [], models: [], topics: [], sessions: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
  localStorage.setItem('thoughtdag.lang', 'en');
});
const page = await context.newPage();
page.setDefaultTimeout(45000);
page.setDefaultNavigationTimeout(60000);
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {
  if (['error', 'warning'].includes(message.type()) && consoleMessages.length < 40) consoleMessages.push(message.text());
});
page.on('request', request => pendingRequests.set(request, Date.now()));
page.on('requestfinished', request => pendingRequests.delete(request));
page.on('requestfailed', request => {
  pendingRequests.delete(request);
  if (failedRequests.length < 40) failedRequests.push({ url: request.url().split('?')[0], error: request.failure()?.errorText });
});
const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const tick = (node, handle) => card(node).locator(`[data-overview-ruler-mark="${handle}"]`);
async function assertVisibleWithinReadingViewport(locator) {
  const element = await locator.first().elementHandle();
  assert.ok(element, 'The requested original text is mounted');
  try {
    await page.waitForFunction(target => {
      const rect = target.getBoundingClientRect(), center = (rect.top + rect.bottom) / 2;
      if (!rect.height || center < 0 || center >= innerHeight) return false;
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        if (/auto|scroll|clip|hidden/.test(getComputedStyle(parent).overflowY)) {
          const bounds = parent.getBoundingClientRect();
          if (center < bounds.top || center > bounds.bottom) return false;
        }
      }
      return true;
    }, element);
  } finally { await element.dispose(); }
}

async function frozenDestination(expectedFollowingText) {
  await page.waitForFunction(expected => {
    const article = document.querySelector('[data-document-card="outline-docx"] .docx-frozen-reading');
    const viewport = article?.closest('[data-docx-preview]');
    if (!article || !viewport) return false;
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent.indexOf('Shared methods');
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, start + 'Shared methods'.length);
      const following = document.createRange();
      following.selectNodeContents(article); following.setStart(range.endContainer, range.endOffset);
      if (!following.toString().slice(0, 200).includes(expected)) continue;
      const rect = range.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
      return rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    }
    return false;
  }, expectedFollowingText);
}

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(async ({ docx, pdf }) => {
    const { readFileToAttachment } = await import('/src/lib/attachments.ts');
    window.__isDocumentOutlineCurrent = (await import('/src/lib/document-outline.ts')).isDocumentOutlineCurrent;
    const asFile = (content, name, type) => new File([Uint8Array.from(atob(content), char => char.charCodeAt(0))], name, { type });
    const word = await readFileToAttachment(asFile(docx, 'native-headings.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'outline-docx');
    const original = await readFileToAttachment(asFile(pdf, 'native-bookmarks.pdf', 'application/pdf'), 'outline-pdf');
    if (!word || !original) throw new Error('Generated documents could not be imported');
    original.numPages = 3;
    const make = (id, x, attachments, question = '') => ({ id, type: 'thought', dragHandle: '.drag-handle',
      position: { x, y: 55 }, width: 560, height: 700, data: { stepKind: attachments.length ? 'file' : 'qa',
        question, response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', isCollapsed: false, attachments } });
    const nodes = [make('outline-word', 55, [word]), make('outline-original', 745, [original]),
      ...['docx-chapter-target', 'docx-section-target', 'pdf-chapter-target', 'pdf-section-target']
        .map((id, index) => ({ ...make(id, 1700 + index * 600, [], 'Use only the linked chapter.'), position: { x: 1700 + index * 600, y: 50 } }))];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
    ui.setReaderMode('dock'); ui.setReaderWidth(420); ui.setReaderNodeId(null);
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, { docx: docxBytes.toString('base64'), pdf: pdfBytes.toString('base64') });
  await page.waitForFunction(() => window.__rf.getNodes().some(node => node.id === 'outline-word'));
  // The application restores the initial project camera with a short animated
  // transition. Let that one-time restoration finish before placing the fixture.
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await page.waitForFunction(() => {
    return ['outline-word', 'outline-original'].every(id => {
      const attachment = window.__store.getState().nodes.find(node => node.id === id)?.data.attachments[0];
      return attachment?.documentOutline?.chapters.length === 5 && window.__isDocumentOutlineCurrent(attachment);
    });
  });
  for (const id of ['outline-word', 'outline-original']) await card(id).locator('[data-overview-ruler-mark]').nth(4).waitFor();
  const marks = await page.evaluate(async () => {
    const { overviewRulerMarks } = await import('/src/lib/overview-ruler.ts');
    return Object.fromEntries(['outline-word', 'outline-original'].map(id => [id,
      overviewRulerMarks(window.__store.getState().nodes.find(node => node.id === id).data)]));
  });
  const wordMarks = marks['outline-word'], pdfMarks = marks['outline-original'];
  assert.deepEqual(wordMarks.map(mark => mark.text), ['Chapter Alpha', 'Shared methods', 'Chapter Beta', 'Shared methods', 'Chapter Gamma']);
  assert.deepEqual(wordMarks.map(mark => mark.chapter.kind), ['chapter', 'section', 'chapter', 'section', 'chapter']);
  assert.deepEqual(pdfMarks.map(mark => mark.page), [1, 1, 2, 2, 3]);
  for (const id of ['outline-word', 'outline-original']) {
    await card(id).locator('[data-overview-ruler-mark]').nth(4).waitFor();
    assert.equal(await card(id).locator('[data-ruler-kind="highlight"]').count(), 0);
    assert.equal(await card(id).locator('[data-overview-ruler-mark]').count(), 5);
  }
  console.log('PASS real DOCX heading styles and PDF bookmarks produce chapter and section rulers without highlights');

  await tick('outline-word', wordMarks[3].id).click();
  const native = card('outline-word').locator('[data-superdoc-ready="true"] [data-superdoc-scroll]');
  await native.waitFor({ timeout: 90000 });
  const addresses = await native.evaluate(async element => {
    const matches = await element.__docxSession.instance.activeEditor.doc.query.match({
      select: { type: 'text', pattern: 'Shared methods', caseSensitive: true }, in: { kind: 'story', storyType: 'body' } });
    return matches.items.filter(item => item.matchKind === 'text').map(item => ({ kind: 'text',
      blockId: item.blocks[0].blockId, range: item.blocks[0].range }));
  });
  assert.equal(addresses.length, 2, 'Both repeated native headings are addressable');
  const assertNative = address => page.waitForFunction(address => {
    const host = document.querySelector('[data-document-card="outline-docx"] [data-superdoc-scroll]');
    const session = host?.__docxSession;
    const rect = session?.instance?.ui.viewport.getRect({ target: address }).rect;
    if (!rect) return false;
    const bounds = host.getBoundingClientRect();
    return rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
  }, address);
  await assertNative(addresses[1]);
  await tick('outline-word', wordMarks[1].id).click();
  await assertNative(addresses[0]);
  await tick('outline-word', wordMarks[3].id).click();
  await assertNative(addresses[1]);
  assert.equal(await native.evaluate(element => element.__docxSession.dirty), false);
  assert.equal(await page.locator('[data-material-reader]').count(), 0);
  console.log('PASS native DOCX chapter navigation disambiguates repeated headings across pages without changing the document');

  await tick('outline-word', wordMarks[1].id).click();
  await assertNative(addresses[0]);
  await native.evaluate(element => {
    const instance = element.__docxSession.instance;
    const viewport = instance.ui.viewport, host = instance.activeEditor.host;
    const scroll = viewport.scrollIntoView.bind(viewport), nativeScroll = host.scrollTargetIntoView.bind(host);
    const zoom = instance.activeEditor.pageMetrics.getSnapshot().zoom.percent;
    const trace = window.__chapterRevealRetry = { calls: [], geometry: 0 };
    const stop = viewport.observe(() => { trace.geometry++; });
    let pending = true;
    // Model the native host's documented transient failure while retaining the
    // real public SDK call and a real page-geometry change after that failure.
    host.scrollTargetIntoView = input => {
      if (!pending) return nativeScroll(input);
      pending = false;
      requestAnimationFrame(() => instance.activeEditor.pageMetrics.setZoom(zoom - 1));
      return { success: false, reason: 'not-mounted' };
    };
    viewport.scrollIntoView = async input => {
      const result = await scroll(input);
      trace.calls.push({ target: input.target, success: result.success, geometry: trace.geometry });
      return result;
    };
    window.__stopChapterRevealRetry = () => {
      viewport.scrollIntoView = scroll; host.scrollTargetIntoView = nativeScroll;
      instance.activeEditor.pageMetrics.setZoom(zoom); stop();
    };
  });
  await tick('outline-word', wordMarks[3].id).click();
  await assertNative(addresses[1]);
  await page.waitForFunction(() => window.__chapterRevealRetry.calls.some(call => call.success));
  const retried = await page.evaluate(() => {
    window.__stopChapterRevealRetry();
    return window.__chapterRevealRetry;
  });
  assert.equal(retried.calls[0].success, false, 'The real public SDK reports the injected temporarily unmounted host');
  assert.ok(retried.calls.length >= 2 && retried.calls.length <= 4);
  assert.ok(retried.calls.every(call => JSON.stringify(call.target) === JSON.stringify(addresses[1])),
    'The geometry retry retains the same verified late-chapter address');
  assert.ok(retried.geometry > 0, 'A real native page-geometry notification resumes the pending jump');
  assert.equal(await native.evaluate(element => element.__docxSession.dirty), false);
  console.log('PASS native chapter navigation recovers from a temporary host failure after native geometry changes, using the same exact target');

  await card('outline-word').locator('[data-document-freeze]').click();
  await card('outline-word').locator('.docx-frozen-reading').waitFor();
  await tick('outline-word', wordMarks[1].id).click();
  await frozenDestination('ALPHA_METHODS');
  const earlyTop = await card('outline-word').locator('[data-docx-preview]').evaluate(element => element.scrollTop);
  await tick('outline-word', wordMarks[3].id).click();
  await frozenDestination('BETA_METHODS');
  const laterTop = await card('outline-word').locator('[data-docx-preview]').evaluate(element => element.scrollTop);
  assert.ok(laterTop > earlyTop + 100, 'The frozen late section has a distinct reading position');
  assert.equal(await page.locator('[data-material-reader]').count(), 0);
  console.log('PASS frozen DOCX preserves late-section and repeated-title navigation');

  assert.ok(pdfMarks[3].documentAnchor.y > .75);
  const pdfLate = card('outline-original').locator('[data-page="2"] .tdag-textlayer span').filter({ hasText: /^PDF Detail Beta$/ });
  await tick('outline-original', pdfMarks[3].id).click();
  await pdfLate.waitFor();
  await assertVisibleWithinReadingViewport(pdfLate);
  assert.ok(await card('outline-original').locator('.pdf-page-viewport').evaluate(element => element.scrollTop > element.clientHeight));
  await card('outline-original').locator('[data-document-freeze]').click();
  await tick('outline-original', pdfMarks[0].id).click();
  await assertVisibleWithinReadingViewport(card('outline-original').locator('[data-page="1"] .tdag-textlayer span').filter({ hasText: /^PDF Alpha$/ }));
  await tick('outline-original', pdfMarks[3].id).click();
  await assertVisibleWithinReadingViewport(pdfLate);
  assert.equal(await page.locator('[data-material-reader]').count(), 0);
  console.log('PASS original and frozen PDF chapter ticks jump to the correct page and in-page title');

  const references = await page.evaluate(async ({ word, original }) => {
    const { referenceBlockContent, buildIncomingContext } = await import('/src/store/context-builder.ts');
    const { rulerChapterExcerpt } = await import('/src/lib/overview-ruler.ts');
    const specifications = [
      ['outline-word', 'docx-chapter-target', word[2].id], ['outline-word', 'docx-section-target', word[3].id],
      ['outline-original', 'pdf-chapter-target', original[2].id], ['outline-original', 'pdf-section-target', original[3].id],
    ];
    return specifications.map(([sourceId, targetId, handle]) => {
      window.__store.getState().addCrossLink(sourceId, targetId, handle);
      const state = window.__store.getState();
      const source = state.nodes.find(node => node.id === sourceId);
      const edge = state.edges.find(edge => edge.source === sourceId && edge.target === targetId);
      if (!edge) throw new Error('The chapter port did not create a reference edge');
      const excerpt = rulerChapterExcerpt(source.data, handle);
      const reference = referenceBlockContent({ source, edge });
      const incoming = buildIncomingContext(targetId, state.nodes, state.edges);
      return { targetId, handle: edge.data?.chapterHandle ?? edge.sourceHandle, excerpt, reference,
        incoming: incoming.messages.map(message => message.content).join('\n') };
    });
  }, { word: wordMarks, original: pdfMarks });
  for (const reference of references) {
    assert.ok(reference.handle.startsWith('ruler/chapter/'));
    assert.equal(reference.reference, `[Reference]\n${reference.excerpt}`);
    assert.ok(reference.incoming.includes(reference.excerpt), 'Downstream context includes the exact indexed range');
    assert.doesNotMatch(reference.reference, /GAMMA_ONLY|PDF_GAMMA_ONLY/);
    assert.doesNotMatch(reference.incoming, /GAMMA_ONLY|PDF_GAMMA_ONLY/);
  }
  assert.match(references[0].reference, /BETA_BODY/); assert.match(references[0].reference, /BETA_METHODS/);
  assert.match(references[1].reference, /BETA_METHODS/); assert.doesNotMatch(references[1].reference, /BETA_BODY/);
  assert.match(references[2].reference, /PDF_BETA_BODY/); assert.match(references[2].reference, /PDF_BETA_METHODS/);
  assert.match(references[3].reference, /PDF_BETA_METHODS/); assert.doesNotMatch(references[3].reference, /PDF_BETA_BODY/);
  console.log('PASS chapter and section ports feed only their own original text to downstream context; the next chapter is excluded');

  const exported = await page.evaluate(async () => {
    const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
    const { buildDocumentOutline, documentOutlineSourceKey, outlineText } = await import('/src/lib/document-outline.ts');
    const { indexHighlightedPassages } = await import('/src/lib/highlight-navigation.ts');
    const { findDocumentChapterPassage } = await import('/src/lib/document-outline-navigation.ts');
    const prose = document.createElement('div');
    prose.innerHTML = '<pre>Plain heading\n\nBody</pre>';
    const defaultPreMatches = [...indexHighlightedPassages([prose])('Plain heading')].length;
    const chapterPreMatch = findDocumentChapterPassage([prose], { id: 'pre-chapter', text: 'Plain heading', fraction: 0,
      documentAnchor: { text: 'Plain heading', occurrence: 0, occurrences: 1 } })?.toString();
    const base = window.__store.getState().nodes.find(node => node.id === 'outline-word');
    const text = { id: 'export-text', name: 'chapters.txt', type: 'text/plain', size: 90,
      content: 'Opening\n\nOpening body.\n\nLater\n\nLater body.' };
    const blocks = text.content.split('\n\n').map((text, index) => ({ id: `text-${index}`, text }));
    text.documentOutline = buildDocumentOutline(blocks, [
      { id: 'opening', title: 'Opening', depth: 1, startBlockId: 'text-0', source: 'manual' },
      { id: 'later', title: 'Later', depth: 1, startBlockId: 'text-2', source: 'manual' },
    ], documentOutlineSourceKey(text));
    const render = async (attachment, hidden = false) => {
      const html = await renderNodeReadingHtml({ ...base, id: `export-${attachment.id}`, data: { ...base.data,
        attachments: [attachment], highlights: [], overviewRulerHidden: false, overviewChaptersHidden: hidden } }, false,
      { embed: async () => {} });
      const template = document.createElement('template');
      template.innerHTML = html;
      return { count: template.content.querySelectorAll('[data-ruler-target]').length,
        anchors: [...template.content.querySelectorAll('[data-ruler-target]')].map(anchor => ({
          page: Number(anchor.closest('[data-pdf-page]')?.getAttribute('data-page')) || undefined,
          y: parseFloat(anchor.style.top) / 100,
        })) };
    };
    const visibleText = await render(text), hiddenText = await render(text, true);
    const oneHidden = await render({ ...text, documentOutline: { ...text.documentOutline,
      chapters: text.documentOutline.chapters.map((chapter, index) => index ? chapter : { ...chapter, hidden: true }) } });
    const original = window.__store.getState().nodes.find(node => node.id === 'outline-original').data.attachments[0];
    const canvas = document.createElement('canvas');
    canvas.width = 20; canvas.height = 40;
    canvas.getContext('2d').fillRect(0, 0, 20, 40);
    const image = canvas.toDataURL('image/png').split(',')[1];
    const preview = { id: 'export-pages', name: 'pages.pdf', type: 'application/pdf', size: 0,
      content: '', numPages: 3, pageImages: [image, image, image], extractedText: outlineText(original.documentOutline) };
    preview.documentOutline = buildDocumentOutline(original.documentOutline.blocks,
      original.documentOutline.chapters, documentOutlineSourceKey(preview));
    return { defaultPreMatches, chapterPreMatch, visibleText, hiddenText, oneHidden,
      pdf: await render(preview), hiddenPdf: await render(preview, true) };
  });
  assert.equal(exported.defaultPreMatches, 0, 'Ordinary prose highlighters continue to exclude PRE content');
  assert.equal(exported.chapterPreMatch, 'Plain heading', 'Document chapter navigation explicitly supports plain-text PRE content');
  assert.equal(exported.visibleText.count, 2, 'Plain-text chapter anchors survive passive reading export');
  assert.equal(exported.hiddenText.count, 0, 'Hidden chapter rulers create no export anchors');
  assert.equal(exported.oneHidden.count, 1, 'An individually hidden chapter stays hidden in exported reading content');
  assert.equal(exported.pdf.count, 5, 'Saved PDF page pictures retain every visible chapter anchor without original bytes');
  assert.deepEqual(exported.pdf.anchors.map(anchor => anchor.page), [1, 1, 2, 2, 3]);
  assert.ok(Math.abs(exported.pdf.anchors[3].y - pdfMarks[3].documentAnchor.y) < .000001);
  assert.equal(exported.hiddenPdf.count, 0);
  console.log('PASS exported TXT and PDF reading anchors preserve visibility, page and in-page chapter positions');

  const logical = await page.evaluate(async ({ wordText, pdfText }) => {
    const { documentChapterMarks } = await import('/src/lib/overview-ruler.ts');
    const { validateDocumentChapters } = await import('/src/lib/document-outline.ts');
    const install = (nodeId, text, needles) => {
      const state = window.__store.getState();
      const attachment = state.nodes.find(node => node.id === nodeId).data.attachments[0];
      const outline = attachment.documentOutline;
      const blocks = outline.blocks.filter(block => block.text === text);
      const block = blocks.at(-1);
      if (!block) throw new Error(`The original ${nodeId} paragraph was not extracted`);
      const chapters = [...outline.chapters, ...needles.map((needle, index) => ({ id: `logical-${index}`,
        kind: 'logical', title: `Generated label ${index + 1}`, depth: 2, source: 'manual',
        startBlockId: block.id, startOffset: text.indexOf(needle) }))];
      const problems = validateDocumentChapters(outline.blocks, chapters);
      if (problems.length) throw new Error(problems.join(','));
      const next = { ...outline, chapters, managed: true };
      state.setAttachmentData(nodeId, attachment.id, { documentOutline: next });
      return { marks: documentChapterMarks({ ...attachment, documentOutline: next }).filter(mark => mark.chapter.documentChapterId.startsWith('logical-')),
        duplicateCount: blocks.length };
    };
    return { word: install('outline-word', wordText, ['SECOND_UNIT', 'THIRD_UNIT']),
      pdf: install('outline-original', pdfText, ['LOGIC_TWO', 'LOGIC_THREE']) };
  }, { wordText: logicalWordText, pdfText: logicalPdfText });
  assert.equal(logical.word.duplicateCount, 2, 'The DOCX fixture contains identical paragraphs on different pages');
  for (const group of [logical.word, logical.pdf]) {
    assert.equal(group.marks.length, 2);
    assert.ok(group.marks.every(mark => mark.documentAnchor.offset > 0 && !mark.documentAnchor.text.includes('Generated label')));
  }

  await card('outline-word').locator('[data-document-freeze]').click();
  // Unfreezing keeps the canvas preview until an explicit reading gesture
  // claims the native editor again.
  await tick('outline-word', logical.word.marks[0].id).evaluate(button => button.click());
  await native.waitFor({ timeout: 90000 });
  const nativeOffsets = await native.evaluate(async (element, marks) => {
    const { docxChapterAddress } = await import('/src/lib/docx-ruler-navigation.ts');
    const instance = element.__docxSession.instance;
    const attachment = window.__store.getState().nodes.find(node => node.id === 'outline-word').data.attachments[0];
    const destinations = await Promise.all(marks.map(mark => docxChapterAddress(instance, attachment, mark, new AbortController().signal)));
    window.__chapterScrollTargets = [];
    const original = instance.ui.viewport.scrollIntoView.bind(instance.ui.viewport);
    instance.ui.viewport.scrollIntoView = options => {
      window.__chapterScrollTargets.push(options.target);
      return original(options);
    };
    const ambiguous = { ...marks[0], documentAnchor: { ...marks[0].documentAnchor, blockId: undefined, prefix: undefined, suffix: undefined } };
    const refused = await docxChapterAddress(instance, attachment, ambiguous, new AbortController().signal);
    return { destinations, refused };
  }, logical.word.marks);
  assert.equal(nativeOffsets.refused, undefined, 'A repeated paragraph without its native ID or unique context is safely refused');
  for (const [index, mark] of logical.word.marks.entries()) {
    assert.equal(nativeOffsets.destinations[index].range.start, mark.documentAnchor.offset);
    assert.equal(nativeOffsets.destinations[index].blockId, mark.documentAnchor.blockId);
    await tick('outline-word', mark.id).evaluate(button => button.click());
    await page.waitForFunction(target => window.__chapterScrollTargets.some(item => item.blockId === target.blockId
      && item.range.start === target.range.start && item.range.end === target.range.end), nativeOffsets.destinations[index]);
    await assertNative(nativeOffsets.destinations[index]);
  }
  assert.equal(await native.evaluate(element => element.__docxSession.dirty), false);
  console.log('PASS native DOCX paragraph offsets cross emoji and identify the correct repeated paragraph; ruler clicks send exact character addresses');

  await card('outline-word').locator('[data-document-freeze]').click();
  await card('outline-word').locator('.docx-frozen-reading').waitFor();
  await page.evaluate(async () => {
    const { projectedDocumentChapterOffset } = await import('/src/lib/document-outline-navigation.ts');
    const { renderedRect } = await import('/src/lib/markdown-viewport.ts');
    window.__chapterProjection = { projectedDocumentChapterOffset, renderedRect };
  });
  const frozenOffsets = [];
  for (const mark of logical.word.marks) {
    await tick('outline-word', mark.id).evaluate(button => button.click());
    await page.waitForFunction(mark => {
      const { projectedDocumentChapterOffset, renderedRect } = window.__chapterProjection;
      const attachment = window.__store.getState().nodes.find(node => node.id === 'outline-word').data.attachments[0];
      const view = document.querySelector('[data-document-card="outline-docx"] [data-docx-preview]');
      const source = attachment.extractedText;
      const offset = projectedDocumentChapterOffset(source, mark, attachment.documentOutline.sourceKey);
      const rect = offset === undefined || !view ? undefined : renderedRect(view, source, offset, true);
      if (!rect?.height) return false;
      const bounds = view.getBoundingClientRect();
      // Both offsets can already be visible. Wait for the requested reading
      // alignment so this assertion cannot race the second React update.
      return Math.abs(rect.top + rect.height / 2 - bounds.top - bounds.height * .35) < 2;
    }, mark);
    frozenOffsets.push(await page.evaluate(async mark => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { projectedDocumentChapterOffset } = await import('/src/lib/document-outline-navigation.ts');
      const { renderedRect } = await import('/src/lib/markdown-viewport.ts');
      const attachment = window.__store.getState().nodes.find(node => node.id === 'outline-word').data.attachments[0];
      const source = attachment.extractedText;
      const offset = projectedDocumentChapterOffset(source, mark, attachment.documentOutline.sourceKey);
      const view = document.querySelector('[data-document-card="outline-docx"] [data-docx-preview]');
      const rect = renderedRect(view, source, offset, true), bounds = view.getBoundingClientRect();
      return { top: view.scrollTop, offset, text: source.slice(offset, offset + 20),
        y: rect && (rect.top + rect.height / 2 - bounds.top) / bounds.height,
        height: view.clientHeight, total: view.scrollHeight };
    }, mark));
  }
  assert.ok(frozenOffsets[1].top > frozenOffsets[0].top + 10,
    `Frozen DOCX aligns different lines within the same paragraph: ${JSON.stringify(frozenOffsets)}`);
  console.log('PASS frozen DOCX projects generated logical labels to distinct literal character positions without using the labels as source text');

  await card('outline-original').locator('[data-document-freeze]').click();
  const pdfLogicalLine = card('outline-original').locator('[data-page="2"] .tdag-textlayer [data-pdf-source-line]').filter({ hasText: logicalPdfText });
  await pdfLogicalLine.waitFor();
  async function pdfLogicalDestinations() {
    const destinations = [];
    for (const [index, mark] of logical.pdf.marks.entries()) {
      await tick('outline-original', mark.id).evaluate(button => button.click());
      const needle = index ? 'LOGIC_THREE' : 'LOGIC_TWO';
      await page.waitForFunction(needle => [...(CSS.highlights.get('ruler-destination') ?? [])]
        .some(range => range.startContainer.textContent.slice(range.startOffset).startsWith(needle)), needle);
      destinations.push(await page.evaluate(() => {
        const range = [...CSS.highlights.get('ruler-destination')][0];
        const rect = range.getBoundingClientRect();
        const sheet = range.startContainer.parentElement.closest('[data-pdf-page]');
        const bounds = sheet.getBoundingClientRect();
        return { text: range.toString(), offset: range.startOffset, page: Number(sheet.dataset.page),
          x: (rect.left - bounds.left) / bounds.width, y: (rect.top - bounds.top) / bounds.height };
      }));
    }
    assert.ok(destinations[1].x > destinations[0].x + .1, 'Same-line logical structures have distinct actual horizontal text positions');
    assert.ok(Math.abs(destinations[1].y - destinations[0].y) < .001, 'Both anchors are on the same physical line');
    assert.deepEqual(destinations.map(item => item.page), [2, 2]);
    return destinations;
  }
  const nativePdfOffsets = await pdfLogicalDestinations();
  await card('outline-original').locator('[data-document-freeze]').click();
  await pdfLogicalLine.waitFor();
  const frozenPdfOffsets = await pdfLogicalDestinations();
  for (const [index, point] of frozenPdfOffsets.entries()) assert.ok(Math.abs(point.x - nativePdfOffsets[index].x) < .002);
  const pdfRefusals = await page.evaluate(async mark => {
    const { revealMountedPdfHighlight } = await import('/src/lib/highlight-navigation.ts');
    const host = document.querySelector('.react-flow__node[data-id="outline-original"]');
    const scroller = host.querySelector('.pdf-page-viewport');
    const before = scroller.scrollTop;
    const stale = revealMountedPdfHighlight(host, { ...mark, documentAnchor: { ...mark.documentAnchor, sourceKey: 'stale-source' } });
    const changed = revealMountedPdfHighlight(host, { ...mark, documentAnchor: { ...mark.documentAnchor, text: mark.documentAnchor.text + ' changed' } });
    const unknown = document.createElement('div');
    unknown.innerHTML = `<div class="pdf-document-compact" data-pdf-document="${mark.attachmentId}"><div class="pdf-page-viewport"><div data-pdf-page data-page="2"></div></div></div>`;
    const unrendered = revealMountedPdfHighlight(unknown, mark);
    return { stale, changed, unrendered, unmoved: scroller.scrollTop === before };
  }, logical.pdf.marks[0]);
  assert.deepEqual(pdfRefusals, { stale: false, changed: false, unrendered: false, unmoved: true },
    'An unresolved paragraph offset must not report a coarse page/y jump as successful');
  assert.equal(await page.locator('[data-material-reader]').count(), 0);
  console.log('PASS native and frozen PDF resolve two structures on the same line to different character ranges; stale and unrendered anchors safely fail');

  const logicalExport = await page.evaluate(async () => {
    const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
    const { documentOutlineSourceKey } = await import('/src/lib/document-outline.ts');
    const base = window.__store.getState().nodes.find(node => node.id === 'outline-original');
    const attachment = base.data.attachments[0];
    const render = async attachment => {
      const html = await renderNodeReadingHtml({ ...base, data: { ...base.data, attachments: [attachment] } }, false, { embed: async () => {} });
      const template = document.createElement('template'); template.innerHTML = html;
      return [...template.content.querySelectorAll('[data-pdf-chapter-target][data-ruler-target]')].map(anchor => ({
        page: Number(anchor.closest('[data-pdf-page]').dataset.page),
        x: parseFloat(anchor.style.left) / 100, y: parseFloat(anchor.style.top) / 100,
      }));
    };
    const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 40;
    const image = canvas.toDataURL('image/png').split(',')[1];
    const unavailable = { id: 'preview-without-geometry', name: 'preview.pdf', type: 'application/pdf',
      size: 0, content: '', numPages: 3, pageImages: [image, image, image] };
    unavailable.documentOutline = { ...attachment.documentOutline, sourceKey: documentOutlineSourceKey(unavailable) };
    return { exact: await render(attachment), unavailable: await render(unavailable) };
  });
  assert.equal(logicalExport.exact.length, 2, 'Original PDF export contains both precise logical anchors');
  for (const [index, point] of logicalExport.exact.entries()) {
    assert.equal(point.page, 2);
    assert.ok(Math.abs(point.x - nativePdfOffsets[index].x) < .01, 'Export uses the same original text character geometry');
    assert.ok(Math.abs(point.y - nativePdfOffsets[index].y) < .01);
  }
  assert.deepEqual(logicalExport.unavailable, [], 'Page-picture-only exports omit unresolvable paragraph positions');
  console.log('PASS original PDF export preserves paragraph character positions; unavailable text geometry never falls back to a misleading page anchor');
  assert.deepEqual(modelCalls, [], 'Native chapter extraction and navigation never trigger a model request');
  assert.deepEqual(errors.filter(error => !/WebSocket/.test(error)), []);
  await page.screenshot({ path: `${folder}/chapter-rulers.png` });
  console.log('PASS document chapter navigation integration');
} catch (error) {
  await page.screenshot({ path: `${folder}/navigation-failure.png` }).catch(() => {});
  const diagnostic = await page.evaluate(async () => {
    const { documentOutlineSourceKey } = await import('/src/lib/document-outline.ts');
    return { viewport: window.__rf?.getViewport(),
      native: [...document.querySelectorAll('[data-superdoc-scroll]')].map(element => {
        const session = element.__docxSession;
        return { attachmentId: element.getAttribute('data-superdoc-scroll'), status: session?.status,
          started: session?.started, hasInstance: !!session?.instance, hasEditor: !!session?.instance?.activeEditor,
          ownsView: session?.owner?.isConnected, textRuns: element.querySelectorAll('.superdoc-text-run').length,
          alerts: [...element.querySelectorAll('[role="alert"]')].map(alert => alert.textContent) };
      }),
      nodes: window.__store?.getState().nodes.map(node => ({ id: node.id, position: node.position,
        documents: node.data.attachments.map(attachment => ({ id: attachment.id,
          expectedSource: documentOutlineSourceKey(attachment), actualSource: attachment.documentOutline?.sourceKey,
          chapters: attachment.documentOutline?.chapters })) })) };
  }).catch(() => null);
  console.error('Fixture state:', JSON.stringify(diagnostic, null, 2));
  console.error('Pending requests:', [...pendingRequests].map(([request, since]) => ({ url: request.url().split('?')[0], elapsedMs: Date.now() - since })));
  console.error('Failed requests:', failedRequests);
  console.error('Browser console:', consoleMessages);
  console.error('Browser errors:', errors);
  throw error;
} finally { await close(); }
