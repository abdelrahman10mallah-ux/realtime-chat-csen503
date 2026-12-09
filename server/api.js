/**
 * server/api.js  —  Student 4
 * ------------------------------------------------------------------
 * The REST API: normal HTTP requests that send and receive JSON.
 * Used for things that are NOT real-time chat:
 *
 *   POST /api/register   { username, password }  -> { username, token }
 *   POST /api/login      { username, password }  -> { username, token }
 *   POST /api/logout                             -> { ok: true }
 *   GET  /api/me                                 -> { username }
 *   GET  /api/users                              -> [ { username, online } ]
 *   GET  /api/groups                             -> [ { id, name, members } ]
 *   POST /api/groups     { name, members }       -> { id, name, members }
 *
 * After login, the browser sends its token in every request header:
 *   Authorization: Bearer <token>
 *
 * Passwords are never stored. We store a HASH: scrypt(password + salt).
 */
const crypto = require('crypto');
const express = require('express');

const USERNAME_RULE = /^[a-z0-9_]{3,20}$/; // 3-20 characters: a-z, 0-9, _

/** One-way hash of a password. The same password + salt always gives the same hash. */
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

/**
 * @param db    the database object from database.js
 * @param chat  the object returned by setupChat() in chat.js (to know who is online
 *              and to tell group members about a new group)
 */
function createApiRouter(db, chat) {
  const router = express.Router();
  router.use(express.json()); // read JSON request bodies into req.body

  /** Create a random login token for a user and save it. */
  function newSession(username) {
    const token = crypto.randomBytes(32).toString('hex'); // 64 random hex characters
    db.createSession(token, username);
    return token;
  }

  /**
   * Middleware: runs before protected routes. Reads the token from the
   * Authorization header. If it is valid, sets req.username; if not, replies 401.
   */
  function requireLogin(req, res, next) {
    const header = req.get('Authorization') || '';
    const token = header.replace('Bearer ', '');
    const username = db.getUsernameByToken(token);
    if (!username) {
      return res.status(401).json({ error: 'Please log in again' });
    }
    req.username = username;
    req.token = token;
    next();
  }

  router.post('/register', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!USERNAME_RULE.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-20 characters: a-z, 0-9 or _' });
    }
    if (password.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }
    if (db.getUser(username)) {
      return res.status(409).json({ error: 'That username is already taken' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    db.createUser(username, hashPassword(password, salt), salt);
    res.json({ username, token: newSession(username) });
  });

  router.post('/login', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = db.getUser(username);
    // Same error for "no such user" and "wrong password", so nobody can guess usernames.
    if (!user || hashPassword(password, user.salt) !== user.password_hash) {
      return res.status(401).json({ error: 'Wrong username or password' });
    }
    res.json({ username, token: newSession(username) });
  });

  router.post('/logout', requireLogin, (req, res) => {
    db.deleteSession(req.token);
    res.json({ ok: true });
  });

  router.get('/me', requireLogin, (req, res) => {
    res.json({ username: req.username });
  });

  router.get('/users', requireLogin, (req, res) => {
    const users = db.getAllUsernames().map((username) => ({ username, online: chat.isOnline(username) }));
    res.json(users);
  });

  router.get('/groups', requireLogin, (req, res) => {
    res.json(db.getGroupsOfUser(req.username));
  });

  router.post('/groups', requireLogin, (req, res) => {
    const name = String(req.body.name || '').trim();
    const chosen = Array.isArray(req.body.members) ? req.body.members : [];
    // The creator is always a member. A Set removes repeated names.
    const members = [...new Set([req.username, ...chosen.map((m) => String(m).toLowerCase())])];

    if (name.length < 1 || name.length > 40 || name.includes('\n')) {
      return res.status(400).json({ error: 'Group name must be 1-40 characters' });
    }
    if (members.length < 2) {
      return res.status(400).json({ error: 'Choose at least one other member' });
    }
    for (const member of members) {
      if (!db.getUser(member)) {
        return res.status(404).json({ error: `User "${member}" does not exist` });
      }
    }
    const group = db.createGroup(name, members);
    chat.notifyGroupCreated(group); // members' phones show the new group immediately
    res.json(group);
  });

  return router;
}

module.exports = { createApiRouter };
