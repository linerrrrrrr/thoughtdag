// Run against a development server with THOUGHTDAG_DISK_STORAGE=0.
// The browser uses a temporary profile, a simulated local Agent and an intercepted API.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath });
const apiName = 'deepseek-flash';
const apiSources = [
  { id: 'fixture-work', label: 'Work connection', exclusive: 'only-work' },
  { id: 'fixture-team', label: 'Team connection', exclusive: 'only-team' },
];
const apiModel = 'api-connection:fixture-team:' + apiName;
const catalog = {
  default: 'api-connection:fixture-work:' + apiName,
  models: apiSources.flatMap(source => [apiName, source.exclusive].map(modelId => ({
    id: 'api-connection:' + source.id + ':' + modelId, sourceId: source.id,
    provider: 'Test API', sourceLabel: source.label, modelId, name: modelId, vision: false,
  }))),
};
const agentModel = 'codex/codex/codex-fixture-agent';

async function checkFirstQuestion({ kind, width, lang, toolsLayout }) {
  const page = await browser.newPage({
    viewport: { width, height: 900 }, locale: lang === 'zh' ? 'zh-CN' : 'en-US',
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(20000);
  const apiSends = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(providers => {
    localStorage.setItem('thoughtdag.providers', JSON.stringify(providers));
  }, apiSources.map(source => ({
    id: source.id, preset: 'custom', name: 'Test API', baseURL: 'https://' + source.id + '.invalid/v1',
    apiKey: '', models: [{ id: apiName }, { id: source.exclusive }],
  })));
  await page.addInitScript(() => {
    window.fixtureAgentOnline = false;
    window.fixtureAgentSends = [];
    window.desktopWhy = {};
    let listener;
    window.desktopAgents = {
      models: async runtime => {
        if (window.fixtureAgentOnline && runtime === 'claude-code') {
          return { installed: true, models: [{ provider: 'anthropic', id: 'sonnet', name: 'Sonnet', vision: true }], default: 'anthropic/sonnet' };
        }
        const installed = window.fixtureAgentOnline && runtime === 'codex';
        const models = installed ? [
          { provider: 'codex', id: 'codex-fixture-agent', name: 'codex-fixture-agent',
            efforts: ['low', 'high', 'xhigh', 'ultra'], defaultEffort: 'low', supportsFast: true },
          { provider: 'codex', id: 'codex-mini', name: 'codex-mini', supportsFast: true },
        ] : [];
        return { installed, models, default: installed ? 'codex/codex-fixture-agent' : null };
      },
      canvasWorkspace: async () => 'D:/fixture-workspace',
      guardWrite: async () => true,
      onEvent(fn) { listener = fn; },
      run: async request => {
        window.fixtureAgentSends.push(request);
        const runId = 'landing-fixture';
        setTimeout(() => listener({ runId, event: { type: 'run_end', how: 'end', text: 'Fixture answer' } }), 0);
        return runId;
      },
    };
  });
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    if (url.pathname === '/api/models' || url.pathname === '/api/runtime-providers') return route.fulfill({ json: catalog });
    if (url.pathname === '/api/stream' && request.method() === 'POST') {
      apiSends.push(request.postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"text":"Fixture answer"}\n\ndata: [DONE]\n\n' });
    }
    if (url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) return route.abort();
    return route.continue();
  });

  try {
    await page.goto(appUrl.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId, undefined, { timeout: 90000 });
    const defaultModel = kind === 'api' ? agentModel : apiModel;
    await page.evaluate(async ({ lang, defaultModel }) => {
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setSelectedModel(defaultModel);
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(lang === 'zh' ? 'dark' : 'light');
    }, { lang, defaultModel });
    const landing = page.locator('[data-landing-page]');
    const picker = landing.locator('[data-landing-execution]');
    const option = kind => picker.locator('[data-node-execution-option="' + kind + '"]');
    const question = 'First question using ' + kind;
    const input = landing.getByRole('textbox');
    const send = landing.locator('.landing-send');
    const panel = page.locator('[data-model-picker-panel]');
    const trigger = picker.locator('[data-model-picker-trigger]');
    const scale = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')));
    const checkMenuSide = async (opener, menu, expectedGap) => {
      await menu.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const anchor = await opener.boundingBox();
      const popup = await menu.boundingBox();
      const opensBelow = page.viewportSize().height - anchor.y - anchor.height >= anchor.y;
      const gap = opensBelow ? popup.y - anchor.y - anchor.height : anchor.y - popup.y - popup.height;
      assert.ok(Math.abs(gap - expectedGap * scale) < 1, 'The menu stays attached to the opening button on the side with more space.');
    };
    await input.fill(question);
    const center = await landing.evaluate(element => {
      const layout = element.querySelector('.landing-layout').getBoundingClientRect();
      return {
        x: (layout.left + layout.right - window.innerWidth) / 2,
        y: (layout.top + layout.bottom - window.innerHeight) / 2,
      };
    });
    assert.ok(Math.abs(center.x) <= 1 && Math.abs(center.y) <= 1, 'The main landing content is centered in the viewport.');
    const recall = landing.locator('[data-recall-toggle]');
    await recall.click();
    await checkMenuSide(recall, page.locator('[data-recall-menu]'), 8);
    const recallSwitch = page.locator('[data-recall-menu-switch]');
    assert.equal(await recallSwitch.isDisabled(), true);
    assert.equal(await page.locator('[data-recall-menu] p').count(), 0, 'Global recall off shows no extra hint.');
    assert.deepEqual(await page.locator('[data-recall-menu-scale] button').allTextContents(), ['4k', '12k', '40k']);
    await page.evaluate(() => window.__ui.getState().setRecallEnabled(true));
    await page.waitForFunction(() => document.querySelector('[data-recall-menu-switch]')?.getAttribute('aria-checked') === 'true');
    const deep = page.locator('[data-recall-menu-option="deep"]');
    assert.equal(await deep.getAttribute('aria-disabled'), 'true');
    const judgeHint = page.locator('[id="' + await deep.getAttribute('aria-describedby') + '"]');
    assert.ok(await judgeHint.isVisible());
    assert.match(await judgeHint.innerText(), lang === 'zh' ? /判断模型/ : /decision model/i);
    await recallSwitch.click();
    assert.equal(await recallSwitch.getAttribute('aria-checked'), 'false');
    await page.evaluate(() => window.__ui.getState().setRecallEnabled(false));
    await page.keyboard.press('Escape');
    const beforeDiscovery = await send.isDisabled();
    await option('codex').click();
    await panel.waitFor();
    assert.equal(await send.isDisabled(), beforeDiscovery, 'Browsing disconnected Agents preserves the current draft target.');
    assert.equal(await input.inputValue(), question);
    await page.keyboard.press('Escape');
    await page.evaluate(async () => {
      window.fixtureAgentOnline = true;
      await (await window.__importLive('/src/lib/use-models.ts')).recheckAgents();
    });

    await option(kind).click();
    await checkMenuSide(option(kind), panel, 6);
    if (kind === 'codex') {
      await panel.getByRole('button', { name: /Claude Code/i }).click();
      await panel.getByRole('button', { name: 'Sonnet', exact: true }).waitFor();
      assert.equal(await panel.getByRole('slider').count(), 0);
      assert.equal(await panel.getByRole('switch').count(), 0);
      await panel.locator('[data-draft-source-back]').click();
    }
    const sourceName = kind === 'api' ? 'Team connection' : 'Codex';
    const source = panel.getByRole('button', { name: new RegExp(sourceName, 'i') });
    await source.click();
    await checkMenuSide(trigger, panel, 6);
    assert.equal(await option(kind).getAttribute('aria-pressed'), 'true');
    const modelOption = panel.getByRole('button', { name: kind === 'api' ? apiName : 'fixture-agent', exact: true });
    if (kind === 'api') {
      assert.equal(await panel.getByRole('button', { name: 'only-work', exact: true }).count(), 0);
      await panel.getByRole('button', { name: 'only-team', exact: true }).waitFor();
      const back = panel.locator('[data-draft-source-back]');
      assert.equal(await back.getAttribute('aria-label'), 'Back to Chat sources');
      for (const target of ['label', 'arrow', 'keyboard']) {
        if (target === 'label') await back.getByText('Chat', { exact: true }).click();
        else if (target === 'arrow') await back.locator('svg').click();
        else await back.press('Enter');
        await source.waitFor();
        await source.click();
      }
    }
    if (kind === 'codex') {
      assert.equal(await panel.getByRole('slider').getAttribute('aria-valuetext'), 'Low');
      const popup = await panel.boundingBox();
      assert.equal(await panel.getByRole('switch').getAttribute('aria-checked'), 'false');
      const listBox = await panel.locator('[data-agent-model-list]').boundingBox();
      const sliderBox = await panel.getByRole('slider').boundingBox();
      assert.ok(listBox.x + listBox.width <= sliderBox.x, 'Models and reasoning occupy separate columns at every width.');
      assert.ok(popup.x >= 0 && popup.x + popup.width <= width + 1, 'The complete picker fits on screen.');
    }
    await modelOption.waitFor();
    await page.keyboard.press('Escape');
    await source.waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), question);
    await trigger.click();
    await modelOption.click();
    if (kind === 'codex') {
      const panelLeft = () => panel.evaluate(async el => {
        await new Promise(requestAnimationFrame);
        return el.getBoundingClientRect().left;
      });
      const openedLeft = await panelLeft();
      const originalWidth = (await trigger.boundingBox()).width;
      await panel.getByRole('button', { name: 'mini', exact: true }).click();
      assert.ok((await trigger.boundingBox()).width < originalWidth, 'The shorter model changes the trigger width.');
      assert.equal(await panelLeft(), openedLeft, 'Changing models keeps the open panel in place.');
      const field = panel.getByRole('group', { name: lang === 'zh' ? '思考强度' : 'Reasoning effort', exact: true });
      assert.equal(await field.getByRole('slider').count(), 0);
      assert.equal(await field.getByRole('button').count(), 0);
      assert.ok(await field.locator('output').isVisible(), 'A model without effort levels still reports its default.');
      assert.equal(await field.getByRole('switch').count(), 0);
      assert.ok(await panel.getByRole('switch').isVisible(), 'Fast is a sibling even when effort has no levels.');
      await modelOption.click();
      const slider = field.getByRole('slider');
      await slider.waitFor();
      assert.ok(await field.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const fast = el.parentElement.querySelector('.agent-options-speed').getBoundingClientRect();
        return bounds.height > 0 && bounds.width > 0 && bounds.bottom <= fast.top + 1 &&
          [...el.children].every(child => {
            const rect = child.getBoundingClientRect();
            return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
              rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
          });
      }), 'The effort group encloses its heading, value, levels and slider and ends before Fast.');
      await slider.press('Tab');
      assert.ok(await panel.getByRole('switch').evaluate(el => el === document.activeElement));
      const xhigh = panel.getByRole('button', { name: 'XHigh', exact: true });
      await xhigh.click();
      assert.equal(await slider.getAttribute('aria-valuetext'), 'XHigh');
      assert.equal(await panelLeft(), openedLeft, 'Changing the thinking effort keeps the open panel in place.');
      assert.equal(await panel.locator('[data-agent-effort-label]').innerText(), 'XHigh');
      assert.equal(await panel.getByText(/^(Low|Ultra)$/).count(), 0, 'The range has no endpoint captions.');
      await slider.press('End');
      assert.equal(await slider.getAttribute('aria-valuetext'), 'Ultra');
      await panel.locator('[data-agent-effort-reset]').click();
      assert.equal(await slider.getAttribute('aria-valuetext'), 'Low');
      const track = await slider.boundingBox();
      const y = track.y + track.height / 2;
      await page.mouse.move(track.x + track.width * .05, y);
      await page.mouse.down();
      await page.mouse.move(track.x + track.width * .6, y, { steps: 8 });
      assert.equal(await slider.getAttribute('aria-valuetext'), 'XHigh');
      assert.match(await trigger.getAttribute('aria-label'), /fixture-agent · Low/, 'Dragging previews the effort before release.');
      await page.mouse.up();
      assert.match(await trigger.getAttribute('aria-label'), /fixture-agent · XHigh/, 'Releasing the thumb commits the snapped level.');
      assert.equal(await xhigh.getAttribute('aria-pressed'), 'true', 'The step buttons reflect the snapped level.');
      await slider.press('Home');
      await slider.press('ArrowRight');
      assert.equal(await slider.getAttribute('aria-valuetext'), 'High');
      const fast = panel.locator('[data-agent-fast]');
      await fast.press('Space');
      assert.equal(await fast.getAttribute('aria-checked'), 'true');
      assert.equal(await panelLeft(), openedLeft, 'Adding the Fast icon keeps the open panel in place.');
      if (width === 1440) {
        await page.setViewportSize({ width: 960, height: 900 });
        const resizedLeft = await panelLeft();
        await page.keyboard.press('Escape');
        await trigger.click();
        assert.equal(await panelLeft(), resizedLeft, 'Resizing aligns the panel as a fresh opening would.');
        await page.setViewportSize({ width, height: 900 });
      }
      if (process.env.LANDING_SCREENSHOT_DIR) {
        await page.screenshot({ path: process.env.LANDING_SCREENSHOT_DIR + '/agent-options-' + width + '.png' });
      }
      await xhigh.locator('span').dblclick();
      assert.equal(await panel.count(), 0, 'Double-clicking an effort bar closes the model settings.');
      assert.match(await trigger.getAttribute('aria-label'), /fixture-agent · XHigh/);
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
      assert.equal(await input.inputValue(), question);
      assert.doesNotMatch(await trigger.innerText(), /codex-/i);
    } else {
      assert.equal((await trigger.innerText()).trim(), apiName);
      const fitsOnOneLine = await trigger.getByText(apiName, { exact: true }).evaluate(label =>
        getComputedStyle(label).whiteSpace === 'nowrap' && label.scrollWidth <= label.clientWidth);
      assert.ok(fitsOnOneLine, 'The full DeepSeek model name fits on one line.');
      const switchCatalog = next => page.evaluate(async data => {
        (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(data);
      }, next);
      await switchCatalog({ ...catalog, models: catalog.models.filter(model => model.sourceId !== 'fixture-team') });
      assert.equal(await send.isDisabled(), true, 'An identically named model on another connection cannot replace the chosen route.');
      await input.press('Enter');
      assert.deepEqual(apiSends, []);
      await switchCatalog(catalog);
      assert.equal(await send.isEnabled(), true);
    }
    const composer = await landing.locator('.landing-composer').boundingBox();
    const documentEntry = await landing.locator('[data-landing-document]').boundingBox();
    assert.ok(Math.abs(composer.width - documentEntry.width) <= 1 && Math.abs(composer.x - documentEntry.x) <= 1,
      'The composer and document entry share the same horizontal edges.');
    const execution = await picker.boundingBox();
    const modeBox = await picker.getByRole('group').boundingBox();
    const modelBox = await trigger.boundingBox();
    assert.ok(Math.abs(modeBox.height - modelBox.height) <= 0.5, 'The execution switch and model picker have the same height.');
    if (modelBox.x >= modeBox.x + modeBox.width) {
      assert.ok(Math.abs(modeBox.y - modelBox.y) <= 0.5, 'The execution switch and model picker align on the same row.');
    } else {
      assert.ok(modelBox.y >= modeBox.y + modeBox.height, 'The model picker wraps below the execution switch on narrow screens.');
    }
    const sendBox = await send.boundingBox();
    const tools = [
      ['Attachments', landing.locator('.question-attach-button')],
      ['Web search', landing.locator('[data-web-toggle]')],
      ['Scholar search', landing.locator('[data-scholar-toggle]')],
      ['Recall', landing.locator('[data-recall-toggle]')],
    ];
    assert.ok(await tools[0][1].isVisible(), 'The attachment action remains available.');
    assert.ok(await tools[3][1].isVisible(), 'The fixture recall action remains available.');
    for (const [label, control] of tools) {
      if (!await control.isVisible()) continue;
      const box = await control.boundingBox();
      if (toolsLayout === 'inline') {
        assert.ok(box.x + box.width <= execution.x + 1,
          label + ' leaves the execution controls independently clickable.');
      } else {
        assert.ok(box.y + box.height <= execution.y,
          label + ' sits above the execution options in this stacked fixture.');
      }
    }
    if (toolsLayout === 'inline') {
      const relatedGap = await picker.evaluate(element =>
        parseFloat(getComputedStyle(element).getPropertyValue('--spacing-related')));
      assert.ok(Math.abs(modelBox.x - modeBox.x - modeBox.width - relatedGap * scale) <= 1,
        'The source and model controls use the shared group gap.');
      assert.ok(Math.abs(sendBox.x - modelBox.x - modelBox.width - relatedGap * scale) <= 1,
        'The model and Send controls use the shared group gap.');
      const rowControls = [
        ...tools,
        ['Chat source', option('api')],
        ['Agent source', option('codex')],
        ['Model', trigger],
        ['Send', send],
      ];
      const centerY = sendBox.y + sendBox.height / 2;
      for (const [label, control] of rowControls) {
        if (!await control.isVisible()) continue;
        const box = await control.boundingBox();
        assert.ok(Math.abs(box.y + box.height / 2 - centerY) <= 1,
          label + ' shares the vertical center of the inline composer row.');
      }
    }
    const footer = landing.locator('.landing-composer-footer');
    await assertControlLayout(footer, `Landing composer / ${width} / ${lang}`, {
      selector: 'button',
      required: ['.question-attach-button', '[data-recall-toggle]', '[data-node-execution-option="api"]',
        '[data-node-execution-option="codex"]', '[data-model-picker-trigger]', '.landing-send'],
    });
    const landingLabels = await picker.locator('[data-node-execution-option]').allInnerTexts();
    const rightInset = composer.x + composer.width - sendBox.x - sendBox.width;
    const bottomInset = composer.y + composer.height - sendBox.y - sendBox.height;
    assert.ok(rightInset > 0 && Math.abs(rightInset - bottomInset) <= 1, 'Send stays in the lower-right corner.');
    assert.ok(execution.x + execution.width <= sendBox.x, 'Execution options and Send do not overlap.');
    const before = await page.evaluate(() => ({
      nodes: window.__store.getState().nodes.length,
      global: window.__ui.getState().selectedModel, agentSends: window.fixtureAgentSends.length,
    }));
    assert.deepEqual(before, { nodes: 0, global: defaultModel, agentSends: 0 });
    assert.equal(apiSends.length, 0);
    for (const control of [option('api'), option('codex'), trigger, send]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, 'Controls must fit the viewport.');
      await control.click({ trial: true });
    }
    if (process.env.LANDING_SCREENSHOT_DIR) {
      await page.screenshot({ path: process.env.LANDING_SCREENSHOT_DIR + '/' + kind + '-' + width + '.png' });
    }
    if (kind === 'api') await input.press('Enter');
    else await send.click();
    await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.response === 'Fixture answer');
    const sent = await page.evaluate(() => {
      const { nodes } = window.__store.getState();
      return {
        count: nodes.length, question: nodes[0].data.question,
        kind: nodes[0].data.executionKind, model: nodes[0].data.model,
        global: window.__ui.getState().selectedModel,
        agentSends: window.fixtureAgentSends.map(({ runtime, model, effort, fast }) => ({ runtime, model: model.id, effort, fast })),
      };
    });
    assert.deepEqual(sent, {
      count: 1, question, kind, model: kind === 'api' ? apiModel : agentModel, global: defaultModel,
      agentSends: kind === 'api' ? [] : [{ runtime: 'codex', model: 'codex-fixture-agent', effort: 'xhigh', fast: true }],
    });
    assert.deepEqual(apiSends.map(request => request.model), kind === 'api' ? [apiModel] : []);
    if (kind === 'api') {
      assert.deepEqual(apiSends[0].providers.map(provider => provider.id), apiSources.map(source => source.id));
    }
    await page.evaluate(model => window.__ui.getState().setSelectedModel(model), sent.model);
    await page.getByRole('button', { name: lang === 'zh' ? '新建提问节点' : 'New question node', exact: true }).click();
    const nodeOptions = page.locator('.react-flow__node [data-node-execution-option]');
    await nodeOptions.first().waitFor({ state: 'attached' });
    assert.deepEqual(landingLabels, await nodeOptions.allTextContents(), 'Landing and new-node buttons use the same labels.');
    const sizes = await page.evaluate(() => window.__store.getState().nodes.map(node =>
      [node.width, node.height?.toFixed(2), !!node.data.lockAspectRatio]));
    assert.deepEqual(sizes, [[800, '494.43', false], [800, '494.43', false]], 'Both the short answer and the blank draft retain the default size.');
    assert.deepEqual(errors, []);
    console.log('PASS', kind, width, lang, 'first-question selection, draft, layout and dispatch');
  } catch (error) {
    console.error('Browser state on failure:', errors, await page.locator('body').innerText({ timeout: 2000 }).catch(() => ''));
    throw error;
  } finally { await page.close(); }
}

// Layout is an explicit fixture expectation: a single-column page can have
// a wider composer than a two-column page at a larger viewport.
const scenarios = [
  { kind: 'codex', width: 1440, lang: 'zh', toolsLayout: 'inline' },
  { kind: 'api', width: 1280, lang: 'en', toolsLayout: 'inline' },
  { kind: 'api', width: 880, lang: 'en', toolsLayout: 'stacked' },
  { kind: 'api', width: 390, lang: 'en', toolsLayout: 'stacked' },
  { kind: 'codex', width: 390, lang: 'en', toolsLayout: 'stacked' },
  { kind: 'codex', width: 320, lang: 'zh', toolsLayout: 'stacked' },
];

try {
  for (const scenario of scenarios) await checkFirstQuestion(scenario);
} finally { await browser.close(); }
