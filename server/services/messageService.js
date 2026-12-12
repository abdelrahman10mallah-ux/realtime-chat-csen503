/**
 * server/services/messageService.js
 * ------------------------------------------------------------------
 * The reliability core of the server.
 *
 * NO MESSAGE LOSS
 *   - A message is written to SQLite BEFORE the server ACKs it. If the ACK
 *     is lost, the client still has the message in its outbox and resends.
 *   - Recipients that were offline get the message from the database when
 *     they reconnect (sync: "give me every id > my last id").
 *
 * NO MESSAGE DUPLICATION
 *   - Every message carries a client-generated id (cid). The DB has
 *     UNIQUE(sender, client_msg_id), so a retransmitted message is detected
 *     and NOT stored or broadcast again; the server just re-ACKs it.
 *   - Clients also ignore any server message id they already have.
 *
 * ORDERING
 *   - SQLite AUTOINCREMENT gives every message a global, strictly
 *     increasing id. Clients sort by it and sync by it.
 */
'use strict';

const { rowToMsg } = require('../db/messageRepository');

function createMessageService(messages, conversationService, { syncBatchLimit }) {
  return {
    /**
     * Handle a SEND from `sender`.
     * @returns {{msg: object, members: string[], duplicate: boolean}}
     * @throws ConversationError if the sender may not write to this conversation
     */
    send(sender, { cid, conv, body, ts }, protocol) {
      const members = conversationService.resolveForSend(conv, sender);
      const { row, duplicate } = messages.insertOnce({
        convId: conv,
        sender,
        clientMsgId: cid,
        body,
        clientTs: ts,
        protocol,
      });
      return { msg: rowToMsg(row), members, duplicate };
    },

    /**
     * Messages `username` has not seen yet (id > lastId), oldest first.
     * @returns {{msgs: object[], last: number, more: boolean}}
     */
    since(username, lastId) {
      const rows = messages.since(username, Math.max(0, Math.floor(lastId)), syncBatchLimit);
      const msgs = rows.map(rowToMsg);
      return {
        msgs,
        last: msgs.length ? msgs[msgs.length - 1].id : lastId,
        more: rows.length === syncBatchLimit,
      };
    },
  };
}

module.exports = { createMessageService };
