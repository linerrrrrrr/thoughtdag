import assert from 'node:assert/strict';
import { componentExpectations } from './fixtures/component-expectations.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const selectors = {
  'provenance-tag': '[data-open-export-reader][data-export-page]',
  'thought-node': '[data-id="chat"] .conversation-node',
  'markdown-node': '.content-card.material-markdown',
  'file-node': '.content-card.material-file',
  'focus-panel': '.focus-panel-shell',
  'conversation-user-message': '[data-id="chat"] .conversation-user-message',
  'conversation-answer': '[data-id="chat"] .conversation-answer',
  'focus-user-message': '.focus-user-message',
  'node-metadata-editor': '[data-id="chat"] .node-metadata--editing',
  'node-summary-preview': '[data-id="summary"] .node-summary-preview',
  'node-summary-heading': '[data-id="summary"] .node-summary-heading',
  'node-summary-body': '[data-id="summary"] .node-summary-body',
  'button-inline-small': '[data-id="chat"] [data-node-metadata-save]',
};

await withInteractionApp(async (page, settle) => {
  await page.evaluate(async () => {
    const response = 'Evening by the river';
    const nodes = ['chat', 'summary', 'markdown', 'file'].map((id, index) => ({
      id, type: 'thought', dragHandle: '.drag-handle', width: 440, height: index ? 240 : 720,
      position: { x: index ? 470 : 0, y: index ? (index - 1) * 260 : 0 },
      data: {
        question: 'Where?', response, responses: [response], responseIndex: 0,
        isCollapsed: false, isLoading: false, highlights: [], attachments: [],
        detailLevel: id === 'summary' ? 'summary' : 'full',
        ...(id === 'summary' && { displayName: 'Ferry', displaySummary: response }),
        ...(id === 'chat' && { anchor: { attId: 'pages', page: 2 } }),
        ...(id === 'markdown' && { stepKind: id }),
        ...(id === 'file' && { stepKind: id, attachments: [{ id: 'pages', type: 'text/plain', name: 'source.txt', content: response }] }),
      },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForFunction(() => window.__rf.getNodes().length === 4 && window.__rf.getNodes().every(node => node.measured?.height));
  await page.evaluate(() => {
    window.__ui.getState().setPanelWidth(440);
    window.__ui.getState().setPanelOpen(true, 'chat');
  });
  await page.locator('[data-focus-panel] [data-edit-response]').waitFor();
  await settle();
  await page.evaluate(() => window.__rf.setViewport({ x: 40, y: 105, zoom: 1 }, { duration: 0 }));
  await page.locator('[data-id="chat"] [data-node-metadata-toggle]').click();
  await page.locator(selectors['button-inline-small']).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(async theme => (await window.__importLive('/src/lib/appearance.ts'))
      .useAppearance.getState().setLighting(theme, { persist: false }), theme);
    await settle();
    const expected = componentExpectations(import.meta.url, theme);
    const samples = await page.evaluate(selectors => {
      // Keep all four edges. CSS shorthands can conceal one bad corner.
      const read = ([name, selector]) => {
        const el = document.querySelector(selector);
        if (!el || !el.offsetWidth || !el.offsetHeight) throw new Error('Missing visible component ' + name);
        const css = getComputedStyle(el);
        let painted = el;
        while (painted && getComputedStyle(painted).backgroundColor === 'rgba(0, 0, 0, 0)') painted = painted.parentElement;
        const { fontSize, lineHeight, fontWeight } = css;
        const face = name === 'button-inline-small' ? getComputedStyle(el, '::after') : css;
        if (face !== css && (css.backgroundColor !== 'rgba(0, 0, 0, 0)' || face.content === 'none' ||
          face.backgroundColor === 'rgba(0, 0, 0, 0)' || face.pointerEvents !== 'none')) {
          throw new Error('Missing independent inline action paint');
        }
        const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
        const rounded = corners.map(corner => {
          const [x, y = x] = face['border' + corner + 'Radius'].split(' ').map(parseFloat);
          return [x, y];
        });
        return [name, {
          rounded, backgroundColor: painted && getComputedStyle(painted).backgroundColor,
          textColor: css.color, typography: { fontSize, lineHeight, fontWeight },
          padding: ['Top', 'Right', 'Bottom', 'Left'].map(side => css['padding' + side]),
        }];
      };
      return Object.fromEntries(Object.entries(selectors).map(read));
    }, selectors);
    for (const key of expected.keys) {
      const [name, property] = key.split('.');
      let value = expected.read(key);
      if (property.endsWith('Color')) {
        assert.match(value, /^#[\da-f]{6}$/i);
        value = 'rgb(' + value.slice(1).match(/../g).map(hex => parseInt(hex, 16)).join(', ') + ')';
      } else if (property === 'rounded' || property === 'padding') {
        const [a, b = a, c = a, d = b] = value.split(/\s+/);
        value = [a, b, c, d];
        for (const edge of value) assert.match(edge, /^\d+(?:\.\d+)?px$/);
        if (property === 'rounded') value = value.map(px => [parseFloat(px), parseFloat(px)]);
      }
      assert.deepEqual(samples[name][property], value, theme + ' ' + key);
    }
    expected.complete();
    console.log('PASS inherited colors, type, corners, painted surfaces and insets', theme);
  }
});
