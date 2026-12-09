/**
 * bench/run.js — performance evaluation (`npm run bench`)
 * ------------------------------------------------------------------
 * Measures, with real Socket.IO/WebSocket connections:
 *
 *   M1  End-to-end latency (sender → recipient), JSON vs CMP
 *   M2  Protocol comparison: frame size, encode/decode cost, burst throughput
 *   M3  Scalability: group fan-out latency/throughput vs number of clients
 *   M4  Additional-feature comparisons:
 *        a) group fan-out vs 1:1 DM latency           (group chat feature)
 *        b) reconnect-sync time vs messages missed    (persistent history feature)
 *        c) SQLite file (persistent) vs in-memory DB  (cost of persistence)
 *
 * Results → bench/results/results.json and bench/results/results.md
 *
 * By default an in-process server on localhost is used, which measures the
 * SOFTWARE cost (no Wi-Fi). Over Wi-Fi, use the RTT column of /stats.html
 * from each phone (see docs/PERFORMANCE.md), or run this script from a
 * second laptop:   node bench/run.js --url http://192.168.1.23:3000
 *
 * Options: --quick (fewer iterations), --url <server>
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { startTestServer, connectUser, TestClient, api, dmId, randomCid, sleep } = require('../tests/helpers');
const JsonProtocol = require('../shared/jsonProtocol');
const CmpProtocol = require('../shared/cmpProtocol');

const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const REMOTE_URL = args.includes('--url') ? args[args.indexOf('--url') + 1] : null;
const N = (full, quick) => (QUICK ? quick : full);
const RUN = Date.now().toString(36); // unique suffix so repeated runs don't collide

// ------------------------------------------------------------------ stats helpers
function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { n: s.length, mean: r(mean), p50: r(pct(50)), p95: r(pct(95)), p99: r(pct(99)), min: r(s[0]), max: r(s[s.length - 1]) };
}
const r = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const uname = (base) => `${base}_${RUN}`.slice(0, 20);

async function withServer(overrides, fn) {
  if (REMOTE_URL) return fn(REMOTE_URL);
  const ctx = await startTestServer(overrides);
  try {
    return await fn(ctx.url);
  } finally {
    await ctx.stop();
  }
}

/** Send one message and resolve when `recipients` have all received it. Returns ms. */
async function timedDelivery(sender, recipients, conv, body) {
  const cid = randomCid();
  const t0 = performance.now();
  const waits = recipients.map((c) => c.waitFor((f) => f.type === 'MSG' && f.data.cid === cid, 10000, { includePast: false }));
  sender.sendFrame('SEND', { cid, conv, body, ts: Date.now() });
  const frames = await Promise.all(waits);
  return Math.max(...frames.map((f) => f.receivedAt)) - t0;
}

// ===================================================================== M1
async function latency(protocol) {
  return withServer({}, async (url) => {
    const a = await connectUser(url, uname(`la${protocol}`), protocol);
    const b = await connectUser(url, uname(`lb${protocol}`), protocol);
    const conv = dmId(a.username, b.username);
    for (let i = 0; i < 50; i++) await timedDelivery(a, [b], conv, 'warm-up'); // JIT warm-up
    const samples = [];
    for (let i = 0; i < N(1000, 200); i++) samples.push(await timedDelivery(a, [b], conv, `Latency probe message number ${i}`));
    a.close(); b.close();
    return summarize(samples);
  });
}

// ===================================================================== M2
function frameSizes() {
  const rows = [];
  for (const len of [5, 50, 200, 1000]) {
    const body = 'x'.repeat(len);
    const send = { type: 'SEND', data: { cid: randomCid(), conv: 'dm:ahmed:mona', body, ts: Date.now() } };
    const msg = { type: 'MSG', data: { id: 123456, cid: randomCid(), conv: 'dm:ahmed:mona', from: 'ahmed', body, ts: Date.now(), sts: Date.now() } };
    const js = Buffer.byteLength(JsonProtocol.encode(send));
    const cs = CmpProtocol.encode(send).length;
    const jm = Buffer.byteLength(JsonProtocol.encode(msg));
    const cm = CmpProtocol.encode(msg).length;
    rows.push({ bodyChars: len, sendJson: js, sendCmp: cs, msgJson: jm, msgCmp: cm, savingPct: r((1 - (cs + cm) / (js + jm)) * 100, 1) });
  }
  const ping = { type: 'PING', data: { ts: Date.now(), rtt: 12.3 } };
  const ack = { type: 'ACK', data: { cid: randomCid(), id: 99, conv: 'dm:ahmed:mona', sts: Date.now(), dup: false } };
  const control = [ping, ack].map((m) => ({ type: m.type, json: Buffer.byteLength(JsonProtocol.encode(m)), cmp: CmpProtocol.encode(m).length }));
  return { chat: rows, control };
}

function codecSpeed() {
  const msg = { type: 'MSG', data: { id: 123456, cid: randomCid(), conv: 'g:abcdef123456', from: 'ahmed', body: 'A typical chat message of moderate length, about eighty characters.', ts: Date.now(), sts: Date.now() } };
  const out = {};
  for (const codec of [JsonProtocol, CmpProtocol]) {
    const iters = N(200000, 30000);
    for (let i = 0; i < 5000; i++) codec.decode(codec.encode(msg)); // warm-up
    let t = process.hrtime.bigint();
    let frame;
    for (let i = 0; i < iters; i++) frame = codec.encode(msg);
    const encUs = Number(process.hrtime.bigint() - t) / 1e3 / iters;
    t = process.hrtime.bigint();
    for (let i = 0; i < iters; i++) codec.decode(frame);
    const decUs = Number(process.hrtime.bigint() - t) / 1e3 / iters;
    out[codec.name] = { encodeUs: r(encUs), decodeUs: r(decUs) };
  }
  return out;
}

async function burstThroughput(protocol) {
  return withServer({}, async (url) => {
    const a = await connectUser(url, uname(`ta${protocol}`), protocol);
    const b = await connectUser(url, uname(`tb${protocol}`), protocol);
    const conv = dmId(a.username, b.username);
    const COUNT = N(5000, 1000);
    const before = b.receivedCount;
    const done = new Promise((resolve) => {
      const iv = setInterval(() => { if (b.receivedCount - before >= COUNT) { clearInterval(iv); resolve(); } }, 2);
    });
    const t0 = performance.now();
    for (let i = 0; i < COUNT; i++) a.sendFrame('SEND', { cid: randomCid(), conv, body: `burst message ${i} with some typical text`, ts: Date.now() });
    await done;
    const ms = performance.now() - t0;
    const result = { messages: COUNT, ms: r(ms, 1), msgsPerSec: Math.round(COUNT / (ms / 1000)), recipientBytes: b.bytesIn, bytesPerMsgOnWire: r(b.bytesIn / COUNT, 1) };
    a.close(); b.close();
    return result;
  });
}

// ===================================================================== M3
async function scalability() {
  const sizes = N([2, 4, 8, 16, 32, 48], [2, 4, 8, 16]);
  const rows = [];
  for (const n of sizes) {
    rows.push(await withServer({}, async (url) => {
      const clients = [];
      for (let i = 0; i < n; i++) clients.push(await connectUser(url, uname(`s${n}_${i}`), i % 2 ? 'cmp' : 'json'));
      const g = await api(url, 'POST', '/groups', { name: `scale-${n}`, members: clients.slice(1).map((c) => c.username) }, clients[0].token);
      await sleep(50);
      const others = clients.slice(1);
      for (let i = 0; i < 10; i++) await timedDelivery(clients[0], others, g.id, 'warm');
      const samples = [];
      for (let i = 0; i < N(200, 50); i++) samples.push(await timedDelivery(clients[i % n], clients.filter((_, j) => j !== i % n), g.id, `fan-out ${i}`));
      // Throughput: every client sends M messages concurrently.
      const M = N(100, 30);
      const expectedPerClient = M * (n - 1);
      const base = clients.map((c) => c.receivedCount);
      const t0 = performance.now();
      clients.forEach((c) => { for (let i = 0; i < M; i++) c.sendFrame('SEND', { cid: randomCid(), conv: g.id, body: `load ${i}`, ts: Date.now() }); });
      await new Promise((resolve) => {
        const iv = setInterval(() => { if (clients.every((c, i) => c.receivedCount - base[i] >= expectedPerClient)) { clearInterval(iv); resolve(); } }, 2);
      });
      const ms = performance.now() - t0;
      clients.forEach((c) => c.close());
      const lat = summarize(samples);
      return { clients: n, fanoutLatencyMean: lat.mean, fanoutLatencyP95: lat.p95, sentPerSec: Math.round((M * n) / (ms / 1000)), deliveredPerSec: Math.round((M * n * (n - 1)) / (ms / 1000)) };
    }));
    console.log(`   scalability n=${n} done`);
  }
  return rows;
}

// ===================================================================== M4
async function groupVsDm() {
  return withServer({}, async (url) => {
    const c = [];
    for (let i = 0; i < 4; i++) c.push(await connectUser(url, uname(`gd${i}`), 'json'));
    const g = await api(url, 'POST', '/groups', { name: 'g', members: c.slice(1).map((x) => x.username) }, c[0].token);
    const dm = dmId(c[0].username, c[1].username);
    for (let i = 0; i < 30; i++) { await timedDelivery(c[0], [c[1]], dm, 'w'); await timedDelivery(c[0], c.slice(1), g.id, 'w'); }
    const dmS = [], gS = [];
    for (let i = 0; i < N(500, 100); i++) {
      dmS.push(await timedDelivery(c[0], [c[1]], dm, `dm ${i}`));
      gS.push(await timedDelivery(c[0], c.slice(1), g.id, `group ${i}`));
    }
    c.forEach((x) => x.close());
    return { dm: summarize(dmS), group4: summarize(gS) };
  });
}

async function syncTime() {
  const rows = [];
  for (const missed of N([10, 100, 1000, 5000], [10, 100, 1000])) {
    rows.push(await withServer({}, async (url) => {
      const a = await connectUser(url, uname(`sy_a${missed}`), 'cmp');
      const bName = uname(`sy_b${missed}`);
      const bAuth = await api(url, 'POST', '/register', { username: bName, password: 'secret123' });
      const conv = dmId(a.username, bName);
      const pending = [];
      for (let i = 0; i < missed; i++) pending.push(a.send(conv, `missed message ${i}`));
      await Promise.all(pending);
      const out = {};
      for (const protocol of ['json', 'cmp']) {
        const b = new TestClient(url, { username: bName, token: bAuth.token, protocol });
        await b.connect();
        const t0 = performance.now();
        const got = await b.sync(0);
        out[protocol] = { ms: r(performance.now() - t0, 2), bytes: b.bytesIn, ok: got.length === missed };
        b.close();
      }
      a.close();
      return { missed, jsonMs: out.json.ms, cmpMs: out.cmp.ms, jsonKB: r(out.json.bytes / 1024, 1), cmpKB: r(out.cmp.bytes / 1024, 1), complete: out.json.ok && out.cmp.ok };
    }));
  }
  return rows;
}

async function persistenceCost() {
  const run = (overrides) => withServer(overrides, async (url) => {
    const a = await connectUser(url, uname('pa'), 'cmp');
    const b = await connectUser(url, uname('pb'), 'cmp');
    const conv = dmId(a.username, b.username);
    for (let i = 0; i < 50; i++) await timedDelivery(a, [b], conv, 'warm');
    const samples = [];
    for (let i = 0; i < N(500, 100); i++) samples.push(await timedDelivery(a, [b], conv, `persist ${i}`));
    const stats = await api(url, 'GET', '/stats');
    a.close(); b.close();
    return { latency: summarize(samples), serverProcessingAvgMs: stats.processingMs.avg, serverProcessingP95Ms: stats.processingMs.p95 };
  });
  if (REMOTE_URL) return null;
  return { sqliteFile: await run({}), inMemory: await run({ DB_PATH: ':memory:' }) };
}

// ===================================================================== report
function toMarkdown(R) {
  const lines = [];
  lines.push(`# Benchmark results`, '', `- Date: ${R.meta.date}`, `- Machine: ${R.meta.cpu} (${R.meta.cores} cores), ${R.meta.platform}, Node ${R.meta.node}`, `- Target: ${R.meta.target}`, `- Mode: ${R.meta.mode}`, '');
  lines.push('## M1 — End-to-end latency (sender → recipient, 1:1 DM)', '', '| Protocol | n | mean ms | p50 | p95 | p99 | max |', '|---|---|---|---|---|---|---|');
  for (const [p, s] of Object.entries(R.m1)) lines.push(`| ${p.toUpperCase()} | ${s.n} | ${s.mean} | ${s.p50} | ${s.p95} | ${s.p99} | ${s.max} |`);
  lines.push('', '## M2 — Protocol comparison', '', '### Frame size (bytes, application layer)', '', '| Body chars | SEND JSON | SEND CMP | MSG JSON | MSG CMP | CMP saving |', '|---|---|---|---|---|---|');
  for (const x of R.m2.sizes.chat) lines.push(`| ${x.bodyChars} | ${x.sendJson} | ${x.sendCmp} | ${x.msgJson} | ${x.msgCmp} | ${x.savingPct}% |`);
  lines.push('', '| Control frame | JSON | CMP |', '|---|---|---|');
  for (const x of R.m2.sizes.control) lines.push(`| ${x.type} | ${x.json} | ${x.cmp} |`);
  lines.push('', '### Codec CPU cost (µs per frame, MSG with 66-char body)', '', '| Protocol | encode µs | decode µs |', '|---|---|---|');
  for (const [p, s] of Object.entries(R.m2.speed)) lines.push(`| ${p.toUpperCase()} | ${s.encodeUs} | ${s.decodeUs} |`);
  lines.push('', '### Burst throughput (pipelined, one sender → one recipient)', '', '| Protocol | messages | time ms | msgs/s | bytes/msg received |', '|---|---|---|---|---|');
  for (const [p, s] of Object.entries(R.m2.throughput)) lines.push(`| ${p.toUpperCase()} | ${s.messages} | ${s.ms} | ${s.msgsPerSec} | ${s.bytesPerMsgOnWire} |`);
  lines.push('', '## M3 — Scalability (group chat, half JSON / half CMP clients)', '', '| Clients | fan-out latency mean ms | p95 ms | sent msgs/s | delivered msgs/s |', '|---|---|---|---|---|');
  for (const x of R.m3) lines.push(`| ${x.clients} | ${x.fanoutLatencyMean} | ${x.fanoutLatencyP95} | ${x.sentPerSec} | ${x.deliveredPerSec} |`);
  lines.push('', '## M4 — Additional-feature comparisons', '', '### a) Group chat (4 members) vs 1:1 DM latency', '', '| Mode | mean ms | p50 | p95 | p99 |', '|---|---|---|---|---|');
  lines.push(`| DM (1 recipient) | ${R.m4.groupVsDm.dm.mean} | ${R.m4.groupVsDm.dm.p50} | ${R.m4.groupVsDm.dm.p95} | ${R.m4.groupVsDm.dm.p99} |`);
  lines.push(`| Group (3 recipients, until last) | ${R.m4.groupVsDm.group4.mean} | ${R.m4.groupVsDm.group4.p50} | ${R.m4.groupVsDm.group4.p95} | ${R.m4.groupVsDm.group4.p99} |`);
  lines.push('', '### b) Reconnect sync from the database (persistent history)', '', '| Missed messages | JSON ms | CMP ms | JSON KB | CMP KB | all delivered |', '|---|---|---|---|---|---|');
  for (const x of R.m4.sync) lines.push(`| ${x.missed} | ${x.jsonMs} | ${x.cmpMs} | ${x.jsonKB} | ${x.cmpKB} | ${x.complete ? 'yes' : 'NO'} |`);
  if (R.m4.persistence) {
    const p = R.m4.persistence;
    lines.push('', '### c) Cost of persistence: SQLite file vs in-memory database', '', '| Storage | e2e mean ms | e2e p95 ms | server processing avg ms | p95 ms |', '|---|---|---|---|---|');
    lines.push(`| SQLite file (WAL) | ${p.sqliteFile.latency.mean} | ${p.sqliteFile.latency.p95} | ${p.sqliteFile.serverProcessingAvgMs} | ${p.sqliteFile.serverProcessingP95Ms} |`);
    lines.push(`| In-memory (no persistence) | ${p.inMemory.latency.mean} | ${p.inMemory.latency.p95} | ${p.inMemory.serverProcessingAvgMs} | ${p.inMemory.serverProcessingP95Ms} |`);
  }
  lines.push('');
  return lines.join('\n');
}

(async () => {
  const R = {
    meta: {
      date: new Date().toISOString(),
      cpu: os.cpus()[0] ? os.cpus()[0].model.trim() : 'unknown',
      cores: os.cpus().length,
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      target: REMOTE_URL || 'in-process server on localhost (loopback, no Wi-Fi)',
      mode: QUICK ? 'quick' : 'full',
    },
  };
  console.log('M1 latency…');
  R.m1 = { json: await latency('json'), cmp: await latency('cmp') };
  console.log('M2 protocol comparison…');
  R.m2 = { sizes: frameSizes(), speed: codecSpeed(), throughput: { json: await burstThroughput('json'), cmp: await burstThroughput('cmp') } };
  console.log('M3 scalability…');
  R.m3 = await scalability();
  console.log('M4 feature comparisons…');
  R.m4 = { groupVsDm: await groupVsDm(), sync: await syncTime(), persistence: await persistenceCost() };

  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(R, null, 2));
  const md = toMarkdown(R);
  fs.writeFileSync(path.join(dir, 'results.md'), md);
  console.log(`\n${md}`);
  console.log(`Saved to ${path.relative(process.cwd(), dir)}/results.{json,md}`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
