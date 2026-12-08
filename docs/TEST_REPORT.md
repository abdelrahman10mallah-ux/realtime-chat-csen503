# Test & Verification Report

This report separates what was **actually executed** from what was only **reviewed statically**, as requested.

**Environment used for verification:** Linux, Node.js v22.23.5 (built-in `node:sqlite`), Google Chrome (headless), 2-core Xeon 2.1 GHz.
**Not available during development:** real phones, a real Wi-Fi access point, Windows/macOS, and Safari. Those items must be checked by the team; see section 4.

## 1. Executed: automated tests (`npm test`): 23/23 passed

Real server process, temporary database, real Socket.IO clients over WebSocket/TCP on localhost, using both protocols.

| Suite | Test | Grading item | Result |
|---|---|---|---|
| network | 4 clients (2 JSON, 2 CMP) connect at once; each sees the full online list; stats show 4 connections | All clients connect; simultaneous connections | ✅ |
| network | PING with rtt recorded; 10 messages → counters, bytes, processing time, history, transport = websocket | Real-time metrics | ✅ |
| reliability | JSON → CMP and CMP → JSON DM, ids strictly increasing | Bi-directional exchange | ✅ |
| reliability | Same cid sent 3× → `dup:false,true,true`; recipient got 1 frame; DB has 1; `duplicatesSuppressed=2` | No duplication | ✅ |
| reliability | B offline; A sends 5; B reconnects + SYNC → exactly those 5, in order, in < 1 s | Instant sync on reconnect | ✅ |
| reliability | SEND, then drop before the ACK; reconnect; resend same cid → ACK; recipient has it once | No loss (lost ACK) | ✅ |
| reliability | 4 clients × 200 concurrent group messages → each receives 600 unique = 600 raw, in id order; DB = 800 | No loss + no dup under load | ✅ |
| reliability | Abruptly close one client's transport → others get PRESENCE offline and keep chatting; 0 handler errors | Graceful socket close | ✅ |
| reliability | 60 messages, page size 25 → 3 batches (`more` = true, true, false), all 60 delivered | Sync completeness | ✅ |
| protocols | Round-trip of all 12 types (18 samples, incl. Arabic/emoji/newlines) in both codecs; invalid encodes refused; malformed JSON rejected | Two protocols; encapsulation | ✅ |
| protocols | CMP header layout byte-exact (magic, version, type, length, CRC, TLV) | Custom protocol | ✅ |
| protocols | Corruption detection: BAD_MAGIC, BAD_VERSION, UNKNOWN_TYPE, BAD_LENGTH, BAD_CHECKSUM, short frame, text sent to CMP | Encapsulation | ✅ |
| protocols | TLV overrun, unknown tag, invalid UTF-8, wrong number size rejected even with a valid CRC | Encapsulation | ✅ |
| protocols | CMP smaller than JSON for every sample; CRC-32 check value `0xCBF43926` | Protocol comparison | ✅ |
| protocols | Server: invalid JSON → `BAD_FRAME`; bad CMP length → `BAD_LENGTH`; forged `MSG` → `FORBIDDEN_TYPE`; the connection keeps working | No encapsulation errors | ✅ |
| features | Group of 4 (mixed protocols): live `GROUP` notification; delivery to all; outsider gets `NOT_MEMBER` | Group chat | ✅ |
| features | Bad token refused at the handshake; DM to an unknown user → `UNKNOWN_USER`; writing into someone else's DM → `NOT_MEMBER` | Access control | ✅ |
| features | Register, duplicate username refused, wrong password refused; messages from a phone → full history on a 2nd device | Registration + persistent history | ✅ |

(Suites: network 2 tests, reliability 7, protocols 11, features 3 = 23.)

## 2. Executed: browser end-to-end (`npm run test:browser`): 32/32 passed

4 real Chrome instances at phone size (390×844, touch), against a real server process.

| Check | Result |
|---|---|
| 4 phones register via the UI and connect (2 JSON, 2 CMP) | ✅ |
| Presence dots show 3 online users | ✅ |
| Unread badge appears on the recipient without refresh | ✅ |
| DM JSON → CMP and CMP → JSON displayed | ✅ |
| Sender sees ✓ after the server ACK | ✅ |
| Group created by one phone appears live on all 4 | ✅ (×4) |
| Group chat log identical on all 4 phones (incl. Arabic + emoji) | ✅ (×4) |
| Typing indicator relayed | ✅ |
| **Server stopped** → offline banner shown | ✅ |
| 3 messages typed while the server is down → "3 queued", 🕓 icons, outbox saved in localStorage | ✅ (×3) |
| **Server restarted** → every phone has each queued message **exactly once** (6 messages total) | ✅ (×4) |
| Outbox empty after reconnect | ✅ |
| Recipient that closed the page gets the missed message when it reopens | ✅ |
| **Airplane mode** (browser offline) detected in < 3 s; messages in both directions delivered exactly once after going back online | ✅ (×2) |
| Dashboard shows 4 active connections and lists each phone | ✅ (×2) |
| Second device (desktop browser) logs in and gets the full group history from the DB | ✅ |
| Runtime protocol switch CMP → JSON keeps chatting | ✅ |
| Latency test: avg/p50/p95/max with 0 % loss | ✅ |
| No horizontal overflow at 390 px width | ✅ |

Screenshots from this run: `docs/screenshots/`.

## 3. Executed: performance benchmark (`npm run bench`)
All of M1–M4 ran to completion on loopback. Results are in `bench/results/results.md` and summarised in `docs/PERFORMANCE.md`.

## 4. Not executed here: the team must verify on real hardware

| Item | Why it was not executed | How to verify (≈ 10 min) |
|---|---|---|
| Phones connecting over a real Wi-Fi access point | No physical devices | Follow the README "Connecting the four phones". The dashboard must list 4 phone IPs |
| Windows / macOS firewall behaviour | Linux environment | Allow Node on Private networks; see the README troubleshooting table |
| Safari on iPhone (iOS) | Chrome only | Open the app on an iPhone; send, receive, use the group dialog, Airplane mode on/off |
| Wi-Fi near vs far metric (M5) | Needs a real AP and walking | Procedure and table in `docs/PERFORMANCE.md` |
| Screen lock / app in the background on phones | Needs real phones | Lock phone B, send from A, unlock B: messages appear right away (reconnect on `visibilitychange`) |
| `npm install` / `npm start` on Windows and macOS | Linux environment | Use **Node 22.13+** (current LTS). Every dependency is pure JavaScript and SQLite is built into Node, so nothing is compiled |

## 5. Reviewed statically (by reading code, not by a dedicated test)
- **XSS escaping**: every user string passes through `escapeHtml()` in `ui.js` before reaching `innerHTML`. The dashboard uses `esc()`.
- **SQL injection**: every query uses prepared statements with bound parameters.
- **Session expiry**: `verifyToken` deletes expired tokens. Expiry is set to 7 days, so it was not waited out in a test.
- **Graceful shutdown on Ctrl+C** (`SIGINT`): executed manually ("Server stopped cleanly." printed), but there is no automated test.

## 6. Bugs found and fixed during verification
| Found by | Problem | Fix |
|---|---|---|
| Browser test | A closed tab stayed "connected" until the heartbeat timeout (dashboard showed 5 connections) | `closeOnBeforeunload: true` in the client |
| Browser test | In Airplane mode the app needed about 15 s to notice it was offline | Close the transport on the browser `offline` event |
| Browser test | The latency test counted background PINGs (−2 % loss) | Probe PINGs are tagged with a unique timestamp fraction |
| Benchmark | CMP encode took 16.5 µs (a buffer allocation per frame) | Reusable scratch writer + `encodeInto`: 2.6 µs |
| Review | A sync could skip messages if a second disconnect happened mid-sync | `lastId` advances only after the sync completes (`synced` flag) |
| Review | `crypto.randomUUID()` is unavailable on `http://` LAN pages | Use `crypto.getRandomValues()` |
| `npm audit` | A vulnerable `ws` version nested in the test client | `overrides: { ws: ^8.22.3 }` → 0 vulnerabilities |
| Clean install from the ZIP | `better-sqlite3` v13 compiles C++ during `npm install` (needs Visual Studio Build Tools/Python on Windows) | Switched to Node's built-in `node:sqlite`: no native dependencies; tests, browser checks and benchmark rerun |
