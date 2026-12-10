/**
 * server/stats.js
 * ------------------------------------------------------------------
 * Real-time server metrics for monitoring and debugging.
 *
 * Every socket event calls one of the record*() methods. Once per second
 * tick() turns the counters accumulated during that second into RATES
 * (messages/s, bytes/s) and keeps the last 60 seconds of history so the
 * dashboard can draw a chart. snapshot() returns everything as plain JSON.
 *
 * Byte counts are APPLICATION-LAYER frame sizes (what our protocol
 * produced), not including Socket.IO / WebSocket / TCP / IP headers.
 */
'use strict';

const HISTORY_SECONDS = 60;
const EVENT_LOG_SIZE = 50;

class StatsCollector {
  constructor() {
    this.startedAt = Date.now();
    this.totals = {
      connections: 0,
      disconnections: 0,
      framesIn: 0,
      framesOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      chatMessages: 0,       // unique chat messages stored
      duplicatesSuppressed: 0,
      decodeErrors: 0,
      handlerErrors: 0,
      syncedMessages: 0,     // messages replayed to reconnecting clients
      syncRequests: 0,
    };
    this.peakConnections = 0;
    this.byProtocol = {}; // name → { framesIn, framesOut, bytesIn, bytesOut, clients }
    this.clients = new Map(); // socket.id → client info
    this.window = this.emptyWindow(); // counters for the current second
    this.history = []; // last 60 per-second samples
    this.processingTimes = []; // recent per-message server processing times (ms)
    this.events = []; // recent connect / disconnect / error log
  }

  emptyWindow() {
    return { framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0, chatMessages: 0 };
  }

  protocol(name) {
    if (!this.byProtocol[name]) this.byProtocol[name] = { framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0, clients: 0, chatMessages: 0 };
    return this.byProtocol[name];
  }

  logEvent(kind, text) {
    this.events.unshift({ t: Date.now(), kind, text });
    if (this.events.length > EVENT_LOG_SIZE) this.events.pop();
  }

  onConnect(socket) {
    const info = {
      id: socket.id,
      user: socket.data.username,
      protocol: socket.data.protocol,
      address: normalizeIp(socket.handshake.address),
      transport: socket.conn.transport.name,
      connectedAt: Date.now(),
      framesIn: 0,
      framesOut: 0,
      rtt: null,
    };
    this.clients.set(socket.id, info);
    // Socket.IO may upgrade HTTP long-polling → WebSocket after connecting.
    socket.conn.once('upgrade', () => { info.transport = socket.conn.transport.name; });
    this.totals.connections++;
    this.protocol(info.protocol).clients++;
    this.peakConnections = Math.max(this.peakConnections, this.clients.size);
    this.logEvent('connect', `${info.user} connected from ${info.address} using ${info.protocol.toUpperCase()}`);
  }

  onDisconnect(socket, reason) {
    const info = this.clients.get(socket.id);
    if (!info) return;
    this.clients.delete(socket.id);
    this.totals.disconnections++;
    this.protocol(info.protocol).clients--;
    this.logEvent('disconnect', `${info.user} disconnected (${reason})`);
  }

  recordIn(socket, bytes) {
    this.totals.framesIn++;
    this.totals.bytesIn += bytes;
    this.window.framesIn++;
    this.window.bytesIn += bytes;
    const p = this.protocol(socket.data.protocol);
    p.framesIn++;
    p.bytesIn += bytes;
    const c = this.clients.get(socket.id);
    if (c) c.framesIn++;
  }

  recordOut(socket, bytes) {
    this.totals.framesOut++;
    this.totals.bytesOut += bytes;
    this.window.framesOut++;
    this.window.bytesOut += bytes;
    const p = this.protocol(socket.data.protocol);
    p.framesOut++;
    p.bytesOut += bytes;
    const c = this.clients.get(socket.id);
    if (c) c.framesOut++;
  }

  /** A SEND was processed. processingMs = decode → store → ACK time on the server. */
  recordChatMessage(socket, processingMs, duplicate) {
    if (duplicate) {
      this.totals.duplicatesSuppressed++;
      return;
    }
    this.totals.chatMessages++;
    this.window.chatMessages++;
    this.protocol(socket.data.protocol).chatMessages++;
    this.processingTimes.push(processingMs);
    if (this.processingTimes.length > 1000) this.processingTimes.shift();
  }

  recordDecodeError(socket, err) {
    this.totals.decodeErrors++;
    this.logEvent('error', `Bad frame from ${socket.data.username}: ${err.code || ''} ${err.message}`);
  }

  recordHandlerError(socket, err) {
    this.totals.handlerErrors++;
    this.logEvent('error', `Handler error for ${socket.data.username}: ${err.message}`);
  }

  recordSync(count) {
    this.totals.syncRequests++;
    this.totals.syncedMessages += count;
  }

  recordRtt(socket, rtt) {
    const c = this.clients.get(socket.id);
    if (c && rtt >= 0 && rtt < 60000) c.rtt = Math.round(rtt * 10) / 10;
  }

  /** Called once per second: close the current window and store it in history. */
  tick() {
    const sample = { t: Date.now(), ...this.window, connections: this.clients.size };
    this.history.push(sample);
    if (this.history.length > HISTORY_SECONDS) this.history.shift();
    this.window = this.emptyWindow();
    return sample;
  }

  snapshot() {
    const last = this.history[this.history.length - 1] || { ...this.emptyWindow(), connections: this.clients.size };
    const span = this.history.slice(-10);
    const avg = (key) => (span.length ? span.reduce((s, x) => s + x[key], 0) / span.length : 0);
    const times = this.processingTimes;
    const sorted = [...times].sort((a, b) => a - b);
    const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
    const rtts = [...this.clients.values()].map((c) => c.rtt).filter((r) => r !== null);
    const mem = process.memoryUsage();

    return {
      now: Date.now(),
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      activeConnections: this.clients.size,
      onlineUsers: new Set([...this.clients.values()].map((c) => c.user)).size,
      peakConnections: this.peakConnections,
      rates: {
        messagesPerSec: last.chatMessages,
        framesInPerSec: last.framesIn,
        framesOutPerSec: last.framesOut,
        bytesInPerSec: last.bytesIn,
        bytesOutPerSec: last.bytesOut,
        avg10s: {
          messagesPerSec: round(avg('chatMessages')),
          bytesInPerSec: round(avg('bytesIn')),
          bytesOutPerSec: round(avg('bytesOut')),
        },
      },
      totals: { ...this.totals },
      processingMs: {
        avg: round(times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0, 3),
        p50: round(pct(50), 3),
        p95: round(pct(95), 3),
        max: round(sorted.length ? sorted[sorted.length - 1] : 0, 3),
      },
      clientRttMs: { avg: round(rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : 0) },
      byProtocol: JSON.parse(JSON.stringify(this.byProtocol)),
      clients: [...this.clients.values()].map((c) => ({ ...c, connectedForSec: Math.round((Date.now() - c.connectedAt) / 1000) })),
      history: this.history,
      events: this.events.slice(0, 20),
      memoryMB: round(mem.rss / 1048576),
    };
  }
}

function round(n, digits = 1) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** "::ffff:192.168.1.5" → "192.168.1.5" */
function normalizeIp(ip) {
  return (ip || '').replace(/^::ffff:/, '');
}

module.exports = { StatsCollector };
