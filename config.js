/**
 * server/config.js
 * ------------------------------------------------------------------
 * Central configuration. Values come from environment variables
 * (optionally loaded from a ".env" file in the project root) with
 * sensible defaults so `npm start` works with zero setup.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

/** Minimal .env loader: KEY=VALUE lines, # comments. Real env vars win. */
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!match || line.trim().startsWith('#')) continue;
    const [, key, value] = match;
    if (process.env[key] === undefined) process.env[key] = value.replace(/^["']|["']$/g, '');
  }
}
loadDotEnv(path.join(ROOT_DIR, '.env'));

function int(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

module.exports = {
  ROOT_DIR,
  /** TCP port the HTTP + Socket.IO server listens on. */
  PORT: int(process.env.PORT, 3000),
  /** 0.0.0.0 = listen on every network interface (needed so phones on Wi-Fi can reach us). */
  HOST: process.env.HOST || '0.0.0.0',
  /** SQLite database file. */
  DB_PATH: process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'chat.db'),
  /** How often the server pushes statistics to the monitoring dashboard. */
  STATS_INTERVAL_MS: int(process.env.STATS_INTERVAL_MS, 1000),
  /** Login sessions expire after this many hours. */
  SESSION_TTL_HOURS: int(process.env.SESSION_TTL_HOURS, 24 * 7),
  /** Max messages returned in one SYNC_BATCH (client asks again if more remain). */
  SYNC_BATCH_LIMIT: int(process.env.SYNC_BATCH_LIMIT, 500),
  /** Socket.IO heartbeat: ping every N ms, drop the client if no pong within timeout. */
  PING_INTERVAL_MS: int(process.env.PING_INTERVAL_MS, 10000),
  PING_TIMEOUT_MS: int(process.env.PING_TIMEOUT_MS, 5000),
  /** Print a one-line stats summary to the console every N seconds (0 = off). */
  CONSOLE_STATS_SECONDS: int(process.env.CONSOLE_STATS_SECONDS, 30),
};
