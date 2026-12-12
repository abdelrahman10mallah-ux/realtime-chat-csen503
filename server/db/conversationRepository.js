/**
 * server/db/conversationRepository.js
 * ------------------------------------------------------------------
 * SQL for conversations (direct messages and group chats) and their members.
 */
'use strict';

const { transaction } = require('./database');

function createConversationRepository(db) {
  const stmt = {
    insertConv: db.prepare('INSERT OR IGNORE INTO conversations (id, kind, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)'),
    insertMember: db.prepare('INSERT OR IGNORE INTO conversation_members (conv_id, username, joined_at) VALUES (?, ?, ?)'),
    getConv: db.prepare('SELECT id, kind, name, created_by, created_at FROM conversations WHERE id = ?'),
    getMembers: db.prepare('SELECT username FROM conversation_members WHERE conv_id = ? ORDER BY username'),
    isMember: db.prepare('SELECT 1 FROM conversation_members WHERE conv_id = ? AND username = ?'),
    listForUser: db.prepare(`
      SELECT c.id, c.kind, c.name, c.created_by, c.created_at,
             (SELECT MAX(m.id) FROM messages m WHERE m.conv_id = c.id) AS last_msg_id
      FROM conversations c
      JOIN conversation_members cm ON cm.conv_id = c.id AND cm.username = ?
      ORDER BY c.created_at`),
  };

  /** Create a conversation with its members in ONE transaction (all-or-nothing). */
  const createWithMembers = transaction(db, (id, kind, name, createdBy, members) => {
    const now = Date.now();
    stmt.insertConv.run(id, kind, name, createdBy, now);
    for (const user of members) stmt.insertMember.run(id, user, now);
  });

  return {
    create(id, kind, name, createdBy, members) {
      createWithMembers(id, kind, name, createdBy, members);
    },
    find(id) {
      return stmt.getConv.get(id) || null;
    },
    members(id) {
      return stmt.getMembers.all(id).map((r) => r.username);
    },
    isMember(id, username) {
      return !!stmt.isMember.get(id, username);
    },
    listForUser(username) {
      return stmt.listForUser.all(username);
    },
  };
}

module.exports = { createConversationRepository };
