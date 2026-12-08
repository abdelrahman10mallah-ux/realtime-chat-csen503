/**
 * shared/messageTypes.js
 * ------------------------------------------------------------------
 * The LOGICAL message model of our chat system.
 *
 * Both application-layer protocols (JSON-text and our custom binary CMP)
 * carry exactly the same logical messages: { type, data }.
 * This file defines:
 *   - every message TYPE and its numeric code (used by CMP)
 *   - every FIELD, its numeric tag (used by CMP) and its kind
 *   - the SCHEMA (which fields each type requires / allows)
 *   - validate(), which both protocols call after decoding,
 *     so a malformed message is rejected the same way in both.
 *
 * It is written as a UMD module so the very same file runs in Node.js
 * (require) and in the browser (<script> → window.MessageTypes).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MessageTypes = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Maximum characters allowed in one chat message body. */
  const MAX_BODY_LENGTH = 2000;

  /**
   * Message types and their 1-byte codes.
   * 1-19  = client → server, 20+ = server → client.
   * TYPING exists in both directions.
   */
  const TYPES = Object.freeze({
    SEND: 1,         // client sends a chat message
    SYNC: 2,         // client asks for every message with id > last
    PING: 3,         // client latency probe (also reports its last RTT)
    TYPING: 4,       // "user is typing" indicator (both directions)
    ACK: 20,         // server confirms a SEND was stored (gives it an id)
    MSG: 21,         // server delivers a chat message
    SYNC_BATCH: 22,  // server answers a SYNC with missed messages
    PONG: 23,        // server answers a PING
    PRESENCE: 24,    // a user went online / offline
    ONLINE_LIST: 25, // full list of online users (sent on connect)
    GROUP: 26,       // a group was created / you were added to one
    ERROR: 27,       // something went wrong (may reference a cid)
  });

  /** Reverse lookup: code → name (used by the CMP decoder). */
  const TYPE_BY_CODE = Object.freeze(
    Object.fromEntries(Object.entries(TYPES).map(([name, code]) => [code, name]))
  );

  /** Types a client is allowed to send. Anything else is rejected by the server. */
  const CLIENT_TYPES = Object.freeze(['SEND', 'SYNC', 'PING', 'TYPING']);

  /**
   * Fields: name → [CMP tag, kind]
   * kinds: str (UTF-8 text), num (64-bit float), bool,
   *        strlist (repeated str), msglist (repeated nested MSG)
   */
  const FIELDS = Object.freeze({
    id: [1, 'num'],        // server-assigned global message id (monotonic)
    cid: [2, 'str'],       // client-generated message id (for de-duplication)
    conv: [3, 'str'],      // conversation id: "dm:alice:bob" or "g:<hex>"
    from: [4, 'str'],      // sender username
    body: [5, 'str'],      // message text
    ts: [6, 'num'],        // client timestamp (ms since epoch)
    sts: [7, 'num'],       // server timestamp (ms since epoch)
    last: [8, 'num'],      // highest message id the client already has
    user: [9, 'str'],      // a username (presence / typing)
    online: [10, 'bool'],  // presence state
    code: [11, 'str'],     // error code
    text: [12, 'str'],     // error description
    name: [13, 'str'],     // group name
    members: [14, 'strlist'], // list of usernames
    msgs: [15, 'msglist'], // list of MSG payloads (SYNC_BATCH)
    rtt: [16, 'num'],      // client-measured round-trip time (ms)
    dup: [17, 'bool'],     // ACK: true if this SEND was a duplicate
    more: [18, 'bool'],    // SYNC_BATCH: true if more messages remain
  });

  const FIELD_BY_TAG = Object.freeze(
    Object.fromEntries(Object.entries(FIELDS).map(([name, [tag, kind]]) => [tag, { name, kind }]))
  );

  /**
   * Schema: which fields each type carries. A trailing "?" means optional.
   * Unknown fields are rejected, so both protocols are strict.
   */
  const SCHEMA = Object.freeze({
    SEND: ['cid', 'conv', 'body', 'ts'],
    SYNC: ['last'],
    PING: ['ts', 'rtt?'],
    TYPING: ['conv', 'user?'],
    ACK: ['cid', 'id', 'conv', 'sts', 'dup?'],
    MSG: ['id', 'cid', 'conv', 'from', 'body', 'ts', 'sts'],
    SYNC_BATCH: ['msgs', 'last', 'more?'],
    PONG: ['ts', 'sts'],
    PRESENCE: ['user', 'online'],
    ONLINE_LIST: ['members'],
    GROUP: ['conv', 'name', 'members'],
    ERROR: ['code', 'text', 'cid?'],
  });

  /** Error thrown for any malformed / invalid message. */
  class ProtocolError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'ProtocolError';
      this.code = code;
    }
  }

  function checkKind(field, kind, value) {
    switch (kind) {
      case 'str':
        if (typeof value !== 'string') throw new ProtocolError('BAD_FIELD', `Field "${field}" must be a string`);
        return;
      case 'num':
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new ProtocolError('BAD_FIELD', `Field "${field}" must be a finite number`);
        return;
      case 'bool':
        if (typeof value !== 'boolean') throw new ProtocolError('BAD_FIELD', `Field "${field}" must be a boolean`);
        return;
      case 'strlist':
        if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new ProtocolError('BAD_FIELD', `Field "${field}" must be a list of strings`);
        return;
      case 'msglist':
        if (!Array.isArray(value)) throw new ProtocolError('BAD_FIELD', `Field "${field}" must be a list`);
        value.forEach((m) => validate('MSG', m));
        return;
      default:
        throw new ProtocolError('BAD_FIELD', `Unknown kind ${kind}`);
    }
  }

  /**
   * Validate a logical message. Throws ProtocolError when invalid.
   * @param {string} type  e.g. "SEND"
   * @param {object} data  the message fields
   */
  function validate(type, data) {
    const spec = SCHEMA[type];
    if (!spec) throw new ProtocolError('UNKNOWN_TYPE', `Unknown message type "${type}"`);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new ProtocolError('BAD_FRAME', 'Message data must be an object');
    }
    const allowed = new Set();
    for (const entry of spec) {
      const optional = entry.endsWith('?');
      const field = optional ? entry.slice(0, -1) : entry;
      allowed.add(field);
      if (data[field] === undefined) {
        if (!optional) throw new ProtocolError('MISSING_FIELD', `${type} is missing field "${field}"`);
        continue;
      }
      checkKind(field, FIELDS[field][1], data[field]);
    }
    for (const key of Object.keys(data)) {
      if (!allowed.has(key)) throw new ProtocolError('UNKNOWN_FIELD', `${type} does not allow field "${key}"`);
    }
    if (type === 'SEND') {
      if (data.body.trim().length === 0) throw new ProtocolError('EMPTY_BODY', 'Message body is empty');
      if (data.body.length > MAX_BODY_LENGTH) throw new ProtocolError('BODY_TOO_LONG', `Message body exceeds ${MAX_BODY_LENGTH} characters`);
      if (data.cid.length < 8 || data.cid.length > 64) throw new ProtocolError('BAD_FIELD', 'cid must be 8-64 characters');
    }
    return true;
  }

  return {
    MAX_BODY_LENGTH,
    TYPES,
    TYPE_BY_CODE,
    CLIENT_TYPES,
    FIELDS,
    FIELD_BY_TAG,
    SCHEMA,
    ProtocolError,
    validate,
  };
});
