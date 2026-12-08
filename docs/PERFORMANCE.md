# Performance Evaluation

The grading requires **three performance metrics** plus **at least one comparison for an additional functionality**. This project reports:

| # | Metric | Tool | Where to read results |
|---|---|---|---|
| **M1** | End-to-end **latency** (sender → recipient), JSON vs CMP | `npm run bench` + phone latency test | `bench/results/results.md` |
| **M2** | **Protocol comparison**: bytes per frame, CPU per frame, throughput | `npm run bench` | same |
| **M3** | **Scalability**: group fan-out latency/throughput for 2 → 48 clients | `npm run bench` | same |
| **M4** | **Additional-functionality comparisons**: group vs DM, DB sync time, persistence cost | `npm run bench` | same |
| **M5** | **Network conditions**: phone near vs far from the Wi-Fi access point | Phones + dashboard | table below (fill it in) |

> **Two kinds of numbers.** `npm run bench` runs on one machine over the *loopback* interface. That isolates the **software cost** (our code, Socket.IO, SQLite) from Wi-Fi effects. M5 measures the **real Wi-Fi network** with your phones. Report both, and say which is which.

---

## How each metric is measured

**M1 — Latency.**
- The sender emits a `SEND`; the timer stops when the recipient's socket decodes the matching `MSG`.
- Sender and recipient run in the same process, so they share one clock and no clock synchronisation is needed.
- 50 warm-up messages are discarded, then 1000 samples are taken per protocol.
- Reported: mean, p50, p95, p99, max.

**M2 — Protocol comparison.**
- (a) Exact encoded frame sizes for different body lengths.
- (b) Encode/decode time: 200 000 iterations of a `MSG` with a 66-character body.
- (c) Burst: 5000 messages sent back-to-back from one client to another, timed until the last one arrives.

**M3 — Scalability.**
- Create a group of *n* clients (half JSON, half CMP).
- Fan-out latency: time until *all* n−1 recipients have the message.
- Throughput: every client sends 100 messages at once.
- Reported: sent msgs/s and delivered msgs/s (each sent message is delivered n−1 times).

**M4 — Additional functionality.**
- (a) **Group chat**: DM (1 recipient) vs a 4-member group (3 recipients), alternating, 500 samples each.
- (b) **Persistent history / registration**: a user misses *k* messages, then a new device logs in and syncs everything from SQLite. Time and bytes are measured for JSON and CMP.
- (c) **Cost of persistence**: the same latency test with a real SQLite file (WAL mode) vs an in-memory database.

**M5 — Network conditions (Wi-Fi).**
- On each phone, tap the **RTT pill** (top-left, e.g. "12 ms").
- The app sends 50 `PING`s, 100 ms apart, and shows avg / p50 / p95 / max RTT and **packet loss**.
- The server dashboard (`/stats.html`) also shows each phone's last RTT live.

---

## Measured results (loopback, `npm run bench`, full mode)

*Machine: Intel Xeon 2.1 GHz, 2 cores, Linux, Node 22.23.5. Your laptop will give different absolute numbers; rerun `npm run bench` on it and update this section.*

### M1 — End-to-end latency, 1000 samples each

| Protocol | mean | p50 | p95 | p99 |
|---|---|---|---|---|
| JSON | 0.26 ms | 0.20 ms | 0.38 ms | 1.23 ms |
| CMP | 0.36 ms | 0.21 ms | 0.60 ms | 5.06 ms |

- Medians are almost identical (0.20 vs 0.21 ms); CMP's slightly higher tail comes from its JavaScript codec (see M2). The software path (decode → SQLite insert → encode → emit) costs well under 1 ms. Over Wi-Fi, latency is therefore dominated by the radio link (M5), not by our server.

### M2 — Protocol comparison

| | JSON | CMP | CMP vs JSON |
|---|---|---|---|
| SEND frame, 5-char body | 120 B | 74 B | −38 % |
| MSG frame, 50-char body | 211 B | 149 B | −29 % |
| MSG frame, 1000-char body | 1161 B | 1099 B | −5 % |
| PING / ACK | 60 / 125 B | 34 / 81 B | −43 % / −35 % |
| Encode / decode (µs per MSG) | 1.20 / 1.17 | 2.51 / 2.74 | ≈ 2× more CPU |
| Burst of 5000 messages | 9 366 msg/s | 7 663 msg/s | −18 % |
| Bytes received per message (burst) | 230.6 B | 167.8 B | −27 % |

- **Interpretation:** CMP's fixed 12-byte header plus 1-byte tags saves 30–40 % of bandwidth on typical short messages, and the saving shrinks as the body text dominates.
- JSON wins on CPU because `JSON.parse` / `JSON.stringify` are native C++ inside V8, while CMP's codec is JavaScript.
- On localhost, CPU is the bottleneck, so JSON achieves higher burst throughput. On a congested Wi-Fi link, bandwidth becomes the bottleneck, which is where CMP's smaller frames help.

### M3 — Scalability (group chat)

| Clients | fan-out latency mean | p95 | sent msgs/s | delivered msgs/s |
|---|---|---|---|---|
| 2 | 0.18 ms | 0.24 ms | 6 877 | 6 877 |
| 4 | 0.24 ms | 0.33 ms | 6 159 | 18 478 |
| 8 | 0.34 ms | 0.45 ms | 4 796 | 33 573 |
| 16 | 0.64 ms | 1.00 ms | 2 854 | 42 808 |
| 32 | 1.08 ms | 2.20 ms | 1 838 | 56 980 |
| 48 | 1.64 ms | 2.97 ms | 1 217 | 57 184 |

- Fan-out latency grows roughly linearly with group size, because the server writes one frame per recipient socket.
- Total delivered throughput rises and then levels off at about 57 000 deliveries/s once the single Node.js thread is saturated.
- The encode cache (`createEncodeCache`) encodes each message only **once per protocol**, not once per recipient.

### M4 — Additional-functionality comparisons

**(a) Group chat vs DM** (500 alternating samples)

| | mean | p50 | p95 |
|---|---|---|---|
| DM, 1 recipient | 0.16 ms | 0.10 ms | 0.20 ms |
| Group, 3 recipients (until the last one has it) | 0.20 ms | 0.16 ms | 0.27 ms |

**(b) Reconnect sync from the database** (new device, full history)

| Messages missed | JSON | CMP | JSON size | CMP size | complete |
|---|---|---|---|---|---|
| 10 | 0.7 ms | 0.5 ms | 1.9 KB | 1.4 KB | yes |
| 100 | 1.2 ms | 1.8 ms | 17.8 KB | 13.8 KB | yes |
| 1 000 | 5.6 ms | 9.0 ms | 181.7 KB | 141.6 KB | yes |
| 5 000 | 26.1 ms | 31.1 ms | 916.6 KB | 712.1 KB | yes |

- CMP uses about 22 % fewer bytes; JSON is a little faster to decode on localhost. Pages of 500 messages keep each frame bounded.

**(c) Cost of persistence**

| Storage | e2e mean | server processing avg |
|---|---|---|
| SQLite file (WAL, synchronous=NORMAL) | 0.18 ms | 0.092 ms |
| In-memory DB (no persistence) | 0.14 ms | 0.051 ms |

- Durability costs about 0.04 ms per message. This is the price of "no message loss even if the server restarts".

---

## M5 — Wi-Fi network conditions (fill in with your phones)

**Procedure** (≈ 5 minutes):

1. Start the server on the laptop. Keep the laptop close to the router.
2. On phone A, standing next to the router: tap the RTT pill and wait about 6 s. Write down avg / p95 / loss.
3. Walk about 10 m away, or behind 1–2 walls, and repeat.
4. Go as far as possible while the phone is still connected, and repeat.
5. Optional: repeat while another phone streams a video (a congested network).

| Location | Distance / obstacles | Wi-Fi bars | RTT avg (ms) | p95 (ms) | max (ms) | loss % |
|---|---|---|---|---|---|---|
| Near | ~1 m, line of sight | | | | | |
| Medium | ~10 m, 1 wall | | | | | |
| Far | ~__ m, __ walls | | | | | |
| Congested | near + video streaming | | | | | |

**What to expect / how to explain it:**
- RTT grows with distance, because weaker signal means a lower PHY rate and more link-layer retransmissions (802.11 ACK/retry).
- Loss stays at 0 % for our application even when the radio drops packets, because TCP retransmits them. What you see instead is higher and more variable latency.
- Only a full disconnection causes application-level recovery: the outbox plus SYNC.
