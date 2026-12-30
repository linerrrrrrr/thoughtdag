// Exercise the shipped browser modules, including the real HTML renderer.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const app = await createTestServer({
  configFile: false, logLevel: 'error', cacheDir: 'node_modules/.vite-card-conversion',
  optimizeDeps: { noDiscovery: true, include: ['jszip', 'zod', 'docx', 'docx/html', 'react', 'zustand', 'react-dom/server', 'react-dom/client', 'react/jsx-runtime'] },
  server: { hmr: false, watch: null, open: false },
});
let browser;
try {
  await app.listen();
  const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', e => { if (e.type() === 'error') console.log(e.text().slice(0, 250)); });
  page.on('download', () => errors.push('Unexpected download'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && url.protocol.startsWith('http')) { errors.push('External resource'); return route.abort(); }
    if (url.pathname === '/cards-test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
    return route.continue();
  });
  await page.goto(origin + '/cards-test');
  const intents = await page.evaluate(async () => {
    const { cardIntent } = await import('/src/lib/side-cards/intent.ts');
    const prompts = ['为什么不用 rises？', '不要制卡，只解释一下', '怎么制作卡片？', '「请制卡」是什么意思？',
      '把刚才的内容整理成概念卡片', '制作一张 DOCX 卡片', 'Make a word card about rise', '如何修改标题？',
      '不要改标题，只改正文', '把「放回句子里」改成「句中用法」', 'Make the title bold', 'What did I change?',
      '帮我做一张讲解为什么不用 rises 的卡片', '第 2 页讲了什么？', '标题大一点', '请加一张幻灯片',
      '这里加两个例句', '这个布局怎么样？', '我刚才改了标题', '标题和例子互换位置', '把正文调成两列',
      'How should I change the title?', 'Make a card about why we use rise', 'Can you explain how to edit the card?',
      'I already changed the layout', 'Center the title', '为什么加粗？', '把背景换成浅蓝色'];
    return prompts.map((prompt, i) => {
      const intent = cardIntent(prompt, i >= 7);
      return !intent ? 'chat' : intent.write ? intent.format : 'read';
    });
  });
  assert.deepEqual(intents, ['chat', 'chat', 'chat', 'chat', 'pptx', 'docx', 'pptx', 'read', 'pptx', 'pptx', 'pptx',
    'read', 'pptx', 'read', 'pptx', 'pptx', 'pptx', 'read', 'read', 'pptx', 'pptx',
    'read', 'pptx', 'read', 'read', 'pptx', 'read', 'pptx']);
  console.log('PASS ordinary questions, negations, creation and edits are scoped by the user request');
  const test = await page.evaluate(async () => {
    const { pptxToHtml, serialize } = await import('/src/lib/side-cards/pptx-html.ts');
    const { reviseSlides } = await import('/src/lib/side-cards/pptx-merge.ts');
    const { readCardResponse } = await import('/src/lib/side-cards/response.ts');
    const { safeSlide } = await import('/src/lib/side-cards/render.ts');
    const read = action => readCardResponse(JSON.stringify({ reply: 'OK', ...action }));
    const unsafe = safeSlide('<section onclick="window.bad=1"><div style="position:fixed;background:url(https://example.invalid/);color:#132341">Test</div>' +
      '<img src="https://example.invalid/?image"><iframe src="https://example.invalid/"></iframe><script>window.bad=1</script></section>');
    if (/onclick|https|script|iframe|fixed|url\(/i.test(unsafe.outerHTML)) throw new Error('Unsafe markup');
    const layout = '<section style="padding:64px;background:#edf3fb"><h1 style="color:#132341">Moonrise</h1>' +
      '<div style="display:flex;gap:32px;margin-top:80px"><div style="flex:1;background:#fff;padding:32px">Meaning</div>' +
      '<div style="flex:1;background:#e2efea;padding:32px">In a sentence</div></div></section>';
    const first = await reviseSlides(undefined, read({ slides: [layout] }));
    const model = await pptxToHtml(first.content);
    const page = model.pages[0], texts = [...page.objects.values()];
    const title = texts.find(s => s.text === 'Moonrise'), content = texts.find(s => s.text === 'In a sentence');
    title.runs[0].xml.textContent = 'MY MOON';
    title.off.setAttribute('x', '1143000');
    // Split the second label into differently formatted runs and a hard line break.
    const label = texts.find(s => s.text === 'Meaning');
    const original = label.runs[0].xml.parentElement;
    const runWith = (word, bold) => {
      const run = original.cloneNode(true);
      run.getElementsByTagNameNS('*', 't')[0].textContent = word;
      run.getElementsByTagNameNS('*', 'rPr')[0].setAttribute('b', bold ? '1' : '0');
      return run;
    };
    original.replaceWith(runWith('Watch ', false), runWith('rise', true),
      page.xml.createElementNS(original.namespaceURI, 'a:br'), runWith('Suffix', false));
    model.zip.file(page.path, serialize(page.xml));
    const note = [...page.links.values()].find(link => link.kind === 'notesSlide')?.path;
    if (note) {
      const xml = await model.zip.file(note).async('string');
      model.zip.file(note, xml.replace('</p:spTree>', '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Private note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>'));
    }
    model.zip.file('ppt/media/untouched.png', new Uint8Array([17, 113, 248]));
    const edited = await pptxToHtml(await model.zip.generateAsync({ type: 'base64' }));
    if (!edited.html.includes('MY MOON') || !edited.html.includes('120px')) throw new Error('Did not use the live source');
    const second = await reviseSlides(edited, read({ edits: [
      { target: 's1', fill: '#F3F2EE', insertHtml: '<div style="position:absolute;left:70px;top:520px;font-size:26px;padding:16px;background:#e7fcff">Here comes the moon!</div>' },
      { target: label.target, before: 'rise', after: 'climb' },
      { target: content.target, before: 'In a sentence', after: 'Usage', color: '#276C95', x: 640, align: 'center' }],
      slides: ['<section style="padding:72px"><h1>Examples</h1><p>We watched the moon rise.</p></section>'] }));
    const result = await pptxToHtml(second.content);
    const updated = result.pages[0].objects.get(content.target);
    const added = [...result.pages[0].objects.values()].find(o => o.text === 'Here comes the moon!');
    if (!added || page.objects.has(added.target) || added.x !== 70 || added.y !== 520) throw new Error('Bad inserted object');
    const layer = { align: updated.el.querySelector('p').style.textAlign, background: result.pages[0].section.style.backgroundColor };
    const image = await result.zip.file('ppt/media/untouched.png').async('uint8array');
    const styles = result.pages[0].objects.get(label.target).runs.map(r => [r.span.textContent, r.span.style.fontWeight]);
    const rejected = [];
    for (const action of [{ edits: [{ target: 's1:10000', before: 'A', after: 'B' }] },
      { edits: [{ target: label.target, before: 'climbSuffix', after: 'Crossed a break' }] },
      { edits: [{ target: 's1', insertHtml: '<div style="position:absolute;left:70px;top:520px">Overlap</div>' }] },
      { edits: [{ target: 's1', before: 'MY MOON', after: 'Ambiguous target' }] },
      { edits: [{ target: content.target, before: 'In a sentence', after: 'Replayed' }] },
      { slides: ['<div style="height:950px">Overflow</div>'] }, { nodeId: 'other', slides: [layout] }]) {
      try { await reviseSlides(result, read(action)); rejected.push(false); } catch { rejected.push(true); }
    }
    const clean = await reviseSlides(await pptxToHtml(second.content), read({ edits: [
      { target: label.target, before: 'climb', after: '' },
      { target: added.target, before: 'moon', after: 'sun' },
    ] }));
    const revised = (await pptxToHtml(clean.content)).pages[0];
    if (revised.objects.get(added.target).text !== 'Here comes the sun!') throw new Error('Inserted text was flattened');
    const withoutWord = revised.objects.get(label.target);
    if (withoutWord.text !== 'Watch Suffix' || !withoutWord.el.querySelector('br')) throw new Error('Lost a manual break');
    result.zip.file('_xmlsignatures/sig1.xml', '<Signature/>');
    const signed = await result.zip.generateAsync({ type: 'base64' });
    try { await reviseSlides(await pptxToHtml(signed), read({ slides: [layout] })); rejected.push(false); } catch { rejected.push(true); }
    return { pages: result.pages.length, title: result.pages[0].objects.get(title.target).text,
      x: result.pages[0].objects.get(title.target).x, updated: updated.text, moved: updated.x, color: updated.runs[0].span.style.color,
      notes: !note || result.html.includes('Private note'), image: Array.from(image), styles, layer, rejected };
  });
  assert.deepEqual(test, { pages: 2, title: 'MY MOON', x: 120, updated: 'Usage', moved: 640, color: 'rgb(39, 108, 149)',
    notes: true, image: [17, 113, 248], styles: [['Watch ', ''], ['climb', 'bold'], ['Suffix', '']],
    layer: { align: 'center', background: 'rgb(243, 242, 238)' }, rejected: Array(8).fill(true) });
  console.log('PASS same-slide editable insert, background, alignment, rich text, removal and overlap protection');
  console.log('PASS sanitized HTML to native slides, latest PPTX to HTML, targeted edits, append, notes and media, stale or unsafe edits rejected');
  const doc = await page.evaluate(async () => {
    const { readCardDocument, reviseDocument } = await import('/src/lib/side-cards/document.ts');
    const { readCardResponse } = await import('/src/lib/side-cards/response.ts');
    const read = action => readCardResponse(JSON.stringify({ reply: 'OK', ...action }));
    const input = await reviseDocument(undefined, read({ paragraphs: ['Moonrise', 'We watched the moon rise.'] }));
    const index = await readCardDocument(input.content);
    const field = index.fields.find(f => f.value === 'Moonrise');
    const next = await reviseDocument({ ...input, index }, read({
      edits: [{ target: field.target, before: 'Moonrise', after: '月出' }], paragraphs: ['A new question'],
    }));
    const revised = await readCardDocument(next.content);
    const added = await reviseDocument({ ...next, index: revised }, read({ paragraphs: ['One more example'] }));
    return (await readCardDocument(added.content)).fields.map(f => f.value).filter(Boolean);
  });
  assert.deepEqual(doc, ['月出', 'We watched the moon rise.', 'A new question', 'One more example']);
  assert.deepEqual(errors, []);
  console.log('PASS editable document creation, paragraph replacement and insertion');
} finally {
  await browser?.close();
  await app.close();
}
