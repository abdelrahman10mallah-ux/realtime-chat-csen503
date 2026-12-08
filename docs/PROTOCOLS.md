# Application-Layer Protocol Specification

Relay uses **two interchangeable application-layer protocols**. They carry the same *logical* messages (`{type, data}`) and are defined once in `shared/messageTypes.js`, but they put those messages on the wire in completely different ways:

| | Protocol 1 — **JSON Envelope** | Protocol 2 — **CMP** (Compact Messaging Protocol, custom) |
|---|---|---|
| File | `shared/jsonProtocol.js` | `shared/cmpProtocol.js` (+ `shared/crc32.js`) |
| Encoding | UTF-8 text | Binary |
| Framing | One JSON object per Socket.IO frame | 12-byte header + TLV payload per frame |
| Field names on the wire | Yes (repeated in every frame) | No: 1-byte numeric tags |
| Integrity check | JSON syntax + schema | Magic bytes, version, length, **CRC-32**, TLV bounds, UTF-8, schema |
| Human-readable | Yes (easy to debug) | No (needs the codec) |

Each client chooses its protocol at login, and can switch at any time with the **JSON | CMP** toggle. The choice is sent in the Socket.IO handshake (`auth.protocol`). The server stores one codec per socket and **translates**: a message from a CMP phone is decoded to `{type, data}`, stored, then re-encoded as JSON for JSON phones and as CMP for CMP phones.

Both protocols travel on one Socket.IO event called `frame`. Socket.IO sends a JSON frame as a WebSocket *text* message and a CMP frame as a WebSocket *binary* attachment.

---

## 1. Logical message model (shared by both protocols)

### Message types

| Type | Code | Direction | Fields (`?` = optional) | Purpose |
|---|---|---|---|---|
| `SEND` | 1 | C→S | `cid, conv, body, ts` | Send a chat message |
| `SYNC` | 2 | C→S | `last` | "Give me every message with id > last" |
| `PING` | 3 | C→S | `ts, rtt?` | Latency probe (and report the last RTT) |
| `TYPING` | 4 | both | `conv, user?` | "Someone is typing" indicator |
| `ACK` | 20 | S→C | `cid, id, conv, sts, dup?` | Message stored; here is its server id |
| `MSG` | 21 | S→C | `id, cid, conv, from, body, ts, sts` | Deliver a chat message |
| `SYNC_BATCH` | 22 | S→C | `msgs, last, more?` | Missed messages (paged, max 500) |
| `PONG` | 23 | S→C | `ts, sts` | Reply to PING (echoes `ts`) |
| `PRESENCE` | 24 | S→C | `user, online` | A user came online / went offline |
| `ONLINE_LIST` | 25 | S→C | `members` | Everyone online (sent on connect) |
| `GROUP` | 26 | S→C | `conv, name, members` | You were added to a group |
| `ERROR` | 27 | S→C | `code, text, cid?` | Error; `cid` names the rejected message |

Clients may only send types 1–4. Anything else gets `ERROR FORBIDDEN_TYPE`, so a client cannot fake a `MSG` from someone else.

### Fields

| Field | CMP tag | Kind | Meaning |
|---|---|---|---|
| `id` | 1 | num | Server message id (global, strictly increasing) |
| `cid` | 2 | str | Client message id: 24 hex chars, random, reused on retransmission |
| `conv` | 3 | str | Conversation: `dm:<a>:<b>` (usernames sorted) or `g:<12 hex>` |
| `from` | 4 | str | Sender username |
| `body` | 5 | str | Text, 1–2000 characters, not only whitespace |
| `ts` | 6 | num | Client timestamp (ms since epoch) |
| `sts` | 7 | num | Server timestamp (ms since epoch) |
| `last` | 8 | num | Highest message id the client already has |
| `user` | 9 | str | A username |
| `online` | 10 | bool | Presence state |
| `code` | 11 | str | Error code |
| `text` | 12 | str | Error message |
| `name` | 13 | str | Group name |
| `members` | 14 | strlist | List of usernames |
| `msgs` | 15 | msglist | List of `MSG` payloads |
| `rtt` | 16 | num | Client-measured round-trip time (ms) |
| `dup` | 17 | bool | ACK: this SEND was a duplicate |
| `more` | 18 | bool | SYNC_BATCH: another page follows |

### Validation (identical for both protocols)

`MessageTypes.validate(type, data)` runs **after decoding and before encoding**:

- The type must exist.
- All required fields must be present, and every field must have the right kind.
- Unknown fields are rejected (strict schema).
- For `SEND`: the body must be non-empty and at most 2000 characters, and the cid must be 8–64 characters.
- Any violation throws `ProtocolError(code)`. The server answers with an `ERROR` frame and **keeps the connection open**.

---

## 2. Protocol 1 — JSON Envelope

```
{"v":1,"type":"SEND","data":{"cid":"9f1c…","conv":"dm:ahmed:mona","body":"Hi","ts":1764600000000}}
```

- `v`: protocol version, must be `1`.
- `type`: the message type name.
- `data`: the fields.
- The envelope must contain **exactly** these three keys.
- The decoder rejects non-text frames, invalid JSON, a wrong version, extra keys, and any schema violation.

---

## 3. Protocol 2 — CMP (Compact Messaging Protocol), our custom design

### Frame header (12 bytes, big-endian / network byte order)

```
 byte:  0      1      2      3      4 ─ 7              8 ─ 11            12 …
      ┌──────┬──────┬──────┬──────┬─────────────────┬─────────────────┬──────────────
      │ 0x43 │ 0x4D │ ver  │ type │ payload length  │ CRC-32(payload) │ payload (TLV)
      │ 'C'  │ 'M'  │ 0x01 │ code │ uint32          │ uint32          │
      └──────┴──────┴──────┴──────┴─────────────────┴─────────────────┴──────────────
```

### Payload: TLV (Tag-Length-Value) fields

```
┌───────┬────────────────┬──────────────────────┐
│ tag   │ length (uint16)│ value (length bytes) │   repeated until the payload ends
└───────┴────────────────┴──────────────────────┘
```

| Kind | Value encoding |
|---|---|
| `str` | UTF-8 bytes |
| `num` | 8-byte IEEE-754 float64: exact for every id and millisecond timestamp (< 2^53) |
| `bool` | 1 byte, `0` or `1` |
| `strlist` | The tag is **repeated** once per item |
| `msglist` | The tag is **repeated** once per item; each value is a nested MSG TLV payload |

An empty list is encoded as "no entries" and restored to `[]` by the decoder.

### Worked example: `SYNC {last: 5}` (23 bytes, verified by `tests/protocols.test.js`)

```
43 4D 01 02 | 00 00 00 0B | D0 90 88 81 | 08 | 00 08 | 40 14 00 00 00 00 00 00
 C  M v1 SYNC   length=11     CRC-32       tag=8  len=8   float64 5.0  (field "last")
```

### Decoder checks, in order (each failure has its own error code)

1. Frame at least 12 bytes → else `BAD_FRAME`
2. Magic `C M` → `BAD_MAGIC`
3. Version 1 → `BAD_VERSION`
4. Known type code → `UNKNOWN_TYPE`
5. Declared length equals the actual payload length → `BAD_LENGTH`
6. CRC-32 matches → `BAD_CHECKSUM`
7. Each TLV fits inside the payload → `BAD_FRAME`
8. Tag is known; non-list fields are not duplicated → `UNKNOWN_FIELD` / `BAD_FRAME`
9. num = 8 bytes, bool = 1 byte with value 0/1, valid UTF-8 → `BAD_FIELD`
10. Shared schema validation (as above)

### Design rationale

- **Magic + version**: rejects frames that are not CMP at all, and allows CMP v2 in the future.
- **Length field**: makes the frame self-describing. It also detects truncation, which matters if CMP is ever carried over a raw TCP byte stream, where the receiver needs the length to find frame boundaries.
- **CRC-32** (the same checksum Ethernet uses): detects corruption end-to-end at the application layer, independent of what lower layers do.
- **TLV** instead of fixed offsets:
  - optional fields can simply be left out;
  - new fields can be added later;
  - fields can appear in any order.
- **1-byte tags** instead of field names: this is where most of the size saving comes from.
- **float64 numbers**: one simple rule, exact for every integer up to 2^53.

---

## 4. Measured comparison (from `npm run bench`)

| | JSON | CMP | Difference |
|---|---|---|---|
| SEND with a 5-character body | 120 B | 74 B | **−38 %** |
| MSG with a 50-character body | 211 B | 149 B | **−29 %** |
| PING | 60 B | 34 B | **−43 %** |
| Encode, µs per MSG | ≈ 1.2 | ≈ 2.6 | JSON is faster (`JSON.stringify` is native C++) |
| Decode, µs per MSG | ≈ 1.2 | ≈ 2.7 | JSON is faster |
| 5000-message burst | ≈ 9 400 msg/s | ≈ 7 700 msg/s | JSON is CPU-bound faster on localhost |

**Conclusion:** CMP saves 30–40 % of bytes on typical short chat messages. That matters on slow or congested Wi-Fi and for mobile data. JSON costs slightly less CPU because its parser is native code, while our CMP codec is written in JavaScript. For long messages the saving shrinks, because the body text dominates the frame.

Exact numbers: `bench/results/results.md`.
