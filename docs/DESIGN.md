# Relay: Real-Time Client-Server Messaging System
**CSEN 503 · Winter 2026 · Instructor: Amr Saber** · Team: *Student 1: Abdelrahman Effat, 64-6731* · *Student 2: Maamoun Ahmed, 64-7634* · *Student 3: Abdelrahman El Mallah, 64-6677* · *Student 4: Abdullah Hesham Mohamed Tolba, 64-7785*
Repository: https://github.com/abdelrahman10mallah-ux/realtime-chat-csen503 · Stack: Node.js 22+, Express, Socket.IO 4, SQLite (built-in `node:sqlite`), HTML/CSS/JS

## 1. Architecture overview
- **One laptop = server**: an HTTP server that also hosts the WebSocket endpoint (Socket.IO). **Four phones = clients**: a mobile web app in the browser, with nothing to install.
- Request/response tasks (register, login, group creation, lists) use the **REST API over HTTP**. Chat traffic uses one persistent **Socket.IO/WebSocket connection** per device.
- **Layered server modules**: `routes/` (HTTP) → `socket/` (connections) → `services/` (rules) → `db/` (SQL). The protocol codecs live in `shared/` and are **the same files on the server and in the browser**.
- **SQLite** stores users, sessions, conversations, members and every message. Message ids come from `AUTOINCREMENT`, so every message gets a global, **strictly increasing** id.

## 2. Network & link layer
- The laptop and phones join the **same Wi-Fi network (802.11)**. The access point bridges frames between devices, and every device gets a private IPv4 address via DHCP (e.g. `192.168.1.x/24`).
- The server listens on **`0.0.0.0:3000`** (all interfaces). At startup `network.js` reads `os.networkInterfaces()` and prints the exact `http://<LAN-IP>:3000` URL to open on each phone.
- **Discovery**: phones need the laptop's IP. The server prints it, and the dashboard shows each phone's IP and RTT.
- **Pitfalls handled in the docs**: the OS firewall must allow inbound TCP 3000 (a "Private" network profile on Windows). Campus Wi-Fi often has *client isolation*, so the fallback is a phone hotspot.

## 3. Transport layer
- **TCP via WebSocket**: Socket.IO first performs an HTTP handshake, then upgrades to a WebSocket. That is one long-lived, full-duplex TCP connection per phone, so the server **pushes** messages instantly, with no polling and no refresh. It falls back to HTTP long-polling if WebSockets are blocked.
- **Multiple simultaneous clients**: Node's event loop serves every socket on one thread. `ConnectionManager` maps each `username → Set<socket>`, which also supports several devices per user.
- **Heartbeat**: Socket.IO pings every 10 s with a 5 s timeout, so a phone that vanished (Wi-Fi lost) is detected and cleaned up.
- **Graceful disconnection**:
  - On `disconnect`, only that socket is removed and `PRESENCE offline` is broadcast when the user's last device leaves.
  - Every frame handler runs inside `try/catch`, so a bad frame or bug affects only the sender. Tests verify that the other clients keep chatting.
- **No message loss**:
  1. The client puts each message in a **persistent outbox** (localStorage) before sending.
  2. The server **writes to SQLite before ACKing**.
  3. With no ACK within 4 s, or after a reconnect, the client retransmits.
  4. On every reconnect the client sends `SYNC{last}` and receives every message with `id > last` (paged, 500 per batch). This makes the *instant synchronization after offline mode* work.
- **No duplication**:
  1. Each message carries a random **client id (cid)** that is reused on retransmission.
  2. `UNIQUE(sender, client_msg_id)` + `INSERT OR IGNORE` means a duplicate is stored and broadcast **zero** extra times. It is re-ACKed with `dup:true`.
  3. Clients also drop any server `id` they already have.
- **Ordering**: messages are delivered and sorted by their global id. A careful rule (`lastId` advances only after sync completes) closes the gap where a second disconnect during a sync could skip messages.

## 4. Application layer: two protocols (+ HTTP/REST for management)
- Both protocols carry the **same logical messages** `{type, data}`, with 12 types: `SEND, SYNC, PING, TYPING, ACK, MSG, SYNC_BATCH, PONG, PRESENCE, ONLINE_LIST, GROUP, ERROR`. One **shared schema validator** rejects missing, extra or ill-typed fields.
- **Protocol 1: JSON Envelope (text).** `{"v":1,"type":"SEND","data":{…}}`: readable and easy to debug, but field names are repeated in every frame.
- **Protocol 2: CMP, the Compact Messaging Protocol (custom binary).** Frame layout:

  `| 'C' 'M' | ver | type | payload length u32 | CRC-32 u32 | TLV fields… |`

  Each TLV field is `tag u8 | length u16 | value`.
  - Value kinds: strings are UTF-8, numbers are float64, booleans are 1 byte; lists repeat their tag.
  - The decoder validates the magic bytes, version, length, **CRC-32**, TLV bounds, known tags and UTF-8, then the schema. Each failure has its own error code (e.g. `BAD_CHECKSUM`).
- **Negotiation & translation**: the client picks a protocol in the handshake (`auth.protocol`) and can switch live. The server keeps a codec per socket and **re-encodes for each recipient**, so JSON and CMP phones chat together. An encode cache encodes each broadcast only once per protocol.
- **Encapsulation**: CMP and JSON frames → Socket.IO packet → WebSocket frame (binary/text) → TCP segment → IP packet → 802.11 frame.
- **Security basics**:
  - Clients may only send `SEND/SYNC/PING/TYPING`, so a forged `MSG` is rejected.
  - Membership is checked on every `SEND`.
  - All text is HTML-escaped in the UI (XSS protection).

## 5. Additional functionality
- **Feature 1: user registration, login and persistent database storage.**
  - Passwords are stored as **scrypt** hashes with a per-user salt and compared with `timingSafeEqual`. Login returns a random 256-bit session token, used by the REST calls and the socket handshake.
  - All messages are kept in SQLite (WAL mode), so the **full history appears on any device** after login, even after a server restart.
  - A `serverId` lets clients discard stale caches when the database is reset.
  - **Known limits:** traffic is plain HTTP, so passwords and tokens are not encrypted on Wi-Fi. Passwords need only 4 characters, there is no password reset, and the login token is kept in the browser's localStorage.
- **Feature 2: group chat.**
  - Any user creates a named group (2–50 members), in a single SQL transaction.
  - Members are notified live (`GROUP` frame), and messages fan out to every member's devices.
  - Separate chat logs: each DM (`dm:a:b`) and each group (`g:…`) is its own conversation with its own unread badge.
  - **Known limits:** members are fixed when the group is created. You cannot add, remove, or leave members, and you cannot delete a group.
- **Extras:** presence (online dots), ✓ (stored) / clock (pending) delivery status, and a live protocol switch.
- **Other team additions:** a typing indicator (Student 2), a one-tap latency test (tap the RTT pill), and a monitoring dashboard (`/stats.html`, Student 1).

## 6. Performance evaluation (full method and tables: `docs/PERFORMANCE.md`)
| Metric | Result (loopback, `npm run bench`) |
|---|---|
| **M1 Latency** (1000 msgs) | JSON mean 0.26 ms / p95 0.38 ms · CMP mean 0.36 ms / p95 0.60 ms. Software cost is < 1 ms, so Wi-Fi dominates. |
| **M2 Protocol comparison** | CMP frames are **29–43 % smaller** (MSG with 50 chars: 149 B vs 211 B) but use about 2× the CPU (2.5 µs vs 1.2 µs, because JSON is native). Burst: 7.7k vs 9.4k msg/s. |
| **M3 Scalability** | Fan-out latency 0.18 ms (2 clients) → 1.64 ms (48 clients). Deliveries level off at about 57k/s on one Node thread. |
| **M4a Group vs DM** (feature 2) | 3-recipient group mean 0.20 ms vs DM 0.16 ms: fan-out costs about 0.02 ms per extra recipient. |
| **M4b DB history sync** (feature 1) | 1000 missed messages delivered in 5.6 ms (JSON, 182 KB) / 9.0 ms (CMP, 142 KB), 100 % complete. |
| **M4c Persistence cost** | SQLite file 0.092 ms vs in-memory 0.051 ms processing per message, for full durability. |
| **M5 Wi-Fi near vs far** (phone RTT test, 50 pings each, real Wi-Fi) | Near the laptop: avg 45 ms, p50 27 ms, p95 116 ms, max 206 ms, loss 0 %. Far (another room): avg 160.3 ms, p50 96 ms, p95 620 ms, max 822 ms, loss 0 %. Distance increases latency and jitter, with no packet loss. |

## 7. Verification
- **23 automated tests** (`npm test`) on real sockets, mapped to the grading items:
  - 4 simultaneous clients with mixed protocols;
  - bidirectional chat across protocols;
  - a duplicate SEND stored once;
  - offline → reconnect sync;
  - ACK lost → resend stored once;
  - 4×200 concurrent messages with zero loss or duplication;
  - an abrupt drop isolated from the other clients;
  - malformed frames rejected;
  - auth and membership checks;
  - paged sync;
  - live metrics.
- **32 headless-Chrome checks at phone size (390 px)**, including a **server restart with 3 queued messages** and **Airplane mode**: every message was delivered exactly once to all 4 phones.
