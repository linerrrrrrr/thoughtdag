// The agents surface over HTTP, for hosts that are not the desktop shell:
// the harness plugin's host and the local server. Same calls as
// window.desktopAgents, one endpoint each, and one server-sent-events feed
// carrying every run's events (the renderer's shim turns it back into
// onEvent). Runtimes are created on first use, as in the shell.
'use strict';
const path = require('node:path');
const os = require('node:os');
const { agentSourceAllowed } = require('../api-model-sources.mjs');
const ops = require('./ops.cjs');
const terminal = require('../terminal.cjs');
const { createGuidanceService, guidanceCapabilities } = require('./guidance.cjs');

const RUNTIME_FACTORIES = {
  copilot: (_log, _accounts, accounts) => require('./copilot.cjs').createCopilotRuntime({ accounts }),
  pi: (log) => require('./pi.cjs').createPiRuntime({ log }),
  codex: (log, accounts) => require('./plan-codex.cjs').createAccountCodex({ log, accounts }),
  'claude-code': (log) => require('./claude.cjs').createClaudeRuntime({ log }),
};

function createAgentsHttp({ workspaceRoot = path.join(process.env.THOUGHTDAG_HOME || path.join(os.homedir(), '.thoughtdag'), 'workspaces'), log = () => {}, planChat } = {}) {
  const documentFile = require('../managed-documents.cjs').createManagedDocuments(workspaceRoot);
  const runtimes = new Map();
  const owners = new Map();      // runId → runtime name
  const clients = new Set();     // SSE responses
  const runtime = (name = 'pi') => {
    const key = RUNTIME_FACTORIES[name] ? name : 'pi';
    if (!runtimes.has(key)) runtimes.set(key, RUNTIME_FACTORIES[key](log, planChat?.accounts, planChat?.copilot));
    return runtimes.get(key);
  };
  const broadcast = (payload) => {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) { try { res.write(line); } catch { clients.delete(res); } }
  };
  const guidance = createGuidanceService(workspaceRoot, documentFile, runId =>
    owners.get(runId) === 'codex' ? runtime('codex') : null);
  const heartbeat = setInterval(() => { for (const res of clients) { try { res.write(': hb\n\n'); } catch { clients.delete(res); } } }, 20000);
  heartbeat.unref?.();

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  /**
   * Handle one request. `sub` is the path after the mount point, starting
   * with `/agents`; `body` is the parsed JSON body (or null). Returns false
   * when the path is not ours.
   */
  async function handle(req, res, sub, body) {
    const url = new URL(req.url ?? '/', 'http://local');
    const p = sub.replace(/\/+$/, '');
    const method = req.method ?? 'GET';
    try {
      if (p === '/agents/available' && method === 'GET') {
        const out = {};
        for (const name of Object.keys(RUNTIME_FACTORIES)) {
          if (name === 'copilot' && !planChat?.allowed(req)) continue;
          out[name] = await runtime(name).available().catch(() => null);
        }
        return json(res, 200, out), true;
      }
      if (p === '/agents/models' && method === 'GET') {
        try {
          const name = url.searchParams.get('runtime') ?? 'pi';
          if (name === 'copilot' && !planChat?.allowed(req)) return json(res, 403, { error: 'plan:unavailable' }), true;
          const catalog = await runtime(name).models();
          if (!planChat?.allowed(req)) return json(res, 200, { ...catalog, connection: undefined, apiConnections: false }), true;
          return json(res, 200, catalog), true;
        }
        catch (e) { return json(res, 200, { installed: false, models: [], default: null, error: e instanceof Error ? e.message : String(e) }), true; }
      }
      if (p === '/agents/codex-usage' && method === 'GET') return json(res, 200, await runtime('codex').usage()), true;
      if (p === '/agents/events' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return true;
      }
      if (p === '/agents/run' && method === 'POST') {
        const r = body && typeof body === 'object' ? body : {};
        const name = RUNTIME_FACTORIES[r.runtime] ? r.runtime : 'pi';
        if (name === 'copilot' && !planChat?.allowed(req)) return json(res, 403, { error: 'plan:unavailable' }), true;
        if (r.apiConnection && (!['codex', 'pi'].includes(name) || !planChat?.allowed(req))) {
          return json(res, 403, { error: 'connection:invalid' }), true;
        }
        if (!agentSourceAllowed(name, r.model?.provider)
          || (String(r.model?.provider).startsWith('plan_') && !planChat?.allowed(req))) {
          return json(res, 403, { error: 'plan:unavailable' }), true;
        }
        const request = await require('../managed-documents.cjs').prepareManagedRun(workspaceRoot, r);
        const runId = await runtime(name).run(request, broadcast);
        owners.set(runId, name);
        return json(res, 200, { runId }), true;
      }
      if (p === '/agents/abort' && method === 'POST') {
        const id = String(body?.runId ?? '');
        return json(res, 200, { ok: runtime(owners.get(id)).abort(id) }), true;
      }
      if (p === '/agents/guidance/capabilities' && method === 'POST') return json(res, 200, guidanceCapabilities), true;
      if (p === '/agents/guidance/receipt' && method === 'POST') return json(res, 200, await guidance.query(body)), true;
      if (p === '/agents/guidance/send' && method === 'POST') return json(res, 200, await guidance.dispatch(body)), true;
      if (p === '/agents/steer' && method === 'POST') {
        const id = String(body?.runId ?? '');
        if (!owners.has(id)) throw new Error('This agent run is no longer active.');
        const agent = runtime(owners.get(id));
        if (!agent.steer) throw new Error('This agent does not support additional instructions while running.');
        return json(res, 200, { ok: await agent.steer(id, String(body?.prompt ?? '')) }), true;
      }
      if (p === '/agents/answer' && method === 'POST') {
        const id = String(body?.runId ?? '');
        return json(res, 200, { ok: runtime(owners.get(id)).answer(id, String(body?.requestId ?? ''), body?.response) }), true;
      }
      if (p === '/agents/workspace' && method === 'POST') return json(res, 200, { dir: await ops.workspaceFor(workspaceRoot, String(body?.canvasId ?? 'default')) }), true;
      if (p === '/agents/canvas-workspace' && method === 'POST') {
        const { ensureCanvasWorkspace } = require('../managed-documents.cjs');
        return json(res, 200, { dir: await ensureCanvasWorkspace(workspaceRoot, body?.namespace, body?.canvasId, body?.canvasName, body?.purpose) }), true;
      }
      if (p === '/agents/guard' && method === 'POST') return json(res, 200, { ok: await ops.writeGuard(String(body?.cwd ?? ''), body?.config) }), true;
      if (p === '/agents/materials' && method === 'POST') return json(res, 200, await ops.writeMaterials(String(body?.cwd ?? ''), body?.files)), true;
      if (p === '/agents/document' && method === 'GET') return json(res, 200, { service: 'thoughtdag-managed-documents', version: 1 }), true;
      if (p === '/agents/document' && method === 'POST') return json(res, 200, await documentFile(body)), true;
      if (p === '/agents/open-in-cli' && method === 'POST') return json(res, 200, await terminal.openInTerminal(String(body?.runner ?? ''), body?.cwd ?? null, String(body?.sessionId ?? ''))), true;
      return false;
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      return true;
    }
  }

  const shutdown = () => { clearInterval(heartbeat); for (const r of runtimes.values()) r.shutdown(); for (const res of clients) { try { res.end(); } catch { /* gone */ } } };
  return { handle, shutdown, signOut: id => runtimes.get(id.startsWith('copilot_') ? 'copilot' : 'codex')?.signOut(id) };
}

module.exports = { createAgentsHttp };
