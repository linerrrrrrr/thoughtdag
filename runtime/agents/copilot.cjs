'use strict';

const { randomUUID } = require('node:crypto');
const { createCanvasHost, fileOnly } = require('./canvas-host.cjs');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { snapshotDir, diffSnapshots } = require('./fs-diff.cjs');
const { fileTool, fileChannel } = require('./canvas-files.cjs');
const { chatReasoning, planTool } = require('../api-model-sources.mjs');
const { PlanError, planErrorCode } = require('../plan-chat-accounts.mjs');
const { mediaBudget, splitToolOutput } = require('./codex-tool-activity.mjs');

const deny = { kind: 'denied-interactively-by-user' };
const mode = { native: 'manual', ask: 'manual', auto: 'assisted', allow: 'allow-all' };

function agentOptions(req, ask, files) {
  return {
    ...(req.workspaceInstructions && { systemMessage: { mode: 'append', content: req.workspaceInstructions } }),
    ...(files && { tools: { definitions: [{
      name: fileTool.name, description: fileTool.description, parameters: fileTool.inputSchema,
      async handler(args) {
        const { success, text } = await files.call(args);
        return { textResultForLlm: text, resultType: success ? 'success' : 'failure' };
      },
    }] } }),
    permissions: {
      mode: mode[req.permissionMode] ?? 'manual',
      async onRequest(request) {
        const title = request.intention || request.kind;
        const message = [request.fullCommandText, request.fileName, request.path, request.url, request.toolName,
          request.warning, request.requestSandboxBypassReason, request.diff].filter(Boolean).join('\n') || JSON.stringify(request);
        const answer = await ask({ kind: 'confirm', title, message });
        return answer?.confirmed ? { kind: 'approve-once' } : deny;
      },
    },
    interaction: {
      async onUserInputRequest({ question, choices, allowFreeform }) {
        const select = choices?.length && !allowFreeform;
        const reply = await ask({ kind: select ? 'select' : 'input', title: question,
          options: choices || [], message: !select && choices?.length ? choices.join('\n') : '' });
        const answer = String(reply?.value ?? '');
        return { answer, wasFreeform: !choices?.includes(answer) };
      },
    },
    filesystem: { additionalDirectories: [...new Set([...(req.additionalDirectories ?? []), ...(req.managedFileDirs ?? [])])] },
  };
}

// A turn owns its runtime and session. The DAG supplies the context explicitly,
// so a different node, branch or login cannot inherit unseen session state.
async function execute(accounts, req, { signal, ask, emit, files, canvas, chat = false }) {
  const { provider, id } = req.model || {};
  if (planTool(provider) !== 'copilot' || !id || req.apiConnection) throw new PlanError('model');
  return accounts.withClient(provider, async (client, accountId, valid) => {
    signal.throwIfAborted();
    const model = (await client.listModels()).find(m => m.id === id && m.policy?.state !== 'disabled');
    if (!model) throw new PlanError('model');
    const { efforts, defaultEffort } = chatReasoning(model);
    const effort = efforts?.includes(req.effort) ? req.effort : defaultEffort;
    const filters = chat ? {
      systemMessage: { mode: 'replace', content: req.system || 'Answer the user directly.' },
      instructions: { skipCustomInstructions: true },
      tools: { availableTools: [] },
      permissions: { mode: 'manual', onRequest: () => deny },
    } : agentOptions(req, ask, files);
    signal.throwIfAborted();
    const session = await client.createSession({
      model: id, workingDirectory: req.cwd, enableConfigDiscovery: false,
      state: { infiniteSessions: { enabled: false }, enableCrossSessionStore: false },
      events: { streaming: true }, ...(effort && { inference: { reasoningEffort: effort } }),
      ...filters,
      ...(!chat && canvas?.copilotOptions()),
    });
    const abort = () => { void session.abort().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const selected = session.rpc.account;
      if ((await selected.getActive())?.accountId !== accountId) await selected.setActive({ accountId });
      if ((await selected.getActive())?.accountId !== accountId) throw new PlanError('identity');
      if (session.permissionModeResult && session.permissionModeResult.mode !== filters.permissions.mode) throw new PlanError('permission');
      await valid();
      signal.throwIfAborted();
      emit({ type: 'session', sessionId: session.sessionId, model: req.model, cwd: req.cwd, effort });
      const tools = new Map();
      const media = mediaBudget();
      let text = '';
      let usage;
      session.on(({ type, data }) => {
        if (signal.aborted) return;
        if (type === 'assistant.message_delta' || type === 'assistant.reasoning_delta') {
          const thinking = type === 'assistant.reasoning_delta';
          if (!thinking) text += data.deltaContent;
          emit({ type: 'message_update', assistantMessageEvent: { type: thinking ? 'thinking_delta' : 'text_delta', delta: data.deltaContent } });
        } else if (type === 'assistant.usage') {
          const { inputTokens, outputTokens } = data;
          usage = { inputTokens, outputTokens, totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) };
        } else if (!chat && type === 'tool.execution_start') {
          tools.set(data.toolCallId, data.toolName);
          emit({ type: 'tool_execution_start', toolCallId: data.toolCallId, toolName: data.toolName, args: data.arguments });
        } else if (!chat && type === 'tool.execution_complete') {
          // Some tools expose the same binary in both representations.
          // Forward one image set, without the provider's full result text.
          const parts = data.result?.contents;
          const output = Array.isArray(parts) && parts.some(part => part?.type === 'image') ? parts : data.result?.binaryResultsForLlm;
          const images = data.success && tools.has(data.toolCallId) && splitToolOutput(output, media).images;
          emit({ type: 'tool_execution_end', toolCallId: data.toolCallId, toolName: tools.get(data.toolCallId),
            isError: !data.success, ...(images?.length && { images }) });
          tools.delete(data.toolCallId);
        }
      });
      const attachments = req.images?.map(({ data, mimeType }) => ({ type: 'blob', data, mimeType }));
      const final = await session.sendAndWait({ prompt: req.prompt, ...(attachments?.length && { attachments }) }, 60 * 60 * 1000);
      signal.throwIfAborted();
      if (!text && final?.data.content) {
        text = final.data.content;
        emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      }
      if (!text.trim()) throw new PlanError('incomplete');
      return { text, usage, reportedEffort: effort };
    } finally {
      signal.removeEventListener('abort', abort);
      await session.disconnect().catch(() => {});
      if (chat) await client.deleteSession(session.sessionId).catch(() => {});
    }
  });
}

async function copilotChat(accounts, { sourceId, modelId, effort, prompt, images, signal, emit }) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'td-chat-'));
  try {
    const transcript = prompt.messages.map(({ role, content }) => {
      const text = typeof content === 'string' ? content : content.find(p => p.type === 'text')?.text ?? '';
      return prompt.messages.length === 1 ? text : role + ': ' + text;
    }).join('\n\n');
    return await execute(accounts, { model: { provider: sourceId, id: modelId }, cwd, prompt: transcript, system: prompt.system, images, effort },
      { chat: true, signal, emit(event) {
        const part = event.assistantMessageEvent;
        if (part?.type === 'text_delta') emit?.({ text: part.delta });
        if (part?.type === 'thinking_delta') emit?.({ reasoning: part.delta });
      } });
  } finally { await rm(cwd, { force: true, recursive: true }); }
}

function createCopilotRuntime({ accounts }) {
  const runs = new Map();
  function cancel(run) {
    if (!run) return false;
    run.controller.abort();
    run.files?.close();
    run.canvas?.close();
    for (const respond of run.pending.values()) respond(null);
    return true;
  }
  return {
    available: async () => accounts?.available ? 'bundled' : null,
    models: async () => ({ installed: !!accounts?.available, bundled: !!accounts?.available, models: [], default: null }),
    async run(req, onEvent) {
      if (!accounts?.available || planTool(req.model?.provider) !== 'copilot') throw new Error('plan:unavailable');
      if (!req.cwd || !path.isAbsolute(req.cwd)) throw new Error('run needs an absolute cwd');
      await mkdir(req.cwd, { recursive: true });
      const runId = randomUUID();
      const controller = new AbortController();
      const pending = new Map();
      const emit = event => { try { onEvent({ runId, event }); } catch { /* renderer closed */ } };
      const ask = fields => new Promise(resolve => {
        if (controller.signal.aborted) return resolve(null);
        const id = randomUUID();
        pending.set(id, reply => {
          pending.delete(id);
          const outcome = !reply ? 'cancelled' : fields.kind === 'confirm' ? reply.confirmed ? 'allowed-once' : 'rejected' : 'answered';
          emit({ type: 'question_answered', id, outcome, value: reply?.value ?? null });
          resolve(reply);
        });
        emit({ type: 'question', id, ...fields });
      });
      const files = fileOnly(req) ? fileChannel(emit) : null;
      const canvas = createCanvasHost(req, emit);
      runs.set(runId, { controller, pending, files, canvas, id: req.model.provider });
      void (async () => {
        const before = await snapshotDir(req.cwd).catch(() => null);
        let result;
        let failure;
        try { result = await execute(accounts, req, { signal: controller.signal, ask, emit, files, canvas }); }
        catch (error) { failure = planErrorCode(error); }
        finally { files?.close(); canvas?.close(); }
        if (before) {
          const after = await snapshotDir(req.cwd).catch(() => null);
          if (after) {
            const diff = diffSnapshots(before, after);
            if (diff.changed.length || diff.added.length || diff.removed.length || diff.truncated) emit({ type: 'fs_changes', ...diff });
          }
        }
        runs.delete(runId);
        if (controller.signal.aborted) emit({ type: 'run_end', how: 'aborted' });
        else if (failure) emit({ type: 'run_error', message: 'plan:' + failure });
        else emit({ type: 'run_end', how: 'end', text: result.text });
      })();
      return runId;
    },
    answer(runId, requestId, reply) {
      if (runs.get(runId)?.files?.answer(requestId, reply)) return true;
      if (String(requestId).startsWith('canvas-')) return runs.get(runId)?.canvas?.answer(requestId, reply) ?? false;
      const respond = runs.get(runId)?.pending.get(requestId);
      if (!respond) return false;
      respond(reply?.cancelled ? null : reply);
      return true;
    },
    abort: runId => cancel(runs.get(runId)),
    signOut(id) { for (const run of runs.values()) if (run.id === id) cancel(run); },
    shutdown() { for (const run of runs.values()) cancel(run); },
  };
}

module.exports = { createCopilotRuntime, copilotChat };
