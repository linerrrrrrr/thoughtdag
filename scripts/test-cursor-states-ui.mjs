import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { expectCursor, expectPenCursor } from './fixtures/cursor.mjs';

await withInteractionApp(async (page, settle) => {
  await page.evaluate(async () => {
    const { createElement: h, createRoot } = await import('/scripts/fixtures/react-root.mjs');
    const { Markdown } = await window.__importLive('/src/components/Markdown.tsx');
    const { ActivityMedia } = await window.__importLive('/src/components/ui/ActivityMedia.tsx');
    const image = document.createElement('canvas').toDataURL();
    const pending = Promise.withResolvers();
    window.finishOpen = () => pending.resolve({ ok: true });
    window.desktopLocal = {
      image: async () => image,
      read: async () => ({ ok: false, reason: 'not-text' }),
      open: () => pending.promise,
    };
    const sample = document.createElement('section');
    sample.id = 'cursor-samples';
    sample.style.cssText = 'position:fixed;inset:80px;z-index:200;background:var(--color-card);overflow:auto';
    document.body.append(sample);
    const reading = document.createElement('div');
    reading.className = 'reading';
    sample.append(reading);
    createRoot(reading).render(h('div', {},
      h(Markdown, { base: 'C:/samples' }, '[Document](C:/samples/report.zip)\n\n![Image](diagram.png)'),
      h(ActivityMedia, { group: { role: 'view', entries: [{ id: 'fixture', kind: 'tool', status: 'done' }],
        images: [{ dataUrl: image }] } })));
    // Isolate cascade conflicts, including library-provided and legacy markup
    // which the current canvas does not necessarily render on every route.
    sample.insertAdjacentHTML('beforeend', `
      <div class="react-flow__node draggable" style="position:static">
        <div class="drag-handle">
          <input class="nodrag"><button class="nodrag">Run</button>
          <button disabled class="nodrag">Disabled</button><input disabled class="nodrag">
          <button disabled data-cursor="action">Unavailable</button>
          <span aria-disabled="true" data-cursor="draggable">Disabled grip</span>
          <button disabled data-cursor="unavailable">Blocked</button>
          <span data-cursor="inherit">Title</span>
        </div>
      </div>
      <div class="react-flow"><span class="react-flow__edgeupdater"></span></div>
      <mark class="cite-chip" data-node-cite="known">1</mark>
      <mark class="cite-chip unknown">?</mark><mark class="cite-chip" data-node-cite="">?</mark>
      <div class="edge-inspector"><button>Edge</button><span class="edge-inspector-relation">Relation</span></div>
      <div class="material-document-actions"><button>Document</button></div>
      <button class="pdf-document-tool">PDF</button><button class="node-ask-send">Send</button>
      <button class="canvas-toolbar-button">Tool</button><button class="agent-connection-action">Connect</button>
    `);
  });
  const root = page.locator('#cursor-samples');
  async function check(selector, expected) {
    const locator = root.locator(selector);
    assert.equal(await locator.evaluate(el => getComputedStyle(el).cursor), expected, selector);
  }
  const link = root.locator('.conversation-file-link').first();
  const image = root.locator('.reading a img');
  const tile = root.locator('.activity-image-tile');
  await expectCursor(image, 'zoom-in');
  await expectCursor(tile, 'zoom-in');
  await check('.activity-image-tile img', 'zoom-in');
  await link.hover();
  assert.equal(await link.evaluate(el => getComputedStyle(el).cursor), 'pointer');
  await link.click();
  await root.locator('.conversation-link[aria-busy="true"]').waitFor();
  await check('.conversation-link[aria-busy="true"]', 'progress');
  await page.evaluate(() => window.finishOpen());
  await root.locator('.conversation-link[aria-busy="true"]').waitFor({ state: 'detached' });
  assert.equal(await link.evaluate(el => getComputedStyle(el).cursor), 'pointer');
  for (const active of [true, false]) {
    await root.locator('.reading').evaluate((el, value) => el.toggleAttribute('data-highlighter-active', value), active);
    await settle();
    const pen = active && await expectPenCursor(root.locator('.reading'));
    for (const [selector, original] of [['.reading p:first-child', 'auto'], ['.reading p:first-child a', 'pointer'],
      ['.activity-item-heading', 'pointer'], ['.activity-image-tile img', 'zoom-in']]) {
      await check(selector, pen || original);
    }
  }
  for (const [selector, expected] of [
    ['.drag-handle', 'grab'], ['[data-cursor="inherit"]', 'grab'], ['input:enabled', 'text'],
    ['button.nodrag:enabled', 'pointer'], ['button.nodrag:disabled', 'default'], ['input:disabled', 'default'],
    ['[data-cursor="action"]', 'default'], ['[aria-disabled="true"]', 'default'], ['[data-cursor="unavailable"]', 'not-allowed'],
    ['.react-flow__edgeupdater', 'move'], ['.cite-chip.unknown', 'help'], ['[data-node-cite=""]', 'help'],
    ['[data-node-cite="known"]', 'pointer'],
  ]) await check(selector, expected);
  for (const selector of ['.edge-inspector button', '.edge-inspector-relation', '.pdf-document-tool',
    '.material-document-actions button', '.node-ask-send', '.canvas-toolbar-button', '.agent-connection-action']) {
    await check(selector, 'pointer');
    await root.locator(selector).evaluate(el => {
      if (el instanceof HTMLButtonElement) el.disabled = true;
      else el.dataset.disabled = 'true';
    });
    await check(selector, ['.node-ask-send', '.canvas-toolbar-button', '.agent-connection-action'].includes(selector)
      ? 'not-allowed' : 'default');
  }
  console.log('PASS image zoom, busy links, highlighter precedence, references, endpoint and disabled controls');
});
