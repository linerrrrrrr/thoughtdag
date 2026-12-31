'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { toSdkPrompt } = require('../api-prompt.mjs');
const { chatEffort, LOCAL_CHAT_INSTRUCTIONS } = require('../api-model-sources.mjs');

// These are process-local overrides. Keep the CLI's configured provider and
// login, without handing credentials to the renderer or changing the user's files.
const disabled = [
  'shell_tool', 'unified_exec', 'shell_snapshot', 'view_image', 'image_generation',
  'apps', 'plugins', 'remote_plugin', 'hooks', 'memories', 'skill_search', 'goals',
  'multi_agent', 'multi_agent_v2', 'sleep_tool', 'code_mode', 'code_mode_only',
  'request_permissions_tool', 'tool_suggest', 'send_message_to_user_async',
];

function chatLaunch(launch) {
  const settings = [
    ...disabled.map(name => 'features.' + name + '=false'),
    'skills.include_instructions=false', 'include_apps_instructions=false', 'include_collaboration_mode_instructions=false',
    'web_search="disabled"',
    'project_doc_max_bytes=0', 'notify=[]', 'sandbox_mode="read-only"', 'approval_policy="never"',
  ];
  return { ...launch, args: [...launch.args, ...settings.flatMap(entry => ['-c', entry])] };
}

// A zero project-doc limit excludes workspace rules. A global user
// preference file can still be reported independently of project discovery.
function checkChatThread(response, model) {
  if (response.model && response.model !== model) throw new Error('chat:unavailable');
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const globals = ['AGENTS.md', 'AGENTS.override.md'].map(name => path.resolve(home, name));
  if (response.thread?.ephemeral !== true || response.approvalPolicy !== 'never'
      || response.sandbox?.type !== 'readOnly' || response.sandbox.networkAccess !== false
      || response.instructionSources?.some(file => !globals.some(global => !path.relative(global, file)))) {
    throw new Error('chat:restricted');
  }
}

async function chatSettings(send, cwd) {
  const { config } = await send('config/read', { cwd });
  if (!config || config.web_search !== 'disabled' || config.project_doc_max_bytes !== 0
      || config.features?.shell_tool !== false || config.features?.hooks !== false
      || disabled.some(key => config.features[key] === true)) throw new Error('chat:restricted');
  // An empty table is merged with configured servers by the CLI. Disable
  // each server by name for this thread, keeping the real agent unchanged.
  const servers = Object.keys(config.mcp_servers ?? {}).map(key => [key, { enabled: false }]);
  return {
    ephemeral: true, environments: [], approvalPolicy: 'never', sandbox: 'read-only',
    config: { mcp_servers: Object.fromEntries(servers) },
    baseInstructions: LOCAL_CHAT_INSTRUCTIONS,
  };
}

function chatInput(req) {
  const messages = req.codexChat?.messages;
  const model = req.model?.id;
  if (req.model?.provider !== 'codex-chat' || typeof model !== 'string' || !model.trim()
      || !Array.isArray(messages) || messages.some(m => !['system', 'user', 'assistant'].includes(m?.role) || typeof m.content !== 'string')) {
    throw new Error('chat:unavailable');
  }
  const prompt = toSdkPrompt(messages, undefined, req.codexChat.explicitContextOnly === true);
  const last = prompt.messages.pop();
  if (last?.role !== 'user') throw new Error('chat:incomplete');
  const images = (req.images ?? []).map(({ data, mimeType }) => {
    if (typeof data !== 'string' || !/^image\/[\w.+-]+$/.test(mimeType)) throw new Error('chat:incomplete');
    return { data, mimeType };
  });
  // Rebuild only public messages. Never accept a session, a tool transcript,
  // an instruction file, a directory or an approval from the request.
  const items = prompt.messages.map(({ role, content }) => ({
    type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: content }],
  }));
  const effort = chatEffort(req.codexChat.effort);
  return { items, request: { prompt: last.content, images, instructions: prompt.system,
    ...(effort && { effort }), model: { provider: 'codex', id: model } } };
}

// Windows holds the cwd open until the child actually exits. Only remove
// the empty directory we created, even if a third party added files.
async function removeScratch(cwd) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try { await fs.rmdir(cwd); return; }
    catch (error) {
      if (!['EBUSY', 'EACCES', 'EPERM'].includes(error.code)) return;
      await delay(50 * (attempt + 1));
    }
  }
}

// Each request owns its process and scratch directory, including concurrent
// requests on different canvases. A stopped chat cannot leave a loaded thread.
async function startLocalChat(req, onEvent, createRuntime, owners, closed) {
  const { items, request } = chatInput(req);
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'thoughtdag-chat-'));
  let runtime;
  let finished = false;
  const summaries = new Map();
  function release(runId) {
    if (finished) return;
    finished = true;
    owners.delete(runId);
    runtime?.shutdown();
    void removeScratch(cwd);
  }
  try {
    if (closed()) throw new Error('chat:unavailable');
    runtime = createRuntime({ chat: { cwd, items } });
    const runId = await runtime.run({ ...request, cwd }, payload => {
      const { type } = payload.event;
      // Only the projected, public summaries cross the text-only boundary.
      // Keep final snapshots and deltas for the same item from duplicating it.
      if (type === 'activity') {
        const item = payload.event.item;
        if (item?.kind !== 'reasoning' || item.sourceType !== 'reasoning' || !item.text || summaries.get(item.id) === item.text) return;
        summaries.set(item.id, item.text);
        onEvent({ runId: payload.runId, event: { type: 'message_update',
          assistantMessageEvent: { type: 'thinking_replace', text: [...summaries.values()].join('\n\n') } } });
        return;
      }
      if (type === 'run_end') release(payload.runId);
      if (type === 'message_update' || type === 'run_error' || type === 'run_end') onEvent(payload);
    });
    if (closed()) throw new Error('chat:unavailable');
    if (!finished) owners.set(runId, runtime);
    return runId;
  } catch (error) {
    release();
    throw error;
  }
}

module.exports = { chatLaunch, chatSettings, checkChatThread, startLocalChat };
