/**
 * tests/network.test.js — network / server checks: simultaneous connections and live statistics (Student 1).
 * End-to-end tests against a REAL server (real WebSocket/TCP connections on
 * localhost) using Node.js clients that share the browser's protocol codecs.
 * Run all tests: npm test
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, api, connectUser, dmId, sleep } = require('./helpers');

let ctx;
test.beforeEach(async () => { ctx = await startTestServer(); });
test.afterEach(async () => { await ctx.stop(); });

test('[Network] four clients connect simultaneously (mixed protocols) and see each other online', async () => {
  const names = ['ahmed', 'mona', 'omar', 'sara'];
  const protocols = ['json', 'cmp', 'json', 'cmp'];
  const clients = await Promise.all(names.map((n, i) => connectUser(ctx.url, n, protocols[i])));
  await sleep(100);
  const stats = await api(ctx.url, 'GET', '/stats');
  assert.equal(stats.activeConnections, 4);
  assert.equal(stats.byProtocol.json.clients, 2);
  assert.equal(stats.byProtocol.cmp.clients, 2);
  // The last client's ONLINE_LIST must include everyone.
  const last = clients[3];
  const list = await last.waitFor((f) => f.type === 'ONLINE_LIST');
  assert.deepEqual(list.data.members, [...names].sort());
  clients.forEach((c) => c.close());
});

test('[Metrics] server statistics reflect live traffic and RTT reports', async () => {
  const a = await connectUser(ctx.url, 'alice', 'json');
  const b = await connectUser(ctx.url, 'bob', 'cmp');
  a.sendFrame('PING', { ts: Date.now(), rtt: 7.5 });
  await a.waitFor((f) => f.type === 'PONG');
  for (let i = 0; i < 10; i++) await a.send(dmId('alice', 'bob'), `x${i}`);
  await sleep(450); // > 2 stats ticks (200 ms in tests)
  const s = await api(ctx.url, 'GET', '/stats');
  assert.equal(s.totals.chatMessages, 10);
  assert.ok(s.totals.bytesIn > 0 && s.totals.bytesOut > 0);
  assert.ok(s.processingMs.avg > 0);
  assert.equal(s.clients.find((c) => c.user === 'alice').rtt, 7.5);
  assert.equal(s.clients.find((c) => c.user === 'alice').transport, 'websocket');
  assert.ok(s.history.length >= 2);
  a.close(); b.close();
});
