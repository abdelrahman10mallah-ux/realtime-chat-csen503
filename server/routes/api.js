/**
 * server/routes/api.js
 * ------------------------------------------------------------------
 * REST API (HTTP + JSON) for everything that is request/response rather
 * than real-time: registration, login, user list, conversation list and
 * group creation. Real-time chat traffic goes over Socket.IO instead.
 *
 *   POST /api/register   {username, password}        → {username, token}
 *   POST /api/login      {username, password}        → {username, token}
 *   POST /api/logout                                 → {ok}
 *   GET  /api/me                                     → {username, serverId}
 *   GET  /api/users                                  → [{username, online}]
 *   GET  /api/conversations                          → [conversation]
 *   POST /api/groups     {name, members:[...]}       → conversation
 *   GET  /api/protocols                              → [{name,label,binary}]
 *   GET  /api/stats                                  → server statistics snapshot
 *
 * Authenticated routes expect:  Authorization: Bearer <token>
 */
'use strict';

const express = require('express');
const { listProtocols } = require('../protocols');

function createApiRouter({ auth, conversations, realtime, stats, serverId }) {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));

  /** Middleware: resolve the bearer token to req.username or reply 401. */
  function requireAuth(req, res, next) {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    const username = auth.verifyToken(token);
    if (!username) return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Please log in again' });
    req.username = username;
    req.token = token;
    next();
  }

  /** Wrap handlers so service errors become clean JSON responses. */
  const handle = (fn) => (req, res) => {
    try {
      const result = fn(req, res);
      if (result !== undefined) res.json(result);
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.code, message: err.message });
      console.error('[api]', err);
      res.status(500).json({ error: 'SERVER_ERROR', message: 'Unexpected server error' });
    }
  };

  router.post('/register', handle((req) => auth.register(req.body.username, req.body.password)));
  router.post('/login', handle((req) => auth.login(req.body.username, req.body.password)));

  router.post('/logout', requireAuth, handle((req) => {
    auth.logout(req.token);
    return { ok: true };
  }));

  router.get('/me', requireAuth, handle((req) => ({ username: req.username, serverId })));

  router.get('/users', requireAuth, handle(() =>
    auth.listUsers().map((username) => ({ username, online: realtime.isOnline(username) }))));

  router.get('/conversations', requireAuth, handle((req) => conversations.listForUser(req.username)));

  router.post('/groups', requireAuth, handle((req) => {
    const group = conversations.createGroup(req.username, req.body.name, req.body.members);
    realtime.notifyGroup(group); // push to every member's open devices immediately
    return group;
  }));

  router.get('/protocols', handle(() => listProtocols()));
  router.get('/stats', handle(() => stats.snapshot()));

  return router;
}

module.exports = { createApiRouter };
