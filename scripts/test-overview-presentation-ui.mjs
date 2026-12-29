import { serveOfficeFixture, editOfficeFixture } from './fixtures/office-ui-transport.mjs';
// Reduced node representations share screen UI density; full cards keep canvas units.
// Isolated browser storage and fixtures. No live project or model writes.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/overview-presentation';
await mkdir(output, { recursive: true });
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5201';
const { context, close } = await documentBrowser(appUrl, { executablePath, viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await newIsolatedCanvasPage(context);
page.setDefaultTimeout(15000);
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const root = id => page.locator('.react-flow__node[data-id="' + id + '"] > [data-node-detail-level]');
const near = (actual, expected, label, tolerance = .7) => assert.ok(Math.abs(actual - expected) <= tolerance, label + ': ' + actual + ' vs ' + expected);
const layoutDensity = zoom => Math.min(1, Math.max(.11, zoom) / .44);
const settle = () => page.waitForTimeout(100);
const zoom = async value => {
  await page.evaluate(value => window.__rf.setViewport({ x: 100, y: 110, zoom: value }, { duration: 0 }), value);
  await page.waitForFunction(value => {
    const canvas = document.querySelector('.react-flow');
    const viewport = document.querySelector('.react-flow__viewport');
    return Math.abs(new DOMMatrix(getComputedStyle(viewport).transform).a - value) < .0001
      && Math.abs(parseFloat(getComputedStyle(canvas).getPropertyValue('--tdag-zoom')) - value) < .0001;
  }, value);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const preference = async value => {
  await page.evaluate(value => window.__ui.getState().setCanvasDetail(value), value);
  await settle();
};
const seed = async (cases, preference = 'compact') => {
  await page.evaluate(({ cases, preference }) => {
    window.__ui.setState({ canvasDetail: preference, panelOpen: false, readerNodeId: null });
    const nodes = cases.map(({ id, data = {}, ...props }) => ({
      id, type: 'thought', position: { x: 0, y: 0 }, width: 520, height: 600, dragHandle: '.drag-handle',
      ...props, data: { ...window.__overviewData, ...data },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], staleIds: [],
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, { cases, preference });
  await root(cases[0].id).waitFor();
  await settle();
};
const expectDetail = async (id, detail) => {
  await page.waitForFunction(({ id, detail }) => document.querySelector('.react-flow__node[data-id="' + id + '"] > [data-node-detail-level]')?.dataset.nodeDetailLevel === detail, { id, detail });
};
const dataSnapshot = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height, data }) => ({ id, position, width, height, data })));

async function checkOverviewContent() {
  const material = { displayName: undefined, displaySummary: undefined, question: '', response: '', responses: [], responseIndex: -1 };
  const name = '西方哲学史（修订第三版）.pdf';
  const pdf = { ...material, stepKind: 'file', attachments: [
    { id: 'source', name, type: 'application/pdf', size: 0, content: '', extractedText: '<!-- tdag-page:1 --> Raw page' },
  ] };
  const summary = '从古希腊哲学到近代经验论';
  const cases = [
    { id: 'plain', data: pdf },
    { id: 'generated', data: { ...pdf, summaries: [summary] } },
    { id: 'custom', data: { ...pdf, summaries: [summary], displaySummary: '手写摘要', detailLevel: 'summary' } },
    { id: 'hidden', data: { ...pdf, summaries: [summary], displaySummary: '' } },
    { id: 'duplicate', data: { ...pdf, summary: name } },
    { id: 'note', data: { ...material, stepKind: 'markdown', question: '# 标题\n笔记正文' } },
    { id: 'link', data: { ...material, stepKind: 'link', linkTitle: '来源', linkUrl: 'https://example.test/a', question: '网页摘录' } },
    { id: 'run', data: { ...material, stepKind: 'python', question: 'print(42)', response: '42' } },
  ];
  await zoom(.5);
  await seed(cases, 'auto');
  const before = await dataSnapshot();
  const read = () => page.locator('.react-flow__node [data-node-overview]').evaluateAll(cards => Object.fromEntries(cards.map(card =>
    [card.closest('.react-flow__node').dataset.id, {
      detail: card.dataset.overviewDetail, preview: card.querySelector('[data-node-preview]')?.textContent ?? null,
      meta: card.querySelector('.node-overview-meta')?.textContent ?? null, height: card.getBoundingClientRect().height,
    }])));
  for (const scale of [.5, .78, .5]) {
    await zoom(scale);
    await expectDetail('plain', 'summary');
    const automatic = await read();
    await preference('summary');
    assert.deepEqual(await read(), automatic, 'The same summary has identical content and height regardless of how it was selected at ' + scale);
    for (const id of ['plain', 'hidden', 'duplicate']) {
      assert.equal(automatic[id].detail, 'name');
      assert.equal(automatic[id].preview, null);
      assert.equal(automatic[id].meta, null);
    }
    assert.equal(await root('plain').locator('.node-file-type').textContent(), '.pdf');
    assert.equal(automatic.generated.preview, summary);
    assert.equal(automatic.custom.preview, '手写摘要');
    assert.equal(automatic.note.preview, '笔记正文');
    assert.equal(automatic.link.preview, '网页摘录');
    assert.equal(automatic.link.meta, 'example.test');
    assert.equal(automatic.run.preview, '42');
    await preference('auto');
  }
  await zoom(.25);
  await expectDetail('generated', 'compact');
  assert.equal(await root('generated').locator('[data-node-preview]').count(), 0);
  assert.equal(await root('custom').locator('[data-node-preview]').textContent(), '手写摘要');
  assert.deepEqual(await dataSnapshot(), before);

  await preference('summary');
  await page.evaluate(() => {
    const store = window.__store.getState();
    store.removeAttachment('generated', 'source');
    store.addAttachment('generated', { id: 'next', name: 'notes.txt', type: 'text/plain', size: 3, content: 'new' });
  });
  await expectDetail('generated', 'summary');
  assert.equal((await read()).generated.preview, null, 'A new file cannot inherit the previous material summary');
  await page.evaluate(() => {
    window.__store.getState().undo();
    window.__store.getState().undo();
  });
  await expectDetail('generated', 'summary');
  assert.equal((await read()).generated.preview, summary, 'Undo restores the summary with the source file');
  await page.evaluate(() => {
    window.__store.getState().redo();
    window.__store.getState().redo();
  });
  await expectDetail('generated', 'summary');
  assert.equal((await read()).generated.preview, null, 'Redo keeps the replacement free of the old summary');
  console.log('PASS summary content follows the resolved tier and the available information');
}

async function checkResponsiveHeader(lang) {
  // Locked summary reproduces the river branch even at camera scales below map detail.
  const data = { detailLevel: 'summary', displayName: '河岸路线', displaySummary: '连续树荫',
    model: 'local/model-with-a-long-unbroken-identifier-for-the-header' };
  await seed([{ id: 'river', width: 365, data }], 'full');
  const card = root('river');
  const fold = card.getByRole('button', { name: lang === 'zh' ? '展开问答正文' : 'Expand conversation', exact: true });
  const menuButton = card.locator('[data-node-header-menu]');
  let reference;
  for (const [width, scale] of [[365, .5], [520, .35], [365, .4], [280, .35]]) {
    // Imported cards may be narrower than the current manual resize minimum.
    await page.evaluate(width => window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, width })) })), width);
    await zoom(scale);
    const label = `${lang}/${width}/${scale}`;
    const [box, left, right] = await Promise.all([card, fold, menuButton].map(locator => locator.boundingBox()));
    near(box.width, width * scale, label + ' projected width');
    for (const button of [left, right]) {
      assert.ok(button, label + ' main hit target');
      const hit = Math.max(24, 32 * layoutDensity(scale)) * .75;
      near(button.width, hit, label + ' main target width');
      near(button.height, hit, label + ' main target height');
      assert.ok(button.x >= box.x && button.x + button.width <= box.x + box.width, label + ' main action fits');
    }
    near(left.y + left.height / 2, right.y + right.height / 2, label + ' main actions share one row');
    assert.ok(left.x + left.width <= right.x, label + ' main actions are distinct');
    await fold.click({ trial: true });
    await menuButton.click({ trial: true });
    const inset = await card.evaluate(card => {
      const header = card.querySelector('.thought-node-header');
      const summary = card.querySelector('.node-summary-preview');
      return {
        header: header.querySelector('.node-header-identity button').getBoundingClientRect().left - header.getBoundingClientRect().left,
        text: summary.querySelector('[data-node-name]').getBoundingClientRect().left - summary.getBoundingClientRect().left,
      };
    });
    near(inset.header, 6 * layoutDensity(scale), label + ' minimum inset at this scale');
    near(inset.text, inset.header, label + ' summary and header share an inset');
    const visible = await card.locator('.thought-node-header button:visible').evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
    if (width === 365 && scale === .5) reference = visible;
    if (width === 520) assert.deepEqual(visible, reference, label + ' camera zoom and node resize give the same controls');
    assert.equal(await card.locator('[data-node-token-usage]').isVisible(), false, label + ' secondary usage gives way');
  }
  await menuButton.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('[data-selection-menu][data-type-surface="portal"]');
  const remove = menu.getByRole('button', { name: lang === 'zh' ? '删除' : 'Delete', exact: true });
  await remove.waitFor();
  const buttonCount = await menu.getByRole('button').count();
  for (let i = 0; i <= buttonCount && !(await remove.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  assert.ok(await remove.evaluate(el => el === document.activeElement), lang + ' collected delete is keyboard reachable');
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await card.count(), 1, lang + ' cancelling delete keeps the node');
  await page.evaluate(() => window.__store.setState(s => ({
    nodes: s.nodes.map(n => ({ ...n, width: 365, data: { ...n.data, isLoading: true } })),
  })));
  await zoom(.4);
  const stop = card.getByRole('button', { name: lang === 'zh' ? '停止' : 'Stop', exact: true });
  await stop.click({ trial: true });
  const stopped = await stop.boundingBox(), reading = await menuButton.boundingBox();
  near(stopped.y + stopped.height / 2, reading.y + reading.height / 2, lang + ' active stop stays in the main row');
  await page.evaluate(() => window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, width: 150 })) })));
  await zoom(.35);
  assert.equal(await stop.isVisible(), false, lang + ' very small shell collects actions');
  await menuButton.click();
  await menu.getByRole('button', { name: lang === 'zh' ? '停止' : 'Stop', exact: true }).click({ trial: true });
  await menu.getByRole('button', { name: lang === 'zh' ? '查看详情' : 'View details', exact: true }).click({ trial: true });
  await menu.getByRole('button', { name: lang === 'zh' ? '展开问答正文' : 'Expand conversation', exact: true }).click({ trial: true });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await menuButton.evaluate(el => el === document.activeElement), lang + ' Escape restores focus to the collected actions');

  const moreLabel = await menuButton.getAttribute('aria-label');
  const checkMenuPlacement = async state => {
    const misplaced = await card.getByRole('button', { name: moreLabel, exact: true }).evaluateAll(buttons =>
      buttons.filter(button => {
        const header = button.closest('[data-node-details-header]');
        if (!header) return true;
        const box = button.getBoundingClientRect();
        const bounds = header.getBoundingClientRect();
        return box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1;
      }).length);
    assert.equal(misplaced, 0, lang + ' ' + state + ' keeps menu buttons in the header');
  };
  await zoom(.04);
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.__store.setState({ selectedNodeId: null, selectedNodeIds: [] });
  });
  await page.locator('.react-flow__node[data-id="river"]').focus();
  await checkMenuPlacement('focused distant node');
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.__store.getState().setSelectedNodeId('river');
  });
  await checkMenuPlacement('selected distant node');
  await menuButton.focus();
  await page.keyboard.press('Enter');
  await menu.getByRole('button', { name: lang === 'zh' ? '停止' : 'Stop', exact: true }).click({ trial: true });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await menuButton.evaluate(el => el === document.activeElement), lang + ' focus returns to the distant in-card menu');

  await seed([{ id: 'river', width: 700, height: 591, data: { detailLevel: 'full', isLoading: true } }], 'full');
  await zoom(.66);
  const header = card.locator('.thought-node-header');
  await header.click({ position: { x: 100, y: 12 } });
  await page.locator('[data-selection-properties]').waitFor();
  await checkMenuPlacement('selected full node');
  if (lang === 'zh') {
    await page.evaluate(async () => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
    await page.screenshot({ path: `${output}/selected-full-node.png` });
  }
  await header.click({ button: 'right', position: { x: 100, y: 12 } });
  await menu.locator('[data-rename-node]').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
}

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui && window.__projects);
  await page.evaluate(() => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    const response = '完整内容保持原样，概览只负责呈现名称和摘要。'.repeat(300);
    window.__overviewData = { question: '中英文混合的长名称 Long label with URL https://example.test/a-long-unbroken-path',
      displayName: '中英文混合的长名称 Long label', displaySummary: '摘要保持可读。Summary with https://example.test/a-long-unbroken-path',
      response, responses: [response], responseIndex: 0, tokenCount: 1000000,
      highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      isLoading: false, isCollapsed: false, isEditing: false, isEditingResponse: false, keepOverviewHeight: true };
    window.__ui.setState({ tutorialOpen: false, releaseNotesOpen: false });
  });
  await checkOverviewContent();
  const cases = [
    { id: 'thought' },
    { id: 'thought-natural', height: undefined },
    { id: 'collapsed', data: { isCollapsed: true } },
    { id: 'archived', data: { archived: true, model: 'research/model-long-name' } },
    { id: 'panel-editor', data: { isEditing: true, questionEditor: 'panel' } },
    { id: 'note', data: { stepKind: 'markdown' } },
    { id: 'file', data: { stepKind: 'file', attachments: [
      { id: 'csv', name: 'data.csv', type: 'text/csv', size: 3, content: 'a,b' },
      { id: 'pdf', name: '资料.pdf', type: 'application/pdf', size: 0, content: '' },
    ] } },
    { id: 'native-idle', data: { stepKind: 'file', attachments: [
      { id: 'native', name: '文档.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 0, content: '' },
    ] } },
    { id: 'link', data: { stepKind: 'link', linkTitle: '链接材料', linkUrl: 'https://example.test/article' } },
  ];
  await seed(cases);
  await page.waitForTimeout(350);
  let measured = 0;
  for (const lang of ['zh', 'en']) {
    await page.evaluate(async lang => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang), lang);
    await checkResponsiveHeader(lang);
    await seed(cases);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(async theme => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme), theme);
      for (const detail of ['compact', 'summary']) {
        await preference(detail);
        for (const width of [280, 520, 960]) {
          await page.evaluate(width => window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, width })) })), width);
          const snapshot = await dataSnapshot();
          for (const value of [.04, .22, .32, .7, 1.5, 2.5]) {
            await zoom(value);
            const metrics = await page.evaluate(() => [...document.querySelectorAll('.react-flow__node > [data-node-detail-level]')].map(card => {
              const name = card.querySelector('[data-node-name]');
              const box = card.getBoundingClientRect();
              const rf = card.parentElement.getBoundingClientRect();
              const text = name.getBoundingClientRect();
              const content = name.closest('[data-node-overview], .node-summary-heading');
              const action = card.querySelector('[data-node-details]');
              const actionBox = action?.getBoundingClientRect();
              const style = getComputedStyle(card);
              // Resize bands intentionally straddle the outline. Their pointer targets
              // are checked separately in test-node-resize-ui; in-card actions must fit.
              const overflow = [...card.querySelectorAll('button:not([data-resize-edge]), [data-node-name], [data-node-preview], .node-overview-identity, .node-token-usage')]
                .filter(e => e.getBoundingClientRect().width && e.getBoundingClientRect().height)
                .filter(e => { const r = e.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1; })
                .map(e => e.className);
              return { id: card.parentElement.dataset.id, detail: card.dataset.nodeDetailLevel,
                font: parseFloat(getComputedStyle(name).fontSize) * text.height / name.offsetHeight,
                inset: parseFloat(getComputedStyle(content).paddingInlineStart),
                radius: parseFloat(style.borderTopRightRadius) * window.__rf.getZoom(),
                action: actionBox?.height, icon: action?.querySelector('svg').getBoundingClientRect().width,
                height: box.height, wrapperHeight: rf.height, width: box.width, overflow };
            }));
            assert.equal(metrics.length, cases.length, 'All node dispatch branches are mounted');
            const scale = Math.min(1, value / (detail === 'compact' ? .22 : .32));
            for (const m of metrics) {
              const label = [lang, theme, detail, width, value, m.id].join('/');
              assert.equal(m.detail, detail, label);
              near(m.font, (detail === 'compact' ? 14 : 16) * .75 * scale, label + ' type role');
              const layoutWidth = m.width / (.75 * scale);
              const inset = layoutWidth <= 256 ? 8 : layoutWidth <= 384 ? 12 : 16;
              near(m.inset, inset * layoutDensity(value), label + ' density at the content scale');
              near(m.radius, Math.min(14 * value, .06 * Math.min(m.width, m.height)), label + ' visible short-side corner');
              near(m.width, width * value, label + ' saved width');
              near(m.height, m.wrapperHeight, label + ' visible geometry');
              assert.deepEqual(m.overflow, [], label + ' content stays within the card');
              if (m.action != null) {
                near(m.action, Math.max(24, 32 * layoutDensity(value)) * .75 * scale, label + ' hit area');
                near(m.icon, Math.max(12, 16 * layoutDensity(value)) * .75 * scale, label + ' icon');
              }
              measured++;
            }
            near(metrics.find(m => m.id === 'thought').height, metrics.find(m => m.id === 'thought-natural').height, 'Saved height never pads an overview');
          }
          assert.deepEqual(await dataSnapshot(), snapshot, 'Appearance and zoom do not mutate stored cards');
        }
      }
    }
  }
  console.log('PASS ' + measured + ' measured overview combinations: kinds, detail, width, zoom, language and theme');

  // Per-node locks override the global preference, with full detail unscaled.
  await seed([{ id: 'locked', data: { detailLevel: 'full', isCollapsed: true } }], 'compact');
  for (const value of [.25, .7, 1.5]) {
    await zoom(value);
    await expectDetail('locked', 'full');
    assert.equal(await root('locked').getAttribute('data-node-overview-surface'), null);
    near((await root('locked').boundingBox()).height, 600 * value, 'Full detail retains its saved height', 2);
  }
  for (const detail of ['compact', 'summary']) {
    await seed([{ id: 'locked', data: { detailLevel: detail } }], 'full');
    await zoom(1.5);
    await expectDetail('locked', detail);
  }
  await seed([{ id: 'auto' }], 'auto');
  for (const [value, detail] of [[.25, 'compact'], [.7, 'summary'], [1, 'full'], [.7, 'summary'], [.25, 'compact']]) {
    await zoom(value);
    await expectDetail('auto', detail);
  }
  await seed([{ id: 'collapsed', data: { isCollapsed: true } }], 'auto');
  await zoom(1.5);
  await expectDetail('collapsed', 'summary');
  console.log('PASS automatic tiers, local/global locks, full geometry and manual collapse');

  const protectedCases = [
    { id: 'question-editor', data: { isEditing: true, questionEditor: 'node', isCollapsed: true } },
    { id: 'answer-editor', data: { isEditingResponse: true, responseEditor: 'node', isCollapsed: true } },
    { id: 'approval', data: { isLoading: true, executionKind: 'codex', pendingApprovals: [
      { id: 'p', kind: 'confirm', toolName: 'codex', name: 'Confirm', query: 'Read fixture', arguments: null, askedAt: new Date().toISOString() },
    ] } },
  ];
  for (const fixture of protectedCases) {
    await seed([fixture]);
    await zoom(.25);
    await expectDetail(fixture.id, 'full');
    assert.equal(await root(fixture.id).getAttribute('data-node-overview-surface'), null);
  }
  for (const fixture of [
    { id: 'empty-file', data: { stepKind: 'file', attachments: [] } },
    { id: 'loading-link', data: { stepKind: 'link', question: '', linkUrl: 'https://example.test' } },
    { id: 'failed-link', data: { stepKind: 'link', linkTitle: '⚠ Fetch failed', linkUrl: 'https://example.test' } },
  ]) {
    await seed([fixture], 'summary'); await expectDetail(fixture.id, 'full');
    await preference('compact'); await expectDetail(fixture.id, 'compact');
  }
  await seed([{ id: 'empty-note', data: { stepKind: 'markdown', question: '' } }]);
  await expectDetail('empty-note', 'full');
  console.log('PASS active editors, approvals, empty materials and link retry branches');

  // Metadata edits use their existing draft/explicit save lifecycle.
  await seed([{ id: 'metadata' }], 'summary');
  await zoom(.7);
  await root('metadata').locator('[data-node-metadata-toggle]').click();
  await expectDetail('metadata', 'full');
  await root('metadata').locator('[data-node-title-input]').fill('未提交的名称');
  await zoom(.25);
  await expectDetail('metadata', 'full');
  await page.mouse.click(1100, 700);
  await expectDetail('metadata', 'summary');
  await zoom(.7);
  await root('metadata').locator('[data-node-metadata-toggle]').click();
  assert.equal(await root('metadata').locator('[data-node-title-input]').inputValue(), '未提交的名称');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.displayName), '中英文混合的长名称 Long label');
  console.log('PASS overview/edit transitions preserve drafts and Escape does not submit');

  // Native document idle/active/dirty branches, using a real local DOCX fixture.
  const source = await createDocxFixture('OVERVIEW');
  await serveOfficeFixture(page, { saved: (await createDocxFixture('Edited overview')).buffer });
  const attachment = { id: 'native-real', name: 'overview.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: source.buffer.length, content: source.buffer.toString('base64'), extractedText: 'OVERVIEW document' };
  await seed([{ id: 'native-real', width: 700, height: 800, data: { stepKind: 'file', attachments: [attachment] } }], 'summary');
  await zoom(.7);
  await expectDetail('native-real', 'summary');
  assert.equal(await page.locator('[data-office-document]').count(), 0, 'Idle overview does not mount the native editor');
  await preference('full');
  await editOfficeFixture(page, root('native-real'), 'Overview draft');
  await preference('compact'); await zoom(.25);
  await expectDetail('native-real', 'full');
  await zoom(.7);
  await root('native-real').locator('[data-office-read]').click();
  await expectDetail('native-real', 'full');
  await root('native-real').locator('[data-office-save]').click();
  await expectDetail('native-real', 'compact');
  await preference('summary');
  await expectDetail('native-real', 'summary');
  assert.ok(await page.evaluate(() => !!window.__store.getState().nodes[0].data.attachments[0].editedDocxRevision), 'Only explicit Save persists the native draft');
  console.log('PASS native document idle, active, unsaved, explicit save and return to overview');

  // Reviewable screenshots show the toolbar beside the actual node variants.
  const visualCases = cases.filter(c => !['panel-editor', 'native-idle', 'thought-natural', 'collapsed'].includes(c.id))
    .map((c, i) => ({ ...c, position: { x: (i % 3) * 650, y: Math.floor(i / 3) * 650 }, width: 520 }));
  await seed(visualCases);
  await zoom(.6);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(async theme => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme), theme);
    for (const detail of ['compact', 'summary']) {
      await preference(detail);
      await page.screenshot({ path: output + '/' + theme + '-' + detail + '.png' });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await seed([{ id: 'narrow', width: 280 }], 'summary');
  await zoom(.7);
  await page.screenshot({ path: output + '/narrow-summary.png' });
  assert.deepEqual(errors, [], 'No browser errors');
  assert.deepEqual(writes, [], 'No API writes');
} catch (error) {
  await page.screenshot({ path: output + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await close();
}
