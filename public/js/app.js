/**
 * public/js/app.js
 * ------------------------------------------------------------------
 * Application controller: login flow, state, and wiring between
 *   Api (REST) ─┐
 *               ├─► app state ─► UI (rendering)
 *   ChatConnection (real-time) ─┘        ▲
 *   MessageStore (chat logs) ────────────┘
 */
(function () {
  'use strict';

  const { $ } = UI;
  const TOKEN_KEY = 'chat:token';
  const PROTOCOL_KEY = 'chat:protocol';
  const SERVER_KEY = 'chat:serverId';

  const state = {
    me: null,
    token: null,
    protocol: localStorage.getItem(PROTOCOL_KEY) || 'json',
    users: [], // other usernames
    online: new Set(),
    groups: new Map(), // id → {id, name, members}
    active: null, // active conversation id
    store: null,
    conn: null,
    typingTimers: {},
    lastTypingSent: 0,
  };

  const dmId = (a, b) => `dm:${[a, b].sort().join(':')}`;
  const isMobile = () => window.matchMedia('(max-width: 760px)').matches;

  // =============================================================== AUTH

  async function authenticate(mode) {
    const username = $('#auth-username').value.trim().toLowerCase();
    const password = $('#auth-password').value;
    const protocol = document.querySelector('input[name="protocol"]:checked').value;
    $('#auth-error').textContent = '';
    try {
      const res = mode === 'register' ? await Api.register(username, password) : await Api.login(username, password);
      state.protocol = protocol;
      localStorage.setItem(PROTOCOL_KEY, protocol);
      localStorage.setItem(TOKEN_KEY, res.token);
      await startChat(res.token);
    } catch (err) {
      $('#auth-error').textContent = err.message;
    }
  }

  async function logout() {
    try { await Api.logout(); } catch (_) { /* token may already be invalid */ }
    if (state.conn) state.conn.close();
    localStorage.removeItem(TOKEN_KEY);
    location.reload();
  }

  // ========================================================== START CHAT

  async function startChat(token) {
    Api.token = token;
    const me = await Api.me();
    state.me = me.username;
    state.token = token;

    // If the server database was reset, our cached chat log is stale → drop it.
    if (localStorage.getItem(SERVER_KEY) !== me.serverId) {
      Object.keys(localStorage).filter((k) => k.startsWith('chat:') && (k.endsWith(':cache') || k.endsWith(':outbox'))).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(SERVER_KEY, me.serverId);
    }

    state.store = new MessageStore(state.me);
    await Promise.all([refreshUsers(), refreshConversations()]);

    $('#auth-view').classList.add('hidden');
    $('#chat-view').classList.remove('hidden');
    $('#me-name').textContent = state.me;
    UI.paintAvatar($('#me-avatar'), state.me, false);
    UI.setProtocolButtons(state.protocol);

    connect();
    render();
  }

  function connect() {
    const conn = new ChatConnection({ token: state.token, username: state.me, protocol: state.protocol, store: state.store });
    state.conn = conn;

    conn.on('status', (s) => UI.setConnectionState(s, conn.protocol));
    conn.on('rtt', (ms) => UI.setRtt(ms));
    conn.on('outbox', (n) => UI.setOutboxCount(n));
    conn.on('authFailed', () => { localStorage.removeItem(TOKEN_KEY); location.reload(); });

    conn.on('message', onMessage);
    conn.on('ack', (a) => { state.store.markAcked(a); scheduleRender(); });
    conn.on('failed', (e) => { state.store.markFailed(e.cid); UI.toast(`Not sent: ${e.text}`); scheduleRender(); });
    conn.on('error', (e) => UI.toast(`Server: ${e.text}`));
    conn.on('synced', () => scheduleRender());

    conn.on('onlineList', (members) => { state.online = new Set(members); scheduleRender(); });
    conn.on('presence', ({ user, online }) => {
      if (online) state.online.add(user); else state.online.delete(user);
      if (!state.users.includes(user) && user !== state.me) refreshUsers().then(scheduleRender);
      scheduleRender();
    });
    conn.on('group', (g) => {
      const isNew = !state.groups.has(g.conv);
      state.groups.set(g.conv, { id: g.conv, name: g.name, members: g.members });
      if (isNew) UI.toast(`You were added to “${g.name}”`);
      scheduleRender();
    });
    conn.on('typing', ({ conv, user }) => {
      if (state.typingTimers[conv]) clearTimeout(state.typingTimers[conv].timer);
      state.typingTimers[conv] = { user, timer: setTimeout(() => { delete state.typingTimers[conv]; renderTyping(); }, 3000) };
      renderTyping();
    });

    UI.setConnectionState('connecting', conn.protocol);
    UI.setOutboxCount(conn.pendingMessages().length);
    conn.connect();
  }

  function onMessage(m) {
    const isNew = state.store.addServerMessage(m);
    if (!isNew) return; // duplicate → nothing to do
    if (m.from !== state.me && (m.conv !== state.active || document.hidden || (isMobile() && !document.body.classList.contains('show-chat')))) {
      state.store.incrementUnread(m.conv);
    }
    if (m.conv.startsWith('g:') && !state.groups.has(m.conv)) refreshConversations().then(scheduleRender);
    if (m.conv.startsWith('dm:') && !state.users.includes(m.from) && m.from !== state.me) refreshUsers().then(scheduleRender);
    scheduleRender();
  }

  async function refreshUsers() {
    const users = await Api.users();
    state.users = users.map((u) => u.username).filter((u) => u !== state.me);
    users.forEach((u) => (u.online ? state.online.add(u.username) : state.online.delete(u.username)));
  }

  async function refreshConversations() {
    const convs = await Api.conversations();
    convs.filter((c) => c.kind === 'group').forEach((c) => state.groups.set(c.id, { id: c.id, name: c.name, members: c.members }));
  }

  // ============================================================ RENDERING

  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function conversationItems() {
    const store = state.store;
    const items = [];
    for (const g of state.groups.values()) {
      items.push({ id: g.id, title: g.name, isGroup: true, subtitle: `${g.members.length} members` });
    }
    for (const u of state.users) {
      items.push({ id: dmId(state.me, u), title: u, isGroup: false, online: state.online.has(u), subtitle: state.online.has(u) ? 'online' : 'offline' });
    }
    for (const it of items) {
      const last = store.lastMessage(it.id);
      it.lastKey = last ? last.id || Number.MAX_SAFE_INTEGER : 0;
      it.preview = last ? `${last.from === state.me ? 'You: ' : it.isGroup ? `${last.from}: ` : ''}${last.body}` : '';
      it.time = last ? UI.formatTime(last.sts || last.ts) : '';
      it.unread = store.unread[it.id] || 0;
    }
    // Most recent conversation first, then alphabetical.
    return items.sort((a, b) => b.lastKey - a.lastKey || a.title.localeCompare(b.title));
  }

  function describeActive() {
    const id = state.active;
    if (!id) return null;
    if (id.startsWith('g:')) {
      const g = state.groups.get(id);
      if (!g) return null;
      const onlineCount = g.members.filter((m) => state.online.has(m)).length;
      return { title: g.name, isGroup: true, subtitle: `${g.members.join(', ')} · ${onlineCount} online` };
    }
    const other = id.split(':').slice(1).find((u) => u !== state.me);
    return { title: other, isGroup: false, subtitle: state.online.has(other) ? 'online' : 'offline' };
  }

  function render() {
    if (!state.store) return;
    UI.renderConversationList(conversationItems(), state.active);
    const info = describeActive();
    if (info) {
      UI.setHeader(info);
      UI.renderMessages(state.store.list(state.active), state.me, info.isGroup);
      $('#composer').classList.remove('hidden');
    }
    renderTyping();
  }

  function renderTyping() {
    const t = state.active && state.typingTimers[state.active];
    UI.setTyping(t ? `${t.user} is typing…` : '');
  }

  // ============================================================== ACTIONS

  function openConversation(id) {
    state.active = id;
    state.store.clearUnread(id);
    document.body.classList.add('show-chat');
    render();
    if (!isMobile()) $('#input').focus();
  }

  function sendCurrent() {
    const input = $('#input');
    const body = input.value.trim();
    if (!body || !state.active) return;
    const entry = state.conn.sendMessage(state.active, body); // queued in outbox, sent if online
    state.store.addPending(entry);
    input.value = '';
    autoGrow(input);
    render();
  }

  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  function openGroupDialog() {
    UI.renderGroupMembers(state.users);
    $('#group-name').value = '';
    $('#group-error').textContent = '';
    $('#group-dialog').showModal();
  }

  async function createGroup(e) {
    e.preventDefault();
    const name = $('#group-name').value.trim();
    const members = [...document.querySelectorAll('#group-members input:checked')].map((i) => i.value);
    try {
      const g = await Api.createGroup(name, members);
      state.groups.set(g.id, { id: g.id, name: g.name, members: g.members });
      $('#group-dialog').close();
      openConversation(g.id);
    } catch (err) {
      $('#group-error').textContent = err.message;
    }
  }

  // ============================================================ DOM EVENTS

  function bindEvents() {
    $('#auth-form').addEventListener('submit', (e) => { e.preventDefault(); authenticate('login'); });
    $('#register-btn').addEventListener('click', () => {
      if ($('#auth-form').reportValidity()) authenticate('register');
    });
    $('#logout-btn').addEventListener('click', logout);

    $('#conv-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-conv]');
      if (btn) openConversation(btn.dataset.conv);
    });
    $('#back-btn').addEventListener('click', () => {
      document.body.classList.remove('show-chat');
      state.active = null;
      render();
    });

    $('#composer').addEventListener('submit', (e) => { e.preventDefault(); sendCurrent(); });
    $('#input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isMobile()) { e.preventDefault(); sendCurrent(); }
    });
    $('#input').addEventListener('input', (e) => {
      autoGrow(e.target);
      const now = Date.now();
      if (state.active && now - state.lastTypingSent > 2000) {
        state.lastTypingSent = now;
        state.conn.typing(state.active);
      }
    });

    document.querySelectorAll('[data-protocol]').forEach((b) => b.addEventListener('click', () => {
      state.protocol = b.dataset.protocol;
      localStorage.setItem(PROTOCOL_KEY, state.protocol);
      UI.setProtocolButtons(state.protocol);
      state.conn.setProtocol(state.protocol);
      UI.toast(`Switched to ${state.protocol.toUpperCase()} protocol`);
    }));

    // Tap the RTT pill → 50-ping latency test (used for the Wi-Fi near/far metric).
    $('#rtt').addEventListener('click', async () => {
      UI.toast('Running latency test (50 pings)…', 8000);
      try {
        const r = await state.conn.latencyTest(50, 100);
        UI.toast(`RTT avg ${r.avg} ms · p50 ${r.p50} · p95 ${r.p95} · max ${r.max} · loss ${r.lossPct}%`, 15000);
        console.log('[latency test]', r);
      } catch (err) {
        UI.toast(err.message);
      }
    });

    $('#new-group-btn').addEventListener('click', openGroupDialog);
    $('#group-cancel').addEventListener('click', () => $('#group-dialog').close());
    $('#group-form').addEventListener('submit', createGroup);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.active) { state.store.clearUnread(state.active); scheduleRender(); }
    });
  }

  // ================================================================ BOOT

  async function boot() {
    bindEvents();
    const radio = document.querySelector(`input[name="protocol"][value="${state.protocol}"]`);
    if (radio) radio.checked = true;
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    try {
      await startChat(token);
    } catch (err) {
      if (err.status === 401) localStorage.removeItem(TOKEN_KEY);
      $('#auth-error').textContent = err.status === 401 ? 'Session expired — please log in again.' : err.message;
    }
  }

  boot();
})();
