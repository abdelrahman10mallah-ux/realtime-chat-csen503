/**
 * server/chat.js  —  Student 2
 * The real-time part of the server: checks each phone's login, receives
 * frames, handles SEND / SYNC / PING, delivers messages, handles disconnects.
 */
const Messages = require('../shared/messages');
const JsonProtocol = require('../shared/jsonProtocol');
const LcpProtocol = require('../shared/lcpProtocol');

const PROTOCOLS = { json: JsonProtocol, lcp: LcpProtocol };

/** Set up chat on a Socket.IO server. */
function setupChat(io, db, stats) {
  const socketsByUser = new Map(); // username -> Set of sockets (one per device)

  // ------------------------------------------------------------ sending

  function sendTo(socket, type, data) {
    // Encode in the RECEIVER's protocol, so JSON and LCP phones can chat.
    const frame = PROTOCOLS[socket.data.protocol].encode({ type, data });
    socket.emit('frame', frame);
    stats.countFrameOut(socket, Buffer.byteLength(frame));
  }

  function sendToUsers(usernames, type, data, exceptSocket) {
    for (const username of usernames) {
      for (const socket of socketsByUser.get(username) || []) {
        if (socket !== exceptSocket) sendTo(socket, type, data);
      }
    }
  }

  function sendToEveryone(type, data, exceptSocket) {
    sendToUsers(socketsByUser.keys(), type, data, exceptSocket);
  }

  function sendError(socket, code, text, cid = '') {
    sendTo(socket, 'ERROR', { code, text, cid });
  }

  // ------------------------------------------------------------ handlers

  function handleSend(socket, data) {
    const started = performance.now();
    const { username } = socket.data;

    const check = db.checkConversationForSend(data.conv, username);
    if (check.error) return sendError(socket, check.error, check.text, data.cid);

    // Save first, ACK second: an ACK always means "it is stored".
    const { message, duplicate } = db.saveMessage(data.conv, username, data.cid, data.body, data.ts);
    sendTo(socket, 'ACK', { cid: message.cid, id: message.id, conv: message.conv, sts: message.sts, dup: duplicate });
    if (!duplicate) sendToUsers(check.members, 'MSG', message, socket);

    stats.countMessage(socket, performance.now() - started, duplicate);
  }

  function handleSync(socket, data) {
    const missed = db.getMessagesAfter(socket.data.username, data.last);
    for (const message of missed) sendTo(socket, 'MSG', message);
    const last = missed.length > 0 ? missed[missed.length - 1].id : data.last;
    sendTo(socket, 'SYNC_DONE', { last, count: missed.length });
  }

  function handlePing(socket, data) {
    if (data.rtt !== undefined) stats.setClientRtt(socket, data.rtt);
    sendTo(socket, 'PONG', { ts: data.ts, sts: Date.now() });
  }

  const HANDLERS = { SEND: handleSend, SYNC: handleSync, PING: handlePing };

  /** Every frame from a phone passes here first. */
  function handleFrame(socket, text) {
    stats.countFrameIn(socket, typeof text === 'string' ? Buffer.byteLength(text) : text?.length || 0);

    let frame;
    try {
      frame = PROTOCOLS[socket.data.protocol].decode(text);
    } catch (error) {
      return sendError(socket, error.code || 'BAD_FRAME', error.message); // connection stays open
    }

    // Phones may not send MSG and pretend to be someone else.
    if (!Messages.CLIENT_TYPES.includes(frame.type) || !HANDLERS[frame.type]) {
      return sendError(socket, 'NOT_ALLOWED', `A phone may not send ${frame.type}`);
    }

    try {
      HANDLERS[frame.type](socket, frame.data);
    } catch (error) {
      console.error('Error while handling a frame:', error);
      // No cid here on purpose: the phone keeps the message and tries again.
      sendError(socket, 'SERVER_ERROR', 'The server could not handle that, please wait');
    }
  }

  // ------------------------------------------------------------ connections

  io.use((socket, next) => {
    const { token, protocol } = socket.handshake.auth;
    const username = db.getUsernameByToken(token);
    if (!username) return next(new Error('NOT_LOGGED_IN'));
    if (!Object.hasOwn(PROTOCOLS, protocol)) return next(new Error('UNKNOWN_PROTOCOL'));
    socket.data.username = username;
    socket.data.protocol = protocol;
    next();
  });

  io.on('connection', (socket) => {
    const { username } = socket.data;
    const firstDevice = !socketsByUser.has(username);
    if (firstDevice) socketsByUser.set(username, new Set());
    socketsByUser.get(username).add(socket);
    stats.clientConnected(socket);

    if (firstDevice) sendToEveryone('PRESENCE', { user: username, online: true }, socket);
    sendTo(socket, 'ONLINE_LIST', { members: [...socketsByUser.keys()].sort() });

    socket.on('frame', (text) => handleFrame(socket, text));

    socket.on('disconnect', (reason) => {
      // Remove only this socket. Other connections are never touched.
      const sockets = socketsByUser.get(username);
      sockets.delete(socket);
      stats.clientDisconnected(socket, reason);
      if (sockets.size === 0) {
        socketsByUser.delete(username);
        sendToEveryone('PRESENCE', { user: username, online: false });
      }
    });
  });

  // ------------------------------------------------------------ used by api.js

  return {
    isOnline: (username) => socketsByUser.has(username),
    notifyGroupCreated(group) {
      sendToUsers(group.members, 'GROUP', { conv: group.id, name: group.name, members: group.members });
    },
  };
}

module.exports = { setupChat };
