/**
 * shared/cmpProtocol.js
 * ------------------------------------------------------------------
 * PROTOCOL 2 — "CMP: Compact Messaging Protocol" (our CUSTOM binary protocol)
 *
 * Frame layout (all integers big-endian / network byte order):
 *
 *   0        1        2        3        4                 8                 12
 *   +--------+--------+--------+--------+-----------------+-----------------+----------------
 *   |  'C'   |  'M'   |version |  type  | payload length  |  CRC-32 of      |  payload ...
 *   |  0x43  |  0x4D  |  0x01  | (code) |   (uint32)      |  payload(uint32)|  (TLV fields)
 *   +--------+--------+--------+--------+-----------------+-----------------+----------------
 *   \______________________ 12-byte fixed header _______________________/
 *
 * Payload = a sequence of TLV (Tag-Length-Value) fields:
 *
 *   +--------+-----------------+-------------------------+
 *   |  tag   |  length (uint16)|  value (length bytes)   |
 *   +--------+-----------------+-------------------------+
 *
 *   kind     value encoding
 *   str      UTF-8 bytes
 *   num      8-byte IEEE-754 float64 (exact for ids and ms timestamps)
 *   bool     1 byte (0 / 1)
 *   strlist  the tag is REPEATED once per item (each item = UTF-8 bytes)
 *   msglist  the tag is REPEATED once per item (each item = nested MSG TLV payload)
 *
 * Integrity checks performed by decode():
 *   magic bytes, version, declared length == actual length, CRC-32,
 *   known type code, TLV bounds, known tags, no duplicate single fields,
 *   valid UTF-8, then the shared schema validation.
 *
 * Pros: ~40-60% smaller than JSON, field names never sent, corruption detected.
 * Cons: not human-readable; needs this codec on both sides.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./messageTypes'), require('./crc32'));
  } else {
    root.CmpProtocol = factory(root.MessageTypes, root.Crc32);
  }
})(typeof self !== 'undefined' ? self : this, function (MT, CRC) {
  'use strict';

  const MAGIC_0 = 0x43; // 'C'
  const MAGIC_1 = 0x4d; // 'M'
  const VERSION = 1;
  const HEADER_SIZE = 12;
  const TLV_HEADER_SIZE = 3; // tag (1) + length (2)
  const MAX_FIELD_LENGTH = 0xffff;

  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true }); // throws on invalid UTF-8

  /**
   * Growable byte writer used while encoding. Fields are written straight
   * into one buffer (no temporary arrays per field), and lengths are
   * back-patched once the value has been written.
   */
  class Writer {
    constructor(size = 256) {
      this.buf = new Uint8Array(size);
      this.view = new DataView(this.buf.buffer);
      this.pos = 0;
    }
    ensure(n) {
      if (this.pos + n <= this.buf.length) return;
      let size = this.buf.length * 2;
      while (size < this.pos + n) size *= 2;
      const next = new Uint8Array(size);
      next.set(this.buf.subarray(0, this.pos));
      this.buf = next;
      this.view = new DataView(next.buffer);
    }
    u8(v) { this.ensure(1); this.buf[this.pos++] = v; }
    u16(v) { this.ensure(2); this.view.setUint16(this.pos, v); this.pos += 2; }
    f64(v) { this.ensure(8); this.view.setFloat64(this.pos, v); this.pos += 8; }
    /** UTF-8 encode a string directly into the buffer; returns bytes written. */
    utf8(str) {
      this.ensure(str.length * 3); // worst case: 3 bytes per UTF-16 unit
      const { written } = utf8Encoder.encodeInto(str, this.buf.subarray(this.pos));
      this.pos += written;
      return written;
    }
  }

  /**
   * One reusable scratch writer. encode() is synchronous and JavaScript is
   * single-threaded, so it can never be used by two encodes at once; reusing it
   * avoids allocating a new buffer for every frame (the biggest CPU cost).
   */
  const scratch = new Writer(4096);

  /** Start a TLV field: write tag + 2-byte length placeholder; returns where the value starts. */
  function beginField(w, tag) {
    w.u8(tag);
    w.u16(0);
    return w.pos;
  }

  /** Back-patch the 2-byte length of a field that started at valueStart. */
  function endField(w, tag, valueStart) {
    const len = w.pos - valueStart;
    if (len > MAX_FIELD_LENGTH) {
      throw new MT.ProtocolError('FIELD_TOO_LARGE', `Field tag ${tag} exceeds ${MAX_FIELD_LENGTH} bytes`);
    }
    w.view.setUint16(valueStart - 2, len);
  }

  /** Encode an object of fields as TLV entries appended to the writer. */
  function encodePayload(w, data) {
    for (const name in data) {
      const value = data[name];
      if (value === undefined) continue;
      const spec = MT.FIELDS[name];
      if (!spec) throw new MT.ProtocolError('UNKNOWN_FIELD', `Unknown field "${name}"`);
      const tag = spec[0];
      switch (spec[1]) {
        case 'str': {
          const start = beginField(w, tag);
          w.utf8(value);
          endField(w, tag, start);
          break;
        }
        case 'num':
          w.u8(tag);
          w.u16(8);
          w.f64(value);
          break;
        case 'bool':
          w.u8(tag);
          w.u16(1);
          w.u8(value ? 1 : 0);
          break;
        case 'strlist':
          for (const item of value) {
            const start = beginField(w, tag);
            w.utf8(item);
            endField(w, tag, start);
          }
          break;
        case 'msglist':
          for (const item of value) {
            const start = beginField(w, tag);
            encodePayload(w, item); // nested MSG payload
            endField(w, tag, start);
          }
          break;
        default:
          throw new MT.ProtocolError('BAD_FIELD', `Unsupported kind ${spec[1]}`);
      }
    }
  }

  /** Decode a TLV payload back into an object of fields. */
  function decodePayload(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const data = {};
    let pos = 0;
    while (pos < bytes.length) {
      if (pos + TLV_HEADER_SIZE > bytes.length) throw new MT.ProtocolError('BAD_FRAME', 'Truncated TLV header');
      const tag = view.getUint8(pos);
      const len = view.getUint16(pos + 1);
      pos += TLV_HEADER_SIZE;
      if (pos + len > bytes.length) throw new MT.ProtocolError('BAD_FRAME', `TLV tag ${tag} overruns payload`);
      const value = bytes.subarray(pos, pos + len);
      pos += len;

      const field = MT.FIELD_BY_TAG[tag];
      if (!field) throw new MT.ProtocolError('UNKNOWN_FIELD', `Unknown TLV tag ${tag}`);
      const { name, kind } = field;

      if (kind === 'strlist' || kind === 'msglist') {
        if (!data[name]) data[name] = [];
        data[name].push(kind === 'strlist' ? decodeUtf8(value) : decodePayload(value));
        continue;
      }
      if (data[name] !== undefined) throw new MT.ProtocolError('BAD_FRAME', `Duplicate field "${name}"`);

      if (kind === 'str') {
        data[name] = decodeUtf8(value);
      } else if (kind === 'num') {
        if (len !== 8) throw new MT.ProtocolError('BAD_FIELD', `Numeric field "${name}" must be 8 bytes`);
        data[name] = new DataView(value.buffer, value.byteOffset, 8).getFloat64(0);
      } else if (kind === 'bool') {
        if (len !== 1 || value[0] > 1) throw new MT.ProtocolError('BAD_FIELD', `Boolean field "${name}" must be 1 byte (0/1)`);
        data[name] = value[0] === 1;
      }
    }
    return data;
  }

  function decodeUtf8(bytes) {
    try {
      return utf8Decoder.decode(bytes);
    } catch (e) {
      throw new MT.ProtocolError('BAD_FIELD', 'Invalid UTF-8 text');
    }
  }

  /** Lists that are empty are sent as "no TLV entries", so restore them. */
  function fillEmptyLists(type, data) {
    for (const entry of MT.SCHEMA[type] || []) {
      const field = entry.replace('?', '');
      const kind = MT.FIELDS[field][1];
      if ((kind === 'strlist' || kind === 'msglist') && data[field] === undefined && !entry.endsWith('?')) {
        data[field] = [];
      }
    }
    return data;
  }

  /**
   * Encode a logical message into a binary CMP frame.
   * @param {{type:string, data:object}} message
   * @returns {Uint8Array}
   */
  function encode({ type, data }) {
    MT.validate(type, data);
    const w = scratch;
    w.pos = 0;
    // 12-byte header; length and CRC are filled in after the payload is written.
    w.ensure(HEADER_SIZE);
    w.buf[0] = MAGIC_0;
    w.buf[1] = MAGIC_1;
    w.buf[2] = VERSION;
    w.buf[3] = MT.TYPES[type];
    w.pos = HEADER_SIZE;
    encodePayload(w, data);
    const payloadLength = w.pos - HEADER_SIZE;
    w.view.setUint32(4, payloadLength);
    w.view.setUint32(8, CRC.crc32(w.buf.subarray(HEADER_SIZE, w.pos)));
    return w.buf.slice(0, w.pos); // exact-size copy
  }

  /** Accepts Uint8Array, Node Buffer, ArrayBuffer or any typed-array view. */
  function toBytes(raw) {
    if (raw instanceof Uint8Array) return raw; // includes Node Buffer
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    throw new MT.ProtocolError('BAD_FRAME', 'CMP protocol expects a binary frame');
  }

  /**
   * Decode a binary CMP frame. Throws ProtocolError when anything is wrong.
   * @returns {{type:string, data:object}}
   */
  function decode(raw) {
    const bytes = toBytes(raw);
    if (bytes.length < HEADER_SIZE) throw new MT.ProtocolError('BAD_FRAME', 'Frame shorter than 12-byte header');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint8(0) !== MAGIC_0 || view.getUint8(1) !== MAGIC_1) throw new MT.ProtocolError('BAD_MAGIC', 'Missing "CM" magic bytes');
    const version = view.getUint8(2);
    if (version !== VERSION) throw new MT.ProtocolError('BAD_VERSION', `Unsupported CMP version ${version}`);
    const type = MT.TYPE_BY_CODE[view.getUint8(3)];
    if (!type) throw new MT.ProtocolError('UNKNOWN_TYPE', `Unknown CMP type code ${view.getUint8(3)}`);
    const length = view.getUint32(4);
    if (length !== bytes.length - HEADER_SIZE) throw new MT.ProtocolError('BAD_LENGTH', `Declared length ${length} != actual ${bytes.length - HEADER_SIZE}`);
    const payload = bytes.subarray(HEADER_SIZE);
    const expectedCrc = view.getUint32(8);
    if (CRC.crc32(payload) !== expectedCrc) throw new MT.ProtocolError('BAD_CHECKSUM', 'CRC-32 mismatch: frame corrupted');
    const data = fillEmptyLists(type, decodePayload(payload));
    MT.validate(type, data);
    return { type, data };
  }

  function byteLength(frame) {
    return frame.byteLength;
  }

  return { name: 'cmp', label: 'CMP Compact Messaging Protocol (custom binary)', binary: true, VERSION, HEADER_SIZE, encode, decode, byteLength };
});
