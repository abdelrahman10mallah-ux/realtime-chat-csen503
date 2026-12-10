# Student 1: Network & Link Layer, Server Core, Monitoring, Performance

> **You own:** how the server starts and becomes reachable on Wi-Fi, how all modules are wired together, the real-time statistics and dashboard, and the performance evaluation.
> **Grading items you defend first:** "All clients successfully connect to the server", "Server provides real-time metrics and statistics", and the 3 performance metrics plus the feature comparison.

## 1. Responsibilities
- Make the server reachable from every phone on the LAN: listen on all interfaces, discover and print the laptop's IP, and handle firewall and Wi-Fi pitfalls.
- Bootstrap the application: configuration, creating every module in the right order, and clean startup and shutdown.
- Collect live metrics and push them to a dashboard every second.
- Run, interpret and report the performance evaluation (latency, protocol comparison, scalability, feature comparisons, Wi-Fi near vs far).

## 2. Your files

| File | What it does |
|---|---|
| `server/index.js` | Entry point (`npm start`): creates the server, starts it, prints LAN URLs, handles Ctrl+C |
| `server/app.js` | `createServer(config)`: builds the DB, services, Express, Socket.IO, routes, the `/monitor` namespace and timers |
| `server/config.js` | Reads settings from environment variables / `.env` with defaults |
| `server/network.js` | `getLanAddresses()`, `printBanner()`: link/network-layer discovery |
| `server/stats.js` | `StatsCollector`: counters → per-second rates, history, percentiles, client list |
| `public/stats.html`, `public/js/stats.js`, `public/css/stats.css` | Live monitoring dashboard |
| `tests/network.test.js` | Test: 4 simultaneous mixed-protocol clients; test: metrics reflect traffic |
| `bench/run.js` | Performance evaluation (M1–M4) → `bench/results/` |
| `.env.example`, `docs/PERFORMANCE.md` | Config template, performance report |

## 3. How your code works

### 3.1 `config.js`: one place for every setting
- `loadDotEnv()` reads `KEY=VALUE` lines from `.env` (if the file exists) into `process.env`, **without** overriding variables that are already set.
- It exports constants with defaults: `PORT=3000`, `HOST='0.0.0.0'`, `DB_PATH=data/chat.db`, `STATS_INTERVAL_MS=1000`, `PING_INTERVAL_MS=10000`, `PING_TIMEOUT_MS=5000`, `SYNC_BATCH_LIMIT=500`, …
- Why: tests and benchmarks override `DB_PATH`, `PORT`, etc. without touching code.

### 3.2 `network.js`: finding the laptop's address
```js
for (const [iface, addrs] of Object.entries(os.networkInterfaces()))
  for (const a of addrs) if (a.family === 'IPv4' && !a.internal) result.push(...)
```
- `os.networkInterfaces()` asks the OS for every network adapter (Wi-Fi, Ethernet, virtual adapters).
- We keep **IPv4** addresses that are **not internal**, which skips `127.0.0.1`.
- We sort private ranges first: `192.168.x.x`, then `10.x`, then `172.16–31.x`.
- `printBanner(port)` prints `http://<ip>:<port>` for each adapter. That is the URL phones type.

### 3.3 `app.js`: wiring (dependency injection)
`createServer(config)` builds everything **in dependency order** and passes each module what it needs:
1. **Data layer**: `openDatabase(DB_PATH)` → `userRepo`, `conversationRepo`, `messageRepo`; `getServerId(db)`.
2. **Services**: `auth`, `conversations`, `messages`; `stats = new StatsCollector()`.
3. **HTTP**: `express()` plus `http.createServer(app)`, a Node core HTTP server on TCP.
4. **Socket.IO**: `new Server(httpServer, { pingInterval, pingTimeout, maxHttpBufferSize: 1e6 })` attaches to the **same** HTTP server and port.
5. `attachSocketHandlers(...)` (Student 2) returns `realtime`, which the REST API uses to push `GROUP` notifications.
6. Routes: `/api` → REST (Student 4); `/shared` → codec files for the browser; `/` → `public/`.
7. An error middleware turns bad JSON bodies into JSON errors.
8. The **monitoring namespace** `io.of('/monitor')`: a `setInterval` calls `stats.tick()` each second and emits the `snapshot()` to dashboard sockets, but only if someone is watching (`monitor.sockets.size > 0`).
9. It returns `{ start(port, host), stop() }`:
   - `start` resolves with the real port, so `PORT=0` (random free port) works for tests.
   - `stop()` clears the timers, then `io.close()`, which closes all sockets and the HTTP server, then `db.close()`.

### 3.4 `index.js`: entry point
- Calls `server.start()`. On `EADDRINUSE`, it prints a helpful message ("port in use").
- Calls `printBanner(port)`.
- `SIGINT`/`SIGTERM` (Ctrl+C) → `shutdown()` → `server.stop()`, so the SQLite WAL is flushed and sockets close cleanly.

### 3.5 `stats.js`: the `StatsCollector`
- **Counters** (`totals`): connections, disconnections, framesIn/Out, bytesIn/Out, chatMessages, duplicatesSuppressed, decodeErrors, handlerErrors, syncedMessages, syncRequests.
- **Window**: counters for the *current second*. `tick()` (called every 1 s) pushes `{t, framesIn, bytesIn, …, connections}` into `history` (the last 60 samples) and resets the window. A *rate* is just "what accumulated during the last second".
- `byProtocol[name]`: the same counters split by JSON/CMP. This lets us compare bytes per frame live.
- `clients: Map<socket.id, info>`: user, protocol, IP, transport (`polling` or `websocket`, updated on `upgrade`), connectedAt, frames, RTT.
- `processingTimes`: the last 1000 server processing times (decode → DB → ACK, measured with `process.hrtime.bigint()` by Student 2's handler). `snapshot()` computes avg / p50 / p95 / max by sorting.
- `recordRtt(socket, rtt)`: phones report their measured RTT inside `PING` (field `rtt`), so the dashboard shows each phone's latency.
- `normalizeIp('::ffff:192.168.1.5')` → `192.168.1.5`. These are **IPv4-mapped IPv6 addresses**, which appear because Node listens dual-stack.

### 3.6 Dashboard (`stats.html` + `stats.js`)
- `io('/monitor')` connects to the monitoring namespace, which is separate from chat, so it needs no login.
- `socket.on('stats', render)` arrives every second. `render()` fills the cards and tables. `drawChart()` draws bytes in/out and messages/s on a `<canvas>` (devicePixelRatio-aware).
- `fetch('/api/stats')` shows data immediately, before the first push. All strings are HTML-escaped.

### 3.7 `bench/run.js`
- Uses `tests/helpers.js` to start a real server (temporary DB, random port) and real Socket.IO clients.
- `timedDelivery(sender, recipients, conv, body)` starts a timer, sends `SEND`, and waits until **every** recipient has decoded the matching `MSG`. Sender and receivers share one process and one clock, so no clock synchronisation is needed.
- `summarize()`: mean and percentiles (p50/p95/p99).
- M1 `latency()`, M2 `frameSizes()` / `codecSpeed()` / `burstThroughput()`, M3 `scalability()` (2→48 clients), M4 `groupVsDm()`, `syncTime()`, `persistenceCost()` (file vs `:memory:` DB).
- Writes `results.json` and `results.md`.

## 4. Key functions, variables, libraries
- **Node core**: `http.createServer`, `os.networkInterfaces()`, `process.hrtime.bigint()` (nanosecond timer), `process.memoryUsage()`, `process.on('SIGINT')`, `setInterval(...).unref()` (a timer that doesn't keep the process alive).
- **Express**: `express.static`, `app.use('/api', router)`, error middleware `(err, req, res, next)`.
- **Socket.IO**: `new Server(httpServer, opts)`, namespaces `io.of('/monitor')`, `monitor.emit()`, `io.close()`.
- **Your classes and functions**: `StatsCollector.{onConnect,onDisconnect,recordIn,recordOut,recordChatMessage,recordSync,recordRtt,tick,snapshot}`, `getLanAddresses`, `printBanner`, `createServer`.

## 5. How your code interacts with the rest
- `app.js` **creates and connects** every other student's module: S4's DB, services and routes; S2's socket handlers; S3's protocols (indirectly, through S2's handlers and the `/shared` static route).
- S2's `socketHandlers` calls your `stats.record*()` on every event. S4's `/api/stats` route returns your `snapshot()`.
- The phones' `connection.js` (S2) sends `PING {rtt}`, which feeds your per-client RTT column.

## 6. Networking concepts you must know
- **Link layer (802.11 Wi-Fi)**:
  - Phones and the laptop associate with the same **access point** (AP). Frames between two devices on the same AP go device → AP → device. MAC addresses identify devices on the LAN.
  - **Client isolation** is an AP setting that blocks device-to-device traffic. That is why campus Wi-Fi may fail and a phone hotspot works.
- **Network layer**:
  - Each device gets a private IPv4 address from **DHCP** (e.g. `192.168.1.23/24`). Devices in the same subnet talk directly. Private ranges are `10/8`, `172.16/12`, `192.168/16` (RFC 1918).
  - `0.0.0.0` means "bind to every interface"; `127.0.0.1` (loopback) is reachable only from the laptop itself.
- **Ports**: a TCP port (3000) identifies our process on the laptop. A socket is identified by the 4-tuple (client IP, client port, server IP, 3000).
- **Firewall**: the OS drops unsolicited inbound TCP SYNs to port 3000 unless a rule allows them.
- **Throughput vs latency**: bytes/s and messages/s versus one-way or round-trip time. Report **percentiles** (p95/p99), not just the average, because tail latency matters to users.
- **Loopback vs Wi-Fi measurement**: loopback isolates software cost. Wi-Fi adds airtime, contention (CSMA/CA), retransmissions and distance effects, which is why we measure M5 with real phones.

## 7. Why it was designed this way
- **One HTTP server for REST + Socket.IO + static files**: one port, one firewall rule, one URL for students to type.
- **`createServer()` factory instead of starting at import time**: tests and benchmarks can create isolated servers on random ports with temporary databases.
- **Push-based dashboard (Socket.IO namespace)** instead of the page polling `/api/stats`: it shows real-time behaviour and reuses the same technology as the chat.
- **Separate `/monitor` namespace**: monitoring traffic doesn't mix with chat events, and the dashboard needs no login.
- **Per-second window plus 60 s history**: simple, constant memory, and gives both "current" and "10 s average" rates.
- **Benchmarks in the same process as the clients**: the same clock gives accurate one-way latency without NTP.

## 8–9. Oral-defense questions with model answers

**Q1. How does a phone find and reach your server?**
The laptop and phones are on the same Wi-Fi subnet. At startup, `network.js` reads the OS network interfaces and prints the laptop's private IPv4 address, e.g. `http://192.168.1.23:3000`. The phone's browser opens a TCP connection to that IP on port 3000. The server listens on `0.0.0.0`, so it accepts connections on the Wi-Fi interface, not only on localhost.

**Q2. Why `0.0.0.0` and not `localhost`?**
`localhost` / `127.0.0.1` is the loopback interface, which only the laptop itself can reach. `0.0.0.0` binds to every interface, including Wi-Fi, so other devices can connect.

**Q3. A phone can't connect, but the laptop can open `localhost:3000`. What do you check?**
1. That they are on the same network/subnet: compare IPs.
2. That the URL uses the Wi-Fi IP plus `:3000` with `http://`.
3. The firewall: on Windows, allow Node on *Private* networks or add an inbound TCP 3000 rule.
4. AP client isolation on campus Wi-Fi: switch to a phone hotspot.
5. A VPN or the wrong adapter IP.

**Q4. Which metrics does your server provide and how are rates computed?**
- Active and peak connections, online users;
- messages/s, frames/s, bytes/s in and out;
- server processing time avg/p50/p95/max;
- per-protocol bytes;
- per-client IP, transport and RTT;
- duplicates suppressed, malformed frames, sync replays, an event log.

Each event increments counters for the *current second*. Every 1000 ms, `tick()` saves that window into a 60-entry history and resets it, so "messages/s" is the count from the last full second.

**Q5. How do you measure server processing time?**
`process.hrtime.bigint()` is taken when a frame arrives and again after the ACK and broadcast. The difference in nanoseconds, divided by 1e6, gives milliseconds. `recordChatMessage` stores the last 1000 values, and the snapshot sorts them for percentiles.

**Q6. What do "bytes in/out" include?**
Only our application-layer frame size: the JSON text or CMP bytes. Socket.IO packet headers, WebSocket framing (2–14 bytes), TCP/IP headers (40+ bytes) and 802.11 overhead are **not** included. That makes the JSON vs CMP comparison fair.

**Q7. Explain your three performance metrics and results.**
- **M1 Latency**: 1000 messages, sender → recipient, timed in one process. About 0.26–0.36 ms mean on loopback, so our software adds under 1 ms, and on Wi-Fi the radio dominates.
- **M2 Protocol comparison**: CMP frames are 29–43 % smaller, but JSON is about 2× cheaper on CPU because `JSON.parse` is native code.
- **M3 Scalability**: fan-out latency grows from 0.18 ms (2 clients) to 1.6 ms (48 clients), roughly linearly, because the server writes one frame per recipient. Total deliveries level off at about 57k/s when the single Node thread is saturated.

**Q8. What comparison did you do for the additional functionality?**
- Group (3 recipients) vs DM: 0.20 vs 0.16 ms mean.
- Database history sync: 1000 missed messages in about 6–9 ms, 100 % complete.
- Cost of durability: SQLite file vs in-memory DB, 0.092 vs 0.051 ms processing per message.

**Q9. Why report p95/p99 and not only the average?**
Averages hide outliers. A garbage-collection pause or a Wi-Fi retransmission can make 1 in 100 messages slow. p95/p99 show what the slowest users experience.

**Q10. How would distance from the access point affect your metrics, and why?**
A weaker signal makes the AP and phone drop to lower modulation rates, so frames take longer on air. More frames are corrupted and retransmitted at the 802.11 layer. RTT rises and becomes more variable. Application loss stays at 0 % because TCP retransmits, so the effect shows up as latency, not lost messages.

**Q11. What happens on Ctrl+C?**
`SIGINT` → `shutdown()` → `server.stop()`: the stats timers are cleared, `io.close()` disconnects every socket and closes the HTTP server, and then `db.close()` checkpoints the SQLite WAL. The process exits with code 0.

**Q12. Why does the dashboard use a separate Socket.IO namespace?**
A namespace is a separate channel multiplexed over the same connection mechanism. `/monitor` doesn't require chat authentication, receives only `stats` events, and the server only computes snapshots when a dashboard is connected.

**Q13. What is `unref()` on the timers?**
It tells Node "don't keep the process alive just for this timer", so tests and benchmarks can exit cleanly after `stop()`.

## Try it yourself (5-minute experiments)
1. `npm start`, open `/stats.html`, connect 2 phones, and watch the *Transport* column change from `polling` to `websocket` (the Socket.IO upgrade).
2. Turn off Wi-Fi on one phone. After about 15 s (heartbeat 10 s + 5 s timeout), the event log shows `disconnected (ping timeout)`.
3. Run `npm run bench -- --quick` and explain each table to a teammate.
