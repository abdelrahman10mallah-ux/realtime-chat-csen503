/**
 * server/protocols/index.js
 * ------------------------------------------------------------------
 * Protocol registry + negotiation.
 *
 * Each client chooses its application-layer protocol when it connects
 * (socket.io handshake: auth.protocol = "json" | "cmp"). The server keeps
 * one codec per socket and TRANSLATES between protocols: a message sent by
 * a CMP phone is decoded into the logical {type, data} form, stored, and
 * re-encoded as JSON for a JSON phone (and vice-versa).
 *
 * Both codecs live in /shared so the browser uses the exact same code.
 */
'use strict';

const jsonProtocol = require('../../shared/jsonProtocol');
const cmpProtocol = require('../../shared/cmpProtocol');

const REGISTRY = new Map([
  [jsonProtocol.name, jsonProtocol],
  [cmpProtocol.name, cmpProtocol],
]);

const DEFAULT_PROTOCOL = jsonProtocol.name;

/** @returns codec or null when the name is unknown */
function getProtocol(name) {
  return REGISTRY.get(name || DEFAULT_PROTOCOL) || null;
}

function listProtocols() {
  return [...REGISTRY.values()].map((p) => ({ name: p.name, label: p.label, binary: p.binary }));
}

/**
 * Encode a message once per protocol and cache it, so broadcasting the same
 * MSG to 30 sockets does not encode it 30 times.
 */
function createEncodeCache(message) {
  const cache = new Map();
  return (protocolName) => {
    if (!cache.has(protocolName)) cache.set(protocolName, getProtocol(protocolName).encode(message));
    return cache.get(protocolName);
  };
}

module.exports = { getProtocol, listProtocols, createEncodeCache, DEFAULT_PROTOCOL };
