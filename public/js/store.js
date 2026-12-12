/**
 * public/js/store.js
 * ------------------------------------------------------------------
 * Client-side message store: one chat log per conversation.
 *
 *  - Messages are keyed by their server id, so a message received twice
 *    (live + in a sync batch, or after a retransmit) is shown ONCE.
 *  - Our own pending messages (not yet ACKed) are keyed by cid and are
 *    replaced in place when the ACK / echo with the real id arrives.
 *  - lastId = the highest server id we are sure we have; it is what we
 *    send in SYNC after reconnecting.
 *  - Everything is cached in localStorage so history shows instantly,
 *    even offline, after reopening the page.
 */
(function () {
  'use strict';

  const MAX_PER_CONV = 500;

  class MessageStore {
    constructor(username) {
      this.username = username;
      this.key = `chat:${username}:cache`;
      this.convs = {}; // convId → array of messages sorted by (id, ts)
      this.ids = new Set(); // server ids we have (dedup)
      this.lastId = 0;
      this.unread = {}; // convId → count
      this.load();
      this.saveTimer = null;
    }

    load() {
      try {
        const saved = JSON.parse(localStorage.getItem(this.key));
        if (!saved) return;
        this.convs = saved.convs || {};
        this.lastId = saved.lastId || 0;
        this.unread = saved.unread || {};
        Object.values(this.convs).forEach((list) => list.forEach((m) => m.id && this.ids.add(m.id)));
      } catch (_) { /* corrupted cache: start fresh, sync will refill it */ }
    }

    /** Debounced save so a 500-message sync does not write 500 times. */
    save() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(this.key, JSON.stringify({ convs: this.convs, lastId: this.lastId, unread: this.unread }));
        } catch (_) { /* quota exceeded: memory copy still works */ }
      }, 300);
    }

    list(conv) {
      return this.convs[conv] || [];
    }

    lastMessage(conv) {
      const l = this.list(conv);
      return l[l.length - 1] || null;
    }

    advanceLastId(id) {
      if (id > this.lastId) {
        this.lastId = id;
        this.save();
      }
    }

    /** Insert keeping the list ordered: confirmed messages by id, pending ones at the end by ts. */
    insertSorted(list, msg) {
      const key = (m) => (m.id ? [0, m.id] : [1, m.ts]);
      const k = key(msg);
      let i = list.length;
      while (i > 0) {
        const p = key(list[i - 1]);
        if (p[0] < k[0] || (p[0] === k[0] && p[1] <= k[1])) break;
        i--;
      }
      list.splice(i, 0, msg);
      if (list.length > MAX_PER_CONV) list.splice(0, list.length - MAX_PER_CONV);
    }

    /** Our own message, shown immediately with a "pending" clock. */
    addPending(entry) {
      const list = (this.convs[entry.conv] = this.convs[entry.conv] || []);
      if (list.some((m) => m.cid === entry.cid)) return null;
      const msg = { cid: entry.cid, conv: entry.conv, from: this.username, body: entry.body, ts: entry.ts, status: 'pending' };
      this.insertSorted(list, msg);
      this.save();
      return msg;
    }

    /**
     * A message from the server (MSG or SYNC_BATCH item).
     * @returns {boolean} true if it was new (false = duplicate ignored)
     */
    addServerMessage(m) {
      if (this.ids.has(m.id)) return false; // DUPLICATE → ignore
      this.ids.add(m.id);
      const list = (this.convs[m.conv] = this.convs[m.conv] || []);
      // Our own message arriving from the server (sync / other device) replaces the pending copy.
      const pendingIndex = list.findIndex((x) => x.cid === m.cid && x.from === m.from);
      if (pendingIndex >= 0) list.splice(pendingIndex, 1);
      this.insertSorted(list, { ...m, status: 'sent' });
      this.save();
      return true;
    }

    /** ACK for our own message: it now has a server id. */
    markAcked({ cid, id, conv, sts }) {
      const list = this.convs[conv] || [];
      const idx = list.findIndex((m) => m.cid === cid);
      if (this.ids.has(id)) {
        if (idx >= 0 && !list[idx].id) list.splice(idx, 1); // already have it from a sync
        this.save();
        return;
      }
      this.ids.add(id);
      if (idx < 0) return;
      const [msg] = list.splice(idx, 1);
      Object.assign(msg, { id, sts, status: 'sent' });
      this.insertSorted(list, msg);
      this.save();
    }

    markFailed(cid) {
      Object.values(this.convs).forEach((list) => list.forEach((m) => {
        if (m.cid === cid && !m.id) m.status = 'failed';
      }));
      this.save();
    }

    incrementUnread(conv) {
      this.unread[conv] = (this.unread[conv] || 0) + 1;
      this.save();
    }

    clearUnread(conv) {
      if (this.unread[conv]) {
        this.unread[conv] = 0;
        this.save();
      }
    }

    clear() {
      localStorage.removeItem(this.key);
    }
  }

  window.MessageStore = MessageStore;
})();
