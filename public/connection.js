/**
 * public/js/connection.js  —  Student 2
 * The phone's connection: outbox, re-sending, SYNC after reconnecting, PING/PONG.
 * Needs these globals: io (Socket.IO), JsonProtocol, LcpProtocol.
 */
const RESEND_AFTER_MS = 3000;
const PING_EVERY_MS = 5000;

class ChatConnection {
  constructor(token, protocol, callbacks) {
    this.token = token;
    this.protocol = protocol;
    this.callbacks = callbacks;
    this.outbox = new Map(); // cid -> { cid, conv, body, ts, lastSentAt }
    this.lastSyncedId = 0; // biggest message id we are sure we have
    this.rtt = null;
    this.socket = null;
    this.timers = [];

    // The browser knows about Wi-Fi changes before the heartbeat does.
    this.handleOffline = () => this.socket?.disconnect();
    this.handleOnline = () => this.socket?.connect();
  }

  codec() {
    return this.protocol === 'lcp' ? LcpProtocol : JsonProtocol;
  }

  connect() {
    this.socket = io({
      auth: { token: this.token, protocol: this.protocol },
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      closeOnBeforeunload: true,
    });
    this.socket.on('connect', () => this.whenConnected());
    this.socket.on('disconnect', () => this.callbacks.onStatus('offline'));
    this.socket.on('connect_error', (error) => {
      this.callbacks.onStatus('offline');
      if (error.message === 'NOT_LOGGED_IN') this.callbacks.onLoginExpired();
    });
    this.socket.on('frame', (text) => this.handleFrame(text));

    this.timers = [
      setInterval(() => this.resendUnacknowledged(), 1000),
      setInterval(() => this.sendPing(), PING_EVERY_MS),
    ];
    window.addEventListener('offline', this.handleOffline);
    window.addEventListener('online', this.handleOnline);
  }

  whenConnected() {
    this.callbacks.onStatus('online');
    this.sendFrame('SYNC', { last: this.lastSyncedId });
    for (const item of this.outbox.values()) this.transmit(item);
    this.sendPing();
  }

  disconnect() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    window.removeEventListener('offline', this.handleOffline);
    window.removeEventListener('online', this.handleOnline);
    this.socket?.disconnect();
    this.socket = null;
  }

  changeProtocol(protocol) {
    this.disconnect();
    this.protocol = protocol;
    this.connect(); // outbox and lastSyncedId are kept
  }

  isConnected() {
    return Boolean(this.socket && this.socket.connected);
  }

  sendFrame(type, data) {
    if (!this.isConnected()) return false;
    this.socket.emit('frame', this.codec().encode({ type, data }));
    return true;
  }

  makeClientId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  sendChatMessage(conv, body) {
    const item = { cid: this.makeClientId(), conv, body, ts: Date.now(), lastSentAt: 0 };
    this.outbox.set(item.cid, item);
    this.transmit(item);
    this.callbacks.onOutboxChange(this.outbox.size);
    return item;
  }

  transmit(item) {
    const { cid, conv, body, ts } = item;
    if (this.sendFrame('SEND', { cid, conv, body, ts })) item.lastSentAt = Date.now();
  }

  resendUnacknowledged() {
    for (const item of this.outbox.values()) {
      if (Date.now() - item.lastSentAt >= RESEND_AFTER_MS) this.transmit(item);
    }
  }

  sendPing() {
    const data = { ts: Date.now() };
    if (this.rtt !== null) data.rtt = this.rtt;
    this.sendFrame('PING', data);
  }

  handleFrame(text) {
    let frame;
    try {
      frame = this.codec().decode(text);
    } catch (error) {
      console.warn('Bad frame from the server:', error.message);
      return;
    }
    const { type, data } = frame;
    const cb = this.callbacks;

    if (type === 'ACK') {
      this.outbox.delete(data.cid);
      cb.onOutboxChange(this.outbox.size);
      cb.onAck(data);
    } else if (type === 'MSG') {
      cb.onMessage(data);
    } else if (type === 'SYNC_DONE') {
      this.lastSyncedId = data.last;
    } else if (type === 'PONG') {
      this.rtt = Date.now() - data.ts;
      cb.onRtt(this.rtt);
    } else if (type === 'PRESENCE') {
      cb.onPresence(data.user, data.online);
    } else if (type === 'ONLINE_LIST') {
      cb.onOnlineList(data.members);
    } else if (type === 'GROUP') {
      cb.onGroup({ id: data.conv, name: data.name, members: data.members });
    } else if (type === 'ERROR') {
      // The server refused this message for good: stop re-sending it.
      if (data.cid && this.outbox.delete(data.cid)) cb.onOutboxChange(this.outbox.size);
      cb.onError(data);
    }
  }
}
