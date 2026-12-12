# Student 4: Additional Features (Accounts + Persistent DB, Group Chat) & Client App

> **You own:**
> - **Additional feature 1**: user registration, login and persistent database storage, so the full history is available on any device.
> - **Additional feature 2**: group chat.
> - The database schema, the REST API, and the browser app's controller and local message store.
>
> **Grading items you defend first:** "User registration and persistent database storage…" (×3), "Group chat functionality…" (×3), and the PDF's "clear description of additional functionality" (×3).

## 1. Responsibilities
- Design the SQLite schema and the data-access code for users, sessions, conversations and members.
- Secure registration and login: password hashing and session tokens.
- Conversations: DMs created automatically, groups created explicitly, and membership checks on every message.
- The REST API used by the phones.
- The browser app: login flow, application state, wiring the real-time connection to the UI, the local chat store and cache, and the group dialog.

## 2. Your files

| File | What it does |
|---|---|
| `server/db/database.js` | Opens SQLite (WAL, foreign keys), creates the 6 tables + indexes, `getServerId()` |
| `server/db/userRepository.js` | Prepared statements: users and sessions |
| `server/db/conversationRepository.js` | Prepared statements: conversations, members; `create` inside a transaction |
| `server/services/authService.js` | `register`, `login` (scrypt + `timingSafeEqual`), `verifyToken`, `logout` |
| `server/services/conversationService.js` | `dmId`, `resolveForSend`, `createGroup`, `listForUser`, membership |
| `server/routes/api.js` | REST endpoints + `requireAuth` middleware |
| `public/index.html` | App markup: login, sidebar, chat pane, group dialog, script order |
| `public/js/api.js` | `fetch` wrapper with a Bearer token and error handling |
| `public/js/store.js` | `MessageStore`: per-conversation logs, dedup by id, pending→sent, unread, localStorage cache |
| `public/js/app.js` | Controller: login/register, startChat, connection events → state → render, actions |
| `tests/features.test.js` | Group delivery + non-member blocked; auth refused; unknown user; history on a 2nd device |

## 3. How your code works

### 3.1 Database schema (`database.js`)
```
users(username PK, password_hash, salt, created_at)
sessions(token PK, username → users, created_at, expires_at)
conversations(id PK "dm:a:b" | "g:<hex>", kind CHECK('dm','group'), name, created_by, created_at)
conversation_members(conv_id → conversations, username → users, joined_at, PK(conv_id, username))
messages(id INTEGER PK AUTOINCREMENT, conv_id, sender, client_msg_id, body, client_ts, server_ts, protocol,
         UNIQUE(sender, client_msg_id))
meta(key PK, value)          -- server_id
indexes: conversation_members(username), messages(conv_id, id)
```
- `PRAGMA journal_mode = WAL`: readers don't block the writer, and a crash can't corrupt the database.
- `synchronous = NORMAL`: safe with WAL and much faster than FULL.
- `foreign_keys = ON`: SQLite enforces the references.
- `getServerId()` stores a random id once per database. Clients compare it at login and drop stale caches if the database was reset.

### 3.2 Repositories: prepared statements
- `db.prepare(sql)` compiles the SQL once. `.run/.get/.all(params)` binds values separately from the SQL text, which **prevents SQL injection** (a username like `x'; DROP TABLE users;--` is just a string).
- `conversationRepository.create` uses our `transaction(db, fn)` helper (BEGIN … COMMIT, ROLLBACK on error), so the conversation row and *all* member rows are inserted **atomically**: all or nothing.
- `listForUser` joins `conversation_members` to find the user's conversations, plus a sub-query for the last message id.

### 3.3 Feature 1: accounts (`authService.js`)
- **Register**:
  1. Normalise the username (trim, lowercase) and check the regex `^[a-z0-9_]{3,20}$`; the password must be ≥ 4 characters.
  2. Reject a taken name (409).
  3. Generate a random 16-byte **salt** and store `scrypt(password, salt, 64)`.
  4. Issue a token.
- **Login**: recompute scrypt with the stored salt and compare with **`crypto.timingSafeEqual`**. "Unknown user" and "wrong password" return the *same* error, so an attacker can't probe which usernames exist.
- **Tokens**: `crypto.randomBytes(32)` gives 256 bits, stored in hex in `sessions` with an expiry (7 days by default). `verifyToken` checks existence and expiry.
- **Where the token is used**:
  - REST: `Authorization: Bearer <token>` (`requireAuth` middleware).
  - Socket.IO: `auth.token` in the handshake (S2's `io.use`).
  - Browser: kept in localStorage, so reopening the page logs you in automatically.

### 3.4 Persistent storage → history on any device
- Every message is a row in `messages` and is never deleted.
- A **new device** has an empty cache, so its `lastId = 0` and `SYNC {last: 0}` returns the user's **entire history**, paged. The test logs Dina in on a second "device" and checks that all her messages arrive.
- A server restart loses nothing: the browser test restarts the server mid-conversation.

### 3.5 Feature 2: conversations and groups (`conversationService.js`)
- **DM id** = `dm:` + the two usernames **sorted** (`dmId('mona','ahmed') = 'dm:ahmed:mona'`), so both people compute the same id without asking the server.
- `resolveForSend(convId, sender)` runs on **every SEND**:
  - **DM**:
    - check the format;
    - check that the names are sorted (exactly one canonical id per pair);
    - check that the sender is one of the two;
    - check that the other user exists;
    - **create the conversation on first use**;
    - return the 2 members.
  - **Group**:
    - check that the group exists and that the sender is a member;
    - return all members.
  - Anything else: `BAD_CONV`. Errors carry an HTTP-like `status`, and S2 turns them into `ERROR {code, cid}`.
- `createGroup(creator, name, members)`:
  - the name must be 1–40 characters;
  - members are de-duplicated and the creator is always added;
  - 2–50 members, and all must exist;
  - id = `g:` + 6 random bytes in hex;
  - one transaction inserts the group and its members.
- Then `api.js` calls `realtime.notifyGroup(group)` (S2), and every member's open devices receive a `GROUP` frame immediately. The group appears in their sidebars without a refresh.
- **Separate chat logs**: each conversation id is its own log, both on the server (`conv_id`) and on the client (`store.convs[convId]`), with its own unread badge.

### 3.6 REST API (`routes/api.js`)
| Method | Path | Auth | Returns |
|---|---|---|---|
| POST | `/api/register` | – | `{username, token}` |
| POST | `/api/login` | – | `{username, token}` |
| POST | `/api/logout` | ✓ | `{ok}` |
| GET | `/api/me` | ✓ | `{username, serverId}` |
| GET | `/api/users` | ✓ | `[{username, online}]` |
| GET | `/api/conversations` | ✓ | groups and DMs with members |
| POST | `/api/groups` | ✓ | the new group (and pushes `GROUP` to members) |
| GET | `/api/protocols`, `/api/stats` | – | protocol list, metrics snapshot |

- `handle(fn)` wraps each route: errors that carry a `status` become `{error, message}` JSON with that status; anything else becomes 500 without leaking a stack trace.
- `express.json({limit:'16kb'})` limits body size.

### 3.7 Client app
- **`api.js`**: `Api.request(method, path, body)` adds a JSON content type and the Bearer token. A network failure becomes "Cannot reach the server. Check the Wi-Fi connection." A non-2xx response throws `ApiError(status, code, message)`.
- **`store.js` (`MessageStore`)**:
  - `convs[convId]`: ordered list. Confirmed messages are sorted by id; pending ones go at the end, by time (`insertSorted`).
  - `ids: Set` of server ids: `addServerMessage` returns `false` for a duplicate.
  - `addPending(entry)` shows your message instantly with 🕓. `markAcked` gives it its id and ✓. When your own message comes back (from a sync or another device), it replaces the pending copy by `cid`.
  - `lastId` is advanced only through `advanceLastId` (S2's connection decides *when*).
  - `unread[convId]` counters.
  - The cache is saved to localStorage with a **debounce** (300 ms), so a 500-message sync doesn't write 500 times. Each conversation keeps at most 500 messages in the cache.
- **`app.js`**:
  - **Boot**: if a token exists → `startChat(token)`, else show the login form.
  - `startChat`:
    1. `Api.me()`; drop the cache if the `serverId` changed;
    2. `new MessageStore(me)`;
    3. load users and groups in parallel;
    4. show the chat view;
    5. `connect()`.
  - `connect()` creates S2's `ChatConnection` and **subscribes to its events**:
    - `message` → `onMessage` (dedup, unread count, refresh lists for unknown groups or users);
    - `ack` → `markAcked`;
    - `failed` → mark ⚠ and show a toast;
    - `presence` / `onlineList` → online set;
    - `group` → add to the sidebar and show a toast;
    - `typing` → "x is typing…" for 3 s;
    - `status` / `rtt` / `outbox` → indicators.
  - **Render**: `scheduleRender()` batches many updates into one `requestAnimationFrame`. `conversationItems()` builds the sidebar (groups plus one DM per user, sorted by the latest message) and calls S3's `UI.*`.
  - **Actions**:
    - `openConversation` (clears unread, switches the pane on mobile);
    - `sendCurrent` (`conn.sendMessage` + `store.addPending`);
    - the group dialog (`<dialog>`);
    - the protocol toggle;
    - typing events (throttled to 1 per 2 s);
    - tapping the RTT pill runs the latency test.

## 4. Key functions, variables, libraries
- **Node `crypto`**: `scryptSync`, `randomBytes`, `timingSafeEqual`.
- **node:sqlite** (built into Node ≥ 22.13): `new DatabaseSync(path)`, `exec` (PRAGMAs, schema, BEGIN/COMMIT/ROLLBACK), `prepare`, `run/get/all`; our `transaction()` helper in `database.js`.
- **Express**: `Router`, `express.json`, middleware `(req, res, next)`, `res.status().json()`.
- **Browser**: `fetch`, `localStorage`, `<dialog>.showModal()`, `requestAnimationFrame`, `matchMedia`, `visibilitychange`.
- **Your names**: `openDatabase`, `getServerId`, `createUserRepository`, `createConversationRepository`, `createAuthService`, `AuthError`, `createConversationService`, `ConversationError`, `dmId`, `resolveForSend`, `createGroup`, `listForUser`, `createApiRouter`, `requireAuth`, `MessageStore`, `startChat`, `connect`, `onMessage`, `conversationItems`, `scheduleRender`.

## 5. How your code interacts with the rest
- **S1's `app.js`** creates your repositories and services and mounts your router at `/api`.
- **S2** calls `auth.verifyToken` (handshake), `conversations.resolveForSend` / `members` / `isMember` (routing) and uses your tables through `messageRepository`. Your router calls S2's `realtime.notifyGroup` and `isOnline`.
- **S3**: your `app.js` calls `UI.*` to render; `index.html` loads S3's shared codecs before S2's `connection.js`.
- **S1's stats**: `/api/stats` exposes `stats.snapshot()`.

## 6. Networking and system concepts you must know
- **REST over HTTP**: a stateless request/response protocol. GET reads; POST creates or acts. Status codes: 200, 400 (bad input), 401 (not authenticated), 403 (not allowed), 404, 409 (conflict: username taken), 500.
- **HTTP vs WebSocket in one app**: HTTP for one-off request/response (login, create group); a WebSocket for continuous bidirectional real-time traffic. Both run on the same port.
- **Authentication**:
  - Passwords are **hashed, not encrypted**: a hash is one-way, so even we can't read them.
  - The **salt** defeats precomputed rainbow tables, and two users with the same password get different hashes.
  - **scrypt** is deliberately slow and memory-hard, which makes brute force expensive.
  - **Timing-safe comparison** avoids leaking information through response time.
  - **Bearer tokens**: possession equals identity, so they must be random and unguessable (256 bits).
  - *Limitation to mention honestly*: we use plain HTTP on the LAN, so tokens travel unencrypted. HTTPS (TLS) would be needed for real deployment.
- **Database concepts**:
  - primary and foreign keys;
  - a UNIQUE constraint (used for dedup);
  - indexes (fast `conv_id, id` range scans);
  - **transactions (ACID)**;
  - WAL journaling.
- **Client-side caching** with server reconciliation: the cache makes the app instant and usable offline; the server stays the source of truth.

## 7. Why it was designed this way
- **SQLite**: zero setup (a single file), fast, ACID, perfect for one laptop server. Node's built-in `node:sqlite` needs no installation or compilation, and it is synchronous, which keeps code simple and gives race-free id ordering on Node's single thread.
- **Separate repositories (SQL) and services (rules)**: the SQL is in one place and the business rules are readable and testable.
- **Lazy DM creation**: no "start chat" step, and no empty conversations in the DB.
- **Sorted DM id**: both sides agree on the id with no lookup.
- **Groups via REST plus a live `GROUP` push**: creation is a request/response action (we need the new id back), and notifying members is real-time.
- **Membership check on every SEND** (not just in the UI): never trust the client.
- **Same error for unknown user and wrong password**: prevents username enumeration.

## 8–9. Oral-defense questions with model answers

**Q1. What are your two additional features, and how do they meet the spec?**
(1) User registration with persistent database storage: accounts with hashed passwords, and every message stored in SQLite, so the full history appears on any device after login and survives restarts. (2) Group chat: users create named groups of 2–50 members, members are notified live, and messages fan out to all members' devices. Both are tested automatically and in the browser test.

**Q2. How are passwords stored?**
Never in plain text. A random 16-byte salt is generated per user, and we store `scrypt(password, salt)` (64 bytes, hex) plus the salt. At login we recompute and compare with `timingSafeEqual`. scrypt is slow and memory-hard on purpose, so stolen hashes are expensive to crack, and the salt makes rainbow tables useless.

**Q3. How does the server know who sent a message?**
At login the server issues a random 256-bit token, stored in `sessions`. The phone sends it in the Socket.IO handshake. S2's middleware calls `verifyToken`, gets the username, and stores it in `socket.data.username`. The `from` field of every message comes from that, never from the client's frame.

**Q4. How do I see my old messages on a new phone?**
Log in on the new phone. Its cache is empty, so `lastId = 0`, and the connection sends `SYNC {last: 0}`. The server queries every message in all your conversations from the database, in pages of 500, and the store fills each conversation's log.

**Q5. How do you make sure users see only their own conversations?**
The sync query joins `conversation_members` on the requesting username, so only conversations you belong to are returned. Every SEND goes through `resolveForSend`: a DM must include you; for a group you must be a member (otherwise `NOT_MEMBER`). The test has an outsider try to post into a group and try to write to `dm:bob:carol`, and both are rejected.

**Q6. What is a DM id and why are the names sorted?**
`dm:<a>:<b>` with the usernames sorted alphabetically. Whether Ahmed writes to Mona or Mona writes to Ahmed, the id is `dm:ahmed:mona`: one shared chat log, computed independently on both phones. The server rejects unsorted ids so there is exactly one canonical id per pair.

**Q7. What happens when a group is created?**
`POST /api/groups` → `createGroup` validates the name and members and inserts the group and members in **one transaction** → `realtime.notifyGroup` sends a `GROUP` frame to every open device of every member. Their sidebars update instantly, and the creator's app opens the group.

**Q8. Why a transaction for group creation?**
If the insert failed halfway (e.g. a constraint error on the 3rd member), we would have a group with partial membership. A transaction makes it all-or-nothing (atomicity, the A in ACID).

**Q9. How do you prevent SQL injection?**
All SQL uses prepared statements with `?` placeholders. Values are bound separately and never concatenated into SQL text, so input can never change the query structure.

**Q10. How does the client avoid showing a message twice?**
`MessageStore.ids` is a Set of server ids already shown. `addServerMessage` returns `false` for a known id. Your own message is first shown as *pending*, keyed by its `cid`, and is replaced in place when the ACK or echo arrives with the real id.

**Q11. Why both localStorage and the server database?**
The server DB is the source of truth: durable and shared across devices. The local cache shows history instantly when the page opens and while offline, and reduces how much has to be synced. If the server DB is reset, the changed `serverId` tells the client to throw the cache away.

**Q12. What are the weaknesses of your authentication, and how would you improve it?**
Traffic is plain HTTP on the LAN, so tokens and passwords could be sniffed on the same Wi-Fi. We would add HTTPS (TLS). Other improvements: rate-limit login attempts, enforce stronger passwords, and add token rotation. For a course LAN demo, this level is appropriate, and the design keeps hashing and tokens correct.

**Q13. Why SQLite and not MongoDB or MySQL?**
Zero installation (a single file next to the code), ACID transactions, very fast for one server, and SQL constraints (UNIQUE, foreign keys) give us deduplication and integrity for free. A client-server database would add setup and failure points without benefit for a 4-phone LAN.

## Try it yourself
1. Open `data/chat.db` with the VS Code extension "SQLite Viewer". Look at `users` (hashes, not passwords) and `messages`.
2. Create a group on one phone and watch it appear instantly on the others.
3. Log in as yourself in a second browser: the whole history appears.
