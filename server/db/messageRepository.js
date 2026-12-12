/**
 * server/db/messageRepository.js
 * ------------------------------------------------------------------
 * SQL for chat messages: storing them (with duplicate detection) and
 * fetching what a reconnecting client missed.
 */
'use strict';

function createMessageRepository(db) {
  const stmt = {
    // INSERT OR IGNORE: if (sender, client_msg_id) already exists, the UNIQUE
    // constraint makes SQLite skip the row instead of throwing. changes === 0
    // then tells us "this is a duplicate retransmission".
    insert: db.prepare(`
      INSERT OR IGNORE INTO messages (conv_id, sender, client_msg_id, body, client_ts, server_ts, protocol)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    byClientId: db.prepare('SELECT * FROM messages WHERE sender = ? AND client_msg_id = ?'),
    byId: db.prepare('SELECT * FROM messages WHERE id = ?'),
    // Every message with id > lastId in any conversation the user belongs to.
    since: db.prepare(`
      SELECT m.* FROM messages m
      JOIN conversation_members cm ON cm.conv_id = m.conv_id AND cm.username = ?
      WHERE m.id > ?
      ORDER BY m.id
      LIMIT ?`),
    count: db.prepare('SELECT COUNT(*) AS n FROM messages'),
  };

  return {
    /**
     * Store a message exactly once.
     * @returns {{row: object, duplicate: boolean}}
     */
    insertOnce({ convId, sender, clientMsgId, body, clientTs, protocol }) {
      const info = stmt.insert.run(convId, sender, clientMsgId, body, Math.round(clientTs), Date.now(), protocol);
      if (info.changes === 0) {
        return { row: stmt.byClientId.get(sender, clientMsgId), duplicate: true };
      }
      return { row: stmt.byId.get(info.lastInsertRowid), duplicate: false };
    },
    since(username, lastId, limit) {
      return stmt.since.all(username, lastId, limit);
    },
    count() {
      return stmt.count.get().n;
    },
  };
}

/** Convert a DB row to the protocol's MSG fields. */
function rowToMsg(row) {
  return {
    id: row.id,
    cid: row.client_msg_id,
    conv: row.conv_id,
    from: row.sender,
    body: row.body,
    ts: row.client_ts,
    sts: row.server_ts,
  };
}

module.exports = { createMessageRepository, rowToMsg };
