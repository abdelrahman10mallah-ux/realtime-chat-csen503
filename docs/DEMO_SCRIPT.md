# 5-Minute Live Demo Script

> Timeliness is graded, and delays from technical issues or absent members cost points. **Do the setup before you walk in**, and rehearse this script at least twice with a timer.

## Before the appointment (15 minutes before)
- [ ] Laptop charged, and **all 4 phones charged** with Chrome/Safari.
- [ ] Decide the network: if campus Wi-Fi blocks phone-to-laptop traffic, use **one phone's hotspot** (test this at the university beforehand).
- [ ] `npm start`. Write the printed `http://192.168.x.x:3000` on a sticky note.
- [ ] Fresh demo data: stop the server, `npm run reset-db`, `npm start`, and log out on each phone so accounts are created live. *Or* keep pre-created accounts (`student1`…`student4`) to save about 30 s.
- [ ] On the laptop, open `http://localhost:3000/stats.html` full-screen: the TA watches this.
- [ ] Each phone has the chat page open and is logged in. 2 phones on **JSON**, 2 on **CMP**.
- [ ] Turn screen auto-lock off on the phones (or set it to 5 minutes).
- [ ] The printed design PDF is in hand.

## Roles
- **Narrator**: Student 1, at the laptop/dashboard.
- **Phone A**: Student 1 (JSON) · **Phone B**: Student 2 (CMP) · **Phone C**: Student 3 (JSON) · **Phone D**: Student 4 (CMP).

## Script (≈ 4:30)

| Time | Who | Action | What to say (short) |
|---|---|---|---|
| 0:00 | S1 | Point at the dashboard: **4 active connections**, the clients table with 4 IPs, protocols and `websocket` | "The laptop is the server on our Wi-Fi. All four phones are connected over WebSocket. You can see their IPs, protocols and live RTT." |
| 0:25 | S2 → S1 | B sends a DM to A; A replies | "Bidirectional, real-time. B speaks CMP binary, A speaks JSON, and the server translates." |
| 0:50 | S4 | D creates group "CSEN 503 Team" with everyone and sends "hello team" | "Additional feature 2: group chat. The group appears instantly on all phones." |
| 1:15 | S1, S3 | A and C reply in the group; point at the dashboard msgs/s and bytes per protocol | "Separate chat logs per DM and per group. The dashboard shows messages/s and that CMP frames are smaller." |
| 1:45 | S2 | **Offline test**: B turns on **Airplane mode**. A and C send 2 messages to the group. B (still offline) types 2 messages; they show 🕓 and "2 queued" | "B is offline. Its messages wait in a persistent outbox, and the others' messages are stored on the server." |
| 2:15 | S2 | B turns Airplane mode **off** | "No refresh: on reconnect, B syncs everything after its last id and flushes its outbox. Everything appears exactly once: no loss, no duplicates." Point at "duplicates suppressed" / "messages replayed on reconnect" on the dashboard |
| 2:50 | S3 | C closes the browser tab completely | "One client dropping doesn't disturb the others." A and B keep chatting; the dashboard shows 3 connections and the event log shows the disconnect |
| 3:10 | S3 | C reopens the page: logged in, history intact | "Additional feature 1: accounts and persistent storage. History comes from the database." |
| 3:30 | S4 | Optional: log into D's account in the laptop browser; the whole history appears | "Same account on a new device: full history." |
| 3:50 | S3 | On phone C tap **CMP** in the toggle, send a message | "Protocols can be switched live." |
| 4:05 | S1 | Tap the RTT pill on a phone: "RTT avg … p95 … loss 0 %" | "Built-in latency test, used for our Wi-Fi near/far performance metric." |
| 4:20 | All | Done | "Design document, protocol spec and performance results are in the repo and the printout." |

## If something goes wrong (stay calm, about 20 s fixes)
| Symptom | Fix |
|---|---|
| A phone shows "offline — reconnecting…" for a long time | Toggle Wi-Fi on the phone, or pull to refresh: the session and history survive |
| A phone can't open the page at all | Check the IP on the sticky note; check that the phone's Wi-Fi is the same network; switch to the backup hotspot |
| Laptop IP changed (new network) | Restart `npm start` and read the new IP from the banner |
| Server crashed or was closed | `npm start` again: data persists and phones reconnect by themselves |

## After the demo: oral defense
Each member gets about 1 minute per question. Have the repository open in VS Code on the laptop to point at code (see the "Where in the code is…" table in `SYSTEM_OVERVIEW.md`).
