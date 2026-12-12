/**
 * tests/helpers.js  —  Student 2
 * Tools for all tests: a test server, users, and TestClient (a "fake phone").
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io } = require('socket.io-client');
const { createServer } = require('../server/server');
const JsonProtocol = require('../shared/jsonProtocol');
const LcpProtocol = require('../shared/lcpProtocol');

const PROTOCOLS = { json: JsonProtocol, lcp: LcpProtocol };
const PASSWORD = 'pass1234';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dmId = (a, b) => 'dm:' + [a, b].sort().join(':');
const newCid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

/** A real server with a temporary database, on a free port. */
async function startTestServer() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-test-'));
  const server = createServer({ dbPath: path.join(folder, 'chat.db') });
  const port = await server.start(0);
  return {
    url: `http://127.0.0.1:${port}`,
    async stop() {
      await server.stop();
      fs.rmSync(folder, { recursive: true, force: true });
    },
  };
}

async function api(url, method, route, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(url + '/api' + route, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error || 'Request failed');
  return answer;
}

function createUser(url, username, password = PASSWORD) {
  return api(url, 'POST', '/register', { username, password });
}

async function connectUser(url, username, protocol = 'json') {
  const { token } = await createUser(url, username);
  const client = new TestClient(url, username, token, protocol);
  await client.connect();
  return client;
}

class TestClient {
  constructor(url, username, token, protocol = 'json') {
    Object.assign(this, { url, username, token, protocol });
    this.codec = PROTOCOLS[protocol];
    this.frames = []; // every frame received, decoded
    this.waiting = new Set();
    this.socket = null;
  }

  connect() {
    this.socket = io(this.url, {
      auth: { token: this.token, protocol: this.protocol },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    this.socket.on('frame', (text) => {
      const frame = this.codec.decode(text);
      this.frames.push(frame);
      for (const check of this.waiting) check(frame);
    });
    return new Promise((resolve, reject) => {
      this.socket.once('connect', () => resolve(this));
      this.socket.once('connect_error', reject);
    });
  }

  /** Resolve with the first frame that passes test(). onlyNew ignores old frames. */
  waitFor(test, timeoutMs = 3000, onlyNew = false) {
    const old = !onlyNew && this.frames.find(test);
    if (old) return Promise.resolve(old);
    return new Promise((resolve, reject) => {
      const check = (frame) => {
        if (!test(frame)) return;
        clearTimeout(timer);
        this.waiting.delete(check);
        resolve(frame);
      };
      const timer = setTimeout(() => {
        this.waiting.delete(check);
        reject(new Error(`${this.username}: timed out waiting for a frame`));
      }, timeoutMs);
      this.waiting.add(check);
    });
  }

  sendFrame(type, data) {
    this.socket.emit('frame', this.codec.encode({ type, data }));
  }

  /** Send a chat message and wait for its ACK or ERROR. */
  send(conv, body, cid = newCid()) {
    const answer = this.waitFor((f) => (f.type === 'ACK' || f.type === 'ERROR') && f.data.cid === cid, 5000, true);
    this.sendFrame('SEND', { cid, conv, body, ts: Date.now() });
    return answer;
  }

  sync(last) {
    const done = this.waitFor((f) => f.type === 'SYNC_DONE', 5000, true);
    this.sendFrame('SYNC', { last });
    return done;
  }

  chatMessages() {
    return this.frames.filter((f) => f.type === 'MSG').map((f) => f.data);
  }

  close() {
    this.socket?.disconnect();
  }
}

module.exports = { startTestServer, api, createUser, connectUser, TestClient, dmId, newCid, wait };
