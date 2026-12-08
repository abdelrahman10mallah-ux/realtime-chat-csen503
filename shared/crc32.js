/**
 * shared/crc32.js
 * ------------------------------------------------------------------
 * CRC-32 (IEEE 802.3 polynomial 0xEDB88320) — the same checksum used by
 * Ethernet, ZIP and PNG. Our custom CMP protocol puts a CRC-32 of the
 * payload in every frame header so the receiver can detect corruption.
 *
 * A 256-entry lookup table is computed once, then each byte costs one
 * table lookup + XOR + shift.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Crc32 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    TABLE[n] = c >>> 0;
  }

  /**
   * @param {Uint8Array} bytes
   * @returns {number} unsigned 32-bit CRC
   */
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  return { crc32 };
});
