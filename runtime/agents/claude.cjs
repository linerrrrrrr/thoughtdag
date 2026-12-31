// Claude Code as an agent runtime: one `claude -p` process per turn, spoken
// to in stream-json both ways. The turn's text and thinking arrive as
// content-block deltas, tool calls as tool_use blocks with their
// tool_result, permission prompts as control requests answered on stdin
// (`--permission-prompt-tool stdio`), the end as a result message. A session
// continues with `--resume`; a fork also names its last included entry
// (`--resume-session-at`) and gets a new id (`--fork-session`). Claude Code
// keeps its session files under ~/.claude/projects, its login and its model
// aliases; the shell only asks. Same event kinds as the other runtimes.
'use strict';

const { spawn, execFile } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createCanvasHost, fileOnly } = require('./canvas-host.cjs');
const { snapshotDir, diffSnapshots } = require('./fs-diff.cjs');
const { fileTool, fileChannel } = require('./canvas-files.cjs');
const { mediaBudget, splitToolOutput } = require('./codex-tool-activity.mjs');

// Claude's SDK MCP transport runs over the child process's existing private
// stdio pipes. Only this named server and its single tool are dispatched.
async function fileMessage(files, message) {
  const { id, method, params } = message ?? {};
  const rpc = { jsonrpc: '2.0', id };
  if (method === 'initialize') return { ...rpc, result: {
    protocolVersion: params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} },
    serverInfo: { name: 'thoughtdag', version: '1' },
  } };
  if (method === 'notifications/initialized' || method === 'ping') return { ...rpc, result: {} };
  if (method === 'tools/list') return { ...rpc, result: { tools: [fileTool] } };
  if (method === 'tools/call' && id != null && params?.name === fileTool.name) {
    const { success, text } = await files.call(params.arguments);
    return { ...rpc, result: { content: [{ type: 'text', text }], isError: !success } };
  }
  return { ...rpc, error: { code: -32601, message: 'Unknown method or tool' } };
}

const fsp = fs.promises;
const { createLocator, childEnv: envWith } = require('./where.cjs');
const EXTRA_HOMES = [path.join(os.homedir(), '.claude', 'local')];   // the CLI's own install location, on top of the usual ones

/** The claude binary and the directories walked to find it (see where.cjs). */
const findClaude = createLocator('claude', EXTRA_HOMES);
const childEnv = () => envWith(EXTRA_HOMES);

/** Claude Code has no model list; its aliases resolve to the newest model
 *  of each family inside the CLI, so they never go stale. The CLI's own
 *  "default" is not offered: which model it means lives in the CLI's settings
 *  and can change under the person, so the picker names families only. */
/** The effort levels this CLI accepts, in its own words, read from its own
 *  `--help` (the `--effort <level>` entry lists them in parentheses) — so a
 *  CLI that adds a level shows it without a change here. Empty when the
 *  CLI has no such flag. Read once per launch. */
let effortsPromise = null;
function effortsOf(bin) {
  if (!effortsPromise) effortsPromise = new Promise((resolve) => {
    execFile(bin, ['--help'], { env: childEnv(), timeout: 8000, maxBuffer: 1 << 20 }, (_err, stdout) => {
      const help = String(stdout || '');
      const at = help.indexOf('--effort');
      if (at < 0) return resolve([]);
      const next = help.indexOf('\n  --', at + 1);
      const m = help.slice(at, next > 0 ? next : undefined).match(/\(([a-z0-9_, \n-]+)\)/i);
      resolve(m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : []);
    });
  });
  return effortsPromise;
}

// Older binaries may not expose JSON auth status. Keep discovery usable in that case.
function accountOf(bin) {
  return new Promise(resolve => {
    execFile(bin, ['auth', 'status'], { env: childEnv(), timeout: 4000, maxBuffer: 1 << 17, windowsHide: true }, (_err, stdout) => {
      try {
        const info = JSON.parse(stdout);
        if (info.loggedIn === false || info.authMethod === 'none') return resolve({ kind: 'signedOut' });
        if (['claude.ai', 'oauth_token'].includes(info.authMethod)) {
          return resolve({ kind: 'account', service: 'Claude', plan: info.subscriptionType, email: info.email });
        }
        if (['api_key', 'api_key_helper', 'third_party'].includes(info.authMethod)) return resolve({ kind: 'api', service: 'Claude' });
      } catch { /* No status on this version. */ }
      resolve(undefined);
    });
  });
}

const MODELS = [
  { provider: 'claude-code', id: 'fable', name: 'Fable', reasoning: true, vision: true },
  { provider: 'claude-code', id: 'opus', name: 'Opus', reasoning: true, vision: true },
  { provider: 'claude-code', id: 'sonnet', name: 'Sonnet', reasoning: true, vision: true },
  { provider: 'claude-code', id: 'haiku', name: 'Haiku', reasoning: true, vision: true },
];

/** The effort a turn ran at, as the transcript records it on every
 *  assistant entry (`effort`) — the CLI's own setting when the canvas named none. */
async function turnEffortOf(file) {
  if (!file) return null;
  try {
    const lines = (await fsp.readFile(file, 'utf8')).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"effort"')) continue;
      try { const o = JSON.parse(lines[i]); if (o.type === 'assistant' && typeof o.effort === 'string') return o.effort; } catch { /* torn line */ }
    }
  } catch { /* no file */ }
  return null;
}

/** The CLI's configured effort (`effortLevel` in ~/.claude/settings.json), when set. */
async function configuredEffort() {
  try { const s = JSON.parse(await fsp.readFile(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8')); return typeof s.effortLevel === 'string' ? s.effortLevel : null; } catch { return null; }
}

/** ~/.claude/projects/<slug>/<sessionId>.jsonl. The slug is the cwd with
 *  '/' and '.' turned into '-', but a long path is cut and given a short
 *  suffix by Claude Code itself — so the file is found by its id across the
 *  project directories when the computed name is not there. */
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
async function sessionFileFor(cwd, sessionId) {
  if (!sessionId || sessionIdOf(sessionId) !== sessionId) return null;
  const guess = path.join(PROJECTS_DIR, cwd.replace(/[\\/:.]/g, '-'), `${sessionId}.jsonl`);
  if (await fsp.access(guess).then(() => true, () => false)) return guess;
  try {
    const dirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const candidate = path.join(PROJECTS_DIR, d.name, `${sessionId}.jsonl`);
      if (await fsp.access(candidate).then(() => true, () => false)) return candidate;
    }
  } catch { /* no projects yet */ }
  return null;
}
// Only the transcript filename identifies the session. Its directories can
// include a different session's UUID, especially in subagent log paths.
const sessionIdOf = (sessionPath) => path.win32.basename(String(sessionPath))
  .match(/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\.jsonl)?$/i)?.[1] ?? null;

/** Compare only a bounded suffix. If the last turn cannot be verified, the
 *  CLI can still fork at the explicit checkpoint without advancing the source. */
async function latestEntryId(cwd, sessionId) {
  const file = await sessionFileFor(cwd, sessionId);
  if (!file) return null;
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - 256 * 1024);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    if (bytesRead !== buffer.length) return null;
    const lines = buffer.toString('utf8').split('\n');
    // The first line may start before this suffix. Partial or malformed
    // trailing writes also make the current tip uncertain.
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      if (!lines[i].trim()) continue;
      const entry = JSON.parse(lines[i]);
      if (!entry.isSidechain && (entry.type === 'assistant' || entry.type === 'user')) {
        return entry.uuid ?? null;
      }
    }
  } catch { /* inaccessible, incomplete, or replaced transcript */ }
  finally { await handle?.close(); }
  return null;
}

/** Each agent has its own mode in the shared canvas. Only legacy clients
 *  use the guard file: ask → the CLI's default, auto →
 *  its classifier decides and asks only what it holds risky, allow → nothing
 *  asked. Questions the model puts to the person reach the canvas in all three. */
async function permissionModeFor(req, cwd) {
  let mode = req.permissionMode;
  if (mode === 'native' || (!mode && req.nativePermissions === true)) return null;
  if (!mode) {
    try { mode = JSON.parse(await fsp.readFile(path.join(cwd, '.thoughtdag', 'guard.json'), 'utf8'))?.mode; }
    catch { /* default */ }
  }
  if (mode === 'allow') return 'bypassPermissions';
  if (mode === 'auto') return 'auto';
  return 'default';
}

function createClaudeRuntime({ log } = {}) {
  const say = log || (() => {});
  const runs = new Map();     // runId → state

  return {
    available: async () => (await findClaude()).path,

    async models() {
      const found = await findClaude();
      const b = found.path;
      if (!b) return { installed: false, models: [], default: null, searched: found.searched, failures: found.failures, ...(found.error ? { error: found.error } : {}) };
      const [efforts, defaultEffort, connection] = await Promise.all([effortsOf(b), configuredEffort(), accountOf(b)]);
      return { installed: true, connection, models: MODELS.map((m) => ({ ...m, efforts, defaultEffort })), default: 'claude/claude-code/opus' };
    },

    async run(req, onEvent) {
      const cwd = String(req.cwd || '');
      if (!cwd || !path.isAbsolute(cwd)) throw new Error('run needs an absolute cwd');
      await fsp.mkdir(cwd, { recursive: true });
      const found = await findClaude();
      const b = found.path;
      if (!b) throw new Error(found.error || 'The local agent executable was not found on PATH or in the usual installation directories.');
      const runId = randomUUID();
      const media = mediaBudget();
      const emit = (event) => { try { onEvent({ runId, event }); } catch { /* renderer gone */ } };
      const state = { runId, proc: null, asks: new Map(), text: '', final: null, sessionId: null, waiting: false, ended: false, aborted: false,
        files: fileOnly(req) ? fileChannel(emit) : null,
        // what this conversation already allowed for good (see README: `rule`)
        allowRules: new Set(Array.isArray(req.allowRules) ? req.allowRules.filter((s) => typeof s === 'string' && s.startsWith('claude:')) : []) };
      state.canvas = createCanvasHost(req, emit);
      runs.set(runId, state);

      void (async () => {
        const IDLE = Number(process.env.TD_AGENT_IDLE_MS) || 10 * 60 * 1000;
        let lastEvent = Date.now();
        const mark = (event) => { lastEvent = Date.now(); if (event.type === 'question') state.waiting = true; if (event.type === 'question_answered') state.waiting = false; emit(event); };
        let watchdog = null;
        const before = await snapshotDir(cwd).catch(() => null);
        try {
          const mode = await permissionModeFor(req, cwd);
          const model = req.model && typeof req.model === 'object' && req.model.id && req.model.id !== 'default' ? req.model.id : null;
          const resumeId = req.sessionPath ? sessionIdOf(req.sessionPath) : null;
          let forkEntryId = req.forkEntryId;
          if ((forkEntryId || req.expectedTailEntryId) && !resumeId) throw new Error('A Claude Code fork or continuation requires the source session transcript.');
          // the prompt channel stays open in every mode: with nothing to
          // approve, AskUserQuestion still comes through it
          const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio'];
          if (state.files) args.push('--mcp-config', JSON.stringify({ mcpServers: { thoughtdag: { type: 'sdk', name: 'thoughtdag' } } }));
          if (!state.canvas && req.workspaceInstructions) args.push('--append-system-prompt', req.workspaceInstructions);
          if (mode) args.push('--permission-mode', mode);
          const roots = new Set([...(req.managedFileDirs ?? []), ...(req.additionalDirectories ?? [])]);
          for (const dir of roots) args.push('--add-dir', dir);
          if (model) args.push('--model', model);
          // only a level the CLI itself lists; anything else means its default
          if (req.effort && (await effortsOf(b)).includes(req.effort)) args.push('--effort', req.effort);
          if (resumeId) args.push('--resume', resumeId);
          if (!forkEntryId && req.expectedTailEntryId) {
            const tip = await latestEntryId(cwd, resumeId);
            const inUse = [...runs.values()].some(run => run.writingSessionId === resumeId || run.sessionId === resumeId);
            if (tip !== req.expectedTailEntryId || inUse) forkEntryId = req.expectedTailEntryId;
          }
          if (state.aborted) {
            mark({ type: 'run_end', text: '', how: 'aborted' });
            return;
          }
          // Reserve the source before spawning. Concurrent requests from this
          // host must not both resume it while waiting for the first init event.
          if (forkEntryId) {
            args.push('--resume-session-at', forkEntryId, '--fork-session');
            state.allowRules.clear();
          } else {
            state.writingSessionId = resumeId;
          }
          if (state.canvas) args.push(...await state.canvas.claudeOptions());
          if (state.aborted) { emit({ type: 'run_end', text: '', how: 'aborted' }); return; }
          const proc = spawn(b, args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
          state.proc = proc;
          const finished = new Promise((resolve) => {
            const done = (how) => { if (state.ended) return; state.ended = true; resolve(how); };
            createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', (line) => {
              let m; try { m = JSON.parse(line); } catch { return; }
              handle(m, done);
            });
            let stderrTail = '';
            proc.stderr.setEncoding('utf8');
            proc.stderr.on('data', (text) => {
              stderrTail = (stderrTail + text).slice(-1600);
              say('[claude stderr] ' + text.trim().slice(0, 400));
            });
            // An older CLI can reject a flag and exit before it reads the prompt.
            proc.stdin.on('error', (e) => say('[claude stdin] ' + e.message));
            proc.on('error', (e) => { mark({ type: 'run_error', message: 'spawn error: ' + e.message }); done('error'); });
            // Close follows the final stdout/stderr data, including CLI diagnostics.
            proc.on('close', (code, signal) => {
              if (state.ended) return;
              if (state.aborted) return done('aborted');
              if (code !== 0 || signal || forkEntryId) {
                const reason = stderrTail.trim().split(/\r?\n/).at(-1)?.trim().slice(0, 400);
                mark({ type: 'run_error', message: `claude exited (${signal || code})${reason ? ': ' + reason : ' without a result'}` });
                return done('error');
              }
              done('end');
            });
          });
          watchdog = setInterval(() => {
            if (state.waiting || state.canvas?.waiting || Date.now() - lastEvent < IDLE) return;
            mark({ type: 'run_error', message: `no activity for ${IDLE >= 60000 ? Math.round(IDLE / 60000) + ' min' : Math.round(IDLE / 1000) + ' s'}; the turn was stopped` });
            state.aborted = true; try { proc.kill(); } catch { /* gone */ }
          }, 15000);

          const handle = (m, done) => {
            switch (m.type) {
              case 'system':
                if (m.subtype === 'init') {
                  state.sessionId = m.session_id;
                  state.forked = Boolean(forkEntryId && m.session_id && m.session_id !== resumeId);
                  // the file appears once the first lines are written; the
                  // completion re-emits the session with its real path
                  mark({ type: 'session', sessionId: m.session_id, sessionFile: null, forked: state.forked, model: model ? { provider: 'claude-code', id: model, name: model } : null, cwd });
                } else if (m.subtype === 'permission_denied') {
                  mark({ type: 'tool_execution_end', toolCallId: m.tool_use_id ?? '', toolName: m.tool_name ?? 'tool', result: 'permission denied', isError: true });
                }
                break;
              case 'stream_event': {
                const ev = m.event ?? {};
                if (ev.type === 'content_block_delta') {
                  const d = ev.delta ?? {};
                  if (d.type === 'text_delta' && d.text) { state.text += d.text; mark({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: d.text } }); }
                  else if (d.type === 'thinking_delta' && d.thinking) mark({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: d.thinking } });
                }
                break;
              }
              case 'assistant':
                // the alias resolved to a real model inside the CLI; the final session event carries it
                if (!state.resolvedModel && typeof m.message?.model === 'string') state.resolvedModel = m.message.model;
                for (const b of m.message?.content ?? []) if (b.type === 'tool_use') mark({ type: 'tool_execution_start', toolCallId: b.id, toolName: b.name, args: b.input ?? {} });
                break;
              case 'user':
                for (const b of m.message?.content ?? []) if (b.type === 'tool_result') {
                  const { output, images } = splitToolOutput(b.content, media);
                  mark({ type: 'tool_execution_end', toolCallId: b.tool_use_id, toolName: '',
                    result: typeof output === 'string' ? output : JSON.stringify(output ?? null).slice(0, 4000),
                    ...(images.length && { images }), isError: !!b.is_error });
                }
                break;
              case 'control_request': {
                const r = m.request ?? {};
                if (state.files && !state.aborted && !state.ended && r.subtype === 'mcp_message' && r.server_name === 'thoughtdag') {
                  void fileMessage(state.files, r.message).then(mcp_response => {
                    if (!state.ended) write(proc, { type: 'control_response', response: {
                      subtype: 'success', request_id: m.request_id, response: { mcp_response },
                    } });
                  });
                  break;
                }
                if (r.subtype !== 'can_use_tool') { write(proc, { type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'unsupported request' } }); break; }
                const id = `q-${m.request_id}`;
                const input = r.input ?? {};
                // the model's own questions for the person: one form, answered
                // through the same channel — the answers ride back in the tool's
                // input, keyed by each question's text (a skip is a refusal the
                // model reads as "not answered")
                if (r.tool_name === 'AskUserQuestion' && Array.isArray(input.questions)) {
                  const qs = input.questions.filter((q) => q && typeof q.question === 'string');
                  state.asks.set(id, (answer) => {
                    const given = Array.isArray(answer?.answers) ? answer.answers : null;
                    if (!given || answer?.cancelled) {
                      write(proc, { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'deny', message: 'The person skipped these questions without answering.' } } });
                      mark({ type: 'question_answered', id, outcome: 'cancelled', value: null });
                      return;
                    }
                    const answers = {};
                    qs.forEach((q, i) => {
                      const a = given.find((x) => x && x.id === String(i));
                      if (!a) return;
                      const own = typeof a.custom === 'string' && a.custom.trim() ? a.custom.trim() : null;
                      const picked = (Array.isArray(a.selected) ? a.selected : []).filter((x) => typeof x === 'string');
                      if (q.multiSelect) { const all = own ? [...picked, own] : picked; if (all.length) answers[q.question] = all; }
                      else if (own || picked[0]) answers[q.question] = own ?? picked[0];
                    });
                    write(proc, { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: { ...input, answers } } } });
                    mark({ type: 'question_answered', id, outcome: 'answered', value: Object.entries(answers).map(([k, v]) => `${k} → ${Array.isArray(v) ? v.join(', ') : v}`).join('; ') || null });
                  });
                  mark({
                    type: 'question', kind: 'form', id, title: 'AskUserQuestion', message: qs.map((q) => q.question).join('\n'),
                    questions: qs.map((q, i) => ({
                      id: String(i), question: q.question, ...(typeof q.header === 'string' ? { header: q.header } : {}),
                      options: (Array.isArray(q.options) ? q.options : []).filter((o) => o && typeof o.label === 'string').map((o) => ({ label: o.label, ...(typeof o.description === 'string' ? { description: o.description } : {}) })),
                      multiSelect: !!q.multiSelect, custom: true,
                    })),
                    options: [], placeholder: null, prefill: null, paths: [], suggest: null,
                  });
                  break;
                }
                const line = typeof input.command === 'string' ? input.command : (input.file_path ?? input.path ?? JSON.stringify(input).slice(0, 200));
                // the CLI's own "don't ask again" suggestion names what a standing
                // allowance covers; sent back scoped to the session, never to settings
                const suggest = (Array.isArray(r.permission_suggestions) ? r.permission_suggestions : []).find((s) => s && s.type === 'addRules' && Array.isArray(s.rules) && s.rules.length);
                const rule = suggest ? 'claude:' + JSON.stringify(suggest.rules.map((x) => ({ toolName: x.toolName, ...(x.ruleContent ? { ruleContent: x.ruleContent } : {}) }))) : null;
                const allow = (forSession) => write(proc, { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: input, ...(forSession && suggest ? { updatedPermissions: [{ ...suggest, destination: 'session' }] } : {}) } } });
                const title = `${r.tool_name ?? 'tool'} needs approval`;
                if (rule && state.allowRules.has(rule)) {
                  allow(true);
                  mark({ type: 'question_answered', id, outcome: 'allowed-session', value: null, auto: true, title, message: line, rule });
                  break;
                }
                state.asks.set(id, (answer) => {
                  const yes = !!answer?.confirmed;
                  const forSession = yes && answer?.scope === 'session' && !!rule;
                  if (forSession) state.allowRules.add(rule);
                  if (yes) allow(forSession); else write(proc, { type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'deny', message: 'the person did not allow this step' } } });
                  mark({ type: 'question_answered', id, outcome: yes ? (forSession ? 'allowed-session' : 'allowed-once') : 'rejected', value: null, ...(forSession ? { rule } : {}) });
                });
                mark({ type: 'question', kind: 'confirm', id, rule, title, message: [line, r.description].filter(Boolean).join('\n'), options: [], placeholder: null, prefill: null, paths: [], suggest: null });
                break;
              }
              case 'result': {
                state.final = typeof m.result === 'string' ? m.result : null;
                const failed = m.is_error === true || m.subtype !== 'success';
                if (failed) {
                  const errors = Array.isArray(m.errors) ? m.errors.filter(e => typeof e === 'string' && e.trim()) : [];
                  mark({ type: 'run_error', message: state.final?.trim() || errors.join('; ') || String(m.subtype || 'Claude Code run failed') });
                }
                done(failed ? 'error' : 'end');
                break;
              }
              default: break;
            }
          };

          // the prompt goes in as one user message; stdin stays open for answers
          const content = [{ type: 'text', text: String(req.prompt ?? '') }];
          for (const img of Array.isArray(req.images) ? req.images : []) if (img && typeof img.data === 'string') content.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
          write(proc, { type: 'user', message: { role: 'user', content } });

          const how = await finished;
          // let the CLI finish writing its transcript: it exits on its own
          // after the result; a kill is only the fallback
          await new Promise((resolve) => { if (proc.exitCode !== null || proc.signalCode) return resolve(); const t = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } resolve(); }, 8000); proc.once('exit', () => { clearTimeout(t); resolve(); }); });
          if (state.sessionId) {
            const file = await sessionFileFor(cwd, state.sessionId);
            const ran = await turnEffortOf(file);
            mark({ type: 'session', effort: ran, sessionId: state.sessionId, sessionFile: file, forked: state.forked, model: { provider: 'claude-code', id: model ?? 'default', name: model ?? 'default', ...(state.resolvedModel ? { resolved: state.resolvedModel } : {}) }, cwd });
          }
          if (before) {
            const after = await snapshotDir(cwd).catch(() => null);
            if (after) { const d = diffSnapshots(before, after); if (d.changed.length || d.added.length || d.removed.length || d.truncated) mark({ type: 'fs_changes', ...d }); }
          }
          mark({ type: 'run_end', text: state.final ?? state.text, how });
        } catch (e) {
          mark({ type: 'run_error', message: e instanceof Error ? e.message : String(e) });
          mark({ type: 'run_end', text: state.final ?? state.text, how: 'error' });
        } finally {
          if (watchdog) clearInterval(watchdog);
          state.files?.close();
          state.canvas?.close();
          runs.delete(runId);
        }
      })();
      return runId;
    },

    abort(runId) {
      const r = runs.get(runId);
      if (!r) return false;
      r.aborted = true;
      r.files?.close();
      r.canvas?.close();
      for (const [id, respond] of r.asks) { respond({ confirmed: false }); r.asks.delete(id); }
      try { r.proc?.kill(); } catch { /* gone */ }
      return true;
    },

    answer(runId, requestId, response) {
      const r = runs.get(runId);
      if (r?.files?.answer(requestId, response)) return true;
      if (String(requestId).startsWith('canvas-')) return r?.canvas?.answer(requestId, response) ?? false;
      const respond = r?.asks.get(String(requestId));
      if (!respond) return false;
      r.asks.delete(String(requestId));
      const a = response && typeof response === 'object' ? response : { confirmed: !!response };
      respond(a.cancelled ? { confirmed: false } : a);
      return true;
    },

    shutdown() { for (const r of runs.values()) { r.files?.close(); r.canvas?.close(); try { r.proc?.kill(); } catch { /* gone */ } } },
  };
}

function write(proc, obj) { try { proc.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; } }

module.exports = { createClaudeRuntime, findClaude };
