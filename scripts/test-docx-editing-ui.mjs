// Real annotation gestures on both native DOCX engines. The same fixture can
// measure an unchanged checkout with DOCX_TEST_PROJECT and
// DOCX_EDITING_BASELINE=1. Profiling uses the same unmodified application CSS.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const baseline = process.env.DOCX_EDITING_BASELINE === '1';
const output = process.env.DOCX_EDITING_OUTPUT ?? 'local-tests/docx-editing/result.json';
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? undefined : await createTestServer({
  ...(process.env.DOCX_TEST_PROJECT && { root: path.resolve(process.env.DOCX_TEST_PROJECT) }),
  logLevel: 'error', server: { hmr: false, watch: null, open: false,
    fs: { allow: [process.cwd(), path.resolve(process.env.DOCX_TEST_PROJECT ?? '.')] } },
});
await server?.listen();
const origin = process.env.APP_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
console.log('DOCX editing fixture:', origin);
const browser = await chromium.launch({ executablePath, headless: true });
const report = { baseline, browser: browser.version(), scenarios: [] };
console.log('DOCX editing browser:', report.browser);

async function scenario(cjk) {
  console.log('Opening DOCX engine:', cjk ? 'CJK' : 'standard');
  const phrase = cjk ? '连续高亮的中文内容' : 'Continuous annotation passage';
  const plain = cjk ? '保持未标记的中文内容' : 'Unmarked passage stays clean';
  const imported = cjk ? '原有荧光笔与底纹' : 'Imported highlight and shading';
  const styled = cjk ? '样式继承的荧光笔内容' : 'Highlight inherited from a character style';
  const second = cjk ? '第二笔独立高亮内容' : 'Second independent passage';
  const result = { engine: cjk ? 'cjk' : 'standard', failures: [] };
  report.scenarios.push(result);
  const phase = name => { result.phase = name; };
  const expect = (condition, message) => {
    if (!condition) result.failures.push(message);
    if (!baseline) assert.ok(condition, message);
  };
  const file = await Packer.toBuffer(new Document({
    styles: { characterStyles: [{ id: 'InheritedInk', name: 'Inherited ink', run: { highlight: 'yellow', bold: true } }] },
    sections: [{ children: [
    new Paragraph({ children: [new TextRun({ text: phrase, bold: true })] }),
    new Paragraph(second), new Paragraph(plain),
    new Paragraph({ children: [new TextRun({ text: imported, bold: true,
      highlight: 'yellow', shading: { fill: '00FF00', type: 'clear' } })] }),
    new Paragraph({ children: [new TextRun({ text: styled, style: 'InheritedInk' })] }),
    ...Array.from({ length: Number(process.env.DOCX_EDITING_PARAGRAPHS ?? 160) }, (_, index) => new Paragraph({
      children: [new TextRun({ text: `${index + 1}. ` + (cjk
        ? '长文档只需更新正在编辑的段落。保留原始排版和分页。'
        : 'A long document only needs its changed paragraph updated. Preserve its authored layout. ').repeat(3) })],
    })),
  ] }] }));
  const context = await browser.newContext({ viewport: { width: 1540, height: 1020 },
    deviceScaleFactor: 1, locale: 'en', serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(cjk => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', cjk ? 'zh' : 'en');
  }, cjk);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  const consoleMessages = [], failedScriptRequests = [];
  const remember = (list, detail) => {
    if (list.length === 80) list.shift();
    list.push({ phase: result.phase, time: Date.now(), ...detail });
  };
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => remember(consoleMessages, {
    type: message.type(), text: message.text().slice(0, 1500), location: message.location(),
  }));
  const isScript = request => request.resourceType() === 'script'
    || /\.(?:[cm]?js|tsx?)(?:[?#]|$)/.test(request.url());
  page.on('requestfailed', request => {
    if (isScript(request)) remember(failedScriptRequests, {
      url: request.url(), failure: request.failure()?.errorText,
    });
  });
  page.on('response', response => {
    if (response.status() >= 400 && isScript(response.request())) remember(failedScriptRequests, {
      url: response.url(), status: response.status(),
    });
  });
  const engine = page.locator('[data-superdoc-scroll="editing-file"]');
  const pen = page.locator('[data-docx-highlighter]');
  const tickCount = () => page.locator('[data-overview-ruler-mark]').count();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const openPreview = async () => {
    const preview = page.locator('[data-docx-preview]');
    await preview.waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    // The camera store can publish before its DOM transform is committed.
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.react-flow__viewport');
      if (!viewport) return false;
      const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
      const camera = window.__rf.getViewport();
      return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .01 && Math.abs(matrix.f) < .01
        && camera.zoom === 1 && camera.x === 0 && camera.y === 0;
    });
    // A saved preview contains the full document. Target the visible opening
    // paragraph so pointer actionability never scrolls its very tall sheet.
    await preview.getByText(phrase, { exact: true }).first().click();
  };
  const drag = async text => {
    const coordinates = await engine.evaluate((root, text) => {
      const walker = document.createTreeWalker(root.querySelector('.superdoc-page'), NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.data.indexOf(text);
        if (start < 0) continue;
        const first = new Range(), last = new Range();
        first.setStart(node, start); first.collapse(true);
        last.setStart(node, start + text.length); last.collapse(true);
        const a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
        return { x1: a.x + 0.2, y1: a.y + a.height / 2, x2: b.x - 0.2, y2: b.y + b.height / 2 };
      }
      throw new Error(`No visible text for ${text}`);
    }, text);
    const started = performance.now();
    await page.mouse.move(coordinates.x1, coordinates.y1);
    await page.mouse.down();
    await page.mouse.move(coordinates.x2, coordinates.y2, { steps: 12 });
    await page.mouse.up();
    await settle();
    return performance.now() - started;
  };
  const runs = text => engine.evaluate(async (root, text) => {
    const found = await root.__docxSession.instance.activeEditor.doc.query.match({ select: { type: 'text', pattern: text } });
    return found.items.flatMap(item => item.blocks.flatMap(block => block.runs.map(run => ({
      text: run.text, ink: run.styles.highlight?.toLowerCase() ?? null, bold: run.styles.effective.bold,
    }))));
  }, text);
  // Inspect actual painted ink, independently of either engine's query projection.
  // V1's query result omits custom Word shading even when it is visibly painted.
  const isMarked = text => engine.evaluate((root, text) => {
    const run = [...root.querySelectorAll('.superdoc-text-run')].find(element => element.textContent.includes(text));
    if (!run) return false;
    return [run, ...run.querySelectorAll('*')].some(element => {
      const color = getComputedStyle(element).backgroundColor;
      return color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)' && color !== 'rgb(255, 255, 255)';
    });
  }, text);
  const waitMark = async (text, marked) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (await isMarked(text) === marked) return true;
      await page.waitForTimeout(40);
    }
    return false;
  };
  const cursor = async text => {
    const target = engine.locator('.superdoc-text-run').filter({ hasText: text }).first();
    const box = await target.boundingBox();
    return page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)).cursor,
      { x: box.x + 2, y: box.y + box.height / 2 });
  };
  const erase = async () => {
    if (await page.locator('[data-docx-pen-colors]').count()) {
      const button = page.locator('[data-docx-erase-highlight]');
      if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
    } else {
      await pen.press('ArrowDown');
      await page.locator('[data-docx-pen-palette] [data-docx-erase-highlight]').click();
    }
  };
  const profileSession = process.env.DOCX_EDITING_PROFILE || process.env.DOCX_EDITING_TRACE ? await context.newCDPSession(page) : undefined;
  try {
    phase('load-application');
    await page.goto(origin);
    console.log('Loaded application:', result.engine);
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await page.evaluate(({ content, size }) => {
      const node = { id: 'editing-node', type: 'thought', position: { x: 80, y: 120 }, width: 890, height: 800,
        dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
          tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
          attachments: [{ id: 'editing-file', name: 'Editing.docx', content, size,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
      window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
      window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    }, { content: file.toString('base64'), size: file.length });
    await openPreview();
    phase('open-native-document');
    await engine.locator('.superdoc-text-run').first().waitFor({ timeout: 90000 });
    console.log('Opened native document:', result.engine);
    await engine.locator('.superdoc-text-run').filter({ hasText: phrase }).first().click();
    await page.locator('[data-docx-toolbar]').waitFor();
    await page.waitForTimeout(500);
    result.initial = await engine.evaluate(async root => {
      const editor = root.__docxSession.instance.activeEditor;
      const doc = editor.doc;
      const all = await doc.query.match({ select: { type: 'text', pattern: '.+', mode: 'regex' },
        in: { kind: 'story', storyType: 'body' } });
      const probe = window.__docxEditingProbe = { fullScans: 0, queryMs: 0, queries: 0, commands: [], longTasks: [], frames: [], collecting: true };
      const match = doc.query.match.bind(doc.query);
      doc.query.match = (...args) => {
        const all = args[0].select?.pattern === '.+' && !args[0].within && (!args[0].in || args[0].in.kind === 'story');
        if (all) probe.fullScans++;
        probe.queries++;
        const start = performance.now();
        const value = match(...args);
        if (all) probe.queryMs += performance.now() - start;
        return value;
      };
      const apply = doc.format.apply.bind(doc.format);
      doc.format.apply = (...args) => {
        const value = apply(...args);
        Promise.resolve(value).then(result => probe.commands.push({ input: args[0], result }));
        return value;
      };
      new PerformanceObserver(list => {
        if (probe.collecting) probe.longTasks.push(...list.getEntries().map(entry => entry.duration));
      }).observe({ type: 'longtask' });
      let last;
      const frame = now => {
        if (!probe.collecting) return;
        if (last !== undefined) probe.frames.push(now - last);
        last = now;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      const nativeParagraphs = [];
      editor.state?.doc.descendants(node => {
        if (node.type.name === 'paragraph') { nativeParagraphs.push(node); return false; }
      });
      return { readSelectionSupported: typeof doc.format.readSelection === 'function',
        defaultQueryItems: all.items.length, defaultQueryTotal: all.total,
        nativeParagraphs: nativeParagraphs.length,
        missingParagraphIds: nativeParagraphs.filter(node => !node.attrs.paraId && !node.attrs.sdBlockId).length,
        importedParagraph: nativeParagraphs[3]?.toJSON(),
        cjk: root.classList.contains('docx-cjk-editor'), pagesInDom: root.querySelectorAll('.superdoc-page').length };
    });
    expect(result.initial.cjk === cjk, 'The fixture must exercise the intended native engine');
    expect(await isMarked(imported), 'The imported fixture must visibly contain its authored ink');
    expect(await isMarked(styled), 'The fixture must visibly inherit its character style highlight');
    if (profileSession) {
      if (process.env.DOCX_EDITING_PROFILE) {
        await profileSession.send('Profiler.enable');
        await profileSession.send('Profiler.start');
      }
      if (process.env.DOCX_EDITING_TRACE) await profileSession.send('Tracing.start', {
        categories: 'devtools.timeline,disabled-by-default-devtools.timeline'
          + (process.env.DOCX_EDITING_TRACE_DETAIL ? ',disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack,blink.user_timing' : ''),
        transferMode: 'ReturnAsStream',
      });
    }
    await pen.click();
    phase('continuous-highlights');
    result.highlightCursor = await cursor(phrase);
    expect(result.highlightCursor !== 'text' && result.highlightCursor !== 'default', 'The active highlighter must change the actual text hit target cursor');
    result.highlightMs = await drag(phrase);
    expect(await waitMark(phrase, true), 'The first native gesture must apply highlight');
    await page.waitForTimeout(350);
    result.firstStrokeScans = await engine.evaluate(() => window.__docxEditingProbe.fullScans);
    result.secondHighlightMs = await drag(second);
    expect(await waitMark(second, true), 'A following gesture must preserve its independent highlight');
    await page.waitForTimeout(350);
    result.markedTicks = await tickCount();
    result.afterHighlight = await engine.evaluate(root => ({ ...window.__docxEditingProbe, frames: undefined,
      firstParagraph: root.__docxSession.instance.activeEditor.state?.doc.child(0).toJSON() }));
    if (profileSession) {
      await mkdir(path.dirname(output), { recursive: true });
      if (process.env.DOCX_EDITING_PROFILE) {
        const { profile } = await profileSession.send('Profiler.stop');
        result.profile = path.join(path.dirname(output), `${result.engine}.cpuprofile`);
        await writeFile(result.profile, JSON.stringify(profile));
        console.log('Saved native editing profile:', result.profile);
      }
      if (process.env.DOCX_EDITING_TRACE) {
        const complete = new Promise(resolve => profileSession.once('Tracing.tracingComplete', resolve));
        await profileSession.send('Tracing.end');
        const { stream } = await complete;
        let trace = '';
        for (;;) {
          const chunk = await profileSession.send('IO.read', { handle: stream });
          trace += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString() : chunk.data;
          if (chunk.eof) break;
        }
        await profileSession.send('IO.close', { handle: stream });
        result.trace = path.join(path.dirname(output), `${result.engine}-timeline.json`);
        await writeFile(result.trace, trace);
        console.log('Saved native layout trace:', result.trace);
      }
      if (process.env.DOCX_EDITING_PROFILE_ONLY === '1') return;
    }
    expect(result.firstStrokeScans <= (cjk ? 0 : 1), 'An uncached engine may build one initial index');
    expect(result.afterHighlight.fullScans === result.firstStrokeScans,
      'A subsequent annotation must reuse the index instead of scanning the whole body');
    if (!baseline) {
      const handles = await page.locator('[data-overview-ruler-mark]').evaluateAll(items => items.map(item => item.dataset.overviewRulerMark));
      await page.keyboard.press('Escape');
      await page.locator('[data-docx-command="undo"]').click();
      expect(await waitMark(second, false) && await isMarked(phrase), 'A highlight stroke must undo in one step without changing its neighbor');
      await page.locator('[data-docx-command="redo"]').click();
      expect(await waitMark(second, true), 'Redo must restore the same visible highlight');
      await page.waitForFunction(handles => JSON.stringify([...document.querySelectorAll('[data-overview-ruler-mark]')]
        .map(item => item.dataset.overviewRulerMark)) === JSON.stringify(handles), handles);
    }
    await erase();
    phase('erase-and-export');
    result.eraseCursor = await cursor(phrase);
    expect(result.eraseCursor !== result.highlightCursor, 'Eraser and highlighter must have distinct cursors');
    const cleanVersion = await engine.evaluate(root => root.__docxSession.instance.ui.document.getVersion());
    await drag(plain);
    await settle();
    expect(await engine.evaluate(root => root.__docxSession.instance.ui.document.getVersion()) === cleanVersion,
      'Erasing unmarked text must be a no-op');
    result.eraseMs = await drag(imported);
    result.importedErased = await waitMark(imported, false);
    expect(result.importedErased, 'Eraser must remove both imported Word highlight and shading');
    if (result.importedErased) {
      expect((await runs(imported)).every(run => run.bold), 'Erasure must retain unrelated rich text formatting');
      await page.keyboard.press('Escape');
      await page.locator('[data-docx-command="undo"]').click();
      expect(await waitMark(imported, true), 'One undo must restore the erased formatting');
      await page.locator('[data-docx-command="redo"]').click();
      expect(await waitMark(imported, false), 'One redo must erase it again');
      await erase();
      await drag(styled);
      expect(await waitMark(styled, false), 'Erasure must override the inherited character style highlight');
      await page.keyboard.press('Escape');
      await page.locator('[data-docx-save]').click();
      await page.waitForFunction(() => {
        const session = document.querySelector('[data-superdoc-scroll]').__docxSession;
        return session.attachment.editedDocxRevision && !session.dirty && !session.saving;
      });
      const saved = await engine.evaluate(root => root.__docxSession.attachment.documentHighlights);
      expect(saved.some(mark => mark.text === phrase) && saved.some(mark => mark.text === second),
        'Save must retain both independent highlight anchors');
      expect(!saved.some(mark => mark.text === imported), 'Save must exclude erased highlights');
      expect(!saved.some(mark => mark.text === styled), 'Save must exclude erased inherited highlights');
      const pendingDownload = page.waitForEvent('download');
      await page.locator('[data-docx-export]').click();
      const zip = await JSZip.loadAsync(await readFile(await (await pendingDownload).path()));
      const xml = await zip.file('word/document.xml').async('string');
      const exported = await page.evaluate(({ xml, texts }) => {
        const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        return texts.map(text => {
          const paragraph = [...document.getElementsByTagNameNS(ns, 'p')].find(p =>
            [...p.getElementsByTagNameNS(ns, 't')].map(t => t.textContent).join('') === text);
          return paragraph ? {
            highlights: [...paragraph.getElementsByTagNameNS(ns, 'highlight')].map(node => node.getAttributeNS(ns, 'val')),
            shading: [...paragraph.getElementsByTagNameNS(ns, 'shd')].map(node => ({
              val: node.getAttributeNS(ns, 'val'), fill: node.getAttributeNS(ns, 'fill'),
            })),
            bold: paragraph.getElementsByTagNameNS(ns, 'b').length > 0,
            style: [...paragraph.getElementsByTagNameNS(ns, 'rStyle')].map(node => node.getAttributeNS(ns, 'val')),
          } : null;
        });
      }, { xml, texts: [imported, styled] });
      expect(exported[0]?.bold && exported[0].highlights.includes('none')
        && exported[0].highlights.every(value => value === 'none')
        && exported[0].shading.every(value => value.val === 'nil' || value.fill === 'auto'),
      'Exported DOCX must clear both highlight and shading while retaining bold');
      expect(exported[1]?.highlights.includes('none') && exported[1].style.includes('InheritedInk'),
        'Exported erasure must explicitly override inherited highlight without removing its style');
      result.exportedErasure = exported;
    }
    result.telemetry = await engine.evaluate(() => {
      const probe = window.__docxEditingProbe;
      probe.collecting = false;
      const frames = probe.frames.sort((a, b) => a - b);
      return { fullScans: probe.fullScans, queryMs: probe.queryMs, queries: probe.queries,
        longTaskCount: probe.longTasks.length, maxLongTaskMs: Math.max(0, ...probe.longTasks),
        frameP95Ms: frames[Math.floor(frames.length * .95)] ?? 0, maxFrameMs: Math.max(0, ...frames) };
    });
    if (!baseline && result.importedErased) {
      phase('queued-strokes-and-save');
      // A deliberately slow native command exposes queue races independently of
      // machine speed: finish a stroke, switch ink, finish another and save.
      await engine.evaluate(root => {
        const format = root.__docxSession.instance.activeEditor.doc.format;
        const apply = format.apply.bind(format);
        let first = true;
        format.apply = async (...args) => {
          if (first) { first = false; await new Promise(resolve => setTimeout(resolve, 800)); }
          return apply(...args);
        };
      });
      await page.locator('[data-docx-pen-colors]').click();
      await page.locator('[data-docx-ink="#ffff00"]').click();
      if (await pen.getAttribute('aria-pressed') !== 'true') await pen.click();
      expect(await pen.getAttribute('aria-pressed') === 'true', 'The first queued stroke must start with the pen enabled');
      await drag(plain);
      await page.locator('[data-docx-pen-colors]').click();
      await page.locator('[data-docx-highlighter-color]').fill('#5681b3');
      await page.locator('[data-docx-pen-colors]').click();
      expect(await pen.getAttribute('aria-pressed') === 'true', 'Changing ink must preserve the active pen');
      await drag(imported);
      await page.locator('[data-docx-save]').click();
      await page.waitForFunction(() => {
        const session = document.querySelector('[data-superdoc-scroll]').__docxSession;
        return !session.dirty && !session.saving;
      });
      const marks = await engine.evaluate(root => root.__docxSession.attachment.documentHighlights);
      result.queuedSavedMarks = marks;
      expect(marks.some(mark => mark.text === plain && mark.color.toLowerCase() === '#ffff00')
        && marks.some(mark => mark.text === imported && mark.color.toLowerCase() === '#5681b3'),
      'Immediate save after two queued, differently colored strokes must retain both exact passages');
      result.queuedStrokesSaved = true;
      await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
      phase('reload-saved-document');
      await page.reload();
      await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
      await openPreview();
      phase('repaint-saved-custom-color');
      const repainted = engine.locator('.superdoc-text-run').filter({ hasText: imported }).first();
      await repainted.waitFor();
      result.customColorAfterReload = await repainted.evaluate(element => getComputedStyle(element).backgroundColor);
      expect(result.customColorAfterReload === 'rgb(86, 129, 179)', 'A custom highlight color must survive DOCX export and native reopen');
      expect(!await isMarked(styled), 'An erased inherited highlight must stay clear after native reopen');
      phase('queued-keyboard-history');
      await repainted.click();
      await page.locator('[data-docx-toolbar]').waitFor();
      await page.locator('[data-docx-pen-colors]').click();
      await page.locator('[data-docx-ink="#ff00ff"]').click();
      if (await pen.getAttribute('aria-pressed') !== 'true') await pen.click();
      await engine.evaluate(root => {
        const format = root.__docxSession.instance.activeEditor.doc.format;
        const apply = format.apply.bind(format);
        window.__queuedHistoryCommands = 0;
        format.apply = async (...args) => {
          await new Promise(resolve => setTimeout(resolve, 400));
          const result = await apply(...args);
          window.__queuedHistoryCommands++;
          return result;
        };
      });
      await drag(phrase);
      await drag(second);
      expect(await engine.evaluate(async root => (await import('/src/lib/docx-annotation-queue.ts'))
        .hasPendingDocxAnnotations(root.__docxSession.instance)), 'The keyboard test must encounter a pending native annotation');
      result.keyboardFocus = await engine.evaluate(root => ({
        inside: root.contains(document.activeElement), target: document.activeElement?.outerHTML.slice(0, 200),
      }));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(async ({ first, second }) => {
        const root = document.querySelector('[data-superdoc-scroll]');
        const { hasPendingDocxAnnotations } = await import('/src/lib/docx-annotation-queue.ts');
        const color = text => {
          const run = [...root.querySelectorAll('.superdoc-text-run')].find(element => element.textContent.includes(text));
          return run && getComputedStyle(run).backgroundColor;
        };
        return !hasPendingDocxAnnotations(root.__docxSession.instance) && window.__queuedHistoryCommands === 2
          && color(first) === 'rgb(255, 0, 255)' && color(second) === 'rgb(255, 255, 0)';
      }, { first: phrase, second });
      await page.keyboard.press('Control+Shift+z');
      await page.waitForFunction(({ first, second }) => {
        const runs = [...document.querySelectorAll('[data-superdoc-scroll] .superdoc-text-run')];
        return [first, second].every(text => {
          const run = runs.find(element => element.textContent.includes(text));
          return run && getComputedStyle(run).backgroundColor === 'rgb(255, 0, 255)';
        });
      }, { first: phrase, second });
      result.pendingKeyboardHistory = true;
      expect(await pen.getAttribute('aria-pressed') === 'true', 'Undo and redo must preserve the active annotation tool');
      await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', isComposing: true, bubbles: true, cancelable: true,
      })));
      expect(await pen.getAttribute('aria-pressed') === 'true', 'An IME composition Escape must preserve the annotation tool');
      await page.keyboard.press('Escape');
      expect(await pen.getAttribute('aria-pressed') === 'false' && await engine.isVisible(),
        'Escape from the native input target must exit annotation and preserve the open document');
      result.nativeEscape = true;
      await mkdir(path.dirname(output), { recursive: true });
      await page.locator('[data-docx-toolbar]').screenshot({
        path: path.join(path.dirname(output), `${cjk ? 'cjk' : 'standard'}-toolbar-light.png`),
      });
      await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await page.locator('[data-docx-pen-colors]').click();
      await page.locator('[data-docx-pen-palette]').screenshot({
        path: path.join(path.dirname(output), `${cjk ? 'cjk' : 'standard'}-palette-dark.png`),
      });
      await page.locator('[data-docx-toolbar]').screenshot({
        path: path.join(path.dirname(output), `${cjk ? 'cjk' : 'standard'}-toolbar-dark.png`),
      });
    }
    expect(errors.length === 0, `No uncaught page errors: ${errors.join('; ')}`);
    phase('complete');
    console.log(JSON.stringify({ engine: result.engine, highlightMs: result.highlightMs,
      secondHighlightMs: result.secondHighlightMs, eraseMs: result.eraseMs,
      firstStrokeScans: result.firstStrokeScans, telemetry: result.telemetry,
      pendingKeyboardHistory: result.pendingKeyboardHistory, failures: result.failures }));
  } catch (error) {
    result.error = String(error.stack ?? error);
    // A missing text run can mean startup failed, the page is virtualized out,
    // or the renderer split the phrase. Capture each boundary without waiting
    // for an engine locator that may itself be missing after reload.
    result.diagnostics = await page.evaluate(() => {
      const root = document.querySelector('[data-superdoc-scroll="editing-file"]');
      const session = root?.__docxSession;
      const attachment = session?.attachment ?? window.__store?.getState().nodes
        .find(node => node.id === 'editing-node')?.data.attachments?.find(file => file.id === 'editing-file');
      const geometry = element => {
        if (!element) return null;
        const box = element.getBoundingClientRect(), style = getComputedStyle(element);
        return { tag: element.tagName, className: String(element.className),
          x: box.x, y: box.y, width: box.width, height: box.height,
          display: style.display, visibility: style.visibility,
          scrollTop: element.scrollTop, scrollLeft: element.scrollLeft,
          scrollHeight: element.scrollHeight, clientHeight: element.clientHeight };
      };
      return {
        url: location.href, viewport: window.__rf?.getViewport(), engine: geometry(root),
        application: { readyState: document.readyState, reactFlow: !!window.__rf, ui: !!window.__ui,
          store: !!window.__store, hydrated: window.__store?.persist.hasHydrated(),
          rootChildren: document.querySelector('#root')?.childElementCount },
        session: session && { status: session.status, started: session.started, suspended: !!session.suspended,
          generation: session.generation, dirty: session.dirty, saving: session.saving,
          hasInstance: !!session.instance, ownerConnected: session.owner?.isConnected },
        attachment: attachment && { name: attachment.name, revision: attachment.editedDocxRevision,
          editedContentLength: attachment.editedDocxContent?.length, editedText: attachment.editedText?.slice(0, 600) },
        preview: geometry(document.querySelector('[data-docx-preview]')),
        nodeText: document.querySelector('[data-id="editing-node"]')?.textContent.slice(0, 1200),
        firstParagraph: session?.instance?.activeEditor?.state?.doc.child(0).toJSON(),
        selection: session?.instance?.ui.selection.getSnapshot(),
        commands: window.__docxEditingProbe?.commands,
        savedMarks: attachment?.documentHighlights,
        scrollports: root ? [root, ...root.querySelectorAll('*')].filter(element =>
          /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight).map(geometry) : [],
        pages: [...root?.querySelectorAll('.superdoc-page') ?? []].map(geometry),
        painted: [...root?.querySelectorAll('.superdoc-text-run') ?? []].slice(0, 40).map(element => ({
          text: element.textContent, style: element.getAttribute('style'), background: getComputedStyle(element).backgroundColor,
          geometry: geometry(element),
        })),
      };
    }).catch(diagnosticError => ({ error: String(diagnosticError) }));
    console.error('DOCX editing failure:', result.engine, result.phase,
      JSON.stringify({ session: result.diagnostics?.session, painted: result.diagnostics?.painted?.slice(0, 4) }));
    if (!baseline) throw error;
    console.error(result.error);
  } finally {
    result.pageErrors = errors;
    result.consoleMessages = consoleMessages;
    result.failedScriptRequests = failedScriptRequests;
    await mkdir(path.dirname(output), { recursive: true });
    await page.screenshot({ path: path.join(path.dirname(output), `${cjk ? 'cjk' : 'standard'}-${baseline ? 'before' : 'after'}.png`) }).catch(() => {});
    await context.close();
  }
}

try {
  if (process.env.DOCX_EDITING_ENGINE !== 'cjk') await scenario(false);
  if (process.env.DOCX_EDITING_ENGINE !== 'standard') await scenario(true);
} finally {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser.close();
  await server?.close();
}
