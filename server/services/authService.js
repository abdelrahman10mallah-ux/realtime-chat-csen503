/**
 * server/services/authService.js
 * ------------------------------------------------------------------
 * ADDITIONAL FEATURE 1 (part): user registration & login.
 *
 *  - Passwords are never stored. We store scrypt(password, salt):
 *    scrypt is a deliberately slow, memory-hard hash, so stolen hashes
 *    are expensive to brute-force. Each user gets a random 16-byte salt.
 *  - Logging in returns a random 32-byte session token. The browser sends
 *    it with REST calls (Authorization header) and in the Socket.IO
 *    handshake, so the server knows who every socket belongs to.
 */
'use strict';

const crypto = require('crypto');

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const MIN_PASSWORD = 4;

class AuthError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function createAuthService(users, { sessionTtlHours }) {
  const ttlMs = sessionTtlHours * 3600 * 1000;

  function normalize(username) {
    return String(username || '').trim().toLowerCase();
  }

  function issueToken(username) {
    const token = crypto.randomBytes(32).toString('hex');
    users.createSession(token, username, ttlMs);
    return token;
  }

  return {
    USERNAME_RE,

    register(rawUsername, password) {
      const username = normalize(rawUsername);
      if (!USERNAME_RE.test(username)) {
        throw new AuthError('BAD_USERNAME', 'Username must be 3-20 characters: a-z, 0-9 or _');
      }
      if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
        throw new AuthError('BAD_PASSWORD', `Password must be at least ${MIN_PASSWORD} characters`);
      }
      if (users.findUser(username)) throw new AuthError('USERNAME_TAKEN', 'That username is already taken', 409);
      const salt = crypto.randomBytes(16).toString('hex');
      users.createUser(username, hashPassword(password, salt), salt);
      return { username, token: issueToken(username) };
    },

    login(rawUsername, password) {
      const username = normalize(rawUsername);
      const user = users.findUser(username);
      const fail = new AuthError('BAD_CREDENTIALS', 'Wrong username or password', 401);
      if (!user || typeof password !== 'string') throw fail;
      const expected = Buffer.from(user.password_hash, 'hex');
      const actual = Buffer.from(hashPassword(password, user.salt), 'hex');
      // timingSafeEqual: comparison time does not leak how many bytes matched.
      if (!crypto.timingSafeEqual(expected, actual)) throw fail;
      return { username, token: issueToken(username) };
    },

    /** @returns {string|null} the username owning this token, or null */
    verifyToken(token) {
      if (typeof token !== 'string' || token.length !== 64) return null;
      const session = users.findSession(token);
      if (!session) return null;
      if (session.expires_at < Date.now()) {
        users.deleteSession(token);
        return null;
      }
      return session.username;
    },

    logout(token) {
      users.deleteSession(token);
    },

    userExists(username) {
      return !!users.findUser(username);
    },

    listUsers() {
      return users.listUsers().map((u) => u.username);
    },
  };
}

module.exports = { createAuthService, AuthError };
