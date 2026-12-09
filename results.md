# Benchmark results

- Date: 2026-12-01T20:38:07.229Z
- Machine: Intel(R) Xeon(R) Processor @ 2.10GHz (2 cores), linux 6.18.44-fc-v1045, Node v22.23.5
- Target: in-process server on localhost (loopback, no Wi-Fi)
- Mode: full

## M1 — End-to-end latency (sender → recipient, 1:1 DM)

| Protocol | n | mean ms | p50 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| JSON | 1000 | 0.26 | 0.195 | 0.375 | 1.234 | 9.143 |
| CMP | 1000 | 0.357 | 0.208 | 0.595 | 5.062 | 11.24 |

## M2 — Protocol comparison

### Frame size (bytes, application layer)

| Body chars | SEND JSON | SEND CMP | MSG JSON | MSG CMP | CMP saving |
|---|---|---|---|---|---|
| 5 | 120 | 74 | 166 | 104 | 37.8% |
| 50 | 165 | 119 | 211 | 149 | 28.7% |
| 200 | 315 | 269 | 361 | 299 | 16% |
| 1000 | 1115 | 1069 | 1161 | 1099 | 4.7% |

| Control frame | JSON | CMP |
|---|---|---|
| PING | 60 | 34 |
| ACK | 125 | 81 |

### Codec CPU cost (µs per frame, MSG with 66-char body)

| Protocol | encode µs | decode µs |
|---|---|---|
| JSON | 1.204 | 1.172 |
| CMP | 2.511 | 2.742 |

### Burst throughput (pipelined, one sender → one recipient)

| Protocol | messages | time ms | msgs/s | bytes/msg received |
|---|---|---|---|---|
| JSON | 5000 | 533.9 | 9366 | 230.6 |
| CMP | 5000 | 652.5 | 7663 | 167.8 |

## M3 — Scalability (group chat, half JSON / half CMP clients)

| Clients | fan-out latency mean ms | p95 ms | sent msgs/s | delivered msgs/s |
|---|---|---|---|---|
| 2 | 0.177 | 0.241 | 6877 | 6877 |
| 4 | 0.24 | 0.329 | 6159 | 18478 |
| 8 | 0.335 | 0.447 | 4796 | 33573 |
| 16 | 0.639 | 0.995 | 2854 | 42808 |
| 32 | 1.082 | 2.201 | 1838 | 56980 |
| 48 | 1.639 | 2.969 | 1217 | 57184 |

## M4 — Additional-feature comparisons

### a) Group chat (4 members) vs 1:1 DM latency

| Mode | mean ms | p50 | p95 | p99 |
|---|---|---|---|---|
| DM (1 recipient) | 0.158 | 0.103 | 0.2 | 0.582 |
| Group (3 recipients, until last) | 0.197 | 0.155 | 0.267 | 0.742 |

### b) Reconnect sync from the database (persistent history)

| Missed messages | JSON ms | CMP ms | JSON KB | CMP KB | all delivered |
|---|---|---|---|---|---|
| 10 | 0.73 | 0.51 | 1.9 | 1.4 | yes |
| 100 | 1.16 | 1.75 | 17.8 | 13.8 | yes |
| 1000 | 5.63 | 8.95 | 181.7 | 141.6 | yes |
| 5000 | 26.11 | 31.12 | 916.6 | 712.1 | yes |

### c) Cost of persistence: SQLite file vs in-memory database

| Storage | e2e mean ms | e2e p95 ms | server processing avg ms | p95 ms |
|---|---|---|---|---|
| SQLite file (WAL) | 0.175 | 0.202 | 0.092 | 0.101 |
| In-memory (no persistence) | 0.138 | 0.223 | 0.051 | 0.095 |
