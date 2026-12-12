/**
 * tests/reliability.test.js — transport-layer reliability: bidirectional delivery, no loss, no duplication, reconnect sync, graceful disconnects (Student 2).
 * End-to-end tests against a REAL server (real WebSocket/TCP connections on
 * localhost) using Node.js clients that share the browser's protocol codecs.
 * Run all tests: npm test
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, api, connectUser, TestClient, registerUser, randomCid, dmId, sleep } = require('./helpers');

let ctx;
test.beforeEach(async () => { ctx = await startTestServer(); });
test.afterEach(async () => { await ctx.stop(); });

test('[Transport] bi-directional DM between a JSON client and a CMP client (server translates)', async () => {
  const a = await connectUser(ctx.url, 'alice', 'json');
  const b = await connectUser(ctx.url, 'bob', 'cmp');
  const conv = dmId('alice', 'bob');

  const ack1 = await a.send(conv, 'hi bob (sent as JSON)');
  assert.equal(ack1.type, 'ACK');
  const got1 = await b.waitFor((f) => f.type === 'MSG' && f.data.cid === ack1.data.cid);
  assert.equal(got1.data.body, 'hi bob (sent as JSON)');
  assert.equal(got1.data.from, 'alice');

  const ack2 = await b.send(conv, 'hi alice (sent as CMP) ✅');
  const got2 = await a.waitFor((f) => f.type === 'MSG' && f.data.cid === ack2.data.cid);
  assert.equal(got2.data.body, 'hi alice (sent as CMP) ✅');
  assert.ok(ack2.data.id > ack1.data.id, 'server ids are strictly increasing');
  a.close(); b.close();
});

test('[No duplication] a retransmitted SEND (same cid) is stored and delivered exactly once', async () => {
  const a = await connectUser(ctx.url, 'alice', 'cmp');
  const b = await connectUser(ctx.url, 'bob', 'json');
  const conv = dmId('alice', 'bob');
  const cid = randomCid();

  const first = await a.send(conv, 'only once please', cid);
  const second = await a.send(conv, 'only once please', cid); // simulated retransmission
  const third = await a.send(conv, 'only once please', cid);
  assert.equal(first.data.dup, false);
  assert.equal(second.data.dup, true);
  assert.equal(third.data.dup, true);
  assert.equal(second.data.id, first.data.id, 're-ACK carries the original id');

  await sleep(200);
  assert.equal(b.receivedCount, 1, 'recipient got exactly one MSG frame');
  const stats = await api(ctx.url, 'GET', '/stats');
  assert.equal(stats.totals.chatMessages, 1);
  assert.equal(stats.totals.duplicatesSuppressed, 2);
  a.close(); b.close();
});

test('[Reconnect sync] messages sent while a client was offline arrive right after it reconnects', async () => {
  const a = await connectUser(ctx.url, 'alice', 'json');
  const b = await connectUser(ctx.url, 'bob', 'cmp');
  const conv = dmId('alice', 'bob');

  const warm = await a.send(conv, 'before going offline');
  await b.waitFor((f) => f.type === 'MSG' && f.data.id === warm.data.id);
  const lastSeen = warm.data.id;

  b.close(); // phone B goes offline
  await sleep(100);
  const sentWhileOffline = [];
  for (let i = 0; i < 5; i++) sentWhileOffline.push((await a.send(conv, `offline msg ${i}`)).data.id);

  // Phone B comes back with a NEW connection and asks for everything after lastSeen.
  const b2 = new TestClient(ctx.url, { username: 'bob', token: b.token, protocol: 'cmp' });
  await b2.connect();
  const t0 = performance.now();
  const missed = await b2.sync(lastSeen);
  const syncMs = performance.now() - t0;

  assert.deepEqual(missed.map((m) => m.id), sentWhileOffline, 'exactly the missed messages, in order');
  assert.deepEqual(missed.map((m) => m.body), [0, 1, 2, 3, 4].map((i) => `offline msg ${i}`));
  assert.ok(syncMs < 1000, `sync took ${syncMs.toFixed(1)} ms`);
  a.close(); b2.close();
});

test('[No loss] sender loses connection before the ACK; resending after reconnect stores it once', async () => {
  const a = await connectUser(ctx.url, 'alice', 'json');
  const b = await connectUser(ctx.url, 'bob', 'json');
  const conv = dmId('alice', 'bob');
  const cid = randomCid();

  // Send, then drop the connection immediately (ACK may never reach us).
  a.sendFrame('SEND', { cid, conv, body: 'did this arrive?', ts: Date.now() });
  a.close();
  await sleep(150);

  // Reconnect and retransmit from the "outbox" with the SAME cid.
  const a2 = new TestClient(ctx.url, { username: 'alice', token: a.token, protocol: 'json' });
  await a2.connect();
  const ack = await a2.send(conv, 'did this arrive?', cid);
  assert.equal(ack.type, 'ACK');

  await sleep(150);
  const bobMsgs = [...b.received.values()].filter((m) => m.cid === cid);
  assert.equal(bobMsgs.length, 1, 'bob has the message exactly once');
  assert.equal(b.receivedCount, 1);
  a2.close(); b.close();
});

test('[No loss, no dup] stress: 4 clients send 200 messages each concurrently in a group', async () => {
  const names = ['st1', 'st2', 'st3', 'st4'];
  const clients = await Promise.all(names.map((n, i) => connectUser(ctx.url, n, i % 2 ? 'cmp' : 'json')));
  const group = await api(ctx.url, 'POST', '/groups', { name: 'stress', members: names.slice(1) }, clients[0].token);
  const PER_CLIENT = 200;

  await Promise.all(clients.map(async (c) => {
    const acks = [];
    for (let i = 0; i < PER_CLIENT; i++) acks.push(c.send(group.id, `${c.username}#${i}`));
    await Promise.all(acks);
  }));
  await sleep(300);

  const total = PER_CLIENT * names.length;
  for (const c of clients) {
    // Each client receives everyone else's messages (its own come back as ACKs).
    const expected = total - PER_CLIENT;
    assert.equal(c.received.size, expected, `${c.username} unique messages`);
    assert.equal(c.receivedCount, expected, `${c.username} raw MSG frames (no duplicates)`);
    const ids = [...c.received.keys()];
    assert.deepEqual(ids, [...ids].sort((x, y) => x - y), `${c.username} received in id order`);
  }
  const all = await clients[0].sync(0);
  assert.equal(all.length, total, 'database holds every message exactly once');
  clients.forEach((c) => c.close());
});

test('[Graceful] one client dropping does not disturb the others; presence is broadcast', async () => {
  const a = await connectUser(ctx.url, 'alice', 'json');
  const b = await connectUser(ctx.url, 'bob', 'cmp');
  const c = await connectUser(ctx.url, 'carol', 'json');

  // Abruptly kill carol's underlying transport (like a phone losing Wi-Fi).
  c.socket.io.engine.close();
  const offline = await a.waitFor((f) => f.type === 'PRESENCE' && f.data.user === 'carol' && f.data.online === false);
  assert.ok(offline);

  const ack = await a.send(dmId('alice', 'bob'), 'still working?');
  const got = await b.waitFor((f) => f.type === 'MSG' && f.data.id === ack.data.id);
  assert.equal(got.data.body, 'still working?');

  const stats = await api(ctx.url, 'GET', '/stats');
  assert.equal(stats.activeConnections, 2);
  assert.equal(stats.totals.handlerErrors, 0);
  a.close(); b.close();
});

test('[Sync] large backlogs are paged (more=true) and fully retrieved', async () => {
  await ctx.stop();
  ctx = await startTestServer({ SYNC_BATCH_LIMIT: 25 });
  const a = await connectUser(ctx.url, 'alice', 'cmp');
  await registerUser(ctx.url, 'bob');
  for (let i = 0; i < 60; i++) await a.send(dmId('alice', 'bob'), `m${i}`);
  const login = await api(ctx.url, 'POST', '/login', { username: 'bob', password: 'secret123' });
  const b = new TestClient(ctx.url, { username: 'bob', token: login.token, protocol: 'json' });
  await b.connect();
  const all = await b.sync(0);
  assert.equal(all.length, 60);
  const batches = b.frames.filter((f) => f.type === 'SYNC_BATCH');
  assert.equal(batches.length, 3, '25 + 25 + 10');
  assert.equal(batches[0].data.more, true);
  assert.equal(batches[2].data.more, false);
  a.close(); b.close();
});
