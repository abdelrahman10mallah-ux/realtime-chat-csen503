/**
 * server/socket/socketHandlers.js
 * ------------------------------------------------------------------
 * Transport-layer session handling with Socket.IO.
 *
 * Socket.IO runs over WebSocket (a persistent, full-duplex TCP connection;
 * it falls back to HTTP long-polling if WebSocket is blocked). Each phone
 * keeps ONE long-lived connection, so the server can push messages to it
 * instantly — no polling, no refresh.
 *
 * Every application-layer frame travels on the single Socket.IO event
 * "frame". Its payload is either a JSON text (JSON protocol) or binary
 * bytes (CMP protocol). We decode with the socket's codec, dispatch by
 * message type, and encode replies with each RECIPIENT's codec.
 *
 * Lifecycle
 *   handshake → authenticate token + choose protocol (io.use middleware)
 *   connect   → register socket, presence, ONLINE_LIST
 *   frames    → SEND / SYNC / PING / TYPING
 *   disconnect→ unregister; other users are unaffected (graceful)
 */
'use strict';

const MT = require('../../shared/messageTypes');
const { getProtocol, createEncodeCache } = require('../protocols');
const { ConnectionManager } = require('./connectionManager');

const CLIENT_TYPES = new Set(MT.CLIENT_TYPES);

/**
 * @param {object} deps
 * @param {import('socket.io').Server} deps.io
 * @param {object} deps.auth             authService
 * @param {object} deps.conversations    conversationService
 * @param {object} deps.messages         messageService
 * @param {import('../stats').StatsCollector} deps.stats
 */
function attachSocketHandlers({ io, auth, conversations, messages, stats }) {
  const connections = new ConnectionManager();

  // ---------------------------------------------------------------- helpers

  /** Encode + emit one frame to one socket, counting bytes for statistics. */
  function sendFrame(socket, type, data) {
    const codec = getProtocol(socket.data.protocol);
    const frame = codec.encode({ type, data });
    socket.emit('frame', frame);
    stats.recordOut(socket, codec.byteLength(frame));
  }

  /** Send the same message to many sockets, encoding once per protocol. */
  function broadcast(sockets, type, data, exceptSocket = null) {
    const encodeFor = createEncodeCache({ type, data });
    for (const socket of sockets) {
      if (socket === exceptSocket || !socket.connected) continue;
      const frame = encodeFor(socket.data.protocol);
      socket.emit('frame', frame);
      stats.recordOut(socket, getProtocol(socket.data.protocol).byteLength(frame));
    }
  }

  function sendError(socket, code, text, cid) {
    const data = { code: String(code || 'ERROR'), text: String(text || 'Error') };
    if (cid) data.cid = cid;
    sendFrame(socket, 'ERROR', data);
  }

  // ------------------------------------------------------- message handlers

  const handlers = {
    /** A chat message: validate access → store once → ACK sender → deliver to members. */
    SEND(socket, data, startedAt) {
      const username = socket.data.username;
      let result;
      try {
        result = messages.send(username, data, socket.data.protocol);
      } catch (err) {
        // Permission / unknown-user errors: tell the sender which message failed.
        if (err.code && err.status) return sendError(socket, err.code, err.message, data.cid);
        throw err;
      }
      const { msg, members, duplicate } = result;

      sendFrame(socket, 'ACK', { cid: msg.cid, id: msg.id, conv: msg.conv, sts: msg.sts, dup: duplicate });

      // A duplicate was already delivered the first time — never deliver it twice.
      if (!duplicate) {
        broadcast(connections.socketsOfUsers(members), 'MSG', msg, socket);
      }
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      stats.recordChatMessage(socket, elapsedMs, duplicate);
    },

    /** Reconnection sync: return everything after the client's last known id. */
    SYNC(socket, data) {
      const batch = messages.since(socket.data.username, data.last);
      sendFrame(socket, 'SYNC_BATCH', batch);
      stats.recordSync(batch.msgs.length);
    },

    /** Latency probe. The client also reports its last measured RTT for the dashboard. */
    PING(socket, data) {
      if (typeof data.rtt === 'number') stats.recordRtt(socket, data.rtt);
      sendFrame(socket, 'PONG', { ts: data.ts, sts: Date.now() });
    },

    /** Relay "typing…" to the other members (not stored). */
    TYPING(socket, data) {
      const username = socket.data.username;
      let members;
      if (data.conv.startsWith('dm:')) {
        members = data.conv.split(':').slice(1); // DM members are encoded in its id
        if (!members.includes(username)) return;
      } else {
        if (!conversations.isMember(data.conv, username)) return;
        members = conversations.members(data.conv);
      }
      const others = members.filter((m) => m !== username);
      broadcast(connections.socketsOfUsers(others), 'TYPING', { conv: data.conv, user: username });
    },
  };

  /** Entry point for every incoming frame. Never lets an exception escape. */
  function onFrame(socket, raw) {
    const startedAt = process.hrtime.bigint();
    const codec = getProtocol(socket.data.protocol);
    let size = 0;
    try {
      size = typeof raw === 'string' ? Buffer.byteLength(raw) : raw && raw.byteLength ? raw.byteLength : 0;
    } catch (_) { /* ignore */ }
    stats.recordIn(socket, size);

    let message;
    try {
      message = codec.decode(raw);
    } catch (err) {
      stats.recordDecodeError(socket, err);
      return sendError(socket, err.code || 'BAD_FRAME', err.message);
    }

    if (!CLIENT_TYPES.has(message.type)) {
      stats.recordDecodeError(socket, new Error(`client may not send ${message.type}`));
      return sendError(socket, 'FORBIDDEN_TYPE', `Clients may not send ${message.type}`);
    }

    try {
      handlers[message.type](socket, message.data, startedAt);
    } catch (err) {
      // A bug or DB error while serving ONE client must not crash the server
      // or affect anyone else's connection.
      stats.recordHandlerError(socket, err);
      console.error(`[socket] error handling ${message.type} from ${socket.data.username}:`, err);
      sendError(socket, 'SERVER_ERROR', 'The server could not process this message', message.data && message.data.cid);
    }
  }

  // ------------------------------------------------------------ handshake

  /** Runs before 'connection': authenticate and pick the protocol. */
  io.use((socket, next) => {
    const { token, protocol } = socket.handshake.auth || {};
    const username = auth.verifyToken(token);
    if (!username) return next(new Error('AUTH_FAILED'));
    const codec = getProtocol(protocol);
    if (!codec) return next(new Error('UNSUPPORTED_PROTOCOL'));
    socket.data.username = username;
    socket.data.protocol = codec.name;
    next();
  });

  // ----------------------------------------------------------- connection

  io.on('connection', (socket) => {
    const username = socket.data.username;
    const firstDevice = connections.add(username, socket);
    stats.onConnect(socket);

    if (firstDevice) {
      broadcast(connections.allSockets(), 'PRESENCE', { user: username, online: true }, socket);
    }
    sendFrame(socket, 'ONLINE_LIST', { members: connections.onlineUsers() });

    socket.on('frame', (raw) => onFrame(socket, raw));

    socket.on('disconnect', (reason) => {
      // Only THIS socket is cleaned up. Every other connection keeps working.
      const lastDevice = connections.remove(username, socket);
      stats.onDisconnect(socket, reason);
      if (lastDevice) {
        broadcast(connections.allSockets(), 'PRESENCE', { user: username, online: false });
      }
    });

    socket.on('error', (err) => {
      stats.recordHandlerError(socket, err);
    });
  });

  // ------------------------------------------------------ used by REST API

  return {
    connections,
    /** Tell every member of a new group about it, on all their devices. */
    notifyGroup(group) {
      broadcast(connections.socketsOfUsers(group.members), 'GROUP', {
        conv: group.id,
        name: group.name,
        members: group.members,
      });
    },
    isOnline: (u) => connections.isOnline(u),
    onlineUsers: () => connections.onlineUsers(),
  };
}

module.exports = { attachSocketHandlers };
