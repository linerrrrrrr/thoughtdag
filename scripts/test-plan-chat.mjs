import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { planFixture } from './fixtures/plan-chat.mjs';
import { pixel } from './fixtures/chat-media.mjs';

const fixture = await planFixture();
const { accounts, post, callback, calls, grants, refreshes, revoked } = fixture;
async function start(id) {
  const { ticket, url } = await (await post('plan-chat/start', { id })).json();
  const launch = await fetch(url, { redirect: 'manual' });
  return { ticket, auth: new URL(launch.headers.get('location')) };
}
async function connect(client, id, options) {
  const { ticket, auth } = await start(id);
  const target = callback(auth, client, options);
  await fetch(target);
  return (await post('plan-chat/poll', { ticket })).json();
}
try {
  assert.equal((await post('plan-chat/start', {}, 'https://example.invalid')).status, 403);
  const cancelled = await start();
  await post('plan-chat/cancel', { ticket: cancelled.ticket });
  assert.equal(accounts.poll(cancelled.ticket).error, 'cancelled');
  const { auth, ticket } = await start();
  const invalid = callback(auth, 'client-a');
  invalid.searchParams.set('state', 'wrong');
  assert.equal((await fetch(invalid)).status, 400);
  assert.equal(accounts.poll(ticket).status, 'waiting');
  await fetch(callback(auth, 'client-a', { fields: { expires_in: 30 } }));
  const first = accounts.poll(ticket);
  assert.equal(first.first, true);
  assert.equal((await connect('client-b', null, { nonce: 'wrong' })).error, 'identity');
  assert.equal((await connect('client-b', null, { fields: { scope: 'openid' } })).error, 'permission');
  assert.equal((await accounts.list()).length, 1);
  const second = await connect('client-b');
  assert.equal(second.first, false);
  assert.notEqual(first.id, second.id);
  assert.equal(new Set([...grants.values()].map(g => g.ext_agent_host_id)).size, 1);
  const restarted = fixture.restart();
  assert.deepEqual(await Promise.all([accounts.access(first.id), restarted.access(first.id)]), ['client-a-access-1', 'client-a-access-1']);
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].refresh_token, 'client-a-refresh-0');
  assert.equal((await connect('client-a', first.id, { subject: 'another-user' })).error, 'identity');
  assert.equal(await accounts.access(first.id), 'client-a-access-1');
  const wrong = await start(first.id);
  const wrongTarget = callback(wrong.auth, 'client-a');
  wrongTarget.searchParams.set('client_id', 'client-b');
  assert.equal((await fetch(wrongTarget)).status, 400);
  assert.equal(accounts.poll(wrong.ticket).error, 'identity');
  const catalog = await (await post('runtime-providers', {})).json();
  assert.doesNotMatch(JSON.stringify(catalog), /access-|refresh-|id_token|client-a|client-b|person/);
  assert.deepEqual(catalog.models.map(m => m.provider), ['ChatGPT #1', 'ChatGPT #2']);
  assert.deepEqual(catalog.models.map(m => m.name), ['Shared model', 'Shared model']);
  const [a, b] = catalog.models.map(m => m.id);
  assert.notEqual(a, b);
  const send = (model, content, route = 'stream') => post(route, {
    model, messages: [{ role: 'user', content }], explicitContextOnly: true,
  });
  const messages = [
    { role: 'system', content: 'Guide' }, { role: 'user', content: 'History' },
    { role: 'assistant', content: 'First answer' }, { role: 'user', content: 'Follow-up' },
  ];
  const stream = await post('stream', {
    model: a, messages, images: [{ data: 'AAAA', mimeType: 'image/png' }], webSearch: true, mcpTools: true,
  });
  const data = await stream.text();
  assert.match(data, /测试/);
  assert.match(data, /"finishReason":"stop"/);
  assert.match(data, /\[DONE\]/);
  assert.ok(data.includes(a));
  assert.equal(calls[0].account, 'client-a-access-1');
  const { instructions, ...body } = calls[0].body;
  assert.match(instructions, /Guide/);
  assert.deepEqual(body, {
    model: 'shared', store: false, stream: true,
    input: [...messages.slice(1, -1), { role: 'user', content: [
      { type: 'input_text', text: 'Follow-up' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
    ] }],
  });
  const summary = await (await send(b, 'summary', 'claude')).json();
  assert.equal(summary.text, '测试回答');
  assert.equal(summary.model, b);
  assert.equal(summary.usage.totalTokens, 17);
  assert.equal(calls[1].account, 'client-b-access-0');
  assert.equal(calls[1].body.instructions, undefined);
  for (const [content, error] of [['limit', 'limit'], ['cut', 'incomplete']]) {
    const text = await (await send(a, content)).text();
    assert.ok(text.includes('"planError":"' + error + '"'));
    assert.doesNotMatch(text, /\[DONE\]|"stop"/);
  }
  assert.equal(calls.length, 4);
  const pending = send(a, 'wait');
  for (let i = 0; calls.length < 5 && i < 100; i++) await delay(10);
  assert.equal(calls.length, 5);
  assert.equal((await (await send(b, 'other', 'claude')).json()).model, b);
  assert.equal((await (await post('plan-chat/sign-out', { id: first.id })).json()).revoked, true);
  assert.equal((await (await pending).json()).planError, 'reauthorize');
  assert.equal(revoked[0].token, 'client-a-refresh-1');
  assert.equal((await (await send(a, 'after logout')).json()).planError, 'reauthorize');
  assert.equal(calls.length, 6);
  const pictured = await (await send(b, 'image-only')).text();
  assert.match(pictured, /\[DONE\]/);
  assert.doesNotMatch(pictured, /PRIVATE|planError/);
  assert.deepEqual(pictured.split('\n').filter(line => line.startsWith('data: {'))
    .map(line => JSON.parse(line.slice(6))).filter(frame => frame.reasoning || frame.image),
  [{ reasoning: 'Public summary' }, { image: pixel }]);
  assert.equal(await restarted.access(second.id), 'client-b-access-0');
  const returned = await connect('client-a', first.id);
  assert.equal(returned.id, first.id);
  assert.equal([...grants.values()].at(-1).id_token_hint, undefined);
  assert.equal([...grants.values()].at(-1).client_id, 'client-a');
  assert.equal((await accounts.list()).length, 2);
  const expired = await connect('revoked', null, { fields: { expires_in: 10 } });
  const offline = await connect('offline', null, { fields: { expires_in: 10 } });
  await assert.rejects(accounts.access(expired.id), /reauthorize/);
  await assert.rejects(accounts.access(offline.id), /Temporary network/);
  const saved = await restarted.list();
  assert.equal(saved.find(a => a.id === expired.id).connected, false);
  assert.equal(saved.find(a => a.id === offline.id).connected, true);
  assert.equal(await restarted.access(second.id), 'client-b-access-0');
  console.log('PASS plan chat registration, identity, rotation, account isolation, context, images, terminal events, logout and reauthorization');
} finally {
  await fixture.close();
}
