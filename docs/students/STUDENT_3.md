# Student 3: Application-Layer Protocols & Chat UI Rendering

> **You own:** the rules, formats and syntax of every message exchanged: the **JSON Envelope** protocol and our custom binary **CMP** protocol, schema validation, protocol negotiation and translation. You also own how chat logs are rendered on screen.
> **Grading items you defend first:**
> - "Implementation of at least two different application-layer protocols (one may be custom)", worth ×3;
> - "Correct message encapsulation with no errors";
> - "Responsive, functional, clean UI displaying distinct chat logs".

## 1. Responsibilities
- Define the logical message model: 12 types, 18 fields, and the schema.
- Implement two codecs that turn `{type, data}` into bytes on the wire and back, with strict error detection.
- Let each client choose its protocol, and let the server translate between protocols.
- Render chat logs safely (HTML escaping) and responsively (mobile-first CSS).

## 2. Your files

| File | What it does |
|---|---|
| `shared/messageTypes.js` | `TYPES` (name→code), `FIELDS` (name→[tag, kind]), `SCHEMA`, `CLIENT_TYPES`, `ProtocolError`, `validate()` |
| `shared/jsonProtocol.js` | Protocol 1: `encode()` → JSON text, `decode()` with strict checks |
| `shared/cmpProtocol.js` | Protocol 2 (custom): 12-byte header + TLV payload + CRC-32 |
| `shared/crc32.js` | Table-driven CRC-32 (IEEE 802.3) |
| `server/protocols/index.js` | Registry, `getProtocol(name)`, `listProtocols()`, `createEncodeCache()` |
| `tests/protocols.test.js` | Round-trip, invalid input, header layout, corruption, TLV attacks, size, CRC check value, server-side encapsulation |
| `docs/PROTOCOLS.md` | The formal specification |
| `public/js/ui.js` | Rendering: conversation list, chat log, header, status, toast, `escapeHtml` |
| `public/css/style.css` | Responsive mobile-first layout (one pane ≤ 760 px, two panes above) |

## 3. How your code works

### 3.1 UMD modules: one file, two environments
```js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./messageTypes'));
  else root.JsonProtocol = factory(root.MessageTypes);
})(typeof self !== 'undefined' ? self : this, function (MT) { … });
```
- Node `require`s it. The browser loads it with `<script src="/shared/jsonProtocol.js">` (served by Express) and gets `window.JsonProtocol`.
- **The server and phones run the identical codec**, so they can never disagree on the format.

### 3.2 `messageTypes.js`: the contract
- `TYPES`: `SEND:1, SYNC:2, PING:3, TYPING:4` (client→server); `ACK:20 … ERROR:27` (server→client). The numeric code is the CMP type byte.
- `FIELDS`: e.g. `body: [5, 'str']`, `id: [1, 'num']`, `members: [14, 'strlist']`, `msgs: [15, 'msglist']`. The tag is the CMP TLV tag.
- `SCHEMA`: required and optional (`?`) fields per type, e.g. `SEND: ['cid','conv','body','ts']`.
- `validate(type, data)`:
  1. The type is known.
  2. `data` is an object.
  3. Every required field is present.
  4. Each field has the right kind (`checkKind`; `msglist` items are validated recursively as `MSG`).
  5. There are **no unknown fields**.
  6. `SEND`-specific rules: a non-empty body of at most 2000 characters, and a cid of 8–64 characters.
- Any failure throws `ProtocolError(code, message)`. Both codecs call `validate` **when encoding and when decoding**, so invalid messages are rejected at both ends.

### 3.3 Protocol 1: JSON Envelope
- `encode`: `validate`, then `JSON.stringify({ v: 1, type, data })`.
- `decode` rejects, in order:
  - non-string input (a CMP binary frame sent to a JSON socket);
  - invalid JSON;
  - a non-object;
  - `v !== 1`;
  - an envelope that doesn't have exactly 3 keys;
  - anything `validate` rejects.

### 3.4 Protocol 2: CMP (our design)
```
| 'C' 'M' | ver | type | payload length (u32 BE) | CRC-32 (u32 BE) | TLV TLV TLV … |
   0   1     2     3          4..7                       8..11            12..
TLV = tag (u8) | length (u16 BE) | value
```
**Encoding** (`encode` → `encodePayload`):
- `Writer` is a growable `Uint8Array` with a `DataView` for big-endian integers.
- Encoding writes the header first. `w.pos = 12`, then each field is appended:
  - `str` → `beginField` writes the tag and a placeholder length, `utf8()` writes the bytes with `TextEncoder.encodeInto` (no temporary array), and `endField` **back-patches** the real length.
  - `num` → tag, length 8, `setFloat64`. A float64 represents every integer below 2^53 exactly, which is enough for ids and millisecond timestamps.
  - `bool` → tag, length 1, `0`/`1`.
  - `strlist` / `msglist` → the same tag is **repeated** for each item. A `msglist` item is a nested TLV payload, so `encodePayload` recurses into the same writer.
- Finally the code sets `payload length` = `pos − 12` and `CRC-32` over the payload, and returns `slice(0, pos)`.
- **Optimisation**: one module-level `scratch` writer is reused across encodes. That is safe because encoding is synchronous and JS is single-threaded. It cut the encode time from 16 µs to 2.6 µs by avoiding a buffer allocation per frame. We measured this.

**Decoding** (`decode`), with a check at every step:

| Step | Check | Error code |
|---|---|---|
| 1 | Input is binary (Buffer / ArrayBuffer / view) | `BAD_FRAME` |
| 2 | ≥ 12 bytes | `BAD_FRAME` |
| 3 | Bytes 0–1 = `C M` | `BAD_MAGIC` |
| 4 | Version = 1 | `BAD_VERSION` |
| 5 | Type code known | `UNKNOWN_TYPE` |
| 6 | Declared length = actual payload length | `BAD_LENGTH` |
| 7 | CRC-32(payload) = header CRC | `BAD_CHECKSUM` |
| 8 | Each TLV header and value inside the payload bounds | `BAD_FRAME` |
| 9 | Tag known; no duplicate single field | `UNKNOWN_FIELD` / `BAD_FRAME` |
| 10 | num = 8 bytes, bool = 1 byte with value 0/1, valid UTF-8 (`TextDecoder({fatal:true})`) | `BAD_FIELD` |
| 11 | `fillEmptyLists` (an empty list is encoded as "no entries") then `validate` | schema codes |

### 3.5 CRC-32 (`crc32.js`)
- It precomputes a 256-entry table for the reflected polynomial `0xEDB88320`. Then, for each byte: `crc = TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8)`. It starts from `0xFFFFFFFF` and finally XORs with `0xFFFFFFFF`.
- The test checks the standard value `crc32("123456789") = 0xCBF43926`.

### 3.6 Negotiation and translation (`server/protocols/index.js`)
- The client sends `auth.protocol` in the handshake. `getProtocol(name)` returns the codec, the default is JSON, and an unknown name means the handshake is rejected (S2's middleware).
- The server decodes with the **sender's** codec and encodes with each **recipient's** codec, so a CMP phone and a JSON phone chat together.
- `createEncodeCache(message)` encodes each `{type, data}` at most once per protocol during a broadcast, even with 48 recipients.
- The UI toggle **JSON | CMP** calls `connection.setProtocol()`, which reconnects with the new codec. Nothing is lost, because the outbox and SYNC handle the gap.

### 3.7 Encapsulation down the stack
```
CMP bytes / JSON text      ← our application protocol (this is where you work)
Socket.IO packet           ← event name "frame" + payload (binary sent as an attachment)
WebSocket frame            ← opcode text(0x1) / binary(0x2), length, mask (client→server)
TCP segment                ← ports, sequence/ack numbers
IP packet                  ← 192.168.1.x → 192.168.1.y
802.11 frame               ← MAC addresses, Wi-Fi
```

### 3.8 Rendering (`ui.js`) and styling (`style.css`)
- `renderConversationList(items, activeId)`: one button per group and per user, with an avatar (colour from a hash of the name), an online dot, a preview, a time and an unread badge.
- `renderMessages(list, me, isGroup)`:
  - day separators;
  - bubbles (`mine`/`theirs`);
  - the sender's name in groups;
  - status icons: 🕓 pending, ✓ stored, ⚠ rejected;
  - auto-scroll only if you were already near the bottom.
- **Every user string goes through `escapeHtml()`**, so a message like `<img onerror=…>` shows as text. That is our XSS protection.
- CSS is **mobile-first**. At ≤ 760 px only one pane is shown (the list, or the chat with a back button), via `body.show-chat`.
  - `100dvh` and `env(safe-area-inset-*)` handle phone notches and browser bars.
  - Inputs use 16 px text, so iOS doesn't zoom in.
  - `unicode-bidi: plaintext` renders Arabic right-to-left correctly inside bubbles.

## 4. Key functions, variables, libraries
- **Web platform APIs**, available in Node too: `TextEncoder.encodeInto`, `TextDecoder('utf-8', {fatal:true})`, `DataView.setUint32/getFloat64` (big-endian by default), `Uint8Array.subarray/slice`, `JSON.stringify/parse`.
- **Your names**: `MT.validate`, `ProtocolError`, `TYPES`, `TYPE_BY_CODE`, `FIELDS`, `FIELD_BY_TAG`, `Writer`, `beginField`, `endField`, `encodePayload`, `decodePayload`, `fillEmptyLists`, `toBytes`, `crc32`, `getProtocol`, `createEncodeCache`, `UI.renderMessages`, `escapeHtml`.

## 5. How your code interacts with the rest
- **S2** calls `codec.decode()` on every incoming frame and `encode()` (through `createEncodeCache`) for every outgoing one, and uses `CLIENT_TYPES` to block forged types.
- **S2's client** (`connection.js`) holds `CODECS = {json: JsonProtocol, cmp: CmpProtocol}` and encodes and decodes with the chosen one.
- **S1's stats** use `codec.byteLength(frame)` to count bytes per protocol, which makes the comparison possible. S1's benchmark measures your encode/decode speed and frame sizes.
- **S4's `app.js`** decides *what* to render and calls your `UI.*` functions *how* to render.

## 6. Networking concepts you must know
- **Application-layer protocol** = message **syntax** (format), **semantics** (meaning of each field and type) and **rules** (who sends what, when, and the replies: SEND→ACK, SYNC→SYNC_BATCH, PING→PONG). HTTP, SMTP and DNS are examples.
- **Text vs binary protocols**:
  - Text (HTTP/1.1, JSON) is readable and extensible, but verbose and slower to parse for large data.
  - Binary (DNS, TCP headers, HTTP/2, Protocol Buffers) is compact and gives fixed-size fields fast access, but needs a spec and tools.
- **Framing**: the receiver must know where a message ends. JSON relies on WebSocket message boundaries. CMP carries its own **length field**, so it would also work over a raw TCP byte stream.
- **TLV encoding**: used by ASN.1 BER, DHCP options and IPv6 extension headers. It allows optional fields and forward compatibility.
- **Byte order**: network byte order is big-endian, which `DataView` uses by default.
- **Checksums and CRC**: TCP's 16-bit checksum is weak, and frames can also be corrupted *above* TCP (a buggy proxy, memory). A CRC-32 detects all burst errors ≤ 32 bits and nearly all random errors. Ethernet uses the same CRC as its FCS. A CRC detects accidental errors; it is not a security mechanism (for that you would use a MAC/HMAC).
- **Versioning**: the `v` / version byte allows new protocol versions without breaking old clients.
- **Overhead**: JSON repeats `"body":`, `"conv":`, … in every frame. CMP sends a 1-byte tag plus a 2-byte length instead. Its fixed overhead is a 12-byte header plus 3 bytes per field.

## 7. Why it was designed this way
- **Same logical model, two encodings**: a fair comparison (only the wire format differs), server-side translation, and one validator.
- **JSON first**: easy to debug in browser DevTools, so it is the default.
- **CMP design choices**:
  - **Magic** catches mis-routed frames.
  - **Version** allows evolution.
  - **Length** gives self-delimiting frames.
  - **CRC** gives integrity.
  - **TLV** gives optional fields and extensibility.
  - **float64 numbers** give one simple numeric type that is exact for ids and timestamps.
  - **Repeated tags for lists** avoid needing a separate count field.
- **Strictness** (rejecting unknown fields and types): every error is caught at the boundary, which is the "correct encapsulation with no errors" grading item, and a client can't inject server-only messages.
- **Rendering separated from logic** (`ui.js` vs `app.js`): easier to read, test and restyle.

## 8–9. Oral-defense questions with model answers

**Q1. What are your two application-layer protocols and how do they differ?**
Both carry the same 12 message types. **JSON Envelope** is text: `{"v":1,"type":…,"data":{…}}`, readable, with field names repeated in every frame. **CMP** is our binary protocol: a 12-byte header (magic "CM", version, type code, payload length, CRC-32) followed by TLV fields that use 1-byte tags instead of names. CMP frames are 29–43 % smaller for typical messages. JSON is about 2× faster to encode and decode, because `JSON.parse` is native C++ while our codec is JavaScript.

**Q2. Walk me through the bytes of a CMP frame.**
Take `SYNC {last: 5}`:
- `43 4D` = "CM";
- `01` = version;
- `02` = SYNC;
- `00 00 00 0B` = payload length 11;
- `D0 90 88 81` = CRC-32;
- then one TLV: tag `08` (last), length `00 08`, and the float64 value of 5.0, which is `40 14 00 00 00 00 00 00`.

That is 23 bytes in total. The same message in JSON is 39 bytes.

**Q3. How does the receiver know where a CMP message ends?**
The header's 4-byte payload length. Over WebSocket, message boundaries also exist, so we additionally *check* that the declared length equals the actual length. A truncated or padded frame is rejected with `BAD_LENGTH`.

**Q4. Why a CRC if TCP already has a checksum?**
TCP's 16-bit ones'-complement checksum misses some error patterns, and corruption can also happen outside TCP's protection (in application buffers, proxies or bugs). CRC-32 gives end-to-end integrity at our layer. The test flips one bit and gets `BAD_CHECKSUM`. A CRC is not cryptographic, though: it protects against accidents, not attackers.

**Q5. What does "correct encapsulation" mean in your project, and how do you ensure it?**
Every message is wrapped in a well-defined envelope (a JSON envelope, or a CMP header plus TLV), carried in a Socket.IO packet, inside a WebSocket frame, a TCP segment, an IP packet and an 802.11 frame. We guarantee our layer is correct by validating against a strict schema on **both** encode and decode. Malformed input gets an `ERROR` reply without dropping the connection; the test sends invalid JSON, a bad CMP length and a forged MSG.

**Q6. Why TLV instead of fixed positions?**
Optional fields (`rtt?`, `dup?`, `cid?`) can simply be left out, fields can appear in any order, and new fields can be added in a later version without breaking parsers. Lists are natural: you repeat the tag.

**Q7. Why encode numbers as float64?**
JavaScript numbers *are* float64, so there is no conversion, and every integer below 2^53 (about 9×10^15) is exact. That covers message ids and millisecond timestamps for thousands of years. Variable-length integers would save a few bytes, but would add complexity to explain and debug.

**Q8. How can a JSON phone talk to a CMP phone?**
The server decodes with the sender's codec into a logical `{type, data}`, stores it, and encodes for each recipient using that recipient's codec. `createEncodeCache` ensures a broadcast is encoded at most once per protocol.

**Q9. What happens if a client sends `MSG` pretending to be someone else?**
`MSG` isn't in `CLIENT_TYPES` (`SEND, SYNC, PING, TYPING`), so the server answers `ERROR FORBIDDEN_TYPE`. The sender of a real message is always taken from the authenticated socket (`socket.data.username`), never from the frame.

**Q10. How do you prevent XSS in the chat UI?**
Every user-controlled string (bodies, names, group names) goes through `escapeHtml()`, which turns `& < > " '` into entities before it is inserted into `innerHTML`. So a message containing `<script>` is displayed as plain text, never run.

**Q11. How is the UI responsive?**
It is mobile-first CSS. At ≤ 760 px it shows one pane at a time (the conversation list, or a chat with a back button), toggled by `body.show-chat`. It uses `100dvh` and safe-area insets for phones, 16 px inputs (no iOS zoom), and `unicode-bidi: plaintext` for Arabic. Above 760 px it uses a two-column grid. The headless test checks there is no horizontal overflow at 390 px.

**Q12. Why does the JSON encoder beat CMP on CPU even though CMP is smaller?**
`JSON.stringify` and `JSON.parse` are implemented in optimised C++ inside V8, while our CMP codec runs as JavaScript and also computes a CRC. On a fast LAN, CPU dominates, so JSON gets more messages/s on localhost. On a slow or congested Wi-Fi link, fewer bytes means less airtime, which is where CMP helps.

**Q13. If you added a new field, e.g. `replyTo`, what changes?**
Add `replyTo: [19, 'num']` to `FIELDS` and `'replyTo?'` to the `SEND` and `MSG` schemas. Both codecs pick it up automatically. Old CMP decoders would reject unknown tag 19, so for compatibility we would bump the version or make decoders skip unknown tags.

## Try it yourself
1. In DevTools → Network → WS on a phone-sized window, look at the JSON frames as text, then switch to CMP and see binary frames.
2. `node -e "const C=require('./shared/cmpProtocol');console.log(Buffer.from(C.encode({type:'SYNC',data:{last:5}})))"`, then decode the bytes by hand.
3. In a test, flip any byte of a CMP frame and observe which error code you get.
