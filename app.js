/**
 * server/app.js
 * ------------------------------------------------------------------
 * Builds the whole server and wires the modules together:
 *
 *   HTTP server (Node core, TCP)
 *     ├── Express: static files (public/, shared/) + REST API (/api)
 *     ├── Socket.IO default namespace "/"        → chat (socketHandlers)
 *     └── Socket.IO namespace "/monitor"         → live statistics dashboard
 *   SQLite database (Node's built-in node:sqlite)
 *   StatsCollector (ticks once per second)
 *
 * createServer() returns start()/stop() so tests and benchmarks can run
 * a real server on a random port with a temporary database.
 */
'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const { openDatabase, getServerId } = require('./db/database');
const { createUserRepository } = require('./db/userRepository');
const { createConversationRepository } = require('./db/conversationRepository');
const { createMessageRepository } = require('./db/messageRepository');
const { createAuthService } = require('./services/authService');
const { createConversationService } = require('./services/conversationService');
const { createMessageService } = require('./services/messageService');
const { attachSocketHandlers } = require('./socket/socketHandlers');
const { createApiRouter } = require('./routes/api');
const { StatsCollector } = require('./stats');

/**
 * @param {object} config  see server/config.js
 */
function createServer(config) {
  // ---------- data layer
  const db = openDatabase(config.DB_PATH);
  const serverId = getServerId(db);
  const userRepo = createUserRepository(db);
  const conversationRepo = createConversationRepository(db);
  const messageRepo = createMessageRepository(db);

  // ---------- services
  const auth = createAuthService(userRepo, { sessionTtlHours: config.SESSION_TTL_HOURS });
  const conversations = createConversationService(conversationRepo, auth);
  const messages = createMessageService(messageRepo, conversations, { syncBatchLimit: config.SYNC_BATCH_LIMIT });
  const stats = new StatsCollector();

  // ---------- HTTP + Express
  const app = express();
  const httpServer = http.createServer(app);
  app.disable('x-powered-by');

  // ---------- Socket.IO (transport layer: WebSocket over TCP)
  const io = new Server(httpServer, {
    pingInterval: config.PING_INTERVAL_MS, // heartbeat detects dead phones (e.g. Wi-Fi dropped)
    pingTimeout: config.PING_TIMEOUT_MS,
    maxHttpBufferSize: 1e6, // reject frames > 1 MB
    serveClient: true, // serves /socket.io/socket.io.js to browsers
  });

  const realtime = attachSocketHandlers({ io, auth, conversations, messages, stats });

  app.use('/api', createApiRouter({ auth, conversations, realtime, stats, serverId }));
  app.use('/shared', express.static(path.join(config.ROOT_DIR, 'shared')));
  app.use(express.static(path.join(config.ROOT_DIR, 'public')));

  // Malformed JSON bodies etc. → JSON error instead of an HTML stack trace.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(err.status || 400).json({ error: 'BAD_REQUEST', message: err.message });
  });

  // ---------- monitoring namespace: pushes stats to /stats.html every second
  const monitor = io.of('/monitor');
  let statsTimer = null;
  let consoleTimer = null;

  function startTimers() {
    statsTimer = setInterval(() => {
      stats.tick();
      if (monitor.sockets.size > 0) monitor.emit('stats', stats.snapshot());
    }, config.STATS_INTERVAL_MS);
    statsTimer.unref();

    if (config.CONSOLE_STATS_SECONDS > 0) {
      consoleTimer = setInterval(() => {
        const s = stats.snapshot();
        console.log(
          `[stats] connections=${s.activeConnections} users=${s.onlineUsers} ` +
            `msgs=${s.totals.chatMessages} dupSuppressed=${s.totals.duplicatesSuppressed} ` +
            `in=${s.rates.avg10s.bytesInPerSec}B/s out=${s.rates.avg10s.bytesOutPerSec}B/s ` +
            `proc(avg)=${s.processingMs.avg}ms`
        );
      }, config.CONSOLE_STATS_SECONDS * 1000);
      consoleTimer.unref();
    }
  }

  return {
    app,
    io,
    db,
    stats,
    realtime,
    services: { auth, conversations, messages },

    /** Start listening. Resolves with the actual port (useful when PORT=0). */
    start(port = config.PORT, host = config.HOST) {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          startTimers();
          resolve(httpServer.address().port);
        });
      });
    },

    /** Graceful shutdown: close sockets, HTTP server, then the database. */
    stop() {
      return new Promise((resolve) => {
        clearInterval(statsTimer);
        clearInterval(consoleTimer);
        io.close(() => {
          try { db.close(); } catch (_) { /* already closed */ }
          resolve();
        });
      });
    },
  };
}

module.exports = { createServer };
