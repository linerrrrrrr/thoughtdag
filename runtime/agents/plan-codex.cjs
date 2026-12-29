'use strict';

const { AGENT_API_PREFIX, agentSourceAllowed } = require('../api-model-sources.mjs');
const { createCodexRuntime } = require('./codex.cjs');
const { openAgentConnection } = require('./api-connection.cjs');
const { startLocalChat } = require('./codex-chat.cjs');

// The token belongs to a single app-server process. A refreshed grant gets
// a new process, while turns already in flight keep their original owner.
function createAccountCodex({ accounts, log, createRuntime = createCodexRuntime }) {
  const native = createRuntime({ log });
  const sessions = new Set();
  const owners = new Map();
  const relays = new Map();
  const pending = new Set();
  let closed = false;

  function stop(session) {
    if (!sessions.delete(session)) return;
    clearTimeout(session.idle);
    session.runtime.shutdown();
  }

  function signOut(id) {
    for (const entry of pending) if (entry.id === id) entry.cancelled = true;
    for (const session of sessions) if (session.id === id) stop(session);
  }

  async function run(req, onEvent) {
    const id = req.model?.provider;
    if (id === 'codex-chat' || req.codexChat) return startLocalChat(req, onEvent, createRuntime, owners, () => closed);
    if (req.apiConnection || id?.startsWith?.(AGENT_API_PREFIX)) {
      const relay = await openAgentConnection(req, 'codex');
      if (closed) { relay.close(); throw new Error('connection:closed'); }
      const runtime = createRuntime({ plan: { id, token: relay.token, relay } });
      let ended = false;
      const release = runId => {
        if (ended) return;
        ended = true;
        owners.delete(runId);
        relays.delete(runtime);
        relay.close();
        runtime.shutdown();
      };
      relays.set(runtime, relay);
      try {
        const runId = await runtime.run({ ...req, apiConnection: undefined }, payload => {
          if (payload.event.type === 'run_end') release(payload.runId);
          onEvent(payload);
        });
        if (!ended) owners.set(runId, runtime);
        return runId;
      } catch (error) { release(); throw error; }
    }
    if (!agentSourceAllowed('codex', id)) throw new Error('plan:reauthorize');
    if (typeof id !== 'string' || !id.startsWith('plan_')) return native.run(req, onEvent);
    if (!accounts || !req.model.id) throw new Error('plan:reauthorize');
    const entry = { id };
    pending.add(entry);
    let token;
    try {
      token = await accounts.access(id);
    } catch (err) {
      throw new Error(err?.message === 'reauthorize' ? 'plan:reauthorize' : 'plan:unavailable');
    } finally {
      pending.delete(entry);
    }
    if (!token || closed || entry.cancelled) throw new Error('plan:reauthorize');
    let session;
    for (const other of sessions) {
      if (other.id !== id) continue;
      if (other.token === token) session = other;
      else if (!other.count) stop(other);
    }
    if (!session) {
      const runtime = createRuntime({ plan: { id, token } });
      session = { id, runtime, token, count: 0 };
      sessions.add(session);
    }
    clearTimeout(session.idle);
    session.count++;
    let ended = false;
    function release(runId) {
      if (ended) return;
      ended = true;
      owners.delete(runId);
      if (--session.count === 0 && sessions.has(session)) {
        session.idle = setTimeout(() => stop(session), 60000);
        session.idle.unref?.();
      }
    }
    try {
      const runId = await session.runtime.run(req, payload => {
        if (payload.event.type === 'run_end') release(payload.runId);
        onEvent(payload);
      });
      if (!ended) owners.set(runId, session.runtime);
      return runId;
    } catch (error) {
      release();
      if (!session.count) stop(session);
      throw error;
    }
  }

  const owner = runId => owners.get(runId) ?? native;
  return {
    ...native, run, signOut,
    async models() {
      const catalog = await native.models();
      return { ...catalog, localChat: catalog.installed && catalog.connection?.kind !== 'signedOut', apiConnections: true };
    },
    abort: id => owner(id).abort(id),
    answer: (id, ...args) => owner(id).answer(id, ...args),
    steer: (id, ...args) => owner(id).steer(id, ...args),
    guidanceScope: (id, ...args) => owner(id).guidanceScope(id, ...args),
    prepareGuidance: (id, ...args) => owner(id).prepareGuidance(id, ...args),
    shutdown() {
      closed = true;
      const remaining = new Set([...owners.values(), ...relays.keys()]);
      for (const relay of relays.values()) relay.close();
      relays.clear();
      for (const session of sessions) {
        remaining.delete(session.runtime);
        stop(session);
      }
      for (const runtime of remaining) runtime.shutdown();
      owners.clear();
      native.shutdown();
    },
  };
}

module.exports = { createAccountCodex };
