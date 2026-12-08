# Submission Checklist: Grading Items → Evidence

Tick each box before the TA appointment.

## Demo grading checklist
| Item | Points | Evidence in the demo | Evidence in code / tests | ☐ |
|---|---|---|---|---|
| All clients successfully connect | 1 | Dashboard shows 4 phones with IPs | `server/network.js`, `config.HOST=0.0.0.0`; `network.test.js` | ☐ |
| Simultaneous multiple connections | 1 | 4 phones at once | `connectionManager.js`; `network.test.js`, stress test | ☐ |
| Bi-directional exchange between all clients | 1 | DMs + group, JSON ↔ CMP | `socketHandlers.SEND`/`broadcast`; `reliability.test.js` | ☐ |
| Instant sync after reconnecting from offline | 1 | Airplane mode on/off, no refresh | `connection.onConnect` → `SYNC`; reconnect test | ☐ |
| No message loss | 1 | Messages typed offline arrive | Outbox + ACK + persist-before-ACK; lost-ACK + stress tests | ☐ |
| No message duplication | 1 | Each message shown once; "duplicates suppressed" counter | `INSERT OR IGNORE` + UNIQUE; dup test | ☐ |
| Correct message encapsulation | 1 | No errors in the event log | `validate()`, CMP checks; protocol tests | ☐ |
| Responsive, clean UI with distinct chat logs | 1 | Phones show a separate log per DM/group | `style.css`, `ui.js`, `store.js` | ☐ |
| Well-documented, clean, modular code | 1 | Repo structure in VS Code | Header comments in every file, `docs/` | ☐ |
| Server real-time metrics | 1 | `/stats.html` live | `server/stats.js` | ☐ |
| Server handles closed sockets gracefully | 1 | Close one phone's tab; others keep chatting | `disconnect` handler, try/catch; graceful test | ☐ |
| ≥ 2 application-layer protocols (one custom) | 3 | JSON/CMP toggle on phones; dashboard per-protocol table | `shared/jsonProtocol.js`, `shared/cmpProtocol.js`, `docs/PROTOCOLS.md` | ☐ |
| Additional feature 1: registration + persistent DB | 3 | Login; history on a 2nd device | `authService.js`, `database.js`; features test | ☐ |
| Additional feature 2: group chat | 3 | Create a group live, fan-out | `conversationService.createGroup`; features test | ☐ |

## PDF grading checklist
| Item | Where | ☐ |
|---|---|---|
| Clear description of the application-layer protocol implementations (×3) | `DESIGN.md` §4 (+ `PROTOCOLS.md`) | ☐ |
| Clear description of the additional functionality (×3) | `DESIGN.md` §5 | ☐ |
| Design decisions per IP-stack layer | `DESIGN.md` §2 link/network, §3 transport, §4 application | ☐ |
| 3 performance metrics (1 point each) | `DESIGN.md` §6: M1 latency, M2 protocol comparison, M3 scalability | ☐ |
| ≥ 1 comparison for the additional functionality | `DESIGN.md` §6: M4a group vs DM, M4b DB sync, M4c persistence | ☐ |
| ≤ 3 pages, single-spaced, 11–12 pt, PDF | `docs/DESIGN.pdf` (3 pages, 11 pt) | ☐ |
| Clearly organised sections and bullet points | ✓ | ☐ |
| **Physical copy** handed to the TA + soft copy in the repo | Print `docs/DESIGN.pdf` | ☐ |
| Well-structured, documented GitHub repo | README, `docs/`, comments | ☐ |

## Before you print the PDF
- [ ] Put the team names, IDs and the repo URL in the first lines of `docs/DESIGN.md` (and in the README table).
- [ ] Fill in the M5 Wi-Fi row with your real phone measurements (`docs/PERFORMANCE.md` procedure).
- [ ] Optionally rerun `npm run bench` on your own laptop and update the numbers in §6.
- [ ] Re-export the PDF (VS Code "Markdown PDF" extension) and check it is still ≤ 3 pages.

## Contribution & oral defense
- [ ] Every member has several meaningful commits from **their own** GitHub account (Insights → Contributors).
- [ ] Every member has read `docs/SYSTEM_OVERVIEW.md` and their own `docs/students/STUDENT_N.md`.
- [ ] Every member has made at least one change of their own to their part, and can explain it.
- [ ] Practised answering in **1 minute**: each member answers 3 random questions from another member's guide.

## Day of the demo
- [ ] Repo link ready to give the TA; TA added as a collaborator if the repo is private.
- [ ] Everything set up **before** the slot (see `DEMO_SCRIPT.md`); demo under 5 minutes.
- [ ] All 4 members present, with charged phones.
