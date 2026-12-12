/**
 * server/db/userRepository.js
 * ------------------------------------------------------------------
 * SQL for users and login sessions. Prepared statements are compiled
 * once and reused (faster, and immune to SQL injection because values
 * are bound as parameters, never concatenated into the SQL text).
 */
'use strict';

function createUserRepository(db) {
  const stmt = {
    insertUser: db.prepare('INSERT INTO users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)'),
    getUser: db.prepare('SELECT username, password_hash, salt, created_at FROM users WHERE username = ?'),
    listUsers: db.prepare('SELECT username, created_at FROM users ORDER BY username'),
    insertSession: db.prepare('INSERT INTO sessions (token, username, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    getSession: db.prepare('SELECT token, username, expires_at FROM sessions WHERE token = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteExpired: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  };

  return {
    createUser(username, passwordHash, salt) {
      stmt.insertUser.run(username, passwordHash, salt, Date.now());
    },
    findUser(username) {
      return stmt.getUser.get(username) || null;
    },
    listUsers() {
      return stmt.listUsers.all();
    },
    createSession(token, username, ttlMs) {
      const now = Date.now();
      stmt.insertSession.run(token, username, now, now + ttlMs);
    },
    findSession(token) {
      return stmt.getSession.get(token) || null;
    },
    deleteSession(token) {
      stmt.deleteSession.run(token);
    },
    deleteExpiredSessions() {
      return stmt.deleteExpired.run(Date.now()).changes;
    },
  };
}

module.exports = { createUserRepository };
