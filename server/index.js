/**
 * server/index.js — entry point (`npm start`)
 * ------------------------------------------------------------------
 * Loads configuration, starts the server on every network interface,
 * prints the URLs phones should open, and shuts down cleanly on Ctrl+C.
 */
'use strict';

const config = require('./config');
const { createServer } = require('./app');
const { printBanner } = require('./network');

async function main() {
  const server = createServer(config);

  let port;
  try {
    port = await server.start(config.PORT, config.HOST);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${config.PORT} is already in use. Close the other program or set PORT=3001 in .env`);
    } else {
      console.error('Failed to start server:', err);
    }
    process.exit(1);
  }
  printBanner(port);
  console.log(`Database: ${config.DB_PATH}`);

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal} received — closing connections and database...`);
    await server.stop();
    console.log('Server stopped cleanly.');
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
