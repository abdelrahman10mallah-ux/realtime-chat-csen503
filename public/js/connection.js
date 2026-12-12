/**
 * public/js/connection.js
 * ------------------------------------------------------------------
 * Client side of the transport layer: a RELIABLE connection to the server.
 *
 * Socket.IO gives us a persistent WebSocket that auto-reconnects. On top of
 * it this class adds the guarantees the project requires:
 *
 *  1. OUTBOX (no loss on send)
 *     Every outgoing message is first saved in an outbox (in localStorage, so
 *     it even survives a page reload). It stays there until the server ACKs
 *     it. If no ACK arrives within ACK_TIMEOUT_MS, or the connection drops,
 *     it is retransmitted. Offline? Messages queue up and flush on reconnect.
 *
 *  2. CLIENT MESSAGE ID (no duplication)
 *     Each message gets a random cid. Retransmissions reuse the SAME cid, so
 *     the server recognises duplicates and stores them only once.
 *
 *  3. SYNC ON RECONNECT (no loss on receive)
 *     On every (re)connect we send SYNC {last: highest id we have}. The server
 *     returns everything newer, so messages sent while we were offline appear
 *     immediately, without a manual refresh.
 *
 *  4. LATENCY PROBE
 *     PING every few seconds; RTT is shown in the UI and reported to the
 *     server dashboard.
 *
 * Events emitted (via on()): status, message, ack, failed, presence,
 * onlineList, group, typing, rtt, error, authFailed, outbox
 */
(function () {
  'use strict';

  const ACK_TIMEOUT_MS = 4000;
  const RETRY_CHECK_MS = 1000;
  const PING_EVERY_MS = 5000;

  const CODECS = { json: window.JsonProtocol, cmp: window.CmpProtocol };

  /** Random hex id. crypto.getRandomValues works on plain http:// LAN pages
   *  (crypto.randomUUID does not — it needs HTTPS). */
  function randomId() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  class ChatConnection {
    /**
     * @param {{token:string, username:string, protocol:string, store:MessageStore}} opts
     */
    constructor({ token, username, protocol, store }) {
      this.token = token;
      this.username = username;
      this.protocol = CODECS[protocol] ? protocol : 'json';
      this.store = store;
      this.socket = null;
      this.listeners = {};
      this.state = 'connecting'; // connecting | online | offline
      this.synced = false; // becomes true when the reconnect SYNC has completed
      this.lastRtt = null;
      this.outboxKey = `chat:${username}:outbox`;
      this.outbox = this.loadOutbox(); // cid → {cid, conv, body, ts, lastSentAt, attempts}
      this.timers = [];
    }

    // ------------------------------------------------------------ events
    on(event, fn) {
      (this.listeners[event] = this.listeners[event] || []).push(fn);
      return this;
    }
    emit(event, payload) {
      (this.listeners[event] || []).forEach((fn) => {
        try { fn(payload); } catch (e) { console.error(e); }
      });
    }

    // -------------------------------------------------------- lifecycle
    connect() {
      this.socket = io({
        auth: { token: this.token, protocol: this.protocol },
        reconnection: true,
        reconnectionDelay: 300,
        reconnectionDelayMax: 2000,
        timeout: 5000,
        // Close the socket cleanly when the tab is closed/navigated away, so the
        // server updates presence at once instead of waiting for the heartbeat timeout.
        closeOnBeforeunload: true,
      });

      this.socket.on('connect', () => this.onConnect());
      this.socket.on('disconnect', (reason) => this.onDisconnect(reason));
      this.socket.on('connect_error', (err) => {
        if (err && err.message === 'AUTH_FAILED') {
          this.emit('authFailed');
          this.close();
          return;
        }
        this.setState('offline');
      });
      this.socket.on('frame', (raw) => this.onFrame(raw));

      // Phones: reconnect immediately when Wi-Fi returns or the app is reopened.
      this._onOnline = () => this.socket && !this.socket.connected && this.socket.connect();
      this._onVisible = () => document.visibilityState === 'visible' && this._onOnline();
      // Wi-Fi lost / Airplane mode: the browser knows at once, but the heartbeat would need
      // up to ~15 s to notice. Close the transport now so we go "offline" immediately;
      // Socket.IO's automatic reconnection then retries until the network is back.
      this._onOffline = () => {
        if (this.socket && this.socket.connected) this.socket.io.engine.close();
      };
      window.addEventListener('online', this._onOnline);
      window.addEventListener('offline', this._onOffline);
      document.addEventListener('visibilitychange', this._onVisible);

      this.timers.push(setInterval(() => this.retransmitExpired(), RETRY_CHECK_MS));
      this.timers.push(setInterval(() => this.ping(), PING_EVERY_MS));
    }

    close() {
      this.timers.forEach(clearInterval);
      this.timers = [];
      window.removeEventListener('online', this._onOnline);
      window.removeEventListener('offline', this._onOffline);
      document.removeEventListener('visibilitychange', this._onVisible);
      if (this.socket) {
        this.socket.removeAllListeners();
        this.socket.disconnect();
        this.socket = null;
      }
      this.setState('offline');
    }

    /** Switch application-layer protocol: reconnect with the new codec. */
    setProtocol(protocol) {
      if (!CODECS[protocol] || protocol === this.protocol) return;
      this.protocol = protocol;
      this.close();
      this.connect();
    }

    setState(state) {
      if (this.state === state) return;
      this.state = state;
      this.emit('status', state);
    }

    onConnect() {
      this.setState('online');
      this.synced = false;
      // 1) catch up on everything we missed, 2) resend anything not yet ACKed
      this.sendFrame('SYNC', { last: this.store.lastId });
      this.flushOutbox();
      this.ping();
    }

    onDisconnect(reason) {
      this.synced = false;
      this.setState('offline');
      // 'io server disconnect' means the server kicked us; reconnect manually.
      if (reason === 'io server disconnect' && this.socket) this.socket.connect();
    }

    // --------------------------------------------------- encode / decode
    sendFrame(type, data) {
      if (!this.socket || !this.socket.connected) return false;
      const frame = CODECS[this.protocol].encode({ type, data });
      this.socket.emit('frame', frame);
      return true;
    }

    onFrame(raw) {
      let msg;
      try {
        msg = CODECS[this.protocol].decode(raw);
      } catch (err) {
        console.warn('Dropped invalid frame from server:', err.message);
        return;
      }
      const d = msg.data;
      switch (msg.type) {
        case 'ACK':
          delete this.outbox[d.cid];
          this.saveOutbox();
          if (this.synced) this.store.advanceLastId(d.id);
          this.emit('ack', d);
          break;
        case 'MSG':
          if (this.synced) this.store.advanceLastId(d.id);
          this.emit('message', d);
          break;
        case 'SYNC_BATCH':
          d.msgs.forEach((m) => this.emit('message', m));
          if (d.more) {
            this.sendFrame('SYNC', { last: d.last }); // keep pulling pages
          } else {
            this.store.advanceLastId(d.last);
            this.synced = true;
            this.emit('synced', d);
          }
          break;
        case 'PONG':
          this.lastRtt = Math.round((Date.now() - d.ts) * 10) / 10;
          if (this.probe && this.probe.pending.delete(d.ts)) this.probe.samples.push(this.lastRtt);
          this.emit('rtt', this.lastRtt);
          break;
        case 'PRESENCE':
          this.emit('presence', d);
          break;
        case 'ONLINE_LIST':
          this.emit('onlineList', d.members);
          break;
        case 'GROUP':
          this.emit('group', d);
          break;
        case 'TYPING':
          this.emit('typing', d);
          break;
        case 'ERROR':
          if (d.cid && this.outbox[d.cid]) {
            delete this.outbox[d.cid]; // permanent rejection: stop retrying
            this.saveOutbox();
            this.emit('failed', d);
          } else {
            this.emit('error', d);
          }
          break;
        default:
          break;
      }
    }

    // ------------------------------------------------------------ outbox
    /** Queue a chat message; it is sent now if online, or later when we reconnect. */
    sendMessage(conv, body) {
      const entry = { cid: randomId(), conv, body, ts: Date.now(), lastSentAt: 0, attempts: 0 };
      this.outbox[entry.cid] = entry;
      this.saveOutbox();
      this.transmit(entry);
      return entry;
    }

    transmit(entry) {
      const ok = this.sendFrame('SEND', { cid: entry.cid, conv: entry.conv, body: entry.body, ts: entry.ts });
      if (ok) {
        entry.lastSentAt = Date.now();
        entry.attempts++;
        this.saveOutbox();
      }
    }

    flushOutbox() {
      Object.values(this.outbox)
        .sort((a, b) => a.ts - b.ts)
        .forEach((e) => this.transmit(e));
    }

    retransmitExpired() {
      if (this.state !== 'online') return;
      const now = Date.now();
      Object.values(this.outbox).forEach((e) => {
        if (now - e.lastSentAt > ACK_TIMEOUT_MS) this.transmit(e);
      });
    }

    pendingMessages() {
      return Object.values(this.outbox);
    }

    loadOutbox() {
      try {
        return JSON.parse(localStorage.getItem(this.outboxKey)) || {};
      } catch (_) {
        return {};
      }
    }

    saveOutbox() {
      try {
        localStorage.setItem(this.outboxKey, JSON.stringify(this.outbox));
      } catch (_) { /* storage full / private mode: outbox still works in memory */ }
      this.emit('outbox', Object.keys(this.outbox).length);
    }

    // ------------------------------------------------------------- misc
    ping() {
      const data = { ts: Date.now() };
      if (this.lastRtt !== null) data.rtt = this.lastRtt;
      this.sendFrame('PING', data);
    }

    /**
     * Latency test for the performance evaluation (e.g. phone near vs far from
     * the Wi-Fi access point): send `count` PINGs, `gapMs` apart, and report
     * RTT statistics plus how many PONGs never came back.
     */
    async latencyTest(count = 50, gapMs = 100) {
      if (this.state !== 'online') throw new Error('Not connected');
      // Probe timestamps get a unique fractional part so their PONGs can be told
      // apart from the regular background PINGs.
      this.probe = { pending: new Set(), samples: [] };
      for (let i = 0; i < count; i++) {
        const ts = Date.now() + (i + 1) / 1000;
        this.probe.pending.add(ts);
        this.sendFrame('PING', { ts });
        await new Promise((r) => setTimeout(r, gapMs));
      }
      await new Promise((r) => setTimeout(r, 1000)); // let late PONGs arrive
      const samples = this.probe.samples.sort((a, b) => a - b);
      this.probe = null;
      const pct = (p) => samples[Math.min(samples.length - 1, Math.floor((p / 100) * samples.length))] || 0;
      const avg = samples.reduce((a, b) => a + b, 0) / (samples.length || 1);
      return { sent: count, received: samples.length, lossPct: Math.round((1 - samples.length / count) * 100), avg: Math.round(avg * 10) / 10, p50: pct(50), p95: pct(95), max: samples[samples.length - 1] || 0 };
    }

    typing(conv) {
      this.sendFrame('TYPING', { conv });
    }
  }

  window.ChatConnection = ChatConnection;
})();
