# Student 4: Accounts, Database, Group Chat & App Logic

> **You own:** user accounts with saved history, the SQLite database, group chat, and the browser app logic.
> **Grading items you defend first:** "User registration and persistent database storage" (3 checks), "Group chat functionality" (3 checks), and the "Additional functionality" section of the report.

## 1. Responsibilities
- Let users register and log in, with passwords stored as hashes (never in plain text).
- Save every message in a database, so a new device shows the full history, even after a server restart.
- Let users create groups. Members receive group messages, and only members can write to a group.
- Run the browser logic: login screen, chat list, sending messages, and reacting to buttons.

## 2. Your files

| File | What it does |
|---|---|
| `server/database.js` | Creates the SQLite tables and holds every database query (users, sessions, conversations, members, messages) |
| `server/api.js` | REST API: register, login, logout, who am I, list users, list and create groups |
| `public/js/app.js` | Browser logic: login, app state, sending messages, groups, button events |
| `tests/features.test.js` | 4 tests: register/login rules, no valid login means no connection, history on a second device, group chat and permissions |

## 3. How your code works

### 3.1 `database.js`: storing everything
- Uses `node:sqlite`, the database built into Node.js 22.13+, so nothing extra to install. All data is in one file: `data/chat.db`.
- Tables:
  - `users`: username, password hash, salt.
  - `sessions`: login tokens.
  - `conversations`: each chat, direct or group.
  - `members`: who is in which conversation.
  - `messages`: every message ever sent.
- Message ids come from `AUTOINCREMENT` (1, 2, 3, ...). They give the order of messages and are used for sync.
- A direct chat id is made from the two usernames in sorted order, e.g. `dm:ahmed:mona`. Both phones compute the same id.
- A group id looks like `group:1`, `group:2`, and so on.
- WAL mode is on, which keeps writes safe and fast.

### 3.2 `api.js`: accounts and groups
- **Register:** checks the username (3 to 20 letters, digits, or `_`) and the password (at least 4 characters). A taken name gets an error (409). Creates a random salt, stores the hash, and returns a login token.
- **Login:** hashes the typed password with the user's salt and compares it with the stored hash. A wrong username and a wrong password get the same message, so nobody can find out which usernames exist.
- **Passwords:** hashed with `scrypt`, a slow one-way function. The original password cannot be recovered from the hash.
- **Tokens:** 64 random hex characters, saved in `sessions`. The phone sends the token with every request as `Authorization: Bearer <token>`.
- **Create group:** the creator is always a member. The group needs at least 2 members, all must exist, and the name must be 1 to 40 characters.

### 3.3 `database.js`: the important functions
- `saveMessage()`: uses `INSERT OR IGNORE`. If the same sender and client id already exist, nothing new is saved. This is how duplicates are blocked.
- `getMessagesAfter(username, lastId)`: returns messages with an id greater than `lastId`, in the user's conversations only. With `lastId = 0`, this returns the whole history.
- `checkConversationForSend()`: decides who may write. The sender must be in the chat, and the other user must exist for direct chats. Otherwise it returns an error such as `NOT_MEMBER`.
- `createGroup()` and `createConversation()`: save the group and all its members in one transaction. Either everything is saved or nothing is.

### 3.4 `app.js`: the browser side
- Saves the login token and the chosen protocol in `localStorage`, so a page reload keeps you logged in.
- `startChat()`: checks who you are, loads users and groups, then connects to the server.
- `addMessage()`: if a message with the same client id is already on screen, it updates that message instead of adding a copy.
- Message status: 🕓 pending (not confirmed yet), ✓ sent (saved on the server), ⚠ failed (refused by the server).
- When the phone reconnects, it reloads users and groups, so a group created while the phone was offline appears.

## 4. Key functions and tools
- **SQLite (`node:sqlite`):** `prepare`, `run`, `get`, `all`, and `exec` for `BEGIN`, `COMMIT`, `ROLLBACK`.
- **`crypto`:** `randomBytes` for salts and tokens, `scryptSync` for password hashes.
- **Express:** `router.post`, `router.get`, and the `requireLogin` middleware.
- **Browser:** `fetch`, `localStorage`, `addEventListener`.

## 5. How your code interacts with the rest
- `server/app.js` (Student 1) opens your database and mounts your API at `/api`.
- `chat.js` (Student 2) uses your database functions to check tokens, check permissions, save messages, and sync history.
- `api.js` calls `chat.isOnline()` and `chat.notifyGroupCreated()` from Student 2.
- `app.js` creates Student 2's `ChatConnection` and uses Student 3's `ui.js` to draw the screen.

## 6. Concepts you must know
- **Hash vs encryption:** a hash cannot be reversed. Encryption can be reversed with a key. We store hashes, so even we cannot read passwords.
- **Salt:** random data added before hashing, so two users with the same password get different hashes.
- **Token:** a random secret that proves who you are. Sent with every request.
- **SQL injection:** putting user text directly into SQL can change the query. We use `?` placeholders, so user text is only treated as data.
- **Transaction:** several changes that all happen, or none do.
- **UNIQUE constraint:** no two rows can have the same values, which blocks duplicate messages.
- **Persistence:** data stays after the server restarts, because it is stored in a file on disk.

## 7. Why it was designed this way
- **SQLite:** no separate database server, one file, and it comes built into Node.js 22.
- **Message ids from the database:** a simple, ordered cursor for sync.
- **`INSERT OR IGNORE` with UNIQUE:** the database itself blocks duplicates, not the browser.
- **Sorted usernames in direct-chat ids:** both users compute the same conversation id without talking to each other.
- **One transaction for groups:** no half-created groups.

## 8. Known limits (be honest about these)
- **Plain HTTP:** passwords and tokens are not encrypted on Wi-Fi. A real app would use HTTPS.
- **Tokens never expire,** and logout only removes the token on the current device.
- **Passwords need only 4 characters.** A real app would require more.
- **No password reset.**
- **Token in localStorage:** anyone who can use that browser can use the token.
- **Groups are fixed:** members cannot be added, removed, or leave, and groups cannot be deleted.
- **Full history on every reload:** the phone does not save its sync position, so it downloads everything again. This gets slower as chats grow.

## 9. Oral-defense questions with model answers

**Q1. How do users register and log in?**
Register checks the username and password, creates a random salt, hashes the password with scrypt, and saves the user. Login hashes the typed password with the same salt and compares the result. Both return a token.

**Q2. How are passwords stored?**
Only as scrypt hashes with a random salt. Nobody, including us, can read the original password.

**Q3. How does a new phone see the old messages?**
After login, the phone asks for everything after message id 0. The server returns every message in the user's conversations, oldest first.

**Q4. How do you stop duplicate messages?**
The messages table has `UNIQUE (sender, client_id)`, and inserts use `INSERT OR IGNORE`. A resent message has the same client id, so the database ignores it.

**Q5. How do group messages reach everyone?**
The group is one conversation with a member list. When someone sends a message, the server checks membership, saves the message once, and delivers it to every member's connected devices.

**Q6. Can someone who is not in a group write to it?**
No. `checkConversationForSend()` returns `NOT_MEMBER`, and the message is refused.

**Q7. Why use a transaction when creating a group?**
So the group and all its members are saved together. If something fails halfway, everything is rolled back.

**Q8. How do you prevent SQL injection?**
We never put user text into the SQL string. We use `?` placeholders and pass the values separately.

**Q9. Why are the usernames sorted in a direct-chat id?**
`dm:ahmed:mona` is the same no matter who sends first, so both phones use the same conversation.

**Q10. What is the weakest part of your system?**
The connection is plain HTTP, tokens never expire, and passwords need only 4 characters. The fixes are HTTPS, token expiry, and a stronger password rule.

## Try it yourself (5-minute experiments)
1. Register two users, send messages, then reload the page. The history should still be there.
2. Open a private window, log in as the same user, and check that the history appears.
3. Create a group with 3 members, send a message, and check that every member sees it.
4. Stop the server with Ctrl+C, start it again with `npm start`, reload the page, and check that no messages are lost.
