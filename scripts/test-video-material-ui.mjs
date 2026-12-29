// Exercise a bundled video through the real attachment vault, reader and To-Do List.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const subtitles = `1
00:00:00,000 --> 00:00:03,000
A short passage.

2
00:00:03,000 --> 00:00:06,000
Visible text for reading.

3
00:00:06,000 --> 00:00:08,000
Check the last caption.
`;

await withInteractionApp(async (page, settle) => {
  await page.evaluate(async () => {
    const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
    const { storeVideo } = await window.__importLive('/src/lib/video-storage.ts');
    const { emptyTodo } = await window.__importLive('/src/lib/todo.ts');
    const response = await fetch('/whats-new/zoom-ladder-zh.mp4');
    if (!response.ok) throw Error('Missing video fixture');
    const file = new File([await response.blob()], 'Zoom.mp4', { type: 'video/mp4' });
    const video = buildContentNode('file', { x: 0, y: 0 });
    video.id = 'material';
    video.data.attachments = [await storeVideo(file, 'clip')];
    const list = buildContentNode('todo', { x: 800, y: 0 });
    list.data.attachments = video.data.attachments;
    list.data.todo = { ...emptyTodo(), groups: [{ id: 'group', title: 'Check the clip', items: [
      { id: 'watch', title: 'Check the last caption', done: false, refs: [{ fileId: 'clip', seconds: 6 }] },
    ] }] };
    window.__store.setState({ nodes: [video, list], edges: [], readingRecords: {} });
    await window.__rf.setViewport({ x: 90, y: 100, zoom: .8 });
  });
  const reader = page.locator('[data-video-reader="clip"]');
  const player = reader.locator('video');
  const records = () => page.evaluate(() => window.__store.getState().readingRecords);
  await page.locator('[data-video-open]').click();
  await page.waitForFunction(() => document.querySelector('[data-video-reader] video')?.duration > 8);
  const upload = async text => {
    const chooser = page.waitForEvent('filechooser');
    await reader.locator('[data-video-subtitles]').click();
    await (await chooser).setFiles({ name: 'captions.srt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  };
  await upload(subtitles);
  const first = reader.locator('[data-cue="0"] p');
  assert.equal(await first.innerText(), 'A short passage.');
  const revised = subtitles.replace('A short passage.', 'A new opening.');
  const dialog = page.getByRole('alertdialog');
  await upload(revised);
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await first.innerText(), 'A short passage.');
  await upload(revised);
  await dialog.locator('[data-button="primary"]').click();
  await reader.getByText('A new opening.', { exact: true }).waitFor();
  console.log('PASS local video opens, subtitle replacement requires confirmation and Escape keeps the original');

  const search = reader.getByRole('searchbox');
  await search.fill('Visible');
  assert.equal(await reader.locator('[data-cue]').count(), 1);
  await reader.locator('[data-video-seek="3"]').click();
  await page.waitForFunction(() => Math.abs(document.querySelector('[data-video-reader] video').currentTime - 3) < .1);
  await player.evaluate(video => video.play());
  await page.waitForFunction(() => document.querySelector('[data-video-reader] video').currentTime > 3.25);
  await player.evaluate(video => video.pause());
  await page.locator('[data-material-reader-close]').click();
  await reader.waitFor({ state: 'hidden' });
  assert.deepEqual(await records(), {}, 'Searching, seeking, playing and closing the reader must not record a reading gesture');

  await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 100, zoom: .8 }));
  await page.locator('[data-detail="watch"]').click();
  const reference = page.locator('[data-open-ref="clip"]');
  assert.match(await reference.innerText(), /00:06/);
  await reference.click();
  await reader.locator('[data-cue="2"][data-cue-current]').waitFor();
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'material');
  assert.ok(Math.abs(await player.evaluate(video => video.currentTime) - 6) < .1);
  assert.deepEqual(await records(), {}, 'Following a To-Do List reference does not count as reading');
  console.log('PASS search, playback and a timed To-Do List reference leave reading statistics unchanged');

  await page.locator('[data-material-reader] [data-reading-entry]').click();
  await page.locator('[data-reading-mode]').click();
  await settle();
  await reader.locator('[data-cue="1"] [data-reading-text]').click({ position: { x: 8, y: 8 } });
  const [record] = Object.values(await records());
  assert.equal(record.gestures, 1);
  assert.equal(record.reads[0].kind, 'click');
  assert.equal(record.reads[0].text, 'Visible');
  console.log('PASS explicitly reading a transcript word records one gesture');
});
