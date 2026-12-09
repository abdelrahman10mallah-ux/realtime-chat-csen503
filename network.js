/**
 * server/network.js
 * ------------------------------------------------------------------
 * Network / link-layer helpers.
 *
 * Phones on the same Wi-Fi network reach the laptop using the laptop's
 * private IPv4 address on that network (e.g. 192.168.1.23). This module
 * discovers those addresses from the operating system so the server can
 * print the exact URLs to type on each phone.
 */
'use strict';

const os = require('os');

/**
 * List the machine's non-internal IPv4 addresses.
 * @returns {{iface:string, address:string, netmask:string, mac:string}[]}
 */
function getLanAddresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const [iface, addrs] of Object.entries(interfaces)) {
    for (const a of addrs || []) {
      const isV4 = a.family === 'IPv4' || a.family === 4;
      if (isV4 && !a.internal) {
        result.push({ iface, address: a.address, netmask: a.netmask, mac: a.mac });
      }
    }
  }
  // Prefer typical home/university Wi-Fi ranges first.
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return result.sort((x, y) => rank(x.address) - rank(y.address));
}

/** Print the URLs clients should open. */
function printBanner(port) {
  const lan = getLanAddresses();
  const lines = [
    '',
    '==============================================================',
    '  CSEN 503 Real-Time Messaging Server is running',
    '==============================================================',
    `  On this laptop : http://localhost:${port}`,
  ];
  if (lan.length === 0) {
    lines.push('  No LAN address found — connect the laptop to Wi-Fi first.');
  } else {
    for (const a of lan) lines.push(`  On phones (${a.iface.padEnd(8)}): http://${a.address}:${port}`);
  }
  lines.push(`  Server dashboard: http://${lan[0] ? lan[0].address : 'localhost'}:${port}/stats.html`);
  lines.push('==============================================================', '');
  console.log(lines.join('\n'));
}

module.exports = { getLanAddresses, printBanner };
