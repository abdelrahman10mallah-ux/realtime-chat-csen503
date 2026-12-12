/**
 * tests/features.test.js — additional features: accounts + persistent history, group chat, access control (Student 4).
 * End-to-end tests against a REAL server (real WebSocket/TCP connections on
 * localhost) using Node.js clients that share the browser's protocol codecs.
 * Run all tests: npm test
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, api, connectUser, TestClient, registerUser, dmId } = require('./helpers');

let ctx;
test.beforeEach(async () => { ctx = await startTestServer(); });
test.afterEach(async () => { await ctx.stop(); });

test('[Feature] group chat delivers to every member, on every protocol', async () => {
  const names = ['gm1', 'gm2', 'gm3', 'gm4'];
  const clients = await Promise.all(names.map((n, i) => connectUser(ctx.url, n, i % 2 ? 'cmp' : 'json')));
  const group = await api(ctx.url, 'POST', '/groups', { name: 'Team', members: ['gm2', 'gm3', 'gm4'] }, clients[0].token);
  assert.deepEqual(group.members, names);
  // Every member is notified of the new group in real time.
  await Promise.all(clients.map((c) => c.waitFor((f) => f.type === 'GROUP' && f.data.conv === group.id)));

  const ack = await clients[2].send(group.id, 'hello team');
  const others = clients.filter((_, i) => i !== 2);
  const msgs = await Promise.all(others.map((c) => c.waitFor((f) => f.type === 'MSG' && f.data.id === ack.data.id)));
  msgs.forEach((m) => assert.equal(m.data.body, 'hello team'));

  // A non-member cannot post into the group.
  const outsider = await connectUser(ctx.url, 'outsider', 'json');
  const reply = await outsider.send(group.id, 'let me in');
  assert.equal(reply.type, 'ERROR');
  assert.equal(reply.data.code, 'NOT_MEMBER');
  [...clients, outsider].forEach((c) => c.close());
});

test('[Security] sockets without a valid token are refused; DMs to unknown users fail cleanly', async () => {
  const bad = new TestClient(ctx.url, { username: 'x', token: 'f'.repeat(64), protocol: 'json' });
  await assert.rejects(bad.connect(), /AUTH_FAILED/);

  const a = await connectUser(ctx.url, 'alice', 'json');
  const reply = await a.send(dmId('alice', 'ghost'), 'anyone?');
  assert.equal(reply.type, 'ERROR');
  assert.equal(reply.data.code, 'UNKNOWN_USER');

  const reply2 = await a.send('dm:bob:carol', 'eavesdrop');
  assert.equal(reply2.data.code, 'NOT_MEMBER');
  a.close();
});

test('[Feature] registration/login and history available on a second device', async () => {
  await registerUser(ctx.url, 'dina', 'pw1234');
  await assert.rejects(registerUser(ctx.url, 'dina', 'other'), /already taken/);
  await assert.rejects(api(ctx.url, 'POST', '/login', { username: 'dina', password: 'wrong' }), /Wrong username or password/);

  const phone = await connectUser(ctx.url, 'eve', 'json');
  const login = await api(ctx.url, 'POST', '/login', { username: 'dina', password: 'pw1234' });
  const dinaPhone = new TestClient(ctx.url, { username: 'dina', token: login.token, protocol: 'cmp' });
  await dinaPhone.connect();
  for (let i = 0; i < 3; i++) await dinaPhone.send(dmId('dina', 'eve'), `history ${i}`);
  dinaPhone.close();

  // Dina logs in on a brand-new device (empty cache → last = 0) and gets full history.
  const login2 = await api(ctx.url, 'POST', '/login', { username: 'dina', password: 'pw1234' });
  const laptop = new TestClient(ctx.url, { username: 'dina', token: login2.token, protocol: 'json' });
  await laptop.connect();
  const history = await laptop.sync(0);
  assert.deepEqual(history.map((m) => m.body), ['history 0', 'history 1', 'history 2']);
  phone.close(); laptop.close();
});
