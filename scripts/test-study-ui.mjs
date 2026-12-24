// A full reader session with the real storage and streaming client. Only the
// model endpoint is stubbed, so no private canvas or provider is needed.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? ['/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1450, height: 870 } });
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [], calls = [];
page.on('pageerror', err => errors.push(err.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage**', r => r.fulfill({ status: 404, body: '' }));
const models = [{ id: 'study-test', name: '课堂测试', provider: 'Test', vision: false }];
const q1 = '两个独立变量的协方差是多少？';
const q2 = '如果两个随机变量的方差都是 1，协方差为零，它们的和的方差是多少？';
const q3 = '均值不随时间变化，就一定是弱平稳吗？';
const card = { front: '独立随机变量的协方差', back: '二阶矩存在时，协方差等于零。' };
let malformed = false;
await context.route('**/api/**', r => {
  if (!r.request().url().endsWith('/api/stream')) return r.fulfill({ json: { models, default: models[0].id, providers: [], sessions: [], topics: [] } });
  const request = r.request().postDataJSON();
  const input = JSON.parse(request.messages.at(-1).content);
  calls.push({ request, input });
  const { intent, question, section } = input;
  const message = '设两个变量有有限的二阶矩。协方差描述它们相对各自均值的共同变动。';
  const result = intent === 'teach'
    ? { verdict: 'teaching', message, point: '协方差', question: section.title.includes('平稳') ? q3 : q1 }
    : intent === 'hint' || intent === 'ask'
      ? { verdict: 'teaching', message: '从期望的乘法性质开始。', point: '独立性', question: '替换原题' }
      : question === q1
        ? { verdict: 'correct', message: '换一道题验证。', point: '独立性', question: q2, card }
        : { verdict: 'complete', message: '推导正确。', point: '方差', question: '', card };
  const text = malformed ? 'nonsense' : JSON.stringify(result);
  return r.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ text }) + '\n\ndata: [DONE]\n\n' });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const body = '# 1. 协方差\n\n独立且有有限二阶矩的两个随机变量的协方差为零。\n\n# 2. 弱平稳\n\n平稳要求均值不随时间变化，但只有这个条件还不够。';
async function open(first) {
  if (first) await page.goto((process.env.APP_URL ?? 'http://127.0.0.1:5189') + '/?lang=zh', { waitUntil: 'networkidle', timeout: 90000 });
  else await page.reload({ waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(({ body, first }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setReaderMode('full');
    const store = window.__store.getState();
    if (first) {
      store.setNodes([{ id: 'book', type: 'thought', position: { x: 10, y: 10 }, data: {
        stepKind: 'markdown', displayName: '时间序列分析', question: body, response: '', responses: [], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0, highlights: [],
        highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      } }]);
      store.setEdges([]);
      window.__rf.setViewport({ x: 120, y: 120, zoom: 1 }, { duration: 0 });
    } else if (!store.nodes.some(n => n.id === 'book')) throw new Error('Textbook did not persist');
    window.__ui.setState({ selectedModel: 'study-test' });
    if (!first) ui.setReaderNodeId('book');
  }, { body, first });
}
const get = name => page.locator('[data-study-' + name + ']');
const prompt = page.locator('[data-study-latest] [data-study-question]');
const tab = name => page.locator('[data-study-tab="' + name + '"]').click();
const snapshot = async name => {
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: process.env.STUDY_SCREENSHOTS + '/' + name + '.png' });
  assert.equal(await get('panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
};
try {
  await open(true);
  await page.locator('.react-flow__node[data-id="book"]').click({ button: 'right', position: { x: 15, y: 12 } });
  await get('node').click();
  await get('start').waitFor();
  assert.equal(calls.length, 0, 'Opening the reader is free');
  await get('read').click();
  await get('goal').fill('独立推导公式');
  await snapshot('intro');
  await get('start').click();
  await prompt.getByText(q1).waitFor();
  assert.equal(calls[0].request.explicitContextOnly, true);
  assert.equal(calls[0].input.goal, '独立推导公式');
  assert.equal(calls[0].input.section.text.includes('平稳'), false);
  await get('hint').click();
  await page.getByText('从期望的乘法性质开始。').waitFor();
  assert.equal(await prompt.innerText(), q1);
  await get('answer').fill('协方差为零');
  await get('send').click();
  await prompt.getByText(q2).waitFor();
  await snapshot('lesson');
  await get('answer').fill('未发送的草稿');
  await page.locator('[data-reader-study]').click();
  await page.locator('[data-reader-study]').click();
  await get('answer').waitFor();
  assert.equal(await get('answer').inputValue(), '未发送的草稿');
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await open(false);
  await page.locator('[data-reader-study]').getByText('待复习 1').waitFor();
  await page.locator('[data-reader-study]').click();
  await prompt.getByText(q2).waitFor();
  assert.equal(calls.length, 3);
  malformed = true;
  await get('answer').fill('2');
  await get('send').click();
  await page.locator('[data-study-panel] [role=alert]').waitFor();
  assert.equal(await get('answer').inputValue(), '2');
  malformed = false;
  await get('send').click();
  await prompt.getByText(q3).waitFor();
  assert.equal(calls.length, 6, 'A completed section automatically starts just one new section');
  assert.equal(calls[5].input.intent, 'teach');
  assert.deepEqual(calls[5].input.course, { position: 2, total: 2, passed: 1,
    demonstratedHere: [], demonstratedElsewhere: ['方差'] });
  assert.deepEqual(calls[5].input.weakPoints, ['独立性']);
  await tab('progress');
  await get('select').first().waitFor();
  assert.match(await get('panel').innerText(), /通过 1 \/ 2/);
  await snapshot('progress');
  await tab('cards');
  assert.equal(await page.locator('.study-card-review').getByText(card.back).count(), 0);
  await page.getByRole('button', { name: '显示答案' }).click();
  await snapshot('cards');
  await page.locator('.study-card-ratings button').nth(2).click();
  await page.getByText('已完成到期复习').waitFor();
  await tab('lesson');
  await get('pin').click();
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2);
  await page.setViewportSize({ width: 420, height: 760 });
  await snapshot('narrow');
  await page.setViewportSize({ width: 1350, height: 820 });
  await page.evaluate(() => window.__ui.getState().setReaderMode('dock'));
  await get('answer').waitFor();
  await snapshot('dock');
  await page.locator('.study-options summary').click();
  await get('auto').uncheck();
  await get('answer').fill('还需要二阶矩存在且协方差只与滞后有关。');
  await get('send').click();
  await get('complete').waitFor();
  assert.match(await get('complete').innerText(), /2 \/ 2/);
  await open(false);
  await page.locator('[data-reader-study]').click();
  await get('complete').waitFor();
  assert.equal(await get('auto').isChecked(), false);
  assert.equal(calls.length, 7, 'Finishing or reopening a course does not call the model again');

  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Covariance');
  pdf.addPage().drawText('Stationarity');
  await page.evaluate(content => {
    const store = window.__store.getState();
    const sample = store.nodes.find(n => n.id === 'book');
    const attachment = { id: 'pdf-att', content, size: content.length, name: '统计.pdf', type: 'application/pdf',
      extractedText: 'Covariance\n\nStationarity', numPages: 2 };
    store.setNodes([...store.nodes, { ...sample, id: 'pdf-book', data: {
      ...sample.data, stepKind: 'file', question: '', attachments: [attachment],
    } }]);
    window.__ui.getState().setReaderNodeId('pdf-book', { attachmentId: 'pdf-att', study: true });
  }, await pdf.saveAsBase64());
  await get('start').waitFor();
  await tab('progress');
  await get('select').nth(1).click();
  await get('locate').click();
  await page.waitForFunction(() => {
    const page = document.querySelector('[data-material-reader] [data-pdf-page][data-page="2"]');
    return page && page.getBoundingClientRect().top < innerHeight / 2;
  });
  await snapshot('pdf-lesson');
  await get('auto').uncheck();
  await get('start').click();
  await prompt.waitFor();
  assert.equal(calls.at(-1).input.section.page, 2);
  assert.equal(calls.at(-1).input.section.text, 'Stationarity');
  await get('answer').fill('0');
  await get('send').click();
  await prompt.getByText(q2).waitFor();
  await get('answer').fill('2');
  await get('send').click();
  await get('next').waitFor();
  assert.equal(calls.length, 10, 'Disabling auto-advance keeps the next section free until started');
  assert.deepEqual(errors, []);
  console.log('PASS integrated textbook study, hints, drafts, reload, invalid answer, auto-advance, review and canvas');
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-900));
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: process.env.STUDY_SCREENSHOTS + '/failure.png' });
  throw error;
} finally {
  await browser.close();
}
