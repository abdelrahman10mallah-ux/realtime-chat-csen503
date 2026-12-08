# Team Guide: Work Division, GitHub Workflow, Merging

> **Grading reminders from the spec:**
> - "All members must contribute meaningfully. Students with no or anomalously low contributions will receive a zero."
> - "You must remain the lead designer, validate outputs, and demonstrate deep understanding of all components."
>
> This guide makes sure every member (1) owns a real, equal slice of the code, (2) commits it **from their own GitHub account**, and (3) can defend it.

---

## 1. Division of work (balanced by code size and difficulty)

Line counts are non-blank lines of code and comments in each student's own files.

| | **Student 1**<br>Network, server core, monitoring, performance | **Student 2**<br>Transport layer & reliability | **Student 3**<br>Application-layer protocols & UI rendering | **Student 4**<br>Additional features & client app |
|---|---|---|---|---|
| Grading items owned | All clients connect · server metrics · performance report (3 metrics) | Simultaneous connections · bidirectional · reconnect sync · no loss · no duplication · graceful close | Two protocols (×3 points) · message encapsulation · clean UI / distinct chat logs | Feature 1: accounts + persistent DB (×3) · Feature 2: group chat (×3) |
| Server files | `server/index.js` `server/app.js` `server/config.js` `server/network.js` `server/stats.js` | `server/socket/socketHandlers.js` `server/socket/connectionManager.js` `server/services/messageService.js` `server/db/messageRepository.js` | `server/protocols/index.js` `shared/messageTypes.js` `shared/jsonProtocol.js` `shared/cmpProtocol.js` `shared/crc32.js` | `server/db/database.js` `server/db/userRepository.js` `server/db/conversationRepository.js` `server/services/authService.js` `server/services/conversationService.js` `server/routes/api.js` |
| Client files | `public/stats.html` `public/js/stats.js` `public/css/stats.css` | `public/js/connection.js` | `public/js/ui.js` `public/css/style.css` | `public/index.html` `public/js/app.js` `public/js/api.js` `public/js/store.js` |
| Tests / tools | `tests/network.test.js` `tests/e2e/browser.e2e.js` `bench/run.js` `.env.example` | `tests/reliability.test.js` `tests/helpers.js` | `tests/protocols.test.js` | `tests/features.test.js` |
| Docs | `docs/PERFORMANCE.md` (fill in the Wi-Fi table) | Reliability section of `DESIGN.md` | `docs/PROTOCOLS.md` | Feature section of `DESIGN.md` |
| Approx. size | ≈ 1 200 lines | ≈ 1 070 lines | ≈ 1 070 lines | ≈ 1 000 lines |
| Difficulty | Medium: wiring, OS networking, metrics math, benchmarking | **High**: concurrency, ordering, idempotency | **High**: binary encoding, CRC, TLV parsing | Medium-high: security (hashing, tokens), SQL schema, app state |

### Shared files (everyone edits; coordinate with a pull request)
| File | Who starts it | Who adds to it |
|---|---|---|
| `package.json`, `package-lock.json` | Student 1 (scaffold) | Anyone adding a dependency: one PR, mention it in the team chat |
| `.gitignore` | Student 1 | Anyone |
| `README.md` | Student 1 | Each student updates the rows/sections about their own part |
| `docs/DESIGN.md` / `DESIGN.pdf` | Student 3 (layout) | **Each student writes the section on their own layer**; regenerate the PDF at the end |
| `docs/DEMO_SCRIPT.md` | Student 1 | Everyone rehearses it |

### Who explains what in the oral defense
Each member must answer questions on **their own part in depth** and on the **whole system at the level of `docs/SYSTEM_OVERVIEW.md`**. TAs often ask a member about someone else's part, so read all four guides once.

---

## 2. Making the contribution real (important)

The code already exists, generated with LLM help as the course allows. To be the **lead designer** of your part, and not just its uploader, each student should, before committing:

1. **Read every line of your files** with your study guide (`docs/students/STUDENT_N.md`) open next to them.
2. **Run your tests** (`npm test`) and **break something on purpose** to see a test fail. For example, Student 2 removes `OR IGNORE` from the INSERT and watches the duplicate test fail.
3. **Make at least one improvement of your own** and commit it separately. Ideas:
   - **S1**: add a "messages per user" table to the dashboard; record and commit your Wi-Fi near/far measurements in `PERFORMANCE.md`; add a CSV export of the stats.
   - **S2**: add *read receipts* (a new `READ` type, ✓✓); make the ACK timeout adaptive (based on the measured RTT); add a test for out-of-order ACKs.
   - **S3**: add a `HELLO`/version negotiation message to CMP; add a dark mode to `style.css`; add a test that fuzzes CMP with random bytes and checks it never crashes.
   - **S4**: add "leave group" / "add member"; add a password-change endpoint; add search inside a conversation.
4. Write the section about your part in `docs/DESIGN.md` **in your own words**.

Commits should reflect what you actually did. **Do not** fake dates, authors or co-authors.

---

## 3. Creating the GitHub repository

**Repository name:** `realtime-chat-csen503` (alternative: `relay-messenger-csen503`)

### Step 1: one member creates it (suggested: Student 1)
1. On github.com, click **New repository**.
   - Name: `realtime-chat-csen503`.
   - Visibility: **Private** (to protect your work until grading; give your TA access later), unless the TA requires Public.
   - **Do not** add a README or .gitignore, because the project has its own.
2. Go to **Settings → Collaborators → Add people** and invite the 3 other members by their GitHub usernames. Each one must **accept the email invitation**.
3. Later, add your TA as a collaborator if the repo is private (ask for their GitHub username).

### Step 2: every member clones it with GitHub Desktop
1. GitHub Desktop → **File → Clone repository** → choose `realtime-chat-csen503` → choose a local folder.
2. Open it in VS Code: **Repository → Open in Visual Studio Code**.
3. Make sure your commits carry **your** name: GitHub Desktop → File → Options → Git → your name and the email linked to your GitHub account.

### Step 3: protect `main` (recommended)
Settings → Branches → Add rule for `main`:
- ☑ Require a pull request before merging
- ☑ Require 1 approval

Everyone then reviews someone else's pull request, which also counts as contribution and helps you learn each other's parts.

---

## 4. Branch strategy

```
main ─────●──────────────●───────●───────●───────●──────●──── (always runs)
           \ scaffold    ↑       ↑       ↑       ↑      ↑
            ├─ s3/protocols ─────┘       │       │      │
            ├─ s4/accounts-db-groups ────┘       │      │
            ├─ s2/transport-reliability ─────────┘      │
            └─ s1/server-monitoring-perf ───────────────┘
```

- `main`: only working code arrives here, through pull requests.
- One feature branch per student, named `sN/<area>`, created in GitHub Desktop with **Branch → New branch** (based on `main`).
- Small, focused commits, at least 5–8 per student, over several days.
- Before opening a PR, run **Branch → Update from main**, then `npm test`.

---

## 5. Order of work and merging

The files are split so that **no two students edit the same code file**, which means merges are conflict-free. The modules depend on each other, though, so merge in this order. Everyone can still work in parallel on their branch; only the merge order matters.

| Order | Who | Branch | Merge when | Why this order |
|---|---|---|---|---|
| 0 | S1 | `s1/scaffold` | First (day 1) | `package.json`, `.gitignore`, `.env.example`, `server/config.js`, README skeleton: everyone needs these |
| 1 | S3 | `s3/protocols` | Early | `shared/` has no dependencies, and everything else uses it |
| 2 | S4 | `s4/accounts-db-groups` | After 1 | The database and services are needed by S2's message service |
| 3 | S2 | `s2/transport-reliability` | After 2 | Uses the protocols (S3) and services (S4) |
| 4 | S1 | `s1/server-monitoring-perf` | After 3 | `app.js` wires every module together, and the benchmarks need the whole server |
| 5 | S3, S4 | `s3/ui`, `s4/client-app` | After 4 | The browser client runs end-to-end only when the server is complete |
| 6 | All | `docs/final` | Last | DESIGN.pdf, filled-in Wi-Fi metrics, names in the README |

**How to merge a pull request:**
1. Push your branch in GitHub Desktop.
2. Click **Create Pull Request**.
3. Write *what* and *why*.
4. A teammate reviews it on GitHub and approves.
5. Click **Merge pull request**.
6. Everyone runs **Fetch origin → Pull** on `main`.

**If a conflict happens** (only possible in shared files): GitHub Desktop shows the file. Open it in VS Code, choose **Accept Both Changes** or edit by hand, save, commit the merge, and run `npm test`.

---

## 6. Suggested commit groups (each student commits their own files)

Write commit messages in the imperative ("Add …", "Fix …"). Commit each group **after you have read and tested it**.

### Student 1: `s1/scaffold` then `s1/server-monitoring-perf`
1. `Add project scaffold: package.json, .gitignore, .env.example, config loader`, covering `package.json`, `package-lock.json`, `.gitignore`, `.env.example`, `server/config.js`
2. `Add LAN address discovery and startup banner` (`server/network.js`)
3. `Add StatsCollector for real-time server metrics` (`server/stats.js`)
4. `Wire Express, Socket.IO, database and services in app.js` (`server/app.js`)
5. `Add entry point with graceful shutdown` (`server/index.js`)
6. `Add live monitoring dashboard` (`public/stats.html`, `public/js/stats.js`, `public/css/stats.css`)
7. `Add network and metrics integration tests` (`tests/network.test.js`)
8. `Add benchmark suite for latency, protocol, scalability, feature comparisons` (`bench/run.js`, `bench/results/`)
   - `Add headless-browser end-to-end test with 4 phone viewports` (`tests/e2e/browser.e2e.js`, `docs/screenshots/`)
9. `Record Wi-Fi near/far measurements` (`docs/PERFORMANCE.md`), plus your own improvement commit(s)

### Student 2: `s2/transport-reliability`
1. `Add ConnectionManager to track sockets per user` (`server/socket/connectionManager.js`)
2. `Add message repository with idempotent insert and sync query` (`server/db/messageRepository.js`)
3. `Add message service: store-once and since() paging` (`server/services/messageService.js`)
4. `Add socket handlers: handshake auth, frame dispatch, ACK/MSG routing` (`server/socket/socketHandlers.js`)
5. `Add graceful disconnect handling and presence broadcasts` (part of `socketHandlers.js`; commit 4 and 5 can be split by function)
6. `Add reliable client connection: outbox, retransmit, sync on reconnect` (`public/js/connection.js`)
7. `Add test helpers and reliability test suite` (`tests/helpers.js`, `tests/reliability.test.js`), plus your own improvement commit(s)

### Student 3: `s3/protocols` then `s3/ui`
1. `Define logical message model and shared schema validation` (`shared/messageTypes.js`)
2. `Implement JSON envelope protocol` (`shared/jsonProtocol.js`)
3. `Add CRC-32 implementation` (`shared/crc32.js`)
4. `Implement CMP binary protocol with TLV fields and integrity checks` (`shared/cmpProtocol.js`)
5. `Add protocol registry, negotiation and encode cache` (`server/protocols/index.js`)
6. `Add protocol unit tests and encapsulation tests` (`tests/protocols.test.js`)
7. `Write protocol specification` (`docs/PROTOCOLS.md`)
8. `Add rendering helpers with HTML escaping` (`public/js/ui.js`)
9. `Add responsive mobile-first stylesheet` (`public/css/style.css`), plus your own improvement commit(s)

### Student 4: `s4/accounts-db-groups` then `s4/client-app`
1. `Add SQLite schema and database setup` (`server/db/database.js`)
2. `Add user and session repository` (`server/db/userRepository.js`)
3. `Add registration and login with scrypt and session tokens` (`server/services/authService.js`)
4. `Add conversation repository and service: DMs, groups, membership` (`server/db/conversationRepository.js`, `server/services/conversationService.js`)
5. `Add REST API routes` (`server/routes/api.js`)
6. `Add feature tests for accounts, history and groups` (`tests/features.test.js`)
7. `Add app markup and REST client` (`public/index.html`, `public/js/api.js`)
8. `Add client message store with dedup and local cache` (`public/js/store.js`)
9. `Add app controller: login flow, state, events, group dialog` (`public/js/app.js`), plus your own improvement commit(s)

### Shared, at the end (`docs/final`)
- Each student commits their own section edits to `docs/DESIGN.md`. One person regenerates `docs/DESIGN.pdf` and commits it.
- Commit the README names and IDs and the screenshots (`docs/screenshots/`).

---

## 7. Regenerating the design PDF after editing `docs/DESIGN.md`

Any one of these works:
- **VS Code**: install the extension **"Markdown PDF"** (yzane.markdown-pdf), open `docs/DESIGN.md`, right-click → **Markdown PDF: Export (pdf)**. Check that it stays at **≤ 3 pages** with an 11–12 pt font.
- **Browser**: open the README or DESIGN file on GitHub → print → Save as PDF.

The spec allows the PDF to be "the markdown print of your repo's README".

---

## 8. Day-before checklist for the team
- [ ] `main` contains everything; a fresh `git clone` → `npm install` → `npm test` passes on the **demo laptop**.
- [ ] Each member has ≥ 5 meaningful commits **from their own account** (check GitHub → Insights → Contributors).
- [ ] The design PDF is printed (one physical copy) and `docs/DESIGN.pdf` is committed.
- [ ] Everyone has read `SYSTEM_OVERVIEW.md` and their own `STUDENT_N.md`, and has quizzed a teammate.
- [ ] The demo has been rehearsed twice with `docs/DEMO_SCRIPT.md`, timed under 5 minutes.
