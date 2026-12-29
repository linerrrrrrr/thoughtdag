// Actual dialogs and editor footers, including keyboard-only use after a resize.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { assertActionGroup, assertControlLayout, assertVisibleFocus } from './fixtures/control-layout.mjs';

await withInteractionApp(async (page, settle) => {
  const layoutErrors = [];
  page.on('console', message => {
    if (/ResizeObserver loop/.test(message.text())) layoutErrors.push(message.text());
  });
  await page.evaluate(() => {
    window.__layoutErrors = [];
    window.addEventListener('error', event => {
      if (/ResizeObserver loop/.test(event.message)) window.__layoutErrors.push(event.message);
    });
  });
  // A default transition-property of all must never delay the first measurement.
  const reduced = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;width:110px;transition:width 1s .2s';
    document.body.append(probe);
    const initial = probe.offsetWidth;
    probe.style.width = '220px';
    const final = probe.offsetWidth;
    const duration = getComputedStyle(probe, '::after').transitionDuration;
    const delay = getComputedStyle(probe).transitionDelay;
    const running = probe.getAnimations().length;
    probe.remove();
    return { initial, final, duration, delay, running };
  });
  assert.deepEqual(reduced, { initial: 110, final: 220, duration: '0s', delay: '0s', running: 0 },
    'Reduced motion must update layout in the same frame, including pseudo-elements');
  const press = async key => { await page.keyboard.press(key); await settle(); };
  const hidden = el => el.waitFor({ state: 'detached' });
  const dialog = page.getByRole('dialog').and(page.locator('[data-dialog-layout]'));
  const body = dialog.locator('[data-dialog-body]');
  const trigger = page.locator('[data-toolbar-more]').first();
  const changeSize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await settle();
  };
  async function appearance(lang, theme, zoom) {
    await page.evaluate(async ({ lang, theme, zoom }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      const { browserZoom } = await window.__importLive('/src/lib/ui-scale.ts');
      document.documentElement.style.setProperty('--app-zoom', String(zoom));
      browserZoom.setState(zoom);
      window.dispatchEvent(new Event('resize'));
      await document.fonts.ready;
    }, { lang, theme, zoom });
    await settle();
  }

  async function checkShell(name, scroll) {
    await dialog.waitFor();
    await settle();
    const result = await dialog.evaluate(panel => {
      const body = panel.querySelector('[data-dialog-body]');
      const bounds = panel.getBoundingClientRect();
      const moves = el => !!el && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);
      const horizontal = [panel, body].filter(Boolean).filter(el => el.scrollWidth > el.clientWidth + 1).length;
      const scroll = [moves(panel) && 'shell', moves(body) && 'body'].filter(Boolean);
      return { horizontal, scroll, minInset: Math.min(bounds.left, bounds.top, innerWidth - bounds.right, innerHeight - bounds.bottom),
        shellSize: [panel.clientWidth, panel.clientHeight, panel.scrollHeight],
        bodySize: body && [body.clientWidth, body.clientHeight, body.scrollHeight] };
    });
    assert.ok(result.horizontal === 0 && result.minInset >= 3 && result.scroll.length <= 1, name + ' ' + JSON.stringify(result));
    if (scroll) assert.deepEqual(result.scroll, [scroll], name + ' ' + JSON.stringify(result));
  }

  async function tutorial(name) {
    await changeSize(1240, 860);
    await trigger.focus();
    await page.evaluate(() => window.__ui.getState().setTutorialOpen(true));
    const pager = dialog.locator('[data-tutorial-pager]');
    const actions = pager.getByRole('button');
    const next = actions.last();
    await checkShell(name + ' tutorial');
    await assertActionGroup(pager, name + ' pager', { count: 6, sameRow: true });
    await assertVisibleFocus(dialog.getByRole('button').first(), 'tutorial initial focus');
    await press('Shift+Tab');
    await assertVisibleFocus(next, 'reverse Tab cycle');
    await changeSize(476, 494);
    await checkShell(name + ' narrow tutorial', 'body');
    await assertVisibleFocus(next, 'resize keeps Next');
    for (let i = 0; i < 4; i++) {
      assert.equal(await actions.nth(i + 1).getAttribute('aria-current'), 'page');
      assert.equal(await body.evaluate(el => el.scrollTop), 0, 'Start a new page at the top');
      await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await settle();
      await assertVisibleFocus(next, 'page ' + (i + 1));
      if (i !== 3) { await press('Enter'); await settle(); }
    }
    assert.equal(await next.getAttribute('data-button'), 'primary');
    await press('ArrowLeft');
    await settle();
    assert.equal(await actions.nth(3).getAttribute('aria-current'), 'page');
    await changeSize(336, 138);
    await checkShell(name + ' short tutorial', 'shell');
    await assertVisibleFocus(next, 'short window keeps Next visible');
    await changeSize(790, 660);
    await checkShell(name + ' restored tutorial');
    await press('ArrowRight');
    await settle();
    await press('Enter');
    await hidden(dialog);
    await assertVisibleFocus(trigger, 'tutorial returns to opener');
    console.log('PASS tutorial keyboard, page reset, resizing and focus', name);
  }

  async function picker(name) {
    await changeSize(660, 610);
    await page.evaluate(async () => {
      const { createElement: h, createRoot } = await import('/scripts/fixtures/react-root.mjs');
      const { default: ImportChatModal } = await window.__importLive('/src/components/ImportChatModal.tsx');
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      const onClose = () => { root.unmount(); host.remove(); };
      const conversations = Array.from({ length: 42 }, (_, i) => ({
        title: 'Document ' + i + '非常长的会话标题'.repeat(14), messageCount: 2401, source: 'pi',
        build() { throw Error('Unrequested import'); },
      }));
      root.render(h(ImportChatModal, { conversations, onClose, onDone: onClose }));
    });
    await checkShell(name + ' picker', 'body');
    const group = dialog.locator('[data-action-group]');
    const primary = group.locator('[data-button="primary"]');
    assert.ok(await primary.isDisabled());
    await assertActionGroup(group, name + ' picker footer', { count: 2, sameRow: true });
    const last = body.getByRole('checkbox').last();
    await last.check();
    assert.ok(await primary.isEnabled());
    const after = await group.boundingBox();
    await body.evaluate(el => { el.scrollTop = 0; });
    await settle();
    assert.deepEqual(await group.boundingBox(), after, 'List scroll leaves the footer in place');
    await primary.focus();
    await changeSize(330, 205);
    await checkShell(name + ' short picker', 'shell');
    await assertVisibleFocus(primary, 'picker primary after resize');
    await press('Shift+Tab');
    await assertVisibleFocus(group.getByRole('button').first(), 'picker cancel');
    await press('Shift+Tab');
    await assertVisibleFocus(last, 'last row is keyboard accessible');
    await changeSize(740, 580);
    await checkShell(name + ' restored picker', 'body');
    await assertVisibleFocus(last, 'last row survives resize');
    await press('Escape');
    await hidden(dialog);
    console.log('PASS import list, long labels, disabled state and a single scrolling region', name);
  }

  async function review(name) {
    await changeSize(772, 648);
    await page.evaluate(async () => {
      const { reviewOfficeEdits } = await window.__importLive('/src/lib/agents/office-review.ts');
      const rows = Array.from({ length: 16 }, (_, i) => ({
        nodeNumber: i + 1, name: 'Example'.repeat(20) + '.docx', location: 'Title', before: 'Original', after: 'Proposed',
      }));
      window.__reviewResult = reviewOfficeEdits(rows).then(result => [...result]);
    });
    await checkShell(name + ' review', 'body');
    const cancel = dialog.locator('[data-button="quiet"]');
    await assertVisibleFocus(cancel, 'review starts with cancel');
    await assertActionGroup(dialog.locator('[data-action-group]'), name + ' review footer', { count: 2, sameRow: true });
    await changeSize(324, 138);
    await checkShell(name + ' short review', 'shell');
    await assertVisibleFocus(cancel, 'short review cancel');
    await press('Escape');
    await hidden(dialog);
    assert.deepEqual(await page.evaluate(() => window.__reviewResult), []);
    console.log('PASS document review keeps the non-destructive default and cancels all proposals', name);
  }

  async function share(name) {
    await changeSize(1120, 760);
    await trigger.focus();
    await page.evaluate(() => window.__ui.getState().setShareDialogOpen(true));
    await checkShell('share ' + name);
    const dispatch = dialog.locator('[data-share-fullfile]');
    const mark = dialog.getByRole('checkbox');
    await assertVisibleFocus(dialog.locator('[data-icon-only]'), 'Share starts at Close');
    await changeSize(320, 136);
    await checkShell('share narrow ' + name, 'shell');
    await press('Tab');
    await assertVisibleFocus(dispatch, 'Export after shrinking');
    await press('Tab');
    await assertVisibleFocus(mark, 'Read-only option after shrinking');
    const before = await mark.isChecked();
    await press('Space');
    assert.notEqual(await mark.isChecked(), before);
    await press('Escape');
    await hidden(dialog);
    await changeSize(1120, 760);
    await page.evaluate(() => window.__ui.getState().setShareDialogOpen(true));
    await checkShell('share reopened ' + name);
    assert.notEqual(await mark.isChecked(), before, 'The same session keeps its choice without exporting');
    await press('Escape');
    await hidden(dialog);
    console.log('PASS share remains keyboard accessible without exporting', name);
  }

  async function exitReview() {
    await changeSize(1070, 840);
    await page.evaluate(async () => {
      // Fail a synthetic pending write during a simulated unload. Do not
      // create a file, request a native close or leave the isolated app.
      const { beginPdfDocumentSave } = await window.__importLive('/src/lib/pdf-document-cache.ts');
      window.__oldDesktop = window.desktop;
      window.__closeAttempts = 0;
      window.desktop = { closeWindow() { window.__closeAttempts++; } };
      const end = beginPdfDocumentSave({ refs: 1, key: 'layout-test' }, {
        name: 'unsaved'.repeat(40) + '.pdf', projectId: 'fixture', nodeId: 'draft', attachmentId: 'sample',
      });
      if (!end) throw Error('Missing pending PDF save');
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      end('storage.writeFailed');
    });
    const review = page.locator('[data-window-exit] [role="alertdialog"]');
    const choices = review.locator('[data-action-group]').last();
    await review.waitFor();
    await settle();
    await assertVisibleFocus(choices.getByRole('button').last(), 'Stay is the safe default');
    await changeSize(320, 240);
    assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
    await assertVisibleFocus(choices.getByRole('button').last(), 'Stay after a resize');
    await press('Shift+Tab');
    await assertVisibleFocus(choices.getByRole('button').first(), 'Review the discard request');
    await press('Enter');
    await assertVisibleFocus(choices.getByRole('button').first(), 'Cancel is the default for discard');
    await press('Escape');
    await review.getByRole('alert').waitFor();
    await assertVisibleFocus(choices.getByRole('button').last(), 'Returning to the unsaved items');
    await press('Escape');
    await hidden(review);
    assert.equal(await page.evaluate(() => {
      window.desktop = window.__oldDesktop;
      return window.__closeAttempts;
    }), 0);
    console.log('PASS long unsaved filename, safe defaults, layered Escape and no native close');
  }

  async function pendingFiles() {
    await changeSize(1040, 850);
    await page.evaluate(async () => {
      const { getOfficeSession } = await window.__importLive('/src/lib/office-document-session.ts');
      const storage = await window.__importLive('/src/lib/persistence.ts');
      await storage.flushLocalSaves();
      // Simulate three parked drafts. No document is loaded or written.
      const drafts = ['ready', 'loading', 'saving'].map(state => {
        const doc = getOfficeSession('fixture', state, { id: state, name: state + '.docx' });
        return Object.assign(doc, { dirty: true, status: state === 'loading' ? state : 'ready', saving: state === 'saving' });
      });
      window.__pendingReview = { drafts, storage };
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    });
    const review = page.locator('[data-window-exit] [role="alertdialog"]');
    await review.waitFor();
    const close = state => review.getByRole('listitem').filter({ hasText: state + '.docx' }).locator('[aria-describedby]').first();
    const action = close('ready');
    assert.equal(await close('loading').isEnabled(), false, 'Wait for this document to load');
    assert.equal(await close('saving').isEnabled(), false, 'Wait for this document to finish saving');
    assert.ok(await action.isEnabled(), 'A different file can be reviewed independently');
    for (const [lang, width, zoom] of [['zh', 920, 1], ['en', 370, 1.25], ['en', 320, 1.5]]) {
      await appearance(lang, lang === 'zh' ? 'light' : 'dark', zoom);
      await changeSize(width, 850);
      await action.focus();
      await settle();
      await assertVisibleFocus(action, 'Ready file ' + width);
      const before = await action.boundingBox();
      await page.evaluate(async () => {
        const test = window.__pendingReview;
        await test.storage.flushLocalSaves();
        test.release = test.storage.deferCanvasAutosave();
        const state = window.__store.getState();
        state.setNodes([...state.nodes]);
      });
      await settle();
      assert.equal(await page.evaluate(() => window.__pendingReview.storage.getLocalSaveStatus()), 'saving');
      assert.ok(await action.isEnabled());
      const status = review.locator('[role="status"][data-action-status]');
      assert.ok(await status.evaluate(el => {
        const hint = el.querySelector('[data-tooltip]');
        const icon = hint?.querySelector('svg')?.getBoundingClientRect();
        return icon && icon.width > 0 && icon.right <= el.getBoundingClientRect().right
          && hint.dataset.tooltip && hint.dataset.tooltip === el.textContent;
      }), 'Keep both the indicator and its full description at ' + width);
      assert.deepEqual(await action.boundingBox(), before, 'A pending write moved the focused file action at ' + width);
      await assertVisibleFocus(action, 'During a background save ' + width);
      await page.evaluate(async () => {
        const test = window.__pendingReview;
        test.release();
        await test.storage.flushLocalSaves();
      });
      await settle();
      assert.deepEqual(await action.boundingBox(), before, 'Write completion displaced the file action at ' + width);
      assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    // Simulate the third file finishing and the first still checking its
    // revision. A new close must not race the reserved confirmation layer.
    await page.evaluate(() => {
      const test = window.__pendingReview;
      test.drafts[2].saving = false;
      test.drafts[0].readingTask = new Promise(resolve => { test.finishCheck = resolve; });
    });
    await press('Enter');
    assert.ok(await close('saving').isDisabled(), 'Do not accept a competing file request during the version check');
    await page.evaluate(() => window.__pendingReview.finishCheck());
    const choice = page.locator('[data-office-close-dialog]');
    await choice.waitFor();
    await assertVisibleFocus(choice.locator('[data-office-cancel]'), 'Cancel remains the safe choice');
    await press('Escape');
    await hidden(choice);
    await review.waitFor();
    assert.ok(await action.isEnabled());
    assert.ok(await close('saving').isEnabled(), 'Release the single decision layer on cancellation');
    await press('Escape');
    await hidden(review);
    assert.ok(await page.evaluate(() => {
      const { drafts } = window.__pendingReview;
      const retained = drafts.every(doc => doc.dirty && !doc.closing);
      drafts.forEach(doc => Object.assign(doc, { status: 'idle', dirty: false, saving: false, readingTask: undefined }));
      delete window.__pendingReview;
      return retained;
    }));
    console.log('PASS per-file eligibility, stable background save feedback and two levels of Escape');
  }

  async function releases() {
    await changeSize(1160, 820);
    const url = new URL(page.url());
    url.search = '?dv=99.0.0&wn=1';
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const current = page.locator('[data-whats-new]');
    await current.waitFor({ timeout: 30000 });
    await checkShell('announcements', 'body');
    await assertVisibleFocus(current.locator('[data-button="primary"]'), 'Dismiss update');
    await changeSize(320, 148);
    await checkShell('announcements on a short screen', 'shell');
    await assertVisibleFocus(current.locator('[data-button="primary"]'), 'Dismiss update when space runs out');
    await press('Shift+Tab');
    await assertVisibleFocus(current.locator('[data-whats-new-star]'), 'Secondary link');
    await press('Shift+Tab');
    await assertVisibleFocus(current.locator('[data-whats-new-all]'), 'View all releases');
    await press('Enter');
    await hidden(current);
    await page.locator('[data-release-notes]').waitFor();
    await checkShell('history on a short screen', 'shell');
    await changeSize(1120, 780);
    await checkShell('history after expanding', 'body');
    await body.focus();
    await press('End');
    await page.waitForFunction(() => document.querySelector('[data-release-notes] [data-dialog-body]').scrollTop > 0);
    await press('Shift+Tab');
    await assertVisibleFocus(dialog.locator('[data-button="secondary"]'), 'Close while the last release is in view');
    await press('Escape');
    await hidden(dialog);
    assert.equal(await current.count(), 0, 'Switching to the history does not reopen the old dialog');
    console.log('PASS announcement, history, scrolling handoff and return to the canvas');
  }

  async function backup() {
    await appearance('en', 'dark', 1.25);
    await changeSize(790, 625);
    await page.evaluate(async () => {
      // Stand in for both endpoints. No directory picker or file is used.
      window.desktopAgents = {
        pickCwd: async () => '/synthetic/' + 'UnbrokenFolder'.repeat(8),
        backupJson: async () => ({ file: 'sample' }),
      };
      window.__store.setState({
        nodes: [{ id: 'preview', type: 'thought', position: { x: 0, y: 0 },
          data: { question: 'Fixture', response: 'Answer', responses: ['Answer'], highlights: [], attachments: [] } }],
        edges: [],
      });
      const { enableAutoBackup } = await window.__importLive('/src/lib/local-backup.ts');
      if (!await enableAutoBackup()) throw Error('Unable to initialize the isolated backup fixture');
      window.desktopAgents.backupJson = () => new Promise(done => { window.__finishBackup = () => done({ file: 'test' }); });
      window.__ui.getState().setBackupDialogOpen(true);
    });
    await checkShell('backup ready');
    const group = dialog.locator('[data-action-group]');
    const primary = group.locator('[data-backup-now]');
    const boxes = () => group.getByRole('button').evaluateAll(list => list.map(el => el.getBoundingClientRect().toJSON()));
    const name = await primary.textContent(), before = await boxes();
    await primary.click();
    await primary.locator('[data-button-progress]').waitFor();
    assert.equal(await primary.getAttribute('aria-busy'), 'true');
    assert.ok(await primary.isDisabled());
    assert.equal(await dialog.getByRole('button', { name: name.trim() }).count(), 1);
    assert.deepEqual(await boxes(), before, 'Busy indicator does not reflow its neighbors');
    await assertActionGroup(group, 'busy backup', { count: 3, alignEnd: false });
    await page.waitForFunction(() => !!window.__finishBackup);
    await page.evaluate(() => window.__finishBackup());
    await hidden(primary.locator('[data-button-progress]'));
    assert.ok(await primary.isEnabled());
    assert.deepEqual(await boxes(), before, 'The enabled state restores the same geometry');
    await settle();
    await assertVisibleFocus(primary, 'return to the triggering button after backup');
    await page.evaluate(() => {
      window.__failBackup = null;
      window.desktopAgents.backupJson = () => new Promise((_, reject) => { window.__failBackup = () => reject(Error('Synthetic failure')); });
    });
    await primary.press('Enter');
    await page.waitForFunction(() => !!window.__failBackup);
    await settle();
    assert.ok(await dialog.evaluate(el => el === document.activeElement), 'Keep focus inside the waiting dialog');
    const another = group.locator('button').nth(1);
    await another.focus();
    await page.evaluate(() => window.__failBackup());
    await hidden(primary.locator('[data-button-progress]'));
    await settle();
    await assertVisibleFocus(another, 'A failed request must not take back focus');
    await primary.focus();
    const feedback = page.locator('[data-feedback-stack]');
    const latest = feedback.locator('[data-toaster]').locator(':scope > div').last();
    await feedback.waitFor();
    await changeSize(310, 209);
    await checkShell('long backup path', 'shell');
    await assertVisibleFocus(primary, 'backup action after resize');
    const clearOfFocus = async () => {
      const rect = await feedback.boundingBox(), target = await primary.boundingBox();
      assert.ok(rect && rect.height > 0 && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 311 && rect.y + rect.height <= 210,
        'Feedback stays on screen ' + JSON.stringify(rect));
      assert.ok(rect.y + rect.height <= target.y || rect.y >= target.y + target.height,
        'Feedback covers the focused backup button ' + JSON.stringify({ rect, target }));
    };
    await clearOfFocus();
    await page.evaluate(() => window.__ui.setState({
      ladderJob: { running: true, total: 12, done: 2, skipped: 0, failed: 0, model: 'LongName'.repeat(25) },
      toasts: ['Long older message '.repeat(8), 'Newest'].map((message, id) => ({ id: String(id), message, kind: 'info' })),
    }));
    const job = feedback.locator('[data-ladder-job]');
    await job.waitFor();
    await settle();
    await settle();
    await clearOfFocus();
    const positions = await feedback.evaluate(el => {
      const list = el.querySelector('[data-toaster]');
      const box = el.getBoundingClientRect(), toast = list.lastElementChild.getBoundingClientRect();
      return {
        overflow: el.scrollWidth - el.clientWidth,
        gap: el.querySelector('[data-ladder-job]').getBoundingClientRect().top - list.getBoundingClientRect().bottom,
        latestVisible: toast.bottom > box.top + 8 && toast.top < box.bottom - 8,
        scrollable: el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto',
      };
    });
    assert.ok(positions.overflow <= 1 && positions.gap > 0 && positions.scrollable && positions.latestVisible, JSON.stringify(positions));
    assert.match(await latest.textContent(), /Newest/);
    await assertVisibleFocus(primary, 'backup action during multiple notifications');
    await press('Escape');
    await hidden(dialog);
    await changeSize(970, 740);
    await settle();
    await feedback.locator('[data-toaster] button').last().click();
    assert.equal(await feedback.locator('[data-toaster] button').count(), 1);
    await page.evaluate(() => window.__ui.setState({ toasts: [], ladderJob: null }));
    await hidden(feedback);
    console.log('PASS busy focus, button sizes, multiple notifications and a simultaneous long-running task');
  }

  async function editor() {
    await appearance('en', 'light', 1);
    await changeSize(1020, 1000);
    await page.evaluate(async () => {
      const { createElement: h, createRoot } = await import('/scripts/fixtures/react-root.mjs');
      const { default: Editor } = await window.__importLive('/src/components/ui/HighlightPromptSettings.tsx');
      const host = document.createElement('section');
      host.id = 'editor-width';
      host.style.cssText = 'position:fixed;inset:40px auto auto 40px;width:640px;z-index:95;background:var(--color-card)';
      document.body.append(host);
      window.__editorRoot = createRoot(host);
      window.__editorRoot.render(h(Editor));
    });
    const host = page.locator('#editor-width'), group = host.locator('.editor-actions');
    const field = host.locator('textarea');
    const cancel = group.locator('[data-editor-action="cancel"]'), save = group.locator('[data-editor-action="save"]');
    await field.fill('Interaction test');
    const initial = await field.inputValue();
    await press('Tab');
    await press('Tab');
    await assertVisibleFocus(cancel, 'cancel follows reset');
    await press('Tab');
    await assertVisibleFocus(save, 'save follows cancel');
    const pair = group.locator('[data-action-pair]');
    const intrinsic = await pair.evaluate(el => el.offsetWidth);
    for (const width of [640, intrinsic + 15, intrinsic - 18, 110]) {
      await host.evaluate((el, width) => { el.style.width = width + 'px'; }, width);
      await settle();
      await assertActionGroup(group, 'editor width ' + width, { count: 3 });
      const [a, b] = await Promise.all([cancel.boundingBox(), save.boundingBox()]);
      assert.equal(Math.abs(a.y - b.y) < 1, width >= intrinsic, 'Split the pair only after the full pair stops fitting');
      assert.equal(await field.inputValue(), initial);
      await assertVisibleFocus(save, 'reflow retains the focused action');
    }
    await host.evaluate(el => { el.style.width = '640px'; });
    const invalid = await page.addStyleTag({ content: '#editor-width [data-editor-action="save"] { transform: translateX(-50px) }' });
    await assert.rejects(assertActionGroup(group, 'overlap regression', { count: 3 }), /overlap regression/);
    await invalid.evaluate(el => el.remove());
    await assertActionGroup(group, 'restored footer', { count: 3, sameRow: true });
    await press('Escape');
    assert.notEqual(await field.inputValue(), initial, 'Escape discarded the uncommitted draft');
    await page.evaluate(() => { window.__editorRoot.unmount(); document.getElementById('editor-width').remove(); });
    console.log('PASS editor pair wrapping, keyboard order, retained focus and overlap rejection');
  }

  for (const [lang, theme, zoom] of [['zh', 'light', 1], ['en', 'dark', 1.5]]) {
    const name = [lang, theme, zoom].join(' ');
    await appearance(lang, theme, zoom);
    await tutorial(name);
    await picker(name);
    await review(name);
    await share(name);
  }
  await editor();
  await exitReview();
  await pendingFiles();
  await backup();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await appearance('zh', 'dark', 1);
  await tutorial('zh dark with motion');
  layoutErrors.push(...await page.evaluate(() => window.__layoutErrors));
  await releases();
  assert.deepEqual(layoutErrors, [], 'No feedback or dialog resize loops');
});
