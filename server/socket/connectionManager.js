/**
 * server/socket/connectionManager.js
 * ------------------------------------------------------------------
 * Tracks which sockets (transport-layer connections) belong to which user.
 *
 * One user can be connected from several devices at once (phone + laptop),
 * so we keep username → Set<socket>. Routing a message to "bob" means
 * sending it to every socket in bob's set.
 *
 * add() / remove() return whether this was the user's FIRST / LAST device,
 * which is exactly when we broadcast "bob is online / offline".
 */
'use strict';

class ConnectionManager {
  constructor() {
    /** @type {Map<string, Set<import('socket.io').Socket>>} */
    this.byUser = new Map();
  }

  /** @returns {boolean} true if this is the user's first active connection */
  add(username, socket) {
    let set = this.byUser.get(username);
    const first = !set || set.size === 0;
    if (!set) {
      set = new Set();
      this.byUser.set(username, set);
    }
    set.add(socket);
    return first;
  }

  /** @returns {boolean} true if the user has no connections left */
  remove(username, socket) {
    const set = this.byUser.get(username);
    if (!set) return false;
    set.delete(socket);
    if (set.size === 0) {
      this.byUser.delete(username);
      return true;
    }
    return false;
  }

  socketsOf(username) {
    return this.byUser.get(username) || new Set();
  }

  /** All sockets of all the given users (e.g. the members of a conversation). */
  *socketsOfUsers(usernames) {
    for (const u of usernames) yield* this.socketsOf(u);
  }

  *allSockets() {
    for (const set of this.byUser.values()) yield* set;
  }

  isOnline(username) {
    return this.byUser.has(username);
  }

  onlineUsers() {
    return [...this.byUser.keys()].sort();
  }

  get connectionCount() {
    let n = 0;
    for (const set of this.byUser.values()) n += set.size;
    return n;
  }
}

module.exports = { ConnectionManager };
