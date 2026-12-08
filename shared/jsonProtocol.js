/**
 * shared/jsonProtocol.js
 * ------------------------------------------------------------------
 * PROTOCOL 1 — "JSON Envelope Protocol" (text-based)
 *
 * Every frame is one UTF-8 JSON text:
 *
 *     {"v":1,"type":"SEND","data":{"cid":"…","conv":"dm:alice:bob","body":"hi","ts":1733000000000}}
 *
 *   v     protocol version (must be 1)
 *   type  message type name (see messageTypes.js)
 *   data  the message fields, validated against the shared schema
 *
 * Pros: human-readable, easy to debug in browser DevTools.
 * Cons: field names are repeated in every frame → larger frames,
 *       and text parsing is slower than reading fixed binary offsets.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./messageTypes'));
  else root.JsonProtocol = factory(root.MessageTypes);
})(typeof self !== 'undefined' ? self : this, function (MT) {
  'use strict';

  const VERSION = 1;

  /**
   * Encode a logical message into a JSON text frame.
   * @param {{type:string, data:object}} message
   * @returns {string}
   */
  function encode({ type, data }) {
    MT.validate(type, data);
    return JSON.stringify({ v: VERSION, type, data });
  }

  /**
   * Decode a JSON text frame. Throws ProtocolError when the frame is invalid.
   * @param {string} raw
   * @returns {{type:string, data:object}}
   */
  function decode(raw) {
    if (typeof raw !== 'string') throw new MT.ProtocolError('BAD_FRAME', 'JSON protocol expects a text frame');
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      throw new MT.ProtocolError('BAD_FRAME', 'Frame is not valid JSON');
    }
    if (!obj || typeof obj !== 'object') throw new MT.ProtocolError('BAD_FRAME', 'Frame must be a JSON object');
    if (obj.v !== VERSION) throw new MT.ProtocolError('BAD_VERSION', `Unsupported JSON protocol version ${obj.v}`);
    const keys = Object.keys(obj);
    if (keys.length !== 3) throw new MT.ProtocolError('BAD_FRAME', 'Envelope must contain exactly v, type, data');
    MT.validate(obj.type, obj.data);
    return { type: obj.type, data: obj.data };
  }

  /** Size of an encoded frame in bytes (for statistics). */
  function byteLength(frame) {
    return new TextEncoder().encode(frame).length;
  }

  return { name: 'json', label: 'JSON Envelope (text)', binary: false, VERSION, encode, decode, byteLength };
});
