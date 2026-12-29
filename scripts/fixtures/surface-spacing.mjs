import assert from 'node:assert/strict';
import { assertVisualGap, visualGap } from './visual-spacing.mjs';

// Reference values are measured in the product, before CSS zoom. Keep them
// independent of generated styles and of the layout and hit-area assertions.
export async function checkSurfaceSpacing(page, settle, setAppearance) {
  await page.evaluate(async () => {
    const id = 'api-connection:sample:local';
    window.__ui.getState().setSelectedModel(id);
    const { setModelsCache } = await window.__importLive('/src/lib/use-models.ts');
    setModelsCache({ default: id, models: [{
      id, modelId: 'local', sourceId: 'sample', provider: 'Sample', sourceLabel: 'Sample', name: 'Local',
    }] });
    window.__store.setState({ nodes: [], edges: [] });
  });
  for (const [width, lang, theme] of [
    [1440, 'zh', 'light'], [1440, 'en', 'dark'], [390, 'zh', 'dark'], [390, 'en', 'light'],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await setAppearance(page, lang, theme);
    await page.mouse.move(0, 0);
    await settle();
    await page.evaluate(() => document.fonts.ready);
    const landing = page.locator('[data-landing-page]');
    const measure = async (root, from, to, axis = 'y') => {
      const scale = await root.evaluate(el => el.currentCSSZoom);
      return visualGap(root.locator(from).first(), root.locator(to).first(), {
        axis, scale, minChannelDelta: 5, glyphOverhang: true,
      });
    };
    const check = async (root, from, to, px, axis) => {
      const result = await measure(root, from, to, axis);
      assertVisualGap([lang, width, from, 'to', to].join(' '), result, px, 2);
    };
    await check(landing, '#landing-title', '.landing-intro p', 16);
    await check(landing, '.landing-intro p', '.landing-composer', width === 390 ? 27 : 29);
    await check(landing, '.landing-composer', '.landing-document', 12);
    await check(landing, '.landing-document-copy strong', '.landing-document-copy span', lang === 'zh' ? 11 : 13);

    // Same model, same hit targets. Giving a bare trigger a fill moves the
    // visible edge to the outside of the button, even though its box stays put.
    const trigger = '.landing-execution [data-model-picker-trigger]';
    const send = '.landing-send';
    const original = await landing.locator(trigger).boundingBox();
    await check(landing, trigger, send, 33, 'x');
    const fill = await page.addStyleTag({ content: trigger + ' { background: var(--color-action) !important; }' });
    try {
      await check(landing, trigger, send, 8, 'x');
      assert.deepEqual(await landing.locator(trigger).boundingBox(), original);
    } finally {
      await fill.evaluate(el => el.remove());
    }

    // Each surface opens in isolation. Do not invoke export, storage, model
    // operations or external links to exercise an empty state.
    for (const name of ['MaterialsOverview', 'HighlightsOverview', 'TimelineOverview',
      'MemoryManager', 'BackupDialog', 'ShareDialog', 'ReleaseNotes', 'Tutorial']) {
      const show = open => page.evaluate(([name, open]) => window.__ui.getState()['set' + name + 'Open'](open), [name, open]);
      await show(true);
      const dialog = page.locator('[role="dialog"]:visible');
      await dialog.waitFor();
      await settle();
      if (name.endsWith('Overview')) {
        const title = '.overview-dialog-title ';
        await check(dialog, title + 'svg', title + '.text-section', 10, 'x');
        await check(dialog, title + '.text-section', title + '.text-meta', 9, 'x');
        const lastRow = name === 'TimelineOverview' ? ':scope > div:nth-child(2)' : '.overview-dialog-heading';
        await check(dialog, lastRow, '[data-dialog-body] p', 24);
      } else if (name === 'MemoryManager') {
        await check(dialog, '.text-page', '.text-page + div', 9);
      } else if (name === 'BackupDialog' || name === 'ShareDialog') {
        await check(dialog, '.text-title', ':scope > p', name === 'BackupDialog' ? 16 : 24);
      } else if (name === 'ReleaseNotes') {
        await check(dialog, ':scope > div:first-child > div', 'h2', lang === 'zh' ? 11 : 14);
        await check(dialog, '[data-release] > div:first-child', '[data-release] > p', lang === 'zh' ? 17 : 19);
      } else {
        // The subtitle wraps below the title at narrow widths. Measure from
        // whichever line paints last, excluding the transparent close target.
        await check(dialog, ':scope > div:first-child > div', '[data-dialog-body] > p', 21);
        await check(dialog, '[data-dialog-body] h3', '[data-dialog-body] h3 + p', lang === 'zh' ? 13 : 16);
      }
      if (['BackupDialog', 'ShareDialog', 'Tutorial'].includes(name)) {
        const close = dialog.locator('[data-icon-only]').first();
        const dimensions = await close.evaluate(el => [el.offsetWidth, el.offsetHeight]);
        assert.deepEqual(dimensions, [32, 32], name + ' preserves the full close target');
      }
      await show(false);
      await dialog.waitFor({ state: 'detached' });
    }
    console.log('PASS product entry, overviews, memory, backup, share, releases and tutorial', width, lang, theme);
  }
}
