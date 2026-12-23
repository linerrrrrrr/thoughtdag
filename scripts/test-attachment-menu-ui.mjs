import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null } });
try {
  if (server) {
    await server.listen();
    process.env.APP_URL = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  await withInteractionApp(async (page, settle) => {
    const output = 'local-tests/attachment-menu';
    await mkdir(output, { recursive: true });
    const { jpeg, png } = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 400;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f3f6fa';
      ctx.fillRect(0, 0, 960, 400);
      ctx.fillStyle = '#285173';
      ctx.font = '32px sans-serif';
      ctx.fillText('附件预览', 40, 60);
      [90, 170, 130, 220, 115, 180].forEach((h, i) => ctx.fillRect(40 + 145 * i, 350 - h, 94, h));
      const content = canvas.toDataURL('image/jpeg').split(',')[1];
      const figure = canvas.toDataURL('image/png');
      canvas.width = canvas.height = 4;
      const thumbnailUrl = canvas.toDataURL();
      const storage = await window.__importLive('/src/lib/disk-storage.ts');
      await storage.set('att-content:original-jpg', content);
      const attachments = [
        { id: 'photo', type: ' IMAGE/JPEG ', name: '原图.jpg', content: '', contentInVault: true,
          contentVaultId: 'original-jpg', thumbnailUrl, size: atob(content).length },
        { id: 'text', type: 'text/plain', name: '数据.txt', content: '真实内容', size: 12 },
        { id: 'pdf', type: 'application/pdf', name: '报告.pdf', thumbnailUrl, content: btoa('original'),
          pdfFileContent: btoa('saved revision'), size: 8 },
      ];
      const response = '![图表](#tdag-figure-1)';
      const nodes = [{ id: 'owner', type: 'thought', position: { x: 0, y: 0 }, width: 720, height: 650,
        dragHandle: '.drag-handle', data: { question: '查看附件', response, responses: [response], responseIndex: 0,
          insertedAnswers: [{ origin: 'material', assets: { figures: [figure] } }],
          isCollapsed: false, isEditing: false, isLoading: false, detailLevel: 'full', highlights: [], tokenCount: 10, attachments } }];
      window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
      // Exercise the actual ClipboardItem and image decoder without changing the user's clipboard.
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', { value: { write: async ([item]) => {
        const blob = await item.getType('image/png');
        const bitmap = await createImageBitmap(blob);
        window.copies.push([blob.type, bitmap.width, bitmap.height]);
        bitmap.close();
      } } });
      return { jpeg: content, png: figure.split(',')[1] };
    });
    const card = page.locator('.react-flow__node[data-id="owner"]');
    const tile = id => card.locator('[data-question-attachment="' + id + '"] [data-attachment-open]');
    const menu = page.locator('[data-attachment-menu]');
    const items = menu.getByRole('menuitem');
    const dialog = page.locator('[data-question-attachment-dialog]');
    const image = dialog.locator('[data-attachment-original]');
    const right = async (locator, names, position) => {
      await locator.click({ button: 'right', position });
      await menu.waitFor();
      assert.deepEqual(await items.allTextContents(), names);
      assert.equal(await page.locator('[data-node-context-menu]').count(), 0);
      assert.ok(await items.evaluateAll(buttons => buttons.every(button => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight
          && button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
      })));
    };
    const save = async (name, bytes) => {
      const [download] = await Promise.all([page.waitForEvent('download'), items.last().click()]);
      assert.equal(download.suggestedFilename(), name);
      assert.deepEqual(await readFile(await download.path()), bytes);
    };
    const photo = ['打开', '复制图片', '另存为'];
    const file = ['打开', '另存为'];
    await tile('photo').waitFor();
    await page.waitForTimeout(650); // Finish the initial camera fit.
    await page.evaluate(() => window.__rf.setViewport({ x: 65, y: 90, zoom: 1.3 }, { duration: 0 }));
    await settle();
    await card.locator('.drag-handle').first().click({ button: 'right' });
    await page.locator('[data-node-context-menu]').waitFor();
    await right(tile('photo').locator('img'), photo);
    await page.screenshot({ path: output + '/tile-dark.png' });
    await right(tile('text'), file);
    await save('数据.txt', Buffer.from('真实内容'));
    await right(tile('pdf'), file);
    await save('报告.pdf', Buffer.from('saved revision'));
    assert.deepEqual(await page.evaluate(() => window.copies), []);
    assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
    console.log('PASS switching attachment menus, actual file bytes, PDF revisions and no canvas selection');

    await tile('photo').press('Shift+F10');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.copies.length === 1);
    assert.deepEqual(await page.evaluate(() => window.copies), [['image/png', 960, 400]]);
    await right(tile('photo'), photo);
    await items.first().click();
    await image.waitFor();
    await right(image, photo.slice(1));
    await page.screenshot({ path: output + '/preview-dark.png' });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok(await image.evaluate(el => document.activeElement === el));
    await image.press('Shift+F10');
    await save('原图.jpg', Buffer.from(jpeg, 'base64'));
    await right(image, photo.slice(1));
    await items.first().click();
    await page.waitForFunction(() => window.copies.length === 2);
    assert.deepEqual(await page.evaluate(() => window.copies[1]), ['image/png', 960, 400]);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    console.log('PASS nested Escape, focus, keyboard copy, original JPEG download and full-resolution clipboard PNG');

    const figure = card.locator('img[alt="图表"]');
    await right(figure, photo.slice(1));
    await save('图表.png', Buffer.from(png, 'base64'));
    await right(figure, photo.slice(1));
    await items.first().click();
    await page.waitForFunction(() => window.copies.length === 3);
    assert.deepEqual(await page.evaluate(() => window.copies[2]), ['image/png', 960, 400]);
    console.log('PASS embedded PNG copy and download without a node menu');

    await card.locator('[data-edit-question]').click();
    await right(tile('photo'), photo);
    await items.first().click();
    const caption = dialog.locator('[data-attachment-text]');
    await caption.fill('保留我的草稿');
    await page.setViewportSize({ width: 500, height: 440 });
    await page.evaluate(async () => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    });
    const { width, height } = await image.boundingBox();
    await right(image, ['Copy image', 'Save as'], { x: width - 8, y: height - 8 });
    await page.screenshot({ path: output + '/preview-narrow.png' });
    await caption.click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await caption.inputValue(), '保留我的草稿');
    assert.equal(await page.evaluate(() => window.__store.getState().historyIndex), 0);
    console.log('PASS narrow English preview, outside dismissal and unchanged draft/history');
  });
} finally {
  await server?.close();
}
