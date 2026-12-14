// Public notifications, thread/read and rollout records, without a live account.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import runtime from '../runtime/agents/codex.cjs';
import { mediaBudget, splitToolOutput } from '../runtime/agents/codex-tool-activity.mjs';

const dir = await mkdtemp(join(tmpdir(), 'activity-'));
try {
  const outfile = join(dir, 'fixture.mjs');
  await build({ stdin: { contents: `
    export * from './src/lib/activity-media';
    export * from './src/lib/activity-summary';
    export * from './src/lib/adapters/codex-appserver';
    export * from './src/lib/adapters/codex-session';`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'esm', outfile, define: { 'import.meta.env': '{}' } });
  const { activityImagePath, activityRows, activitySummary, activityWithoutMediaData, CodexSessionCollector, threadToTurns } =
    await import(pathToFileURL(outfile));
  const encoded = (await readFile('website/assets/turn-cost-carry-zh.png')).toString('base64');
  const dataUrl = 'data:image/png;base64,' + encoded;
  const sound = 'data:audio/wav;base64,UklGRmQAAAAB';
  assert.ok(dataUrl.length > 100_000);
  const image = { type: 'input_image', image_url: dataUrl };
  const items = [
    { id: 'a', type: 'imageView', path: 'D:\\图片\\a.png' },
    { id: 'b', type: 'dynamicToolCall', tool: 'view_image', arguments: { path: 'b.png' }, contentItems: [{ type: 'inputImage', imageUrl: dataUrl }] },
    { id: 'c', type: 'functionCallOutput', name: 'view_image', output: [image] },
    { id: 'failed', type: 'imageView', path: 'failed.png', status: 'failed' },
    { id: 'd', type: 'imageView', path: 'd.png' },
    { id: 'msg', type: 'agentMessage', text: 'Answer', phase: 'final_answer' },
    { id: 'e', type: 'imageView', path: 'e.png' },
    { id: 'mcp', type: 'mcpToolCall', tool: 'snapshot', server: 'test', result: {
      content: [{ type: 'text', text: 'Report' }, { type: 'image', data: encoded, mimeType: 'image/png' }] } },
    { id: 'gen', type: 'imageGeneration', result: encoded, savedPath: 'saved.png' },
    { id: 'audio', type: 'dynamicToolCall', tool: 'listen', contentItems: [{ type: 'inputAudio', audioUrl: sound }] },
    { id: 'read', type: 'commandExecution', command: 'cat a.png', commandActions: [{ type: 'read', path: 'a.png' }] },
    { id: 'web', type: 'webSearch', action: { type: 'search', queries: ['one', 'two'] },
      results: [{ title: 'Site', url: 'https://example.org' }, { url: 'javascript:void(0)' }] },
    { id: 'sub', type: 'collabAgentToolCall', tool: 'spawnAgent', agentsStates: { child: { status: 'running' } } },
  ];
  const live = new Map();
  const projector = runtime.createCodexEventProjector({ text: '', emit: event => {
    if (event.type === 'activity') live.set(event.item.id, event.item);
  } });
  for (const item of items) {
    projector.notification('item/started', { item: { ...item, status: 'inProgress' } });
    projector.notification('item/completed', { item });
  }
  projector.notification('turn/completed', { turn: { id: 't', status: 'completed', items } });
  const [turn] = threadToTurns({ turns: [{ items }] });
  assert.equal(turn.response, 'Answer');
  assert.doesNotMatch(JSON.stringify(turn.tools), /iVBOR|UklGRm/);
  for (const entries of [turn.activity, [...live.values()]]) {
    const rows = activityRows(entries, false);
    assert.deepEqual(rows.filter(r => r.group).map(r => [r.group.role, r.group.images.length]),
      [['view', 3], ['view', 1], ['view', 1], ['result', 1], ['generate', 1], ['audio', 0]]);
    assert.deepEqual(entries.find(e => e.id === 'audio').audio, [sound]);
    assert.equal(entries.find(e => e.id === 'failed').status, 'failed');
    for (const id of ['b', 'c', 'mcp', 'gen']) assert.equal(entries.find(e => e.id === id).images[0].dataUrl, dataUrl);
    assert.match(entries.find(e => e.id === 'mcp').output, /Report/);
    const slim = activityWithoutMediaData({ agentActivity: entries, agentActivities: [null, entries] });
    assert.doesNotMatch(JSON.stringify(slim), /iVBOR|UklGRm/);
    const summary = id => activitySummary(entries.find(e => e.id === id));
    assert.equal(summary('read').title, 'activity.readFile');
    assert.deepEqual(summary('web').facts.map(f => f.value), ['one', 'two', 'Site']);
    assert.equal(summary('sub').facts[0].label, 'activity.running');
  }
  console.log('PASS live and stored media agree, preserve adjacent groups and keep binary data out of text');

  const collect = capture => {
    const collector = new CodexSessionCollector(capture);
    const feed = (type, payload) => collector.feedLine(JSON.stringify({ type, payload }));
    const item = record => feed('response_item', record);
    feed('session_meta', { id: 'thread', cwd: 'D:/项目' });
    feed('turn_context', { turn_id: 'turn' });
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Review' }, image] });
    item({ type: 'function_call', call_id: 'a', name: 'view_image', arguments: '{"path":"one.png"}' });
    item({ type: 'custom_tool_call', call_id: 'b', name: 'functions.view_image', input: '{"path":"two.png"}' });
    item({ type: 'custom_tool_call_output', call_id: 'b', output: [image, image] });
    item({ type: 'function_call_output', call_id: 'a', output: [image, { type: 'input_text', text: 'kept' }] });
    item({ type: 'web_search_call', action: { type: 'find_in_page', pattern: 'price', url: 'https://example.org' } });
    item({ type: 'image_generation_call', result: encoded, revised_prompt: 'chart', status: 'completed' });
    item({ type: 'function_call_output', name: 'snapshot', output: [image,
      { type: 'input_audio', audio_url: sound }, { type: 'encrypted_content', encrypted_content: 'HIDDEN' }] });
    item({ type: 'function_call', name: 'collaboration.spawn_agent', call_id: 'child', arguments: '{"task_name":"charts","message":"Compare plots"}' });
    item({ type: 'function_call_output', call_id: 'child', output: 'Done' });
    item({ type: 'function_call', name: 'view_image', call_id: 'missing', arguments: '{"path":"missing.png"}' });
    item({ type: 'function_call_output', call_id: 'missing', output: 'Unable to locate image at missing.png' });
    item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Ready' }] });
    return collector.finish().turns[0];
  };
  const imported = collect(true);
  const rows = activityRows(imported.activity, false);
  assert.equal(imported.question, 'Review');
  assert.equal(imported.response, 'Ready');
  assert.deepEqual(rows[0].group.images.map(image => image.path), ['one.png', 'two.png', undefined]);
  assert.equal(rows[0].group.entries[0].output, 'kept');
  assert.equal(activitySummary(rows[1].entry).title, 'activity.findInPage');
  assert.equal(rows[2].group.images[0].dataUrl, dataUrl);
  assert.equal(rows[3].group.role, 'result');
  assert.equal(rows[3].group.images[0].dataUrl, dataUrl);
  assert.deepEqual(rows[3].entry.audio, [sound]);
  assert.equal(activitySummary(rows[4].entry).title, 'activity.spawn');
  assert.equal(activitySummary(rows[4].entry).subject, 'charts');
  assert.equal(rows[5].entry.status, 'failed');
  assert.equal(rows[5].group, undefined);
  assert.doesNotMatch(JSON.stringify(imported), /HIDDEN/);
  assert.doesNotMatch(JSON.stringify(imported.tools), /iVBOR|UklGRm/);
  assert.doesNotMatch(JSON.stringify(collect(false)), /iVBOR|UklGRm/);
  const legacy = activityRows([{ sourceType: 'imageGeneration', kind: 'tool', status: 'completed', details: { result: encoded } }], false);
  assert.equal(legacy[0].group.images[0].dataUrl, dataUrl);
  const mixed = activityRows([{ ...rows[0].entry, cwd: 'D:/a', images: [{}, {}] },
    { ...rows[0].entry, cwd: 'D:/b', images: [{ path: 'test.png' }] }], false);
  assert.equal(mixed[0].group.images[2].cwd, 'D:/b');
  assert.deepEqual(splitToolOutput([image, image], mediaBudget(dataUrl.length)).images.map(i => !!i.dataUrl), [true, false]);
  assert.deepEqual(splitToolOutput([{ ...image, image_url: 'https://example.org/remote.png' }]).images, [{}]);
  assert.deepEqual(splitToolOutput([{ type: 'input_audio', audio_url: 'https://example.org/test.wav' }]).audio, [null]);
  assert.equal(activityImagePath('子目录/100%20#1.png', 'D:\\工作'), 'D:/工作/子目录/100%20#1.png');
  assert.equal(activityImagePath('https://example.org', 'D:/项目'), undefined);
  assert.equal(activityImagePath('//host/file.png', 'D:/项目'), undefined);
  console.log('PASS rollout pairing, generation, mixed content, bounded import, native path safety and index exclusion');
} finally { await rm(dir, { recursive: true, force: true }); }
