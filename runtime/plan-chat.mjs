import { EventSourceParserStream } from 'eventsource-parser/stream';
import { toSdkPrompt } from './api-prompt.mjs';
import { chatImageWriter, completedImage } from './chat-media.mjs';
import { apiConnectionModelId, chatEffort, chatReasoning, parseApiConnectionModelId, planAccountLabel, planTool } from './api-model-sources.mjs';
import { createCopilotAccounts } from './copilot-accounts.mjs';
import copilotRuntime from './agents/copilot.cjs';
import { createPlanAccounts, credentialRoot, planErrorCode, PlanError, resource } from './plan-chat-accounts.mjs';

function failure(code, status) {
  if (code === 'subscription_sharing_user_not_eligible') return new PlanError('ineligible');
  if (code === 'subscription_sharing_unsupported_capability') return new PlanError('unsupported');
  if (code === 'chatpass_v2_scope_not_authorized') return new PlanError('permission');
  if (code === 'subscription_sharing_usage_limit_exceeded') return new PlanError('limit');
  if (code === 'subscription_sharing_usage_unavailable') return new PlanError('usage');
  if (code === 'model_not_found') return new PlanError('model');
  if (status === 401) return new PlanError('reauthorize');
  if (status === 403) return new PlanError('ineligible');
  if (status === 429) return new PlanError('busy');
  return new PlanError('unavailable');
}

function responseInput(prompt) {
  return prompt.messages.map(({ role, content }) => ({
    role,
    content: typeof content === 'string' ? content : content.map(part => part.type === 'text'
      ? { type: 'input_text', text: part.text }
      : { type: 'input_image', image_url: 'data:' + part.mediaType + ';base64,' + part.data }),
  }));
}

async function consume(body, emit) {
  const events = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream());
  let text = '';
  const image = emit && chatImageWriter(emit);
  let pictured = false;
  for await (const { data } of events) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data);
    switch (event.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        text += event.delta;
        emit?.({ text: event.delta });
        break;
      case 'response.reasoning_summary_text.delta':
        if (typeof event.delta === 'string' && event.delta) emit?.({ reasoning: event.delta });
        break;
      case 'response.output_item.done':
        if (image?.(completedImage(event))) pictured = true;
        break;
      case 'response.failed': throw failure(event.response?.error?.code);
      case 'error': throw failure(event.code ?? event.error?.code);
      case 'response.incomplete': throw new PlanError('incomplete');
      case 'response.completed': {
        if (!text.trim() && !pictured) throw new PlanError('incomplete');
        const usage = event.response?.usage;
        return { text, reportedEffort: chatEffort(event.response?.reasoning?.effort), usage: usage && {
          inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens,
        } };
      }
    }
  }
  throw new PlanError('incomplete');
}

// A plan is a local-only, account-qualified API source. There is deliberately
// no process-wide "current account" for a later turn to accidentally change.
export function mountPlanChat(app, { installation, host, port, request = fetch, onSignOut,
  copilot = createCopilotAccounts({ installation }), accounts = createPlanAccounts({ directory: credentialRoot(installation) }) }) {
  const runs = new Map();
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  const devPort = Number(process.env.VITE_PORT) || 5173;
  function allowed(req) {
    if (!local || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host)) return false;
    const origin = req.headers.origin;
    if (!origin) return req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-origin';
    return origin === 'http://' + req.headers.host
      || (!process.env.SERVE_DIST && req.headers.host.endsWith(':' + port)
        && ['http://127.0.0.1:' + devPort, 'http://localhost:' + devPort].includes(origin));
  }

  async function call(id, route, options) {
    const token = await accounts.access(id);
    options.signal.throwIfAborted();
    const response = await request(resource + route, {
      ...options, redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw failure(data?.error?.code, response.status);
    }
    return response;
  }

  async function catalog(req, base) {
    if (!allowed(req)) return base;
    const [profiles, github] = await Promise.all([
      accounts.list().catch(() => null), copilot.catalog().catch(() => null),
    ]);
    const groups = await Promise.all((profiles ?? []).map(async profile => {
      if (!profile.connected) return [];
      try {
        const res = await call(profile.id, '/models', { signal: AbortSignal.timeout(10000) });
        const { models } = await res.json();
        const available = models.filter(m => m.visibility === 'list' && typeof m.slug === 'string' && m.slug);
        if (!available.length) throw new PlanError('model');
        return available.map(m => {
          const id = apiConnectionModelId(profile.id, m.slug);
          return {
            id, sourceId: profile.id, modelId: m.slug, name: m.display_name || m.slug, ...chatReasoning(m, true),
            provider: planAccountLabel(id), vision: !!m.input_modalities?.includes('image'),
          };
        });
      } catch (error) {
        profile.error = planErrorCode(error);
        return [];
      }
    }));
    const extra = [...groups.flat(), ...github?.models ?? []];
    return {
      ...base, planChat: {
        accounts: [...profiles ?? [], ...github?.accounts ?? []],
        ...(copilot.available && { copilot: true }), ...(!profiles || !github ? { error: 'unavailable' } : {}),
      }, models: [...base.models, ...extra],
      capabilities: { ...base.capabilities, vision: base.capabilities.vision || extra.some(m => m.vision) },
    };
  }

  app.post('/api/plan-chat/:action', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!allowed(req) || !req.is('application/json')) return res.sendStatus(403);
    const { id, ticket, service } = req.body ?? {};
    const github = id ? planTool(id) === 'copilot' : service === 'copilot' || String(ticket).startsWith('copilot-');
    const manager = github ? copilot : accounts;
    try {
      switch (req.params.action) {
        case 'start': return res.json(await manager.start(id));
        case 'poll': return res.json(manager.poll(ticket));
        case 'cancel': return res.json(manager.poll(ticket, true));
        case 'sign-out':
          for (const controller of runs.get(id) ?? []) controller.abort(new PlanError('reauthorize'));
          return res.json(await manager.signOut(id, accountId => {
            for (const controller of runs.get(accountId) ?? []) controller.abort(new PlanError('reauthorize'));
            onSignOut?.(accountId);
          }));
        default: return res.sendStatus(404);
      }
    } catch (error) {
      res.status(400).json({ error: planErrorCode(error) });
    }
  });

  // Subscription turns never enter the API-key resolver or the general tool loop.
  app.post(['/api/stream', '/api/claude'], async (req, res, next) => {
    const { model, messages, images, explicitContextOnly } = req.body ?? {};
    if (!planAccountLabel(model)) return next();
    if (!allowed(req) || !req.is('application/json')) return res.sendStatus(403);
    const route = parseApiConnectionModelId(model);
    if (!route) return res.status(400).json({ planError: 'model' });
    const { sourceId, modelId } = route;
    const effort = chatEffort(req.body.effort);
    const controller = new AbortController();
    if (!runs.has(sourceId)) runs.set(sourceId, new Set());
    const active = runs.get(sourceId);
    active.add(controller);
    res.once('close', () => { if (!res.writableFinished) controller.abort(); });
    const streaming = req.path === '/api/stream';
    const emit = frame => res.write('data: ' + JSON.stringify(frame) + '\n\n');
    try {
      const prompt = toSdkPrompt(messages, images, explicitContextOnly === true);
      if (planTool(sourceId) === 'copilot') {
        const frame = data => {
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
          emit(data);
        };
        const { text, usage, reportedEffort } = await copilotRuntime.copilotChat(copilot,
          { sourceId, modelId, prompt, images, effort, signal: controller.signal, emit: streaming ? frame : undefined });
        if (!streaming) return res.json({ text, usage, model });
        frame({ model, usage, effort: reportedEffort, finishReason: 'stop' });
        return res.end('data: [DONE]\n\n');
      }
      const response = await call(sourceId, '/responses', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({
          model: modelId, instructions: prompt.system, input: responseInput(prompt), stream: true, store: false,
          ...(effort && { reasoning: { effort } }),
        }),
      });
      if (streaming) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.flushHeaders();
      }
      const { text, usage, reportedEffort } = await consume(response.body, streaming ? emit : undefined);
      if (!streaming) return res.json({ text, usage, model });
      emit({ model, usage, effort: reportedEffort ?? effort, finishReason: 'stop' });
      res.end('data: [DONE]\n\n');
    } catch (error) {
      if (res.destroyed) return;
      const planError = planErrorCode(controller.signal.reason ?? error);
      if (!res.headersSent) return res.status(502).json({ planError });
      emit({ planError });
      res.end();
    } finally {
      active.delete(controller);
      if (!active.size) runs.delete(sourceId);
    }
  });
  return { catalog, close() { accounts.close(); copilot.close(); }, accounts, copilot, allowed };
}
