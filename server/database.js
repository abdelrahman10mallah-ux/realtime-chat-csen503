/**
 * server/database.js  —  Student 4
 * ------------------------------------------------------------------
 * Everything that reads or writes the SQLite database.
 *
 * We use "node:sqlite", the SQLite library that is BUILT INTO Node.js
 * (version 22.13 or newer), so there is nothing extra to install.
 * The whole database is one file: data/chat.db
 *
 * Tables
 *   users          username + hashed password
 *   sessions       login tokens ("who is this phone?")
 *   conversations  every chat: a direct message (dm:...) or a group (group:...)
 *   members        which users belong to which conversation
 *   messages       every chat message ever sent
 *
 * Conversation ids
 *   Direct message between two users: "dm:" + the two names in alphabetical
 *   order, e.g. "dm:ahmed:mona". Both users compute the same id.
 *   Group: "group:1", "group:2", ...
 *
 * Other files never write SQL themselves. They call the functions returned
 * by openDatabase().
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    username       TEXT PRIMARY KEY,
    password_hash  TEXT NOT NULL,
    salt           TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token     TEXT PRIMARY KEY,
    username  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id        TEXT PRIMARY KEY,
    name      TEXT,              -- group name (empty for direct messages)
    is_group  INTEGER NOT NULL   -- 1 = group, 0 = direct message
  );

  CREATE TABLE IF NOT EXISTS members (
    conv      TEXT NOT NULL,
    username  TEXT NOT NULL,
    PRIMARY KEY (conv, username)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,  -- 1, 2, 3, ... (never reused)
    conv         TEXT NOT NULL,
    sender       TEXT NOT NULL,
    client_id    TEXT NOT NULL,      -- the "cid" chosen by the sender's phone
    body         TEXT NOT NULL,
    sent_at      INTEGER NOT NULL,   -- time on the sender's phone (ms)
    server_time  INTEGER NOT NULL,   -- time on the server (ms)
    UNIQUE (sender, client_id)       -- the same message can never be stored twice
  );
`;

/** Build the direct-message id for two users: names sorted alphabetically. */
function dmId(userA, userB) {
  const names = [userA, userB].sort();
  return 'dm:' + names[0] + ':' + names[1];
}

/** Convert a row from the messages table into the fields of a MSG message. */
function rowToMessage(row) {
  return {
    id: row.id,
    cid: row.client_id,
    conv: row.conv,
    from: row.sender,
    ts: row.sent_at,
    sts: row.server_time,
    body: row.body,
  };
}

/**
 * Open (or create) the database file and return an object with one
 * function for every database operation the server needs.
 * @param {string} filePath  e.g. "data/chat.db", or ":memory:" for a temporary database
 */
function openDatabase(filePath) {
  if (filePath !== ':memory:') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL'); // safer and faster writing
  db.exec(SCHEMA);

  // ---------------------------------------------------------------- users

  function createUser(username, passwordHash, salt) {
    db.prepare('INSERT INTO users (username, password_hash, salt) VALUES (?, ?, ?)').run(username, passwordHash, salt);
  }

  function getUser(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  }

  function getAllUsernames() {
    return db.prepare('SELECT username FROM users ORDER BY username').all().map((row) => row.username);
  }

  // ------------------------------------------------------------- sessions

  function createSession(token, username) {
    db.prepare('INSERT INTO sessions (token, username) VALUES (?, ?)').run(token, username);
  }

  /** Returns the username that owns this token, or null. */
  function getUsernameByToken(token) {
    const row = db.prepare('SELECT username FROM sessions WHERE token = ?').get(String(token));
    return row ? row.username : null;
  }

  function deleteSession(token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
  }

  // -------------------------------------------------------- conversations

  /** Create a conversation and add all its members in one transaction (all or nothing). */
  function createConversation(id, name, isGroup, memberNames) {
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO conversations (id, name, is_group) VALUES (?, ?, ?)').run(id, name, isGroup ? 1 : 0);
      for (const username of memberNames) {
        db.prepare('INSERT INTO members (conv, username) VALUES (?, ?)').run(id, username);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function conversationExists(id) {
    return db.prepare('SELECT id FROM conversations WHERE id = ?').get(id) !== undefined;
  }

  function getMembers(conv) {
    return db.prepare('SELECT username FROM members WHERE conv = ? ORDER BY username').all(conv).map((row) => row.username);
  }

  function isMember(conv, username) {
    return db.prepare('SELECT 1 FROM members WHERE conv = ? AND username = ?').get(conv, username) !== undefined;
  }

  /** Create a new group. Returns { id, name, members }. */
  function createGroup(name, memberNames) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE is_group = 1').get().n;
    const id = 'group:' + (count + 1);
    createConversation(id, name, true, memberNames);
    return { id, name, members: getMembers(id) };
  }

  /** All groups a user belongs to: [{ id, name, members }]. */
  function getGroupsOfUser(username) {
    const rows = db.prepare(`
      SELECT conversations.id, conversations.name
      FROM conversations JOIN members ON members.conv = conversations.id
      WHERE conversations.is_group = 1 AND members.username = ?
      ORDER BY conversations.id`).all(username);
    return rows.map((row) => ({ id: row.id, name: row.name, members: getMembers(row.id) }));
  }

  /**
   * Decide who receives a message that `sender` wants to send to `conv`.
   * Returns { members: [...] } if allowed, or { error, text } if not.
   * A direct-message conversation is created automatically the first time.
   */
  function checkConversationForSend(conv, sender) {
    if (conv.startsWith('dm:')) {
      const parts = conv.split(':'); // ['dm', 'ahmed', 'mona']
      if (parts.length !== 3 || dmId(parts[1], parts[2]) !== conv || parts[1] === parts[2]) {
        return { error: 'BAD_CONV', text: 'Invalid conversation id' };
      }
      if (sender !== parts[1] && sender !== parts[2]) {
        return { error: 'NOT_MEMBER', text: 'You are not part of this conversation' };
      }
      const other = sender === parts[1] ? parts[2] : parts[1];
      if (!getUser(other)) {
        return { error: 'UNKNOWN_USER', text: `User "${other}" does not exist` };
      }
      if (!conversationExists(conv)) {
        createConversation(conv, '', false, [parts[1], parts[2]]);
      }
      return { members: [parts[1], parts[2]] };
    }

    if (conv.startsWith('group:')) {
      if (!conversationExists(conv)) return { error: 'UNKNOWN_CONV', text: 'Group does not exist' };
      if (!isMember(conv, sender)) return { error: 'NOT_MEMBER', text: 'You are not a member of this group' };
      return { members: getMembers(conv) };
    }

    return { error: 'BAD_CONV', text: 'Invalid conversation id' };
  }

  // ------------------------------------------------------------- messages

  /**
   * Save a message ONCE. If the same sender already sent a message with the
   * same client id (cid), nothing new is saved and duplicate = true.
   * Returns { message, duplicate }.
   */
  function saveMessage(conv, sender, cid, body, sentAt) {
    const result = db
      .prepare('INSERT OR IGNORE INTO messages (conv, sender, client_id, body, sent_at, server_time) VALUES (?, ?, ?, ?, ?, ?)')
      .run(conv, sender, cid, body, Math.round(sentAt), Date.now());
    const duplicate = result.changes === 0; // 0 rows inserted = this cid was already saved
    const row = db.prepare('SELECT * FROM messages WHERE sender = ? AND client_id = ?').get(sender, cid);
    return { message: rowToMessage(row), duplicate };
  }

  /** Every message after `lastId` in all conversations the user belongs to, oldest first. */
  function getMessagesAfter(username, lastId) {
    const rows = db.prepare(`
      SELECT messages.* FROM messages
      JOIN members ON members.conv = messages.conv AND members.username = ?
      WHERE messages.id > ?
      ORDER BY messages.id`).all(username, lastId);
    return rows.map(rowToMessage);
  }

  return {
    createUser,
    getUser,
    getAllUsernames,
    createSession,
    getUsernameByToken,
    deleteSession,
    createGroup,
    getGroupsOfUser,
    getMembers,
    checkConversationForSend,
    saveMessage,
    getMessagesAfter,
    close: () => db.close(),
  };
}

module.exports = { openDatabase, dmId };
