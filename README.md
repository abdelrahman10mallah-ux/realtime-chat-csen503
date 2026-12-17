# Relay: Real-Time Client-Server Messaging System

**CSEN 503 · Winter 2026 · Instructor: Amr Saber**

Relay is a real-time chat application. **One laptop runs the server**, and **each team member's phone is a client** on the same Wi-Fi network: phones simply open a web page, with no app install.

It supports two application-layer protocols, a text one (**JSON**) and our own binary design (**CMP**), plus guaranteed delivery with no loss and no duplicates, instant sync after being offline, user accounts with persistent history, group chats, and a live server-monitoring dashboard.

| Team member | Area | Guide |
|---|---|---|
| *Student 1: Abdelrahman Effat, 64-6731* | Network/link layer, server bootstrap, monitoring, performance | [docs/students/STUDENT_1.md](docs/students/STUDENT_1.md) |
| *Student 2: Maamoun Ahmed, 64-7634* | Transport layer & reliability (no loss / no duplicates / sync) | [docs/students/STUDENT_2.md](docs/students/STUDENT_2.md) |
| *Student 3: Abdelrahman El Mallah, 64-6677* | Application-layer protocols (JSON + custom CMP) & chat UI rendering | [docs/students/STUDENT_3.md](docs/students/STUDENT_3.md) |
| *Student 4: Abdullah Hesham Mohamed Tolba, 64-7785* | Additional features: accounts + database, group chat, client app | docs/DESIGN.md section 5 |

<p align="center">
  <img src="docs/screenshots/mobile-list.png" width="200" alt="Conversation list" />
  <img src="docs/screenshots/mobile-group.png" width="200" alt="Group chat" />
  <img src="docs/screenshots/mobile-offline-queue.png" width="200" alt="Offline queue" />
</p>

---

## Contents
1. [Features](#features) · 2. [Quick start](#quick-start) · 3. [Connecting the phones](#connecting-the-four-phones-over-wi-fi) · 4. [Architecture](#architecture) · 5. [Protocols](#application-layer-protocols) · 6. [Reliability](#reliability-no-loss-no-duplication-instant-sync) · 7. [Project structure](#project-structure) · 8. [Testing](#testing) · 9. [Performance](#performance) · 10. [Documentation index](#documentation-index)

---

## Features

**Core requirements (grading checklist)**
- ✅ All phones connect to the laptop server over the local Wi-Fi network.
- ✅ Multiple simultaneous connections, including several devices per user.
- ✅ Bi-directional real-time messaging between all connected clients.
- ✅ **Instant synchronization after reconnecting** from offline mode, with no manual refresh.
- ✅ **No message loss**: persistent outbox, ACKs, retransmission, and storage before ACK.
- ✅ **No message duplication**: client message ids, a `UNIQUE` database constraint, and client-side de-duplication.
- ✅ Correct encapsulation: strict schema validation, and CMP frames protected by length and CRC-32 checks.
- ✅ Responsive, mobile-first UI with **separate chat logs** per person and per group.
- ✅ Modular, commented codebase with 23 automated tests.
- ✅ **Server metrics** at `/stats.html`:
  - connections, messages/s, bytes/s;
  - processing time;
  - per-protocol traffic;
  - per-client IP, transport and RTT;
  - an event log.
- ✅ Graceful handling of closed sockets: one phone dropping never affects the others.
- ✅ **Two application-layer protocols**: JSON Envelope (text) and **CMP**, our custom binary protocol. Clients can switch between them live.

**Two additional functionalities**
1. **User registration + persistent database storage**: scrypt-hashed passwords and session tokens. Full message history is kept in SQLite and appears on any device after login.
2. **Group chat**: named groups of 2–50 members, created live and delivered to every member's devices.

**Extras**: presence (online dots), a typing indicator, delivery status (🕓 pending → ✓ stored), unread badges, a one-tap Wi-Fi latency test, and Arabic/emoji support.

---

## Quick start

### Requirements
- **Node.js 22.13 or newer** (the current **LTS** from <https://nodejs.org> is fine). Check with `node -v`. The database is Node's **built-in SQLite** (`node:sqlite`), so there is nothing to compile and no database to install.
- Git / GitHub Desktop, and VS Code (recommended).

### Install and run
```bash
# 1. Get the code (or clone it with GitHub Desktop)
git clone https://github.com/abdelrahman10mallah-ux/realtime-chat-csen503.git
cd realtime-chat-csen503

# 2. Install dependencies (express, socket.io)
npm install

# 3. Start the server
npm start
```

The terminal prints the URLs to use:
```
==============================================================
  CSEN 503 Real-Time Messaging Server is running
==============================================================
  On this laptop : http://localhost:3000
  On phones (Wi-Fi   ): http://192.168.1.23:3000
  Server dashboard: http://192.168.1.23:3000/stats.html
==============================================================
```

### Other commands
| Command | What it does |
|---|---|
| `npm start` | Start the server |
| `npm run dev` | Start and auto-restart on code changes (development) |
| `npm test` | Run all 23 automated tests (they use a temporary database, so your data is safe) |
| `npm run test:browser` | Optional: 32 checks with 4 headless-Chrome "phones" (needs Chrome installed) |
| `npm run bench` | Run the performance evaluation and write `bench/results/results.md` |
| `npm run bench -- --quick` | Faster, smaller benchmark run |
| `npm run reset-db` | Delete the database (all users and messages). Stop the server first. |

Configuration is optional: copy `.env.example` to `.env` to change the port or other settings.

---

## Connecting the four phones over Wi-Fi

1. **Put the laptop and all 4 phones on the same Wi-Fi network.**
2. Run `npm start` on the laptop and note the `http://192.168.x.x:3000` address it prints.
3. On each phone, open **Chrome or Safari** and type that address exactly, including `http://` and `:3000`.
4. Each member taps **Create account**, choosing a username and a protocol (JSON or CMP).
5. Open `http://<laptop-ip>:3000/stats.html` on the laptop to watch all 4 phones connect.

**If a phone cannot open the page:**

| Problem | Fix |
|---|---|
| **Windows Firewall** blocks it | When Windows asks "Allow Node.js to communicate?", tick **Private networks** and click Allow. Also make sure the Wi-Fi network profile is **Private** (Settings → Network → Wi-Fi → your network). As a last resort, open PowerShell as Administrator and run: `netsh advfirewall firewall add rule name="CSEN503 Chat" dir=in action=allow protocol=TCP localport=3000` |
| **macOS firewall** | System Settings → Network → Firewall → allow incoming connections for `node`. |
| **University / public Wi-Fi** blocks device-to-device traffic ("client isolation") | Use a **phone hotspot**: turn on the hotspot on one phone, then connect the laptop *and the other phones* to it. Restart `npm start` to see the new IP. |
| Wrong IP shown (VPN, Ethernet, virtual adapters) | Use the address of your Wi-Fi adapter. Windows: run `ipconfig` and find "Wireless LAN adapter Wi-Fi → IPv4 Address". macOS: `ipconfig getifaddr en0`. |
| "Port 3000 is already in use" | Close the other server, or set `PORT=3001` in `.env`. |
| Phone used a different server before | Log out and back in. The app detects a reset database automatically. |

---

## Architecture

```
            Phones (browser: HTML/CSS/JS)                                  Laptop (Node.js server)
 ┌────────────────────────────────────────────┐            ┌──────────────────────────────────────────────────┐
 │ app.js  ─ controller (login, state)        │  HTTP/JSON │ routes/api.js   register · login · groups · stats│
 │ ui.js   ─ rendering                        │◄──────────►│ services/       auth · conversations · messages  │
 │ store.js─ chat logs + dedup (localStorage) │            │ db/             SQLite: users, sessions,         │
 │ connection.js ─ outbox · ACK · retransmit  │ WebSocket  │                 conversations, members, messages │
 │               · SYNC on reconnect · PING   │◄══════════►│ socket/         socketHandlers · ConnectionMgr   │
 │ shared/ jsonProtocol · cmpProtocol · crc32 │ (Socket.IO)│ protocols/ + shared/   same codec files          │
 └────────────────────────────────────────────┘            │ stats.js ──► /monitor namespace ──► stats.html   │
                                                           └──────────────────────────────────────────────────┘
```

**How a message travels:**
1. Mona types "hi" to Ahmed. `connection.js` puts it in the **outbox** with a random `cid` and encodes `SEND` using her protocol (say CMP).
2. Socket.IO sends the frame over the WebSocket, which runs on TCP/IP over Wi-Fi.
3. The server's `socketHandlers.onFrame` decodes it with **Mona's codec** and checks the schema.
4. `messageService.send` checks that Mona belongs to `dm:ahmed:mona` and **inserts the message once** (`UNIQUE(sender, cid)`), which gives it global id 57.
5. The server sends Mona an `ACK {cid, id:57}`, which clears her outbox (🕓 → ✓).
6. The server encodes `MSG` with **Ahmed's codec** (say JSON) and sends it to every socket Ahmed has open.
7. Ahmed's `store.js` ignores the message if id 57 is already known (no duplicates); otherwise it shows it.
8. If Ahmed was offline, his phone sends `SYNC {last: 56}` on reconnect and receives message 57 from the database.

---

## Application-layer protocols

Both protocols carry the same 12 logical message types (`SEND, SYNC, PING, TYPING, ACK, MSG, SYNC_BATCH, PONG, PRESENCE, ONLINE_LIST, GROUP, ERROR`), validated against one shared schema. The full specification is in [docs/PROTOCOLS.md](docs/PROTOCOLS.md).

**Protocol 1: JSON Envelope** (text)
```json
{"v":1,"type":"SEND","data":{"cid":"9f1c2a…","conv":"dm:ahmed:mona","body":"Hi","ts":1764600000000}}
```

**Protocol 2: CMP, the Compact Messaging Protocol** (our custom binary protocol)
```
| 'C' 'M' | ver=1 | type | payload length (u32) | CRC-32 (u32) | TLV: tag(u8) len(u16) value … |
```

| | JSON | CMP |
|---|---|---|
| SEND, 5-character text | 120 bytes | **74 bytes (−38 %)** |
| MSG, 50-character text | 211 bytes | **149 bytes (−29 %)** |
| CPU per encode/decode | ~1.2 µs | ~2.5 µs |
| Corruption detection | JSON syntax | **CRC-32, length, magic, version, TLV bounds** |

The server **translates between protocols**, so JSON and CMP phones chat together normally.

---

## Reliability: no loss, no duplication, instant sync

| Guarantee | Mechanism | Code |
|---|---|---|
| No loss when sending | Persistent **outbox** (localStorage) and retransmit until ACK (4 s timeout and on reconnect) | `public/js/connection.js` |
| No loss in the server | Message **written to SQLite before the ACK** | `server/services/messageService.js` |
| No loss for offline receivers | On every reconnect: `SYNC {last}` → every message with `id > last` (paged, 500 at a time) | `socketHandlers.SYNC`, `messageRepository.since` |
| No duplicates in the database | `UNIQUE(sender, client_msg_id)` + `INSERT OR IGNORE`; duplicates are re-ACKed with `dup:true` and **not** re-broadcast | `server/db/messageRepository.js` |
| No duplicates on screen | The client keeps a set of server ids it already has | `public/js/store.js` |
| Ordering | Global `AUTOINCREMENT` id. `lastId` only advances after the sync completes, so no gaps are possible | `connection.js`, `store.js` |
| Graceful disconnects | Per-socket cleanup, `try/catch` around every handler, heartbeat (10 s / 5 s) | `server/socket/socketHandlers.js` |

---

## Project structure

```
realtime-chat-csen503/
├── server/                      Node.js backend
│   ├── index.js                 Entry point: start, print LAN URLs, graceful shutdown        [S1]
│   ├── app.js                   Wires Express + Socket.IO + DB + stats together               [S1]
│   ├── config.js                Settings (env vars / .env)                                    [S1]
│   ├── network.js               LAN IPv4 discovery, startup banner                            [S1]
│   ├── stats.js                 Real-time metrics collector                                   [S1]
│   ├── socket/
│   │   ├── socketHandlers.js    Handshake auth, frame dispatch, SEND/SYNC/PING, disconnects   [S2]
│   │   └── connectionManager.js username → sockets map, presence                              [S2]
│   ├── services/
│   │   ├── messageService.js    Store-once + sync logic                                       [S2]
│   │   ├── authService.js       Registration, login, scrypt, tokens                           [S4]
│   │   └── conversationService.js  DMs, groups, membership checks                             [S4]
│   ├── db/
│   │   ├── database.js          SQLite connection + schema                                    [S4]
│   │   ├── messageRepository.js Message SQL (INSERT OR IGNORE, since)                         [S2]
│   │   ├── userRepository.js    User + session SQL                                            [S4]
│   │   └── conversationRepository.js  Conversation + member SQL                               [S4]
│   ├── protocols/index.js       Protocol registry, negotiation, encode cache                  [S3]
│   └── routes/api.js            REST API                                                      [S4]
├── shared/                      Runs on BOTH server and browser (UMD modules)
│   ├── messageTypes.js          Message types, fields, schema validation                      [S3]
│   ├── jsonProtocol.js          Protocol 1: JSON Envelope                                     [S3]
│   ├── cmpProtocol.js           Protocol 2: CMP binary (custom)                               [S3]
│   └── crc32.js                 CRC-32 checksum                                               [S3]
├── public/                      Browser client (served by Express)
│   ├── index.html               App markup                                                    [S4]
│   ├── stats.html               Monitoring dashboard                                          [S1]
│   ├── css/style.css            Responsive mobile-first styles                                [S3]
│   ├── css/stats.css            Dashboard styles                                              [S1]
│   └── js/
│       ├── app.js               Controller: login, state, events                              [S4]
│       ├── api.js               REST client                                                   [S4]
│       ├── store.js             Chat logs, dedup, local cache                                 [S4]
│       ├── connection.js        Reliable connection: outbox, ACK, retransmit, sync, ping      [S2]
│       ├── ui.js                Rendering helpers                                             [S3]
│       └── stats.js             Dashboard logic + chart                                       [S1]
├── tests/                       node:test suites (real server, real sockets)
│   ├── helpers.js               Test server + protocol-speaking test client                   [S2]
│   ├── network.test.js          Connections + metrics                                         [S1]
│   ├── reliability.test.js      Loss / duplication / sync / graceful disconnect               [S2]
│   ├── protocols.test.js        Codec unit tests + encapsulation                              [S3]
│   ├── features.test.js         Accounts, history, groups, access control                     [S4]
│   └── e2e/browser.e2e.js       Optional: 4 Chrome "phones", server restart, airplane mode      [S1]
├── bench/run.js                 Performance evaluation → bench/results/                       [S1]
├── docs/                        Design PDF, protocol spec, performance, team & defense guides
├── .env.example · .gitignore · package.json
```

---

## Testing

```bash
npm test
```
**23 tests, all passing.** They start a real server on a random port with a temporary database and connect real Socket.IO clients that use both protocols. What is covered:
- 4 simultaneous mixed-protocol clients;
- bidirectional chat across protocols;
- a duplicate SEND stored once;
- offline → reconnect sync;
- a lost ACK → resend stored once;
- **4 × 200 concurrent messages with zero loss and zero duplicates**;
- an abrupt client drop isolated from the others;
- malformed or forged frames rejected without disconnecting;
- auth and membership checks;
- 60-message paged sync;
- live metrics;
- every CMP corruption case (magic, version, type, length, CRC, TLV, UTF-8).

`npm run test:browser` additionally drives **4 headless-Chrome phones**: it stops the server while one has queued messages, restarts it, and checks exactly-once delivery on all 4 (32 checks).

What was executed versus reviewed only: [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

---

## Performance

```bash
npm run bench
```
Summary (loopback; full tables and the Wi-Fi near/far procedure are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md)):

| Metric | Result |
|---|---|
| M1 Latency (1000 msgs) | JSON 0.26 ms mean · CMP 0.36 ms mean (p95 ≤ 0.6 ms) |
| M2 Protocol comparison | CMP **29–43 % smaller** frames; JSON about 2× cheaper on CPU |
| M3 Scalability | Fan-out 0.18 ms (2 clients) → 1.64 ms (48 clients); about 57k deliveries/s |
| M4 Feature comparison | Group (3 recipients) 0.20 ms vs DM 0.16 ms; 1000-message DB sync in 5.6 ms |
| M5 Wi-Fi near vs far | Measured live with the phones' latency test (tap the RTT pill) |

---

## Documentation index

| Document | Purpose |
|---|---|
| [docs/DESIGN.pdf](docs/DESIGN.pdf) / [DESIGN.md](docs/DESIGN.md) | **3-page design document** (print one copy for the TA) |
| [docs/PROTOCOLS.md](docs/PROTOCOLS.md) | Full specification of both protocols |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | Method, measured results, Wi-Fi measurement template |
| [docs/TEST_REPORT.md](docs/TEST_REPORT.md) | Verification results: executed vs static review |
| [docs/SYSTEM_OVERVIEW.md](docs/SYSTEM_OVERVIEW.md) | What **every** member must understand + shared defense questions |
| [docs/students/](docs/students/) | One study guide per member: their code, concepts, defense Q&A |
| [docs/TEAM_GUIDE.md](docs/TEAM_GUIDE.md) | Work division, GitHub setup, branches, commits, merging |
| [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) | 5-minute live demo script + pre-demo checklist |
| [docs/SUBMISSION_CHECKLIST.md](docs/SUBMISSION_CHECKLIST.md) | Every grading item mapped to evidence |

### Use of AI tools
An LLM was used to help generate code and documentation, as the course allows. The team reviewed, ran, tested and is responsible for every component, and each member can explain and modify their part (see `docs/students/`).
