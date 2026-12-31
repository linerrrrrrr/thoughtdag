#!/usr/bin/env node
// What an agent turn hands downstream, and what it spent: each runner's
// importer counts the turn's thinking (Claude Code, Pi and DSH from the
// thinking text, Codex from the running reasoning total in its token_count
// events) and keeps the count, not the text; a turn's tool steps arrive
// switched off, so a question asked below it reads only the answer.
// Switching the record on brings
// every call and result back. The turn bar reads the same state: solid for
// what goes downstream, hatched for what stays.
//
// Run: node scripts/test-turn-context.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { pixel } from './fixtures/chat-media.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'tdag-turn-'));
const bundle = join(tmp, 'turn.mjs');
const STUBS = {
  attachments: 'export const attachmentFingerprint = (a) => `${a.name}|${a.size}|${a.content?.substring(0, 100)}`;',
};
await build({
  stdin: {
    contents: `
      export { ClaudeSessionCollector } from './lib/adapters/claude-code-session';
      export { PiSessionCollector } from './lib/adapters/pi-session';
      export { DshSessionCollector } from './lib/adapters/dsh-session';
      export { CodexSessionCollector } from './lib/adapters/codex-session';
      export { turnComposition, thinkingTokens, toolStepIds } from './lib/turn-insight';
      export { buildContext, buildQuestionContext, upstreamFingerprint, upstreamParts } from './store/context-builder';
      export { canResumeTextTurn } from './lib/context-policy';
      export { graphSnapshotHash } from './lib/context-bundle';
      export { countTokens } from './utils';`,
    resolveDir: join(ROOT, 'src'),
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'silent',
  define: { 'import.meta.env.VITE_API_BASE': '""', 'import.meta.env.DEV': 'false', 'import.meta.env': '{}' },
  plugins: [{
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /\/attachments$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[a.path], loader: 'js' }));
    },
  }],
});
const m = await import(pathToFileURL(bundle).href);
rmSync(tmp, { recursive: true, force: true });
const { ClaudeSessionCollector, PiSessionCollector, DshSessionCollector, CodexSessionCollector, turnComposition, thinkingTokens, toolStepIds, buildContext, countTokens } = m;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : `\n    ${detail}`}`);
};
const feed = (c, lines) => { for (const l of lines) c.feedLine(JSON.stringify(l)); return c; };
const THINK_A = 'First I should look at the parser, then check where the tokens are counted. '.repeat(20);
const THINK_B = 'The read shows the counter; the answer is the estimate. '.repeat(10);
const qaNodes = (built) => built.nodes.filter((n) => n.data.importSource && n.data.stepKind !== 'markdown');

// Session imports may keep explicitly recorded image results. Neither the
// textual tool attachment nor a search-only collector gets the payload.
const image = { type: 'image', data: pixel.split(',')[1], mimeType: 'image/png' };
const sourceImage = { type: 'image', source: { type: 'base64', data: image.data, media_type: image.mimeType } };
const pictureReply = [{ type: 'text', text: 'Before' }, image, { type: 'text', text: 'After' }];
for (const [Collector, records] of [
  [ClaudeSessionCollector, failed => [
    { type: 'user', uuid: 'u', sessionId: 'cc', message: { role: 'user', content: 'Show the figure' } },
    { type: 'assistant', uuid: 'a', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c', name: 'Read', input: {} }] } },
    { type: 'user', uuid: 'r', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', is_error: failed, content: [sourceImage] }] } },
    { type: 'assistant', uuid: 'b', message: { role: 'assistant', content: pictureReply } },
  ]],
  [PiSessionCollector, failed => [
    { type: 'session', id: 'pi', timestamp: '2026-10-27T10:00:00.000Z' },
    { type: 'message', id: 'u', message: { role: 'user', content: 'Show the figure' } },
    { type: 'message', id: 'a', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'read', arguments: {} }] } },
    { type: 'message', id: 'r', message: { role: 'toolResult', toolCallId: 'c', isError: failed, content: [image] } },
    { type: 'message', id: 'b', message: { role: 'assistant', content: pictureReply } },
  ]],
  [DshSessionCollector, failed => [
    { type: 'session', id: 'dsh', createdAt: 1 },
    { type: 'user/message', seq: 1, data: { id: 'u', content: [{ type: 'text', text: 'Show the figure' }] } },
    { type: 'tool/call', seq: 2, data: { callId: 'c', name: 'view_image', arguments: '{}' } },
    { type: 'tool/result', seq: 3, data: { message: { source: { callId: 'c' }, content: [{ type: 'tool-result', isError: failed, content: [image] }] } } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'b', content: pictureReply } } },
  ]],
]) {
  const read = failed => qaNodes(feed(new Collector(), records(failed)).toConversation().build())[0].data;
  const data = read(false);
  const activities = data.agentActivities?.[0];
  check(Collector.name + ' stores the tool view once, outside model context', activities?.length === 1 &&
    activities[0].sourceType === 'imageView' && activities[0].images?.[0]?.dataUrl === pixel && !JSON.stringify(data.attachments).includes(image.data));
  check(Collector.name + ' preserves an assistant figure in order', data.responseMedia?.[0]?.figures?.[0] === pixel &&
    /Before\s+!\[\]\(#tdag-figure-1\)\s+After/.test(data.response) && !data.response.includes(image.data));
  check(Collector.name + ' ignores failed tool results', !read(true).agentActivities?.[0]?.length);
  check(Collector.name + ' omits media when collecting for search', !JSON.stringify(feed(new Collector(false), records(false)).finish()).includes(image.data));
}

// Scheduling markers can split one Codex answer into multiple native turns.
// Each segment starts at figure 1, but the saved answer has a single namespace.
const splitAnswer = [
  { type: 'session_meta', payload: { id: 'split-media' } },
  { type: 'turn_context', payload: { turn_id: 'start' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Compare the drawings' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: pictureReply } },
  { type: 'turn_context', payload: { turn_id: 'continued' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_image', b64_json: image.data }] } },
];
const joined = qaNodes(feed(new CodexSessionCollector(), splitAnswer).toConversation().build())[0].data;
check('Codex: inline and image-only answer segments fold without reusing a figure number',
  joined.responseMedia?.[0]?.figures?.length === 2 && /#tdag-figure-1[\s\S]*#tdag-figure-2/.test(joined.response) &&
  joined.agentActivities?.[0]?.at(-1)?.text?.includes('#tdag-figure-2'));
check('Codex: search keeps just the text of the combined answer',
  !JSON.stringify(feed(new CodexSessionCollector(false), splitAnswer).finish()).includes(image.data));

// ── Claude Code: thinking counted from its text, tools arrive switched off ──
const cc = feed(new ClaudeSessionCollector(), [
  { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 's-cc', cwd: '/w', timestamp: '2026-10-27T10:00:00Z', message: { role: 'user', content: 'Where are tokens counted?' } },
  // one message over two lines, both repeating its usage: 900 billed, the visible part a tool call
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: 's-cc', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: THINK_A, signature: 'x' }], usage: { output_tokens: 900 } } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: 's-cc', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/w/src/utils.ts' } }], usage: { output_tokens: 900 } } },
  { type: 'user', uuid: 'r1', parentUuid: 'a2', sessionId: 's-cc', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'export function countTokens(text) { /* cjk + latin/4 */ }\n'.repeat(30) }] } },
  // an older line without usage: its thinking summary is all there is to count
  { type: 'assistant', uuid: 'a3', parentUuid: 'r1', sessionId: 's-cc', message: { id: 'm2', role: 'assistant', content: [{ type: 'thinking', thinking: THINK_B, signature: 'y' }, { type: 'text', text: 'In src/utils.ts: CJK one token each, Latin four characters a token.' }] } },
]);
const ccBuilt = cc.toConversation().build();
const [ccTurn] = qaNodes(ccBuilt);
const toolCallVisible = countTokens(JSON.stringify({ file_path: '/w/src/utils.ts' })) + 8;
check('Claude Code: a message\'s thinking is its billed output beyond what it wrote, counted once over its lines; a line without usage falls back to the summary', ccTurn.data.reasoningTokens?.[0] === (900 - toolCallVisible) + countTokens(THINK_B), JSON.stringify(ccTurn.data.reasoningTokens));
check('Claude Code: the thinking text itself is not kept', !JSON.stringify(ccTurn.data).includes('First I should look at the parser'));
const ids = toolStepIds(ccTurn.data);
check('Claude Code: the tool step arrives switched off', ids.length === 1 && ids.every((id) => ccTurn.data.excludedAttachmentIds.includes(id)), JSON.stringify(ccTurn.data.excludedAttachmentIds));

// a question asked below the turn
const child = {
  id: 'child', type: 'thought', position: { x: 0, y: 400 },
  data: { ...ccTurn.data, question: 'And for code blocks?', response: '', responses: [], responseIndex: -1, attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], importSource: undefined, reasoningTokens: undefined },
};
const graph = (turn) => ({ nodes: [turn, child], edges: [{ id: 'e1', source: turn.id, target: 'child', type: 'smoothstep' }] });
const textOf = (r) => r.messages.map((x) => x.content).join('\n');
const off = textOf(buildContext('child', graph(ccTurn).nodes, graph(ccTurn).edges));
check('switched off: the question below reads the answer', off.includes('CJK one token each'));
const clean = { ...ccTurn, data: { ...ccTurn.data, attachments: [], excludedAttachmentIds: [] } };
const bare = buildContext('child', graph(clean).nodes, graph(clean).edges);
check('switched off: no file names, paths or placeholders', off === textOf(bare) && !off.includes('[Files this turn touched'), off.slice(0, 400));
check('a downstream include cannot restore a disabled tool record',
  textOf(buildContext('child', graph(ccTurn).nodes, graph(ccTurn).edges, [], ids)) === textOf(bare));
check('switched off: no call or result reaches it', !off.includes('[Execution record') && !off.includes('cjk + latin/4'));
check('a count-only import cannot forward thinking', !off.includes('look at the parser'));
const onTurn = { ...ccTurn, data: { ...ccTurn.data, excludedAttachmentIds: [] } };
const on = textOf(buildContext('child', graph(onTurn).nodes, graph(onTurn).edges));
const explicit = buildContext('child', graph(onTurn).nodes, graph(onTurn).edges, [], ids, [onTurn.id], true);
check('explicit-only matches a clean graph including token totals and sources', JSON.stringify(explicit) === JSON.stringify(bare));
check('switched on: the execution record with every result reaches it', on.includes('[Execution record') && on.includes('cjk + latin/4'));
check('enabling tools alone does not enable thinking', !on.includes('look at the parser'));

// Follow-up thinking is opt-in, belongs to one answer version and has no tool dependencies.
const follow = (turn, { reference = false, strict = false } = {}) => {
  const { nodes, edges } = graph(turn);
  if (reference) edges[0].data = { isCrossLink: true };
  return buildContext('child', nodes, edges, [], [], [], strict);
};
const withThinking = (fields) => ({ ...ccTurn, data: { ...ccTurn.data,
  responses: ['Earlier', ccTurn.data.response], responseIndex: 1, reasonings: ['OLD_THINK', 'SAVED_THINK'], ...fields } });
const unshared = withThinking({});
const shared = withThinking({ reasoningForwarded: [false, true] });
const result = follow(shared);
const message = result.messages.find(item => item.role === 'assistant');
check('saved thinking is private by default', textOf(follow(unshared)) === off);
check('only the selected version accompanies its answer, with tools still excluded',
  message?.content.includes('SAVED_THINK') && message.content.endsWith(ccTurn.data.response)
  && !/OLD_THINK|Execution record|cjk \+ latin/.test(textOf(result)));
check('turn provenance and the downstream budget reflect the actual message',
  message?.canvasSource?.nodeId === shared.id && result.layerTokens.chain > bare.layerTokens.chain
  && result.layerTokens.chain === result.messages.reduce((n, item) => n + countTokens(item.content), 0));
check('a disabled version, a live stream and an archived turn cannot share old thinking',
  [withThinking({ reasoningForwarded: [true, false] }), { ...shared, data: { ...shared.data, isLoading: true, reasoning: 'LIVE_THINK' } },
    { ...shared, data: { ...shared.data, archived: true } }].every(turn => !textOf(follow(turn)).includes('_THINK')));
check('strict context, single-turn references and re-answering the same node exclude thinking',
  textOf(follow(shared, { strict: true })) === off && !textOf(follow(shared, { reference: true })).includes('SAVED_THINK')
  && !textOf(m.buildQuestionContext(shared, [shared], [], [], false)).includes('SAVED_THINK'));
check('a count alone cannot enter context even with a stale opt-in', textOf(follow({
  ...ccTurn, data: { ...ccTurn.data, reasoningForwarded: [true] },
})) === off);
const fingerprint = turn => m.upstreamFingerprint('child', graph(turn).nodes, graph(turn).edges);
const snapshot = turn => m.graphSnapshotHash(graph(turn).nodes, graph(turn).edges);
check('only forwarded text changes downstream identity', fingerprint(shared) !== fingerprint(unshared)
  && fingerprint(unshared) === fingerprint(ccTurn) && await snapshot(shared) !== await snapshot(unshared)
  && await snapshot(unshared) === await snapshot(ccTurn));
check('the automatic change detector receives no thinking text',
  !JSON.stringify(m.upstreamParts('child', graph(shared).nodes, graph(shared).edges)).includes('SAVED_THINK'));
check('native text-only resume cannot skip the opted-in text',
  !m.canResumeTextTurn({ memoryEnabled: true }, { ...shared.data, excludedAttachmentIds: [] }));
const summary = withThinking({ reasonings: undefined, reasoningForwarded: [false, true], agentActivities: [[], [
  { kind: 'reasoning', status: 'completed', text: 'SUMMARY_1', details: { private: 'HIDDEN' } },
  { kind: 'command', status: 'completed', text: 'HIDDEN_COMMAND' },
  { kind: 'reasoning', status: 'running', text: 'HIDDEN_LIVE' },
  { kind: 'reasoning', status: 'completed', text: 'SUMMARY_2' },
]] });
check('only readable, completed summaries are included, in order',
  textOf(follow(summary)).includes('SUMMARY_1\n\nSUMMARY_2') && !textOf(follow(summary)).includes('HIDDEN'));

// A tool step which is available downstream is never an input to a new
// answer on its own node. Keep user-provided files in both channels.
const file = { id: 'input', type: 'text/plain', name: 'brief.txt', content: 'USER_BRIEF' };
const photo = { id: 'photo', type: 'image/png', name: 'photo.png', content: 'YWJj', extractedText: 'USER_CAPTION' };
const legacyStep = { id: 'old-log', type: 'text/plain', name: '⌨️ Shell', content: 'OLD_LOG' };
const self = { ...onTurn, data: { ...onTurn.data, attachments: [...onTurn.data.attachments, legacyStep, file, photo],
  includedAttachmentIds: ids, highlightMode: 'filter', responseIndex: 1, responses: ['OLDER_ANSWER', onTurn.data.response] } };
const before = JSON.stringify(self);
const again = m.buildQuestionContext(self, [self], [], new Set(), false);
check('re-answer omits every prior answer and its enabled tools',
  textOf(again) === '[File: brief.txt]\nUSER_BRIEF\n[Image: photo.png]\nUSER_CAPTION' &&
  again.sources.map(s => s.attachmentId).join(',') === 'input,photo', textOf(again));
check('re-answer preserves user images and their provenance', again.images.length === 1 &&
  again.images[0].data === photo.content && again.imageSources[0].nodeId === self.id);
check('compiling a new answer does not erase saved records or downstream context',
  JSON.stringify(self) === before && textOf(buildContext('child', graph(self).nodes, graph(self).edges)).includes('cjk + latin/4'));

// ── the turn bar reads the same state ──
const cOff = turnComposition(ccTurn.data);
check('bar: a switched-off record is held, none of it forwarded', cOff.toolForwarded === 'none' && cOff.toolForwardedTokens === 0 && cOff.tool > 0);
check('bar: the thinking count shows', cOff.think === ccTurn.data.reasoningTokens[0]);
const cOn = turnComposition(onTurn.data);
check('bar: a switched-on record is all forwarded', cOn.toolForwarded === 'all' && cOn.toolForwardedTokens === cOn.tool);
const twoSteps = { ...ccTurn.data, attachments: [...ccTurn.data.attachments, { ...ccTurn.data.attachments[0], id: 'second' }], excludedAttachmentIds: ['second'] };
const cSome = turnComposition(twoSteps);
check('bar: one step of two forwarded is "some"', cSome.toolForwarded === 'some' && cSome.toolStepsForwarded === 1 && cSome.toolSteps === 2);
check('thinking of a live answer counts from its text, ahead of any stored count', thinkingTokens({ reasonings: [undefined, 'abcdefgh'], reasoningTokens: [500, 999], responseIndex: 1 }) === 2);
check('thinking of an imported version reads the stored count', thinkingTokens({ reasonings: undefined, reasoningTokens: [500], responseIndex: 0 }) === 500);
check('a turn with no tool steps has no bar', turnComposition({ ...ccTurn.data, attachments: [] }) === null);

// ── Pi: thinking blocks ──
const pi = feed(new PiSessionCollector(), [
  { type: 'session', version: 3, id: 'pi-1', timestamp: '2026-10-27T10:00:00.000Z', cwd: '/w' },
  { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'List the files' }] } },
  { type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: [{ type: 'thinking', thinking: THINK_A }, { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }] } },
  { type: 'message', id: 'r1', parentId: 'a1', message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'a.ts\nb.ts' }] } },
  { type: 'message', id: 'a2', parentId: 'r1', message: { role: 'assistant', content: [{ type: 'thinking', thinking: THINK_B }, { type: 'text', text: 'Two files.' }], usage: { reasoning: 777 } } },
]);
const [piTurn] = qaNodes(pi.toConversation().build());
check('Pi: the provider\'s reasoning count where recorded, the thinking text elsewhere', piTurn.data.reasoningTokens?.[0] === countTokens(THINK_A) + 777, JSON.stringify(piTurn.data.reasoningTokens));
check('Pi: tool steps arrive switched off', toolStepIds(piTurn.data).every((id) => piTurn.data.excludedAttachmentIds.includes(id)) && toolStepIds(piTurn.data).length === 1);

// ── DSH: reasoning parts ──
const dsh = feed(new DshSessionCollector(), [
  { type: 'session', id: 'session-d1', createdAt: 1, cwd: '/w' },
  { type: 'user/message', seq: 1, time: 1, data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'What changed?' }] } },
  { type: 'assistant/message', seq: 2, data: { turn: 1, step: 1, message: { id: 'am1', content: [{ type: 'reasoning', text: THINK_A }, { type: 'text', text: 'Nothing yet.' }] } } },
  { type: 'assistant/message', seq: 3, data: { turn: 1, step: 2, message: { id: 'am2', content: [{ type: 'reasoning', text: '' }, { type: 'text', text: 'Done.' }] } } },
]);
const [dshTurn] = qaNodes(dsh.toConversation().build());
check('DSH: reasoning parts counted, empty ones add nothing', dshTurn.data.reasoningTokens?.[0] === countTokens(THINK_A), JSON.stringify(dshTurn.data.reasoningTokens));
check('DSH: the reasoning is not in the answer', !dshTurn.data.response.includes('look at the parser'));

// ── Codex: the running total in token_count events ──
const tc = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { reasoning_output_tokens: total }, last_token_usage: { reasoning_output_tokens: last } } } });
const codex = feed(new CodexSessionCollector(), [
  { type: 'session_meta', payload: { id: 'cx-1', cwd: '/w', timestamp: '2026-10-27T10:00:00Z' } },
  tc(1000, 1000), // an earlier session's total, before this file's first turn: no turn to own it
  { type: 'turn_context', payload: { turn_id: 't1' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the test' }] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"npm test"}' } },
  tc(1300, 300),
  tc(1300, 300), // the same event twice: counted once
  { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: '1 failing' } },
  { type: 'turn_context', payload: { turn_id: 't1b' } }, // a scheduling split: folds back into the turn
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed.' }] } },
  tc(1450, 150),
  { type: 'turn_context', payload: { turn_id: 't2' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Thanks' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Welcome.' }] } },
  tc(1460, 10),
]);
const cx = qaNodes(codex.toConversation().build());
check('Codex: a turn keeps the reasoning it spent, a split folded back in, a repeated event once', cx[0].data.reasoningTokens?.[0] === 450, JSON.stringify(cx.map((n) => n.data.reasoningTokens)));
check('Codex: the next turn keeps its own', cx[1].data.reasoningTokens?.[0] === 10);
check('Codex: tool steps arrive switched off', toolStepIds(cx[0].data).every((id) => cx[0].data.excludedAttachmentIds.includes(id)) && toolStepIds(cx[0].data).length === 1);
const resumed = feed(new CodexSessionCollector(), [
  { type: 'session_meta', payload: { id: 'cx-2', cwd: '/w', timestamp: '2026-10-27T11:00:00Z' } },
  { type: 'turn_context', payload: { turn_id: 'r1' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'On it.' }] } },
  tc(173000, 40), // a resumed rollout: the total carries earlier files' reasoning
  tc(173060, 60),
]);
const [rs] = qaNodes(resumed.toConversation().build());
check('Codex: a resumed rollout counts its own calls, not the total it opened on', rs.data.reasoningTokens?.[0] === 100, JSON.stringify(rs.data.reasoningTokens));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
