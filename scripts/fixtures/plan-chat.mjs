import assert from 'node:assert/strict';
import { generatedImageEvents } from './chat-media.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createPlanAccounts, resource } from '../../runtime/plan-chat-accounts.mjs';
import { mountPlanChat } from '../../runtime/plan-chat.mjs';

export async function planFixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'thoughtdag-plan-'));
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const grants = new Map();
  const calls = [], refreshes = [], revoked = [];
  const issuer = 'https://auth.openai.com';
  const tokens = (client, generation = 0) => ({
    access_token: client + '-access-' + generation, refresh_token: client + '-refresh-' + generation,
    expires_in: 3600, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    token_type: 'Bearer',
  });
  function callback(authUrl, client, overrides = {}) {
    const auth = new URL(authUrl);
    assert.equal(auth.origin + auth.pathname, issuer + '/api/accounts/authorize');
    const params = Object.fromEntries(auth.searchParams);
    assert.equal(params.resource, resource);
    assert.equal(params.code_challenge_method, 'S256');
    assert.match(params.ext_agent_host_id, /^urn:uuid:/);
    assert.match(params.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    grants.set(params.state, { ...params, client, ...overrides });
    const redirect = new URL(params.redirect_uri);
    redirect.search = new URLSearchParams({ state: params.state, code: params.state,
      ...(params.client_id === 'dynamic_agent_client' ? { client_id: client } : {}) });
    return redirect;
  }
  async function request(url, options) {
    if (url === issuer + '/.well-known/openid-configuration') return Response.json({ revocation_endpoint: issuer + '/revoke' });
    if (url === issuer + '/revoke') {
      revoked.push(Object.fromEntries(options.body));
      return new Response('');
    }
    if (url === issuer + '/api/accounts/oauth/token') {
      const params = Object.fromEntries(options.body);
      assert.equal(params.resource, resource);
      if (params.grant_type === 'refresh_token') {
        refreshes.push(params);
        if (params.client_id === 'revoked') return Response.json({ error: 'invalid_grant' }, { status: 400 });
        if (params.client_id === 'offline') throw new Error('Temporary network error');
        return Response.json(tokens(params.client_id, 1));
      }
      const grant = grants.get(params.code);
      assert.equal(params.client_id, grant.client);
      assert.equal(params.redirect_uri, grant.redirect_uri);
      assert.equal(createHash('sha256').update(params.code_verifier).digest('base64url'), grant.code_challenge);
      const id_token = await new SignJWT({ nonce: grant.nonce, email: 'same@example.invalid' })
        .setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer).setAudience(grant.client)
        .setSubject(grant.subject ?? 'person').setExpirationTime('1h').sign(privateKey);
      return Response.json({ ...tokens(grant.client), id_token, ...grant.fields });
    }
    const account = options.headers.Authorization.split(' ')[1];
    if (url === resource + '/models') return Response.json({ models: [
      { slug: 'shared', display_name: 'Shared model', visibility: 'list', input_modalities: ['text', 'image'] },
      { slug: 'hidden', visibility: 'hide' },
    ] });
    assert.equal(url, resource + '/responses');
    const body = JSON.parse(options.body);
    calls.push({ body, account });
    const question = body.input.at(-1).content;
    if (question === 'wait') return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    const events = [{ type: 'response.output_text.delta', delta: '测试' }, { type: 'response.output_text.delta', delta: '回答' }];
    if (question === 'image-only') events.splice(0, events.length,
      { type: 'response.reasoning_summary_text.delta', delta: 'Public summary' },
      { type: 'response.reasoning_text.delta', delta: 'PRIVATE' }, ...generatedImageEvents());
    if (question === 'limit') events.push({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } });
    else if (question !== 'cut') events.push({ type: 'response.completed', response: { usage: { total_tokens: 17 } } });
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('') + 'data: [DONE]\n\n');
  }

  const app = express();
  app.use(express.json());
  const options = { directory, request, jwks };
  const accounts = createPlanAccounts(options);
  const chat = mountPlanChat(app, { host: '127.0.0.1', accounts, request });
  app.all(['/api/models', '/api/runtime-providers'], async (req, res) => {
    res.json(await chat.catalog(req, { default: null, models: [], capabilities: {} }));
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (route, body, source = origin) => fetch(origin + '/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source }, body: JSON.stringify(body),
  });
  return { origin, calls, refreshes, revoked, callback, grants, accounts, post, directory,
    restart: () => createPlanAccounts(options),
    async close() {
      chat.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
