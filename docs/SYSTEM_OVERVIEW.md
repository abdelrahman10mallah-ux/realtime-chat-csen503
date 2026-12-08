# System Overview: What Every Team Member Must Understand

> The TA can ask **any** member about **any** part. Each of you must explain your own part in depth (see `students/STUDENT_N.md`) and **everything on this page** clearly, in about 1 minute per answer.

## 1. The system in one paragraph
Relay is a client-server chat for a local Wi-Fi network.
- **Server**: the laptop runs a Node.js server. One port (3000) serves three things: the web app files, a REST API (login, register, groups), and Socket.IO real-time connections.
- **Clients**: each phone opens the web app, logs in, and keeps **one persistent WebSocket connection**.
- **Protocols**: messages are encoded in either **JSON** (text) or **CMP** (our binary protocol with a CRC), whichever the phone chose. The server translates between them.
- **Storage**: every message is stored in **SQLite** with a global increasing id before it is acknowledged.
- **Reliability**:
  - phones keep an **outbox** and retransmit until ACKed (no loss);
  - the server ignores repeated client message ids (no duplicates);
  - on every reconnect, a phone asks for "everything after my last id" (instant sync).
- **Extras**: accounts, group chats, and a live monitoring dashboard.

## 2. Who owns what
| Layer / topic | Owner | Key files |
|---|---|---|
| Network/link, server bootstrap, metrics, performance | Student 1 | `server/index.js`, `app.js`, `network.js`, `stats.js`, `public/stats.html`, `bench/run.js` |
| Transport & reliability | Student 2 | `server/socket/*`, `services/messageService.js`, `db/messageRepository.js`, `public/js/connection.js` |
| Application-layer protocols & UI rendering | Student 3 | `shared/*`, `server/protocols/index.js`, `public/js/ui.js`, `public/css/style.css` |
| Accounts, DB, groups, REST, client app | Student 4 | `server/db/*` (except messages), `services/auth*`, `services/conversation*`, `routes/api.js`, `public/js/app.js`, `store.js`, `api.js` |

## 3. The life of one message (memorise this)
Mona (CMP) → Ahmed (JSON), DM:

1. **[S4 app.js]** Mona taps Send → `conn.sendMessage('dm:ahmed:mona', 'hi')`, and the store shows it with 🕓.
2. **[S2 connection.js]** It is saved to the **outbox** with a random `cid`, then encoded with **CMP** (S3) → `socket.emit('frame', bytes)`.
3. **Down the stack**: CMP bytes → Socket.IO packet → WebSocket binary frame → TCP → IP (192.168.1.31 → .23) → Wi-Fi.
4. **[S2 socketHandlers.onFrame]** The server decodes with Mona's codec. The CMP checks (magic, length, CRC, TLV, schema) pass.
5. **[S2 handlers.SEND → S4 resolveForSend]** Is Mona in this DM? Yes. The DM row is created if this is the first message.
6. **[S2 messageRepository.insertOnce]** `INSERT OR IGNORE`. It is new, so it gets **id 57**.
7. **[S2]** `ACK {cid, id:57}` goes to Mona → her outbox clears → ✓.
8. **[S2 broadcast + S3 encode cache]** The server encodes `MSG` as **JSON** for Ahmed's socket(s) and as CMP for Mona's other devices.
9. **[S4 store.addServerMessage]** Ahmed's phone shows it, unless id 57 is already known.
10. **[S1 stats]** Frames, bytes, processing time and messages/s are counted, and the dashboard updates within a second.

**If Ahmed was offline**: step 8 skips him. When he reconnects, his phone sends `SYNC {last: 56}` → the server returns message 57 from SQLite.
**If Mona's ACK was lost**: she resends the same `cid` → the insert is ignored → re-ACKed with id 57 and **not** broadcast again.

## 4. The layers in our project
| Layer | In our project |
|---|---|
| Application | JSON Envelope and CMP (chat); HTTP/REST (login, groups); Socket.IO protocol; HTTP to load the web app |
| Transport | TCP (under HTTP and WebSocket); port 3000 on the laptop, ephemeral ports on phones |
| Network | IPv4 private addresses from DHCP (e.g. 192.168.1.0/24); same subnet, so direct delivery |
| Link | 802.11 Wi-Fi via one access point (or a phone hotspot); MAC addresses |

## 5. Core questions every member should answer

**Q1. Describe the architecture.**
- Client-server. A Node.js server on the laptop serves the web app, a REST API and Socket.IO on port 3000, with a SQLite database.
- Phones are browser clients, each with one persistent WebSocket.
- Server modules are layered (routes → socket handlers → services → repositories), and the protocol codecs are shared between server and browser.

**Q2. Why client-server and not peer-to-peer?**
- The spec's core design is client-server.
- The server gives one place to store messages for offline users, assign a global order, enforce access control and collect metrics.
- With P2P, each phone would need to discover the others, handle NAT, and buffer messages for offline peers.

**Q3. Why Socket.IO / WebSocket instead of plain HTTP requests?**
- HTTP is request/response: the server can't speak first, so you would have to poll, which is slow and wasteful.
- A WebSocket is one long-lived, full-duplex TCP connection, so the server pushes each message the instant it arrives.
- Socket.IO adds automatic reconnection, heartbeats, a fallback to long-polling, and binary support.

**Q4. What are your two application-layer protocols?**
- **JSON Envelope**: text, `{"v":1,"type","data"}`.
- **CMP**: our binary design. A 12-byte header ("CM", version, type, length, CRC-32) followed by TLV fields.
- Both have the same 12 message types and the same schema. CMP is 29–43 % smaller; JSON is cheaper on CPU.
- The server translates between them.

**Q5. How do you guarantee no message loss?**
1. Outbox on the phone (saved in localStorage) until ACK.
2. The server stores in SQLite **before** ACKing.
3. Retransmit after 4 s without an ACK, and on reconnect.
4. Recipients that were offline fetch missed messages with `SYNC {last}`.

**Q6. How do you guarantee no duplication?**
- A client message id (`cid`) is reused on every retry.
- The DB has `UNIQUE(sender, cid)` and we use `INSERT OR IGNORE`, so a retry is detected, re-ACKed, and **not** re-broadcast.
- The client also ignores server ids it already has.

**Q7. How does instant synchronization after offline mode work?**
- Socket.IO reconnects automatically; we also force a reconnect on the `online` and `visibilitychange` events.
- On connect the phone sends `SYNC {last: highest id it has}`, and the server returns all newer messages from its conversations, paged.
- No refresh is needed.

**Q8. What happens when a phone disconnects suddenly?**
- The heartbeat (ping every 10 s, 5 s timeout) or the close event fires `disconnect`.
- The server removes only that socket and broadcasts "offline" if it was the user's last device.
- Every handler is in try/catch, so other connections are unaffected. We tested this.

**Q9. What are your additional features?**
1. Registration + persistent database storage (scrypt passwords, session tokens, full history on any device).
2. Group chat (2–50 members, live creation, fan-out to all members).

**Q10. What metrics does the server provide?**
- Active and peak connections, online users;
- messages/s, bytes/s in and out, frames/s;
- processing time avg/p95;
- bytes per protocol;
- per-client IP, transport and RTT;
- duplicates suppressed, malformed frames, sync replays, an event log.

All of it is live at `/stats.html` and refreshed every second.

**Q11. Summarise your performance evaluation.**
- **M1 latency**: about 0.26–0.36 ms software latency on loopback. Wi-Fi RTT is measured on the phones.
- **M2 protocols**: CMP saves 29–43 % bytes; JSON is about 2× faster to encode.
- **M3 scalability**: fan-out latency grows from 0.18 to 1.64 ms for 2 to 48 clients.
- **Feature comparison**: group vs DM latency; DB sync of 1000 messages in under 10 ms; the cost of SQLite persistence.

**Q12. How did you use LLMs, and how do you know the code is correct?**
- We used an LLM to help generate code and documentation.
- We then read and ran every part, and each member studied, modified and tested their own part.
- **23 automated tests** run against a real server for every grading guarantee, and a headless-browser test restarts the server while messages are queued.
- We can point to the exact code for each requirement.

**Q13. What would you improve with more time?**
- HTTPS/TLS, so tokens aren't sent in clear text on the Wi-Fi.
- Read receipts.
- End-to-end encryption.
- A native mobile app for comparison.
- Horizontal scaling (Redis adapter for Socket.IO).
- Image messages.

**Q14. Where in the code is …?** Be ready to open these quickly:
| Requirement | Location |
|---|---|
| Server listens on all interfaces | `server/config.js` (`HOST`), `server/app.js` `start()` |
| Duplicate detection | `server/db/messageRepository.js` `insertOnce` |
| Reconnect sync | `public/js/connection.js` `onConnect`; `socketHandlers.js` `SYNC` |
| Outbox / retransmit | `public/js/connection.js` `sendMessage`, `retransmitExpired` |
| Graceful disconnect | `socketHandlers.js` `socket.on('disconnect')`, try/catch in `onFrame` |
| CMP header / CRC | `shared/cmpProtocol.js` `encode` / `decode`; `shared/crc32.js` |
| Metrics | `server/stats.js`, `public/js/stats.js` |
| Password hashing | `server/services/authService.js` |
| Group creation | `server/services/conversationService.js` `createGroup`, `routes/api.js` |
