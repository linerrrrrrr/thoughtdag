import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import lockfile from 'proper-lockfile';

const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
const initialClient = 'dynamic_agent_client';
const planScope = 'chatgpt.tokens.use.direct';
const random = () => randomBytes(32).toString('base64url');
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
const present = value => typeof value === 'string' && value.length > 0;
const expiredGrants = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired',
  'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

// Only these short codes cross the local HTTP boundary. Never serialize
// upstream OAuth errors, callback URLs, tokens or file-system exceptions.
export class PlanError extends Error {}
export function planErrorCode(error) {
  return error instanceof PlanError ? error.message : 'unavailable';
}

export function credentialRoot(installation) {
  const home = process.platform === 'win32' && process.env.LOCALAPPDATA || homedir();
  const key = createHash('sha256').update(path.resolve(installation)).digest('hex').slice(0, 24);
  return path.join(home, '.thoughtdag', 'plan-chat', key);
}

export function createPlanAccounts({ directory, request = fetch, jwks = keys }) {
  const file = path.join(directory, 'accounts.json');
  const attempts = new Map();

  async function read() {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      return { accounts: [] };
    }
  }

  // The desktop and browser proxies may be open together. Reload after
  // acquiring the cross-process lock before using a rotating refresh token.
  async function update(change) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(directory, {
      retries: { retries: 65, factor: 1.2, minTimeout: 30, maxTimeout: 300 }, stale: 30000,
    });
    const temp = file + '.' + randomUUID();
    try {
      const state = await read();
      state.host ??= 'urn:uuid:' + randomUUID();
      const result = await change(state);
      await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      await rename(temp, file);
      return result;
    } finally {
      await unlink(temp).catch(() => {});
      await release();
    }
  }

  async function exchange(params, signal) {
    const res = await request(issuer + '/api/accounts/oauth/token', {
      method: 'POST', body: new URLSearchParams({ ...params, resource }),
      signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]), redirect: 'error',
    });
    const tokens = await res.json();
    if (!res.ok) {
      const code = tokens.error?.code ?? tokens.error;
      throw new PlanError(expiredGrants.has(code) ? 'reauthorize' : 'unavailable');
    }
    if (!present(tokens.access_token) || !present(tokens.refresh_token)
      || tokens.token_type?.toLowerCase() !== 'bearer' || !(tokens.expires_in > 0)) throw new PlanError('unavailable');
    return tokens;
  }

  function session(tokens, previous) {
    const scopes = tokens.scope?.split(/\s+/) ?? previous?.scopes ?? [];
    if (!scopes.includes(planScope)) throw new PlanError('permission');
    return {
      access: tokens.access_token, refresh: tokens.refresh_token, idToken: previous?.idToken ?? tokens.id_token,
      expires: Date.now() + tokens.expires_in * 1000, scopes,
    };
  }

  async function authorize(flow, params) {
    if (params.has('error')) throw new PlanError(params.get('error') === 'access_denied' ? 'denied' : 'reauthorize');
    const returned = params.get('client_id');
    const client = flow.account?.client ?? returned;
    if (!client || client === initialClient || (returned !== null && client !== returned) || !params.get('code')) {
      throw new PlanError('identity');
    }
    const tokens = await exchange({
      grant_type: 'authorization_code', client_id: client, redirect_uri: flow.callback,
      code: params.get('code'), code_verifier: flow.verifier,
    }, flow.abort.signal);
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer, audience: client, requiredClaims: ['sub', 'exp', 'nonce'],
    }).catch(() => { throw new PlanError('identity'); });
    if (payload.nonce !== flow.nonce || !present(payload.sub)
      || (flow.account && flow.account.subject !== payload.sub)) throw new PlanError('identity');
    const credentials = session(tokens);
    return update(state => {
      flow.abort.signal.throwIfAborted();
      let account = state.accounts.find(item => item.client === client);
      if (account && (account.subject !== payload.sub || account.id !== flow.account?.id)
        || flow.account && account?.revision !== flow.account.revision) throw new PlanError('identity');
      const first = !state.accounts.length;
      if (!account) {
        account = { id: 'plan_' + (state.accounts.length + 1) + '_' + randomUUID(), subject: payload.sub, client };
        state.accounts.push(account);
      }
      account.revision = randomUUID();
      account.email = present(payload.email) ? payload.email : account.email;
      account.credentials = credentials;
      return { status: 'connected', id: account.id, first };
    });
  }

  async function start(id) {
    const { host, account } = await update(state => {
      const account = state.accounts.find(item => item.id === id);
      if (id && !account) throw new PlanError('identity');
      return { host: state.host, account };
    });
    const ticket = random();
    const flow = { verifier: random(), nonce: random(), state: random(), account, abort: new AbortController() };
    let result = { status: 'waiting' };
    let consumed = false;
    const listener = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (req.method !== 'GET' || req.headers.host !== new URL(flow.callback).host) return res.writeHead(403).end();
      const url = new URL(req.url, flow.callback);
      // The UI opens a one-time local link. Only the system browser receives
      // the authorization redirect, which can contain a retained ID-token hint.
      if (url.pathname === '/open/' + ticket && !consumed) {
        const params = new URLSearchParams({
          client_id: account?.client ?? initialClient, ext_agent_host_id: host,
          ...(account ? {} : { agent_name_hint: 'ThoughtDAG' }),
          ...(account?.credentials ? { id_token_hint: account.credentials.idToken } : {}),
          response_type: 'code', redirect_uri: flow.callback, resource,
          scope: 'openid profile email offline_access resource.invoke ' + planScope,
          nonce: flow.nonce, state: flow.state, code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
        });
        return res.writeHead(302, { Location: issuer + '/api/accounts/authorize?' + params }).end();
      }
      if (url.pathname !== '/auth/callback' || url.searchParams.get('state') !== flow.state || consumed) {
        return res.writeHead(400).end('Invalid sign-in attempt.');
      }
      consumed = true;
      try {
        result = await authorize(flow, url.searchParams);
        res.end('已连接。请返回 ThoughtDAG。\nConnected. Return to ThoughtDAG.');
      } catch (error) {
        result = { status: 'failed', error: planErrorCode(error) };
        res.writeHead(400).end('未能连接。请返回 ThoughtDAG 查看详情。\nSign-in failed. Return to ThoughtDAG for details.');
      } finally {
        finish();
      }
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const origin = 'http://127.0.0.1:' + listener.address().port;
    flow.callback = origin + '/auth/callback';
    const timeout = setTimeout(() => cancel('expired'), 300000).unref();
    function finish() {
      clearTimeout(timeout);
      listener.close();
      setTimeout(() => attempts.delete(ticket), 120000).unref();
    }
    function cancel(reason) {
      if (result.status !== 'waiting') return;
      result = { status: 'failed', error: reason };
      flow.abort.abort();
      finish();
    }
    attempts.set(ticket, { status: () => result, cancel, id });
    return { ticket, url: origin + '/open/' + ticket };
  }

  async function access(id) {
    const account = (await read()).accounts.find(item => item.id === id);
    if (!account?.credentials) throw new PlanError('reauthorize');
    if (account.credentials.expires > Date.now() + 60000) return account.credentials.access;
    const accessToken = await update(async state => {
      const current = state.accounts.find(item => item.id === id);
      const old = current?.credentials;
      if (!old) throw new PlanError('reauthorize');
      if (old.expires > Date.now() + 60000) return old.access;
      try {
        const tokens = await exchange({
          grant_type: 'refresh_token', client_id: current.client, refresh_token: old.refresh,
        });
        current.credentials = session(tokens, old);
        return current.credentials.access;
      } catch (error) {
        if (!['reauthorize', 'permission'].includes(planErrorCode(error))) throw error;
        // Commit the deletion before reporting an unusable grant to the UI.
        delete current.credentials;
        current.revision = randomUUID();
        return null;
      }
    });
    if (!accessToken) throw new PlanError('reauthorize');
    return accessToken;
  }

  async function signOut(id, onCleared) {
    for (const attempt of attempts.values()) if (attempt.id === id) attempt.cancel('cancelled');
    const grant = await update(state => {
      const account = state.accounts.find(item => item.id === id);
      if (!account) throw new PlanError('identity');
      const token = account.credentials?.refresh;
      delete account.credentials;
      account.revision = randomUUID();
      return token && { client_id: account.client, token, token_type_hint: 'refresh_token' };
    });
    onCleared?.(id);
    if (!grant) return { revoked: true };
    for (let i = 0; i < 2; i++) {
      if (i) await delay(500);
      try {
        const opts = { redirect: 'error', signal: AbortSignal.timeout(5000) };
        const discovery = await request(issuer + '/.well-known/openid-configuration', opts);
        const { revocation_endpoint: endpoint } = await discovery.json();
        if (new URL(endpoint).origin !== issuer) break;
        const res = await request(endpoint, { ...opts, method: 'POST', body: new URLSearchParams(grant) });
        if (res.status === 200) return { revoked: true };
        if (res.status < 500) break;
      } catch { /* Retry once without ever putting the token back on disk. */ }
    }
    return { revoked: false };
  }

  return {
    start, access, signOut,
    async list() {
      return (await read()).accounts.map(({ id, email, credentials }) => ({ id, email, connected: !!credentials }));
    },
    poll(ticket, cancel = false) {
      const attempt = attempts.get(ticket);
      if (cancel) attempt?.cancel('cancelled');
      const result = attempt?.status() ?? { status: 'failed', error: 'expired' };
      if (!cancel && result.status !== 'waiting') attempts.delete(ticket);
      return result;
    },
    close() { for (const attempt of attempts.values()) attempt.cancel('cancelled'); },
  };
}
