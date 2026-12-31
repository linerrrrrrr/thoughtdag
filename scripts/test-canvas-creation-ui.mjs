import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { clickSettingsBackdrop, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { installRunnableRunnerFixture } from './fixtures/runnable-workspace.mjs';

const output = 'local-tests/creation-menus/vertical';
const labels = {
  zh: {
    document: ['文档', '空文档节点', '新建 Markdown 节点', '新建 DOCX 文档', '新建 XLSX 表格', '新建 PPTX 演示文稿', '文档设置'],
    code: ['代码', '新建 Python 脚本', '新建 Notebook 单元格', '新建 CLI 命令', '代码设置'],
  },
  en: {
    document: ['Documents', 'Empty document node', 'New Markdown node', 'New DOCX document', 'New XLSX workbook', 'New PPTX presentation', 'Document settings'],
    code: ['Code', 'New Python script', 'New Notebook cell', 'New CLI command', 'Code settings'],
  },
};
await mkdir(output, { recursive: true });
await withInteractionApp(async (page, settle) => {
  const runner = await installRunnableRunnerFixture(page);
  const palette = page.locator('[data-content-palette]');
  const trigger = type => palette.locator(`[data-creation-trigger="${type}"]`);
  const menu = palette.locator('[data-creation-menu]');
  const nodes = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, data }) => ({
    id, position, width, kind: data.stepKind, files: data.attachments.map(a => a.name), env: data.runnableEnvironment,
  })));
  const expectSelection = async ids => {
    await settle();
    assert.deepEqual(await page.evaluate(() => {
      const { nodes, edges, selectedNodeId, selectedNodeIds } = window.__store.getState();
      return { active: selectedNodeId, ids: selectedNodeIds, flags: nodes.filter(n => n.selected).map(n => n.id),
        wires: edges.filter(e => e.selected).map(e => e.id),
        outlines: [...document.querySelectorAll('.react-flow__node.selected')].map(n => n.dataset.id) };
    }), { active: ids.length === 1 ? ids[0] : null, ids, flags: ids, wires: [], outlines: ids });
  };
  const focused = el => el.evaluate(element => element === document.activeElement);
  const openSettings = async type => {
    await trigger(type).click();
    const last = menu.getByRole('menuitem').last();
    assert.equal(await last.getAttribute('data-creation-settings'), type);
    await last.click();
    const section = type === 'document' ? 'office' : 'code';
    await page.locator(`[data-${section}-settings]`).waitFor();
    assert.equal(await page.locator('[data-settings-select]').inputValue(), section);
    assert.equal(await menu.count(), 0);
  };
  const escape = async () => { await page.keyboard.press('Escape'); await settle(); };
  const moveToChoice = async item => {
    // Aim at the icon. This path can cross the adjacent trigger in either toolbar layout.
    const icon = await item.locator('svg').boundingBox();
    await page.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2, { steps: 12 });
    await page.waitForTimeout(300);
    assert.ok(await item.isVisible() && await item.evaluate(el => el.matches(':hover')),
      'Moving to ' + item + ' keeps the intended menu open');
  };
  const documents = trigger('document'), code = trigger('code');
  const viewport = () => page.evaluate(() => window.__rf.getViewport());
  await page.locator('[data-landing-page]').waitFor();
  assert.equal(await palette.locator(':scope > button').count(), 2);
  const question = page.locator('[data-landing-page] textarea');
  await question.focus();
  await code.hover();
  await settle();
  assert.equal(await code.getAttribute('aria-expanded'), 'true', 'Hover opens Code without a click');
  await page.waitForTimeout(400);
  assert.equal(await page.getByRole('tooltip').count(), 0, 'The menu replaces the icon hint');
  assert.ok(await focused(question), 'Hover leaves the input focused');
  await documents.hover();
  await palette.locator('[data-creation-menu="document"]').waitFor({ timeout: 1000 });
  assert.equal(await code.getAttribute('aria-expanded'), 'false');
  await escape();
  assert.equal(await menu.count(), 0);
  assert.ok(await focused(question));
  await code.hover();
  await menu.getByRole('menuitem').first().hover();
  await page.mouse.move(600, 200);
  await menu.waitFor({ state: 'detached', timeout: 1000 });
  assert.ok(await focused(question));
  await documents.focus();
  await page.keyboard.press('Tab');
  const codeHint = page.getByRole('tooltip', { name: labels.zh.code[0], exact: true });
  await codeHint.waitFor();
  await code.hover();
  await codeHint.waitFor({ state: 'detached', timeout: 1000 });
  assert.ok(await focused(code));
  const docBox = await documents.boundingBox(), codeBox = await code.boundingBox();
  await page.mouse.move(codeBox.x + codeBox.width / 2, (docBox.y + docBox.height + codeBox.y) / 2);
  await page.waitForTimeout(165);
  await documents.hover();
  await palette.locator('[data-creation-menu="document"]').waitFor({ timeout: 1000 });
  await escape();
  await code.tap();
  assert.equal(await menu.getAttribute('data-creation-menu'), 'code', 'A single tap still opens Code');
  await code.tap();
  assert.equal(await menu.count(), 0);
  assert.equal((await nodes()).length, 0);
  console.log('PASS hover opens and switches menus without a tooltip, a focus change or a new node');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await code.hover();
  const menuPaint = () => menu.evaluate(el => {
    const style = getComputedStyle(el);
    return { fill: style.backgroundColor, border: style.borderTopColor };
  });
  const resting = await menuPaint();
  const bounds = await menu.boundingBox();
  await code.click();
  const pulses = await menu.evaluate(el => {
    const animations = el.getAnimations();
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = animation.effect.getComputedTiming().duration / 4;
    }
    return animations.length;
  });
  assert.equal(pulses, 1, 'Clicking the hovered trigger highlights the menu once');
  assert.notDeepEqual(await menuPaint(), resting);
  assert.deepEqual(await menu.boundingBox(), bounds, 'Highlighting keeps the menu in place');
  await page.mouse.move(600, 200);
  await menu.evaluate(async el => {
    const [pulse] = el.getAnimations();
    pulse.play();
    await pulse.finished;
  });
  assert.deepEqual(await menuPaint(), resting, 'The highlight fades while the menu stays open');
  await documents.hover();
  await page.waitForTimeout(400);
  assert.equal(await menu.getAttribute('data-creation-menu'), 'code', 'Hover cannot replace a pinned menu');
  await documents.click();
  assert.equal(await menu.getAttribute('data-creation-menu'), 'document', 'A click explicitly switches the pinned menu');
  await page.mouse.move(600, 200);
  await page.waitForTimeout(400);
  assert.equal(await documents.getAttribute('aria-expanded'), 'true');
  await documents.click();
  assert.equal(await menu.count(), 0);
  assert.equal((await nodes()).length, 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  console.log('PASS a click briefly highlights and pins the menu until explicit dismissal or replacement');

  await openSettingsSection(page, 'general');
  assert.equal(await page.locator('[data-creation-appearance], [data-creation-option]').count(), 0);
  await escape();
  await page.locator('[data-toolbar-more]').click();
  assert.equal(await page.locator('[data-create-office], [data-create-runnable], [data-create-file], [data-create-markdown]').count(), 0);
  await documents.hover();
  await menu.waitFor();
  await documents.click();
  assert.equal(await menu.evaluate(el => el.getAnimations().length), 0, 'Reduced motion skips the highlight');
  assert.equal(await page.locator('[data-toolbar-more-panel]').count(), 0);
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), labels.zh.document.slice(1));
  assert.equal(await menu.locator('[data-create-office]').count(), 3);
  await code.click();
  assert.equal(await documents.getAttribute('aria-expanded'), 'false');
  assert.equal(await menu.getByRole('menuitem').count(), 4);
  await code.click();
  assert.equal(await menu.count(), 0);
  await documents.focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await focused(menu.locator('[data-create-file]')));
  await page.keyboard.press('ArrowDown');
  assert.ok(await focused(menu.locator('[data-create-markdown]')));
  await page.keyboard.press('End');
  assert.ok(await focused(menu.locator('[data-creation-settings]')));
  await escape();
  assert.ok(await focused(documents));
  await page.keyboard.press('ArrowUp');
  assert.ok(await focused(menu.locator('[data-creation-settings]')));
  await page.keyboard.press('ArrowLeft');
  assert.ok(await focused(documents));
  assert.equal(await menu.count(), 0);
  await openSettings('document');
  await page.screenshot({ path: output + '/document-settings.png' });
  await escape();
  assert.ok(await focused(documents));
  assert.equal((await nodes()).length, 0);
  console.log('PASS empty canvas, mutually exclusive menus, keyboard, focus and document settings');

  const emptyView = await viewport();
  await documents.click();
  await menu.locator('[data-create-file]:focus').waitFor();
  await page.keyboard.press('Enter');
  await page.locator('[data-landing-page]').waitFor({ state: 'detached' });
  const first = await nodes();
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, 'file');
  assert.equal(first[0].width, 800);
  assert.deepEqual(first[0].files, []);
  const emptyNode = page.locator('.react-flow__node[data-id="' + first[0].id + '"]');
  await emptyNode.locator('.material-upload').waitFor();
  await expectSelection([]);
  assert.deepEqual(await viewport(), emptyView, 'The first manual insertion keeps the empty canvas scale');
  assert.equal(await emptyNode.locator('.material-label').innerText(), labels.zh.document[1]);
  await code.hover();
  await moveToChoice(menu.locator('[data-create-runnable="python"]'));
  await page.mouse.down();
  await page.mouse.move(650, 550, { steps: 6 });
  await page.locator('[data-palette-drag-preview]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(await menu.count(), 1, 'Leaving the menu while dragging keeps the drop armed');
  await escape();
  await page.mouse.up();
  assert.equal(await page.locator('[data-palette-drag-preview]').count(), 0);
  assert.deepEqual(await nodes(), first);
  await documents.click();
  await page.mouse.click(400, 150);
  assert.equal(await menu.count(), 0);
  assert.deepEqual(await nodes(), first);

  for (const [width, height, lang, theme] of [[977, 912, 'zh', 'dark'], [390, 700, 'en', 'light'], [320, 380, 'zh', 'light']]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async ([lang, theme]) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
    }, [lang, theme]);
    await settle();
    const before = await palette.boundingBox();
    const tools = await palette.locator(':scope > button').evaluateAll(buttons => buttons.map(button => {
      const b = button.getBoundingClientRect(), icon = button.querySelector('svg').getBoundingClientRect();
      return { name: button.dataset.creationTrigger || button.getAttribute('aria-label'),
        offsetX: icon.x + icon.width / 2 - b.x - b.width / 2, offsetY: icon.y + icon.height / 2 - b.y - b.height / 2,
        size: icon.width, stroke: button.querySelector('svg').getAttribute('stroke-width') };
    }));
    assert.deepEqual(tools.slice(-2).map(item => item.name), ['document', 'code']);
    assert.ok(!tools.some(item => /分区|frame|Markdown/i.test(item.name)), 'No standalone frame or Markdown action');
    assert.equal(await palette.locator(':scope > [data-create-frame], :scope > [data-create-markdown]').count(), 0);
    assert.ok(tools.every(item => Math.abs(item.offsetX) < .1 && Math.abs(item.offsetY) < .1
      && item.size === tools[0].size && item.stroke === tools[0].stroke), JSON.stringify(tools));
    assert.equal(await palette.locator(':scope > button[aria-haspopup="menu"]').count(), 2);
    if (width === 320) {
      await documents.hover();
      await moveToChoice(menu.locator('[data-create-office="docx"]'));
      await escape();
    }
    for (const type of ['document', 'code']) {
      const scene = type + '-' + width;
      const [title, ...options] = labels[lang][type];
      const button = trigger(type);
      assert.equal(await button.getAttribute('aria-label'), title);
      await button.click();
      assert.equal(await button.getAttribute('aria-expanded'), 'true');
      assert.equal(await button.getAttribute('aria-controls'), await menu.getAttribute('id'));
      assert.equal(await menu.getAttribute('aria-orientation'), 'vertical');
      assert.equal(await palette.getByRole('menu', { name: title, exact: true }).count(), 1);
      assert.deepEqual(await palette.boundingBox(), before);
      const rect = await menu.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width && rect.y >= 0 && rect.y + rect.height <= height, scene);
      assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1), scene);
      const items = menu.getByRole('menuitem');
      assert.deepEqual(await items.allInnerTexts(), options, scene);
      const rows = await items.evaluateAll(items => items.map(item => {
        const box = item.getBoundingClientRect();
        const icon = item.querySelector('svg').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(item.lastChild);
        return { y: box.y, bottom: box.bottom, icon: icon.x, label: range.getBoundingClientRect().x,
          offset: icon.y + icon.height / 2 - box.y - box.height / 2 };
      }));
      assert.ok(rows.every((row, i) => (!i || row.y >= rows[i - 1].bottom) && Math.abs(row.offset) < 1
        && row.icon === rows[0].icon && row.label === rows[0].label && row.icon < row.label), scene + ' aligns all rows');
      assert.equal(await menu.getByRole('separator').count(), 1);
      assert.equal(await items.last().getAttribute('data-creation-settings'), type);
      assert.equal(await items.last().getAttribute('aria-haspopup'), 'dialog');
      for (const name of options) await menu.getByRole('menuitem', { name, exact: true }).click({ trial: true });
      await page.mouse.move(width - 5, height - 5);
      await settle();
      await page.screenshot({ path: output + '/' + scene + '.png' });
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowDown');
      assert.ok(await focused(items.nth(1)), scene);
      await page.keyboard.press('ArrowUp');
      assert.ok(await focused(items.first()), scene);
      await escape();
      assert.ok(await focused(button));
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
    }
    console.log('PASS vertical icon and label alignment, trigger order, menu names and keyboard navigation at', width);
  }
  const zoom = percent => page.evaluate(async percent => {
    localStorage.setItem('thoughtdag.appZoom', String(percent));
    (await window.__importLive('/src/lib/app-zoom.ts')).initAppZoom();
    window.dispatchEvent(new Event('resize'));
  }, percent);
  await zoom(200);
  await page.waitForFunction(() => document.querySelector('[data-canvas-header]').dataset.toolbarDensity === 'minimal'
    && getComputedStyle(document.querySelector('[data-content-palette]')).gridTemplateColumns.split(' ').length === 3);
  await settle();
  await page.screenshot({ path: output + '/toolbar-zoom.png' });
  const liveBeforeZoom = await nodes();
  await page.mouse.move(0, 0);
  const visibleFocus = async target => {
    assert.ok(await target.evaluate(button => {
      const box = button.getBoundingClientRect(), parent = button.parentElement.getBoundingClientRect();
      return document.activeElement === button && box.y >= parent.top - 1 && box.bottom <= parent.bottom + 1
        && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'The entire focused action fits its scroll area and receives pointer input: ' + target);
  };
  for (const group of [page.locator('.react-flow__controls'), palette]) {
    const buttons = group.locator(':scope > button');
    await buttons.first().focus();
    for (let i = 0; i < await buttons.count(); i++) {
      if (i) await page.keyboard.press('Tab');
      await settle();
      await visibleFocus(buttons.nth(i));
    }
  }
  const compact = await palette.boundingBox();
  const header = await page.locator('[data-canvas-header]').boundingBox();
  const controls = await page.locator('.react-flow__controls').boundingBox();
  assert.ok(compact.y >= header.y + header.height && compact.x >= controls.x + controls.width,
    'The palette clears the wrapped header and zoom controls ' + JSON.stringify({ compact, header, controls }));
  for (const button of [documents, code]) {
    await button.click();
    assert.ok(await menu.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
        && el.scrollWidth <= el.clientWidth + 1;
    }), 'The menu stays within the zoomed window');
    await menu.getByRole('menuitem').last().click({ trial: true });
    await escape();
  }
  await code.press('ArrowUp');
  const choices = menu.getByRole('menuitem');
  for (const [width, height, percent] of [[390, 520, 200], [390, 520, 175], [285, 335, 125], [740, 440, 100]]) {
    await page.setViewportSize({ width, height });
    await zoom(percent);
    await settle();
    const bounds = await menu.boundingBox(), anchor = await palette.boundingBox();
    const beside = bounds.x >= anchor.x + anchor.width;
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1
      && bounds.y + bounds.height <= height + 1, JSON.stringify({ width, height, percent, bounds }));
    assert.ok(beside || bounds.y >= anchor.y + anchor.height || bounds.y + bounds.height <= anchor.y,
      'The menu leaves its trigger group accessible');
    if (width === 740) assert.ok(beside, 'Use the right column when it fits');
    await visibleFocus(choices.last());
    await page.keyboard.press('Home');
    await visibleFocus(choices.first());
    await page.keyboard.press('End');
    await visibleFocus(choices.last());
  }
  await escape();
  assert.ok(await focused(code));
  assert.deepEqual(await nodes(), liveBeforeZoom);
  await page.setViewportSize({ width: 320, height: 380 });
  await settle();
  console.log('PASS reachable controls, stable menu and keyboard focus through changes in width, height and app zoom');
  await openSettings('code');
  const path = page.locator('[data-default-python]');
  const save = page.locator('[data-code-settings] [data-editor-action="save"]');
  const python = '/fixture/bin/python';
  await path.fill(python);
  await clickSettingsBackdrop(page);
  assert.equal(runner.requests.length, 0, 'Closing settings never validates or runs a program');
  await page.setViewportSize({ width: 1200, height: 820 });
  await openSettings('code');
  assert.equal(await path.inputValue(), python);
  await save.click();
  await page.waitForFunction(() => localStorage.getItem('thoughtdag.defaultPythonPath') === '/fixture/bin/python');
  await page.screenshot({ path: output + '/code-settings.png' });
  await escape();
  await code.hover();
  await menu.locator('[data-create-runnable="python"]').click();
  await openSettings('code');
  await path.fill('');
  await clickSettingsBackdrop(page);
  await openSettings('code');
  assert.equal(await path.inputValue(), '', 'A cleared draft survives closing settings');
  await save.click();
  await escape();
  for (const kind of ['notebook-cell', 'cli']) {
    await code.click();
    await menu.locator(`[data-create-runnable="${kind}"]`).click();
  }
  const scripts = (await nodes()).slice(1);
  assert.deepEqual(scripts.map(item => item.kind), ['python', 'notebook-cell', 'cli']);
  assert.deepEqual(scripts.map(item => item.env), [{ type: 'local', pythonPath: python }, undefined, undefined]);
  assert.equal(runner.executions().length, 0);
  console.log('PASS menu geometry, drag cancellation, code settings, retained drafts and explicit creation without execution');

  for (const format of ['docx', 'xlsx', 'pptx']) {
    const count = (await nodes()).length;
    const before = await viewport();
    if (format === 'xlsx') await page.evaluate(id => window.__store.getState().setSelectedNodeId(id), first[0].id);
    await documents.hover();
    const item = menu.locator(`[data-create-office="${format}"]`);
    if (format === 'xlsx') {
      // Asynchronous document creation can finish after the camera has moved.
      await page.evaluate(() => window.addEventListener('pointerup', event => {
        window.dropTarget = window.__rf.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      }, { once: true, capture: true }));
      await item.hover();
      await page.mouse.down();
      await page.mouse.move(870, 480, { steps: 8 });
      await page.mouse.up();
    } else await item.click();
    await page.waitForFunction(count => window.__store.getState().nodes.length > count, count);
    const created = await nodes();
    assert.equal(created.length, count + 1);
    const node = created.at(-1);
    assert.equal(node.width, 800);
    assert.ok(node.files.length === 1 && node.files[0].endsWith('.' + format));
    if (format === 'xlsx') {
      const target = await page.evaluate(() => window.dropTarget);
      assert.deepEqual(node.position, { x: target.x - 200, y: target.y - 60 });
      await page.waitForTimeout(550);
      await expectSelection([node.id]);
      assert.deepEqual(await viewport(), before, 'Asynchronous pointer drops never pull the camera');
    }
    await page.keyboard.press('Control+z');
    await settle();
    assert.equal((await nodes()).length, count, 'Undo removes the node and its document together');
  }
  console.log('PASS empty slot, three new file formats, drop placement and one-step undo');

  // Start away from the original cards. A delayed insertion used to shift
  // each successive top by 50 canvas units and reset the zoom to 100%.
  // At 50% this viewport fits four default code cards across and two rows.
  await page.setViewportSize({ width: 1850, height: 900 });
  await page.evaluate(() => {
    const state = window.__store.getState();
    state.setSelectionGeometry(state.nodes.map(n => n.id), { width: 510 });
  });
  await page.evaluate(() => window.__rf.setViewport({ x: -6000, y: -3700, zoom: .5 }));
  await settle();
  const original = await nodes(), start = await viewport();
  const addCode = async kind => {
    await code.click();
    await menu.locator('[data-create-runnable="' + kind + '"]').click();
  };
  await addCode('python');
  await page.waitForTimeout(550);
  for (const kind of ['python', 'notebook-cell', 'cli']) await addCode(kind);
  await documents.click();
  await menu.locator('[data-create-file]').click();
  await documents.click();
  await menu.locator('[data-create-markdown]').click();
  await palette.locator(':scope > button').first().click();
  await page.waitForTimeout(550);
  const placed = await nodes();
  assert.deepEqual(placed.slice(0, original.length), original);
  const cards = placed.slice(original.length);
  assert.deepEqual(cards.map(n => n.kind), ['python', 'python', 'notebook-cell', 'cli', 'file', 'markdown', undefined]);
  assert.ok(cards.every(n => n.width === 800), 'Resized cards leave the initial width of new cards unchanged');
  const firstRow = cards.slice(0, 4), secondRow = cards.slice(4);
  for (const row of [firstRow, secondRow]) {
    assert.ok(row.every(n => n.position.y === row[0].position.y));
    const steps = row.slice(1).map((n, i) => n.position.x - row[i].position.x);
    assert.ok(steps.every(step => step > 800 && Math.abs(step - steps[0]) < .001));
  }
  assert.ok(secondRow[0].position.y >= firstRow[0].position.y + 480);
  assert.equal(secondRow[0].position.x, firstRow[0].position.x);
  assert.deepEqual(await viewport(), start, 'Available space requires no camera motion');
  await page.mouse.click(420, 90);
  await settle();
  await page.screenshot({ path: output + '/creation-rows.png' });

  await addCode('python');
  await addCode('python');
  await page.waitForTimeout(550);
  const shifted = await viewport();
  assert.equal(shifted.zoom, start.zoom);
  assert.equal(shifted.x, start.x);
  assert.ok(shifted.y < start.y, 'A full view scrolls only to reveal the next row');
  const latest = await nodes();
  assert.deepEqual(latest.slice(0, placed.length), placed);
  const box = await page.locator('.react-flow__node[data-id="' + latest.at(-1).id + '"]').boundingBox();
  const mini = await page.locator('.react-flow__minimap').boundingBox();
  assert.ok(box.y > 0 && box.y + box.height <= mini.y && mini.y - box.y - box.height < 24);
  assert.equal(runner.executions().length, 0);
  console.log('PASS automatic placement, aligned mixed rows, bounded scrolling and stable zoom');

  const pair = latest.slice(-2).map(node => node.id);
  await page.evaluate(ids => window.__store.getState().setSelectedNodeIds(ids), pair);
  await code.click();
  await expectSelection(pair);
  await menu.locator('[data-create-runnable="python"]').hover();
  await page.mouse.down();
  await page.mouse.move(740, 590, { steps: 6 });
  await page.locator('[data-palette-drag-preview]').waitFor();
  await escape();
  await page.mouse.up();
  await expectSelection(pair);
  assert.equal((await nodes()).length, latest.length);

  await addCode('python');
  const script = (await nodes()).at(-1);
  assert.ok(!pair.includes(script.id) && script.kind === 'python');
  await expectSelection([script.id]);
  await documents.click();
  await menu.locator('[data-create-markdown]').press('Enter');
  const note = (await nodes()).at(-1);
  assert.equal(note.kind, 'markdown');
  await expectSelection([note.id]);
  await palette.locator('[data-create-todo]').click();
  const todo = (await nodes()).at(-1);
  assert.equal(todo.kind, 'todo');
  await expectSelection([todo.id]);
  await page.evaluate(() => window.__store.getState().undo());
  await expectSelection([]);
  assert.equal((await nodes()).at(-1).id, note.id, 'One Undo removes the inserted card');
  console.log('PASS cancelled drag preserves picks, then creation transfers the selection across code, Markdown and to-do nodes');
}, async (route, path) => {
  if (!path.startsWith('/api/office/')) return false;
  await route.fulfill({ status: 503, json: { error: 'document_service_not_configured' } });
  return true;
}, { hasTouch: true, init: () => {
  localStorage.setItem('thoughtdag.lighting', 'dark');
  localStorage.setItem('thoughtdag.lang', 'zh');
  // A preference stored by the prototype must never change the production menu.
  localStorage.setItem('thoughtdag.creationMenuView', 'horizontal');
} });
