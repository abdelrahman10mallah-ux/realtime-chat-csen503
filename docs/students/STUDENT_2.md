# Student 2: Transport Layer & Reliability

> **You own:** the long-lived connections between phones and the server, routing messages between them, and the guarantees **no loss, no duplication, instant sync after reconnecting, graceful disconnects**.
> **Grading items you defend first:**
> - simultaneous multiple connections;
> - bi-directional exchange;
> - instant synchronization on reconnect;
> - no message loss;
> - no message duplication;
> - the server gracefully handles closed sockets.

## 1. Responsibilities
- The server side of every Socket.IO connection: authenticate the handshake, register the socket, dispatch frames, route messages to recipients, and clean up on disconnect.
- The store-once logic (idempotent insert) and the "what did I miss" query.
- The client side of the connection: outbox, ACK tracking, retransmission, sync on reconnect, heartbeat/latency pings.
- Tests proving each guarantee, and the test client used by everyone (`tests/helpers.js`).

## 2. Your files

| File | What it does |
|---|---|
| `server/socket/socketHandlers.js` | Handshake middleware, `connection` / `frame` / `disconnect` handlers, `SEND` `SYNC` `PING` `TYPING`, `sendFrame`, `broadcast` |
| `server/socket/connectionManager.js` | `username → Set<socket>`; first/last-device detection for presence |
| `server/services/messageService.js` | `send()` = check membership + store once; `since()` = paged sync |
| `server/db/messageRepository.js` | SQL: `INSERT OR IGNORE`, lookup by cid, `since` query; `rowToMsg()` |
| `public/js/connection.js` | `ChatConnection`: reliable client (outbox, retransmit, SYNC, PING, latency test) |
| `tests/helpers.js` | Starts test servers; `TestClient` that speaks both protocols |
| `tests/reliability.test.js` | 7 tests: bidirectional, duplicates, offline sync, lost ACK, stress, abrupt drop, paging |

## 3. How your code works

### 3.1 Connection lifecycle (server, `socketHandlers.js`)
1. **Handshake**: `io.use((socket, next) => …)` runs **before** the connection is accepted.
   - It reads `socket.handshake.auth = { token, protocol }`.
   - `auth.verifyToken(token)` (S4) returns the username or `null`. If `null`, `next(new Error('AUTH_FAILED'))` makes the client receive `connect_error` and the socket never opens.
   - `getProtocol(protocol)` (S3) picks the codec.
   - It stores `socket.data.username` and `socket.data.protocol`.
2. **`io.on('connection')`**:
   - `connections.add(username, socket)` returns `true` if this is the user's **first** device. If so, it broadcasts `PRESENCE {user, online:true}` to everyone else.
   - It sends `ONLINE_LIST` to the new socket and calls `stats.onConnect` (S1).
   - It subscribes to `socket.on('frame', raw => onFrame(socket, raw))`.
3. **`onFrame`**, the single entry point for every incoming frame:
   - Record bytes (stats).
   - `codec.decode(raw)`. On a `ProtocolError`, reply `ERROR {code}` and **return** (the connection stays up).
   - Reject server-only types (`CLIENT_TYPES` check) → `ERROR FORBIDDEN_TYPE`.
   - Call `handlers[type](socket, data, startedAt)` **inside try/catch**. An unexpected exception becomes `ERROR SERVER_ERROR` for that client only, and the server keeps running.
4. **`disconnect`**: `connections.remove(username, socket)` returns `true` if it was the user's **last** device. If so, broadcast `PRESENCE online:false`. Then call `stats.onDisconnect`. Nothing else is touched, so other users are unaffected.

### 3.2 `SEND` handler: the heart of delivery
```js
const { msg, members, duplicate } = messages.send(username, data, socket.data.protocol);
sendFrame(socket, 'ACK', { cid, id: msg.id, conv, sts, dup: duplicate });
if (!duplicate) broadcast(connections.socketsOfUsers(members), 'MSG', msg, socket);
```
- `messages.send` (in `messageService.js`):
  1. `conversationService.resolveForSend(conv, sender)` (S4) checks membership and creates a DM on first use. If the sender is not allowed, it throws `NOT_MEMBER` / `UNKNOWN_USER`, which becomes `ERROR {cid}`.
  2. `messageRepo.insertOnce(...)` runs `INSERT OR IGNORE`. If `changes === 0`, the `(sender, client_msg_id)` pair already exists, so this is a **duplicate**. It looks up the original row and returns `duplicate: true`.
- **ACK**: goes only to the sending socket and carries the server id. A duplicate is re-ACKed with the *original* id, so the client can still clear its outbox.
- **Broadcast**: `MSG` goes to *all sockets of all members* (including the sender's *other* devices) except the sending socket. It is skipped entirely for duplicates, so recipients never see a message twice.
- `broadcast()` uses `createEncodeCache` (S3), so each message is encoded once per protocol, and each socket gets its own protocol's bytes.

### 3.3 `SYNC` handler and `since()`
```sql
SELECT m.* FROM messages m
JOIN conversation_members cm ON cm.conv_id = m.conv_id AND cm.username = ?
WHERE m.id > ? ORDER BY m.id LIMIT ?
```
- This returns every message in any conversation the user belongs to that is newer than `last`, oldest first, at most 500 at a time.
- `more = rows.length === limit` tells the client to ask again with the new `last`.

### 3.4 `ConnectionManager`
- `byUser: Map<string, Set<Socket>>`.
- `add` returns "first device?" and `remove` returns "last device?". `socketsOfUsers(usernames)` is a **generator** (`function*`), so routing doesn't build temporary arrays.
- Multi-device works for free: a message to "ahmed" reaches his phone *and* laptop.

### 3.5 Client: `ChatConnection` (`public/js/connection.js`)
- **Connect**: `io({ auth: {token, protocol}, reconnection: true, reconnectionDelay: 300, reconnectionDelayMax: 2000, closeOnBeforeunload: true })`.
  - Socket.IO reconnects automatically, using exponential backoff with these bounds.
  - It also reconnects immediately on the browser's `online` event and when the page becomes visible again (a phone was unlocked).
- **`onConnect()`**:
  1. `SYNC {last: store.lastId}` catches up on missed messages.
  2. `flushOutbox()` resends everything not yet ACKed, in timestamp order.
  3. `ping()`.
- **Outbox**:
  - `sendMessage(conv, body)` creates `{cid: randomId(), conv, body, ts}`, **saves it to localStorage first**, then `transmit()`s it if online.
  - `retransmitExpired()` runs every 1 s and resends entries whose last send is older than `ACK_TIMEOUT_MS = 4000`.
  - `ACK` → delete from the outbox. `ERROR {cid}` (a permanent rejection) → delete and mark as failed.
- `randomId()` uses `crypto.getRandomValues` (96 random bits). `crypto.randomUUID()` would fail on plain `http://` LAN pages, because it needs a secure context.
- **The `synced` flag and `lastId` rule** (an important subtlety):
  - Messages that arrive live *before* the reconnect sync has finished do **not** advance `lastId`.
  - Only the final `SYNC_BATCH` (`more=false`) sets `lastId = batch.last`. After that, live `MSG` and `ACK` frames advance it.
  - Why: suppose live message 20 arrives, `lastId` jumps to 20, then the connection drops again before batch 15–19 arrives. The next sync would ask for `id > 20` and **lose 15–19**. The rule makes that impossible.
- **Latency**: `PING {ts, rtt}` every 5 s; `PONG` echoes `ts`, so RTT = now − ts.
  - `latencyTest(50)` sends tagged probes (a unique fractional `ts`) and reports avg/p50/p95/max/loss.

### 3.6 Tests (`reliability.test.js`)
| Test | Guarantee proven |
|---|---|
| Bidirectional DM JSON ↔ CMP | Bi-directional + cross-protocol |
| Same cid sent 3× → `dup:false,true,true`, recipient got 1 frame, DB has 1 | No duplication |
| B offline, A sends 5, B reconnects + SYNC → exactly those 5, in order | Instant sync |
| Send, then drop before the ACK, reconnect, resend same cid → stored once | No loss + no dup |
| 4 clients × 200 concurrent messages → each receives 600 unique, 600 raw, in id order; DB = 800 | No loss/dup under load |
| `engine.close()` on one client → others get PRESENCE offline and keep chatting | Graceful handling |
| 60 messages with page size 25 → 3 batches | Paged sync |

## 4. Key functions, variables, libraries
- **Socket.IO server**: `io.use()` (middleware), `io.on('connection')`, `socket.on('frame')`, `socket.emit()`, `socket.data`, `socket.handshake.auth`, `'disconnect'` with reasons (`transport close`, `ping timeout`, `client namespace disconnect`).
- **Socket.IO client**: `io(opts)`, events `connect`, `disconnect`, `connect_error`; options `reconnection*`, `timeout`, `closeOnBeforeunload`.
- **node:sqlite** (Node's built-in SQLite): `stmt.run()` → `{changes, lastInsertRowid}`, `stmt.get()`, `stmt.all()`.
- **Your names**: `sendFrame`, `broadcast`, `sendError`, `handlers.{SEND,SYNC,PING,TYPING}`, `onFrame`, `ConnectionManager.{add,remove,socketsOfUsers,onlineUsers}`, `insertOnce`, `since`, `rowToMsg`, `ChatConnection.{connect,onConnect,onFrame,sendMessage,transmit,flushOutbox,retransmitExpired,ping,latencyTest,setProtocol}`, `ACK_TIMEOUT_MS`, `synced`, `outbox`.

## 5. How your code interacts with the rest
- **Uses S3**: `getProtocol()`, `createEncodeCache()`, `MessageTypes.CLIENT_TYPES` and the codecs (`encode`/`decode`).
- **Uses S4**: `auth.verifyToken()` at the handshake; `conversationService.resolveForSend()`, `.members()` and `.isMember()`; the DB tables.
- **Feeds S1**: every `stats.record*()` call; the RTT reports.
- **Used by S4's client**: `app.js` listens to your events (`message`, `ack`, `failed`, `presence`, `group`, `typing`, `status`, `rtt`, `outbox`). `store.js` provides `lastId` and `advanceLastId()`.
- **Used by S4's REST API**: `realtime.notifyGroup(group)` pushes `GROUP` to members; `realtime.isOnline()` marks users online in `/api/users`.

## 6. Networking concepts you must know
- **TCP**: connection-oriented and reliable *while the connection lives*. It provides a byte stream with ordering, retransmission, flow control and congestion control.
  - **TCP alone is not enough.** If the connection breaks, data in the kernel buffers or in flight is lost, and the sender's app doesn't know what arrived. That is why we add **application-level ACKs plus retransmission**, an end-to-end argument.
- **WebSocket** (RFC 6455): starts as an HTTP request (`Upgrade: websocket`) and then becomes a full-duplex, message-framed channel over the same TCP connection. The server can push at any time.
- **Socket.IO** on top of it adds:
  - a fallback to HTTP long-polling and an upgrade to WebSocket;
  - automatic reconnection with backoff;
  - heartbeats (`pingInterval` 10 s, `pingTimeout` 5 s);
  - namespaces;
  - binary attachments.
- **Heartbeat / keep-alive**: detects half-open connections, for example a phone that walked out of Wi-Fi range and never sent a FIN.
- **At-least-once + idempotency = effectively exactly-once**: the client retries until ACKed (at-least-once), and the server ignores repeats by cid (idempotent). The result is that each message is stored and delivered exactly once.
- **Sequence numbers**: the global id works like a TCP sequence number at the application level. It gives ordering and lets the receiver say "I have everything up to N" (a **cumulative ACK**, like TCP's ACK number) via `SYNC {last}`.
- **Store-and-forward**: the server stores messages for offline recipients, like an email server.
- **Graceful vs abrupt close**:
  - Graceful: a WebSocket close frame and a TCP FIN.
  - Abrupt: RST, or silence detected by the heartbeat.
  - We handle both the same way, by per-socket cleanup.

## 7. Why it was designed this way
- **Client-generated cid** instead of server-only ids: the client knows the id *before* sending, so a retransmission is recognisable even if the first ACK was lost.
- **Persist before ACK**: once the client sees the ACK, the message survives a server crash.
- **Global monotonic id** (SQLite AUTOINCREMENT) plus a single-threaded synchronous insert: no races, a total order, and a trivial "since" query. Vector clocks or per-conversation counters were unnecessary for one server.
- **Pull-based sync on reconnect** (`SYNC {last}`) instead of a server-side "pending per user" queue: it is stateless on the server, works for any number of devices per user, and also restores history on a brand-new device (`last = 0`).
- **One `frame` event for all types**: the *application protocol* (S3) defines types, not Socket.IO event names. That keeps the protocol independent of the transport library.
- **Outbox in localStorage**: messages typed while offline survive the browser closing the tab.

## 8–9. Oral-defense questions with model answers

**Q1. TCP is already reliable. Why do you need ACKs and retransmission?**
TCP guarantees delivery only while the connection is alive, and only up to the receiver's kernel buffer. If Wi-Fi drops, the TCP connection dies and the app can't tell which messages the server processed. Our ACK is sent only after the message is saved in SQLite, so an ACK means "durably stored". With no ACK, the outbox retransmits after reconnecting. This is the end-to-end argument: reliability must be checked at the endpoints, by the application.

**Q2. Retransmission can create duplicates. How do you prevent them?**
Every message has a client-generated `cid` that is reused on every retry. The messages table has `UNIQUE(sender, client_msg_id)`, and we use `INSERT OR IGNORE`. A retry changes 0 rows, so we detect the duplicate, re-ACK it with the original id and `dup:true`, and **don't broadcast it again**. On top of that, the client store ignores any server id it already has. Our test sends the same cid 3 times: 1 row in the DB, 1 frame at the recipient, and `duplicatesSuppressed = 2`.

**Q3. Phone B was offline. How does it get the messages it missed, without a refresh?**
On every (re)connect, `onConnect()` automatically sends `SYNC {last: highest id B has}`. The server returns every message with a larger id in B's conversations, in order and paged by 500. Socket.IO reconnects by itself, and we also force a reconnect on the `online` and `visibilitychange` events, so it happens the moment the phone is back.

**Q4. What if the ACK is lost: the server stored the message, but the client never heard?**
The client still has the message in its outbox. After 4 s, or on reconnect, it resends the same cid. The server finds the existing row and re-ACKs with the same id. The client clears the outbox, and recipients got the message only once, from the first broadcast. This is exactly the "No loss" test.

**Q5. How do you support many simultaneous clients?**
Node.js has a non-blocking event loop: one thread handles thousands of sockets, because I/O doesn't block. `ConnectionManager` keeps `username → Set<socket>`, so routing a message means iterating the members' sockets. We tested 48 clients in one group and 4 clients sending 200 messages each concurrently.

**Q6. What happens when one phone's socket closes abruptly?**
- If the phone closed cleanly, the `disconnect` event fires at once. If it vanished (Wi-Fi lost), the heartbeat (ping every 10 s, 5 s timeout) fires it instead.
- We remove only that socket from the map, and broadcast "offline" if it was the user's last device.
- Every handler is wrapped in try/catch and `broadcast` skips disconnected sockets, so no exception reaches other connections. The test kills one client's transport and verifies the other two keep chatting.

**Q7. How is message order guaranteed?**
SQLite assigns a global AUTOINCREMENT id. `node:sqlite` is synchronous and Node runs our code on one thread, so insert-then-broadcast happens atomically per message: ids are assigned in exactly the order messages are broadcast. A single WebSocket (TCP) preserves order, and clients sort by id.

**Q8. Explain the `synced` flag.**
After reconnecting, live messages can arrive before the sync batch. If we advanced `lastId` on a live message (e.g. to 20) and then disconnected again before receiving batch 15–19, the next sync would ask for `id > 20` and lose 15–19. So `lastId` advances only from the final sync batch, and afterwards from live messages. Every id ≤ `lastId` is then guaranteed to be present.

**Q9. Why is the ACK sent only to the sending socket, but MSG to the sender's other sockets?**
The ACK is for the outbox of the device that sent the message. The sender's laptop also needs the message in its chat log, so it gets a `MSG` like any recipient.

**Q10. What does `INSERT OR IGNORE` return, and how do you use it?**
`stmt.run()` returns `{changes, lastInsertRowid}`. `changes === 1` means a new row, and we read it back by `lastInsertRowid`. `changes === 0` means the unique constraint ignored it, so we fetch the existing row by `(sender, client_msg_id)`.

**Q11. Polling vs WebSocket: which do you use, and why?**
Socket.IO starts with HTTP long-polling (which works everywhere) and upgrades to WebSocket. The dashboard's Transport column shows `websocket`. WebSocket lets the server push instantly over one persistent TCP connection, without the overhead of a new HTTP request per message.

**Q12. How do you test "no message loss"?**
- 4 clients send 200 messages each, concurrently, into a group.
- Each client must receive exactly 600 unique messages, as 600 raw frames, in id order, and a full sync must return all 800.
- A headless-browser test stops the server while a phone has 3 queued messages and restarts it. All 4 phones then show each message exactly once.

**Q13. What happens if the user sends while offline?**
The message is saved in the localStorage outbox, shown with a 🕓 icon, and the "N queued" pill is shown. On reconnect, `flushOutbox()` sends everything in order. ACKs turn 🕓 into ✓.

**Q14. What does `socket.handshake.auth` contain, and why authenticate there?**
It contains `{token, protocol}`. Rejecting in `io.use` means an unauthenticated socket never enters the `connection` handler, never appears in the map and never receives a message.

## Try it yourself
1. In `messageRepository.js`, change `INSERT OR IGNORE` to `INSERT` and run `npm test`. The duplicate test fails with a UNIQUE constraint error. Undo it.
2. Set `ACK_TIMEOUT_MS = 50` in `connection.js` and watch `duplicatesSuppressed` rise on the dashboard while chatting. The protection works.
3. On a phone: Airplane mode → send 3 messages (🕓) → Airplane off. Watch them turn ✓ and appear on the other phone.
