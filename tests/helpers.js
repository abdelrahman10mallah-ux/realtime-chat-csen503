/**
 * tests/helpers.js
 * ------------------------------------------------------------------
 * Test utilities: start a real server on a random port with a temporary
 * database, register users over HTTP, and connect Node.js Socket.IO
 * clients that speak either protocol (the same shared codecs the browser uses).
 * Also used by the benchmarks in bench/.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { io } = require('socket.io-client');
const baseConfig = require('../server/config');
const { createServer } = require('../server/app');
const JsonProtocol = require('../shared/jsonProtocol');
const CmpProtocol = require('../shared/cmpProtocol');

const CODECS = { json: JsonProtocol, cmp: CmpProtocol };

async function startTestServer(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csen503-'));
  const config = {
    ...baseConfig,
    DB_PATH: path.join(dir, 'test.db'),
    CONSOLE_STATS_SECONDS: 0,
    STATS_INTERVAL_MS: 200,
    ...overrides,
  };
  const server = createServer(config);
  const port = await server.start(0, '127.0.0.1');
  const url = `http://127.0.0.1:${port}`;
  return {
    server,
    url,
    async stop() {
      await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function api(url, method, route, body, token) {
  const res = await fetch(`${url}/api${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  return data;
}

async function registerUser(url, username, password = 'secret123') {
  return api(url, 'POST', '/register', { username, password });
}

const randomCid = () => crypto.randomBytes(12).toString('hex');
const dmId = (a, b) => `dm:${[a, b].sort().join(':')}`;

/**
 * A minimal protocol-speaking client for tests and benchmarks.
 * Collects every decoded frame and lets you wait for specific ones.
 */
class TestClient {
  constructor(url, { username, token, protocol = 'json' }) {
    this.url = url;
    this.username = username;
    this.token = token;
    this.protocol = protocol;
    this.codec = CODECS[protocol];
    this.frames = []; // all decoded frames received
    this.waiters = [];
    this.received = new Map(); // server id → MSG (dedup view)
    this.receivedCount = 0; // raw count of MSG frames (incl. any duplicates)
    this.bytesIn = 0;
    this.bytesOut = 0;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = io(this.url, {
        auth: { token: this.token, protocol: this.protocol },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      this.socket.on('frame', (raw) => this.onFrame(raw));
      this.socket.once('connect', () => resolve(this));
      this.socket.once('connect_error', reject);
    });
  }

  onFrame(raw) {
    this.bytesIn += typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
    const frame = this.codec.decode(raw);
    frame.receivedAt = performance.now();
    this.frames.push(frame);
    if (frame.type === 'MSG') {
      this.receivedCount++;
      this.received.set(frame.data.id, frame.data);
    }
    if (frame.type === 'SYNC_BATCH') {
      for (const m of frame.data.msgs) this.received.set(m.id, m);
    }
    this.waiters = this.waiters.filter((w) => {
      if (!w.match(frame)) return true;
      clearTimeout(w.timer);
      w.resolve(frame);
      return false;
    });
  }

  /** Resolve with the first (already received or future) frame matching predicate. */
  waitFor(match, timeoutMs = 3000, { includePast = true } = {}) {
    if (includePast) {
      const found = this.frames.find(match);
      if (found) return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const w = { match, resolve };
      w.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new Error(`${this.username}: timed out waiting for frame`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  sendFrame(type, data) {
    const frame = this.codec.encode({ type, data });
    this.bytesOut += typeof frame === 'string' ? Buffer.byteLength(frame) : frame.byteLength;
    this.socket.emit('frame', frame);
  }

  sendRaw(raw) {
    this.socket.emit('frame', raw);
  }

  /** Send a chat message; resolves with the ACK frame. */
  async send(conv, body, cid = randomCid()) {
    // Resolves with the ACK, or with an ERROR frame that references this cid.
    const reply = this.waitFor((f) => (f.type === 'ACK' || f.type === 'ERROR') && f.data.cid === cid, 5000, { includePast: false });
    this.sendFrame('SEND', { cid, conv, body, ts: Date.now() });
    return reply;
  }

  async sync(last) {
    const batches = [];
    let cursor = last;
    for (;;) {
      const p = this.waitFor((f) => f.type === 'SYNC_BATCH', 5000, { includePast: false });
      this.sendFrame('SYNC', { last: cursor });
      const b = await p;
      batches.push(...b.data.msgs);
      cursor = b.data.last;
      if (!b.data.more) break;
    }
    return batches;
  }

  close() {
    if (this.socket) this.socket.disconnect();
  }
}

async function connectUser(url, username, protocol = 'json') {
  let auth;
  try {
    auth = await registerUser(url, username);
  } catch (e) {
    auth = await api(url, 'POST', '/login', { username, password: 'secret123' });
  }
  const client = new TestClient(url, { username, token: auth.token, protocol });
  await client.connect();
  return client;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { startTestServer, api, registerUser, connectUser, TestClient, randomCid, dmId, sleep, CODECS };
