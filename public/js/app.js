/**
 * public/js/app.js  —  Student 4
 * ------------------------------------------------------------------
 * The "brain" of the web page. It:
 *   - handles login / registration (REST API with fetch)
 *   - keeps the app's data in the `state` object
 *   - creates the ChatConnection (connection.js) and reacts to its callbacks
 *   - asks ui.js to redraw the screen when the data changes
 *   - reacts to buttons: open a conversation, send, new group, switch protocol
 */

// All the data the page needs, in one place.
const state = {
  token: localStorage.getItem('token'), // saved login, so a page reload keeps you logged in
  protocol: localStorage.getItem('protocol') || 'json',
  myName: '',
  users: [], // other usernames
  onlineUsers: new Set(),
  groups: [], // [{ id, name, members }]
  conversations: {}, // conversation id -> list of messages
  unread: {}, // conversation id -> number of unread messages
  openConversation: null, // id of the conversation on screen
  startTime: Date.now(), // messages older than this are history, not "unread"
  connection: null, // the ChatConnection
};

// ================================================================ REST API

/** Send an HTTP request to our REST API and return the JSON answer. */
async function apiRequest(method, path, body) {
  const options = { method, headers: { 'Content-Type': 'application/json' } };
  if (state.token) options.headers.Authorization = 'Bearer ' + state.token;
  if (body) options.body = JSON.stringify(body);

  let response;
  try {
    response = await fetch('/api' + path, options);
  } catch (error) {
    throw new Error('Cannot reach the server. Check the Wi-Fi connection.');
  }
  const answer = await response.json();
  if (!response.ok) {
    const error = new Error(answer.error || 'Request failed');
    error.status = response.status;
    throw error;
  }
  return answer;
}

// ================================================================== LOGIN

async function logIn(isNewAccount) {
  const username = document.getElementById('username').value.trim().toLowerCase();
  const password = document.getElementById('password').value;
  state.protocol = document.querySelector('input[name="protocol"]:checked').value;
  document.getElementById('login-error').textContent = '';
  try {
    const path = isNewAccount ? '/register' : '/login';
    const answer = await apiRequest('POST', path, { username, password });
    state.token = answer.token;
    localStorage.setItem('token', answer.token);
    localStorage.setItem('protocol', state.protocol);
    await startChat();
  } catch (error) {
    document.getElementById('login-error').textContent = error.message;
  }
}

async function logOut() {
  try {
    await apiRequest('POST', '/logout');
  } catch (error) {
    // already logged out on the server: nothing to do
  }
  localStorage.removeItem('token');
  location.reload(); // start again from the login screen
}

// ============================================================= START CHAT

async function startChat() {
  const me = await apiRequest('GET', '/me');
  state.myName = me.username;
  await loadUsers();
  await loadGroups();

  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('chat-screen').classList.remove('hidden');
  document.getElementById('my-name').textContent = state.myName;
  UI.showProtocolButtons(state.protocol);

  // Create the connection and tell it what to do when things happen.
  state.connection = new ChatConnection(state.token, state.protocol, {
    onStatus: (status) => {
      UI.showConnectionStatus(status, state.connection.protocol);
      // Back online: catch up on groups and users created while we were offline.
      if (status === 'online') Promise.all([loadUsers(), loadGroups()]).then(redraw).catch(() => {});
    },
    onMessage: (message) => addMessage(message),
    onAck: (ack) => markAsSent(ack),
    onError: (error) => handleServerError(error),
    onPresence: (user, online) => {
      if (online) state.onlineUsers.add(user);
      else state.onlineUsers.delete(user);
      if (!state.users.includes(user) && user !== state.myName) loadUsers().then(redraw);
      redraw();
    },
    onOnlineList: (users) => {
      state.onlineUsers = new Set(users);
      redraw();
    },
    onGroup: (group) => {
      if (!state.groups.some((g) => g.id === group.id)) {
        state.groups.push(group);
        UI.showToast(`You were added to "${group.name}"`);
        redraw();
      }
    },
    onRtt: (ms) => UI.showRtt(ms),
    onOutboxChange: (count) => UI.showOutboxCount(count),
    onLoginExpired: () => {
      localStorage.removeItem('token');
      location.reload();
    },
  });
  state.connection.connect();
  redraw();
}

async function loadUsers() {
  const users = await apiRequest('GET', '/users');
  state.users = users.map((u) => u.username).filter((name) => name !== state.myName);
  for (const user of users) {
    if (user.online) state.onlineUsers.add(user.username);
  }
}

async function loadGroups() {
  state.groups = await apiRequest('GET', '/groups');
}

// =============================================================== MESSAGES

/** The direct-message conversation id with another user (names in alphabetical order). */
function dmId(otherUser) {
  const names = [state.myName, otherUser].sort();
  return 'dm:' + names[0] + ':' + names[1];
}

/** The list of messages of a conversation (created empty the first time). */
function messagesOf(conv) {
  if (!state.conversations[conv]) state.conversations[conv] = [];
  return state.conversations[conv];
}

/**
 * Add a message from the server to its conversation.
 * Every message has a unique cid. If a message with this cid is already in
 * the list (for example our own pending message, or a message received twice),
 * we UPDATE it instead of adding it again -> no duplicates on screen.
 */
function addMessage(message) {
  const list = messagesOf(message.conv);
  const existing = list.find((m) => m.cid === message.cid);
  if (existing) {
    Object.assign(existing, message, { status: 'sent' });
  } else {
    list.push({ ...message, status: 'sent' });
    const isOpenOnScreen = message.conv === state.openConversation && !document.hidden;
    const isNew = message.sts > state.startTime; // old history does not count as unread
    if (message.from !== state.myName && !isOpenOnScreen && isNew) {
      state.unread[message.conv] = (state.unread[message.conv] || 0) + 1;
    }
  }
  // Order by server id. Messages without an id yet (pending) stay at the end.
  list.sort((a, b) => (a.id || Infinity) - (b.id || Infinity) || 0);
  redraw();
}

/** The server saved our message: show ✓ instead of 🕓. */
function markAsSent(ack) {
  const message = messagesOf(ack.conv).find((m) => m.cid === ack.cid);
  if (message) {
    message.id = ack.id;
    message.sts = ack.sts;
    message.status = 'sent';
  }
  messagesOf(ack.conv).sort((a, b) => (a.id || Infinity) - (b.id || Infinity) || 0);
  redraw();
}

function handleServerError(error) {
  if (error.cid) {
    for (const list of Object.values(state.conversations)) {
      const message = list.find((m) => m.cid === error.cid);
      if (message) message.status = 'failed';
    }
  }
  UI.showToast('Not sent: ' + error.text);
  redraw();
}

function sendMessage() {
  const input = document.getElementById('message-input');
  const text = input.value.trim();
  if (!text || !state.openConversation) return;
  // The connection puts it in the outbox; we show it at once with status "pending".
  const item = state.connection.sendChatMessage(state.openConversation, text);
  messagesOf(item.conv).push({ cid: item.cid, conv: item.conv, from: state.myName, body: item.body, ts: item.ts, status: 'pending' });
  input.value = '';
  redraw();
}

// ================================================================ DRAWING

/** Build the conversation list (groups + one direct chat per user) and redraw everything. */
function redraw() {
  const items = [];
  for (const group of state.groups) {
    items.push({ id: group.id, title: group.name, isGroup: true, online: false });
  }
  for (const user of state.users) {
    items.push({ id: dmId(user), title: user, isGroup: false, online: state.onlineUsers.has(user) });
  }
  for (const item of items) {
    const list = messagesOf(item.id);
    const last = list[list.length - 1];
    item.preview = last ? (last.from === state.myName ? 'You: ' : '') + last.body : '';
    item.time = last ? UI.formatTime(last.sts || last.ts) : '';
    item.lastId = last ? last.id || Infinity : 0;
    item.unread = state.unread[item.id] || 0;
  }
  // Conversation with the newest message first.
  items.sort((a, b) => b.lastId - a.lastId || a.title.localeCompare(b.title));
  UI.showConversationList(items, state.openConversation);

  if (state.openConversation) {
    const conv = state.openConversation;
    const group = state.groups.find((g) => g.id === conv);
    if (group) {
      UI.showChatHeader(group.name, group.members.join(', '));
    } else {
      const other = conv.split(':').slice(1).find((name) => name !== state.myName);
      UI.showChatHeader(other, state.onlineUsers.has(other) ? 'online' : 'offline');
    }
    UI.showMessages(messagesOf(conv), state.myName, Boolean(group));
  }
}

function openConversation(conv) {
  state.openConversation = conv;
  state.unread[conv] = 0;
  document.body.classList.add('chat-open'); // on phones: show the chat instead of the list
  document.getElementById('message-form').classList.remove('hidden');
  redraw();
}

// ================================================================= GROUPS

function openGroupDialog() {
  document.getElementById('group-name').value = '';
  document.getElementById('group-error').textContent = '';
  UI.showGroupMemberChoices(state.users);
  document.getElementById('group-dialog').showModal();
}

async function createGroup(event) {
  event.preventDefault();
  const name = document.getElementById('group-name').value.trim();
  const checked = document.querySelectorAll('#group-members input:checked');
  const members = [...checked].map((box) => box.value);
  try {
    const group = await apiRequest('POST', '/groups', { name, members });
    if (!state.groups.some((g) => g.id === group.id)) state.groups.push(group);
    document.getElementById('group-dialog').close();
    openConversation(group.id);
  } catch (error) {
    document.getElementById('group-error').textContent = error.message;
  }
}

// ========================================================= BUTTON EVENTS

document.getElementById('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  logIn(false);
});
document.getElementById('register-button').addEventListener('click', () => {
  if (document.getElementById('login-form').reportValidity()) logIn(true);
});
document.getElementById('logout-button').addEventListener('click', logOut);

document.getElementById('conversation-list').addEventListener('click', (event) => {
  const button = event.target.closest('.conversation');
  if (button) openConversation(button.dataset.id);
});
document.getElementById('back-button').addEventListener('click', () => {
  document.body.classList.remove('chat-open');
  state.openConversation = null;
  redraw();
});

document.getElementById('message-form').addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage();
});
document.getElementById('message-input').addEventListener('keydown', (event) => {
  // On a computer, Enter sends and Shift+Enter makes a new line.
  if (event.key === 'Enter' && !event.shiftKey && window.innerWidth > 760) {
    event.preventDefault();
    sendMessage();
  }
});

for (const button of document.querySelectorAll('[data-protocol]')) {
  button.addEventListener('click', () => {
    state.protocol = button.dataset.protocol;
    localStorage.setItem('protocol', state.protocol);
    UI.showProtocolButtons(state.protocol);
    state.connection.changeProtocol(state.protocol);
    UI.showToast('Now using the ' + state.protocol.toUpperCase() + ' protocol');
  });
}

document.getElementById('new-group-button').addEventListener('click', openGroupDialog);
document.getElementById('group-cancel').addEventListener('click', () => document.getElementById('group-dialog').close());
document.getElementById('group-form').addEventListener('submit', createGroup);

// ================================================================== START

// Select the saved protocol on the login screen.
document.querySelector(`input[name="protocol"][value="${state.protocol}"]`).checked = true;

// Already logged in before? Go straight to the chat.
if (state.token) {
  startChat().catch((error) => {
    if (error.status === 401) {
      localStorage.removeItem('token');
      state.token = null;
      document.getElementById('login-error').textContent = 'Please log in again.';
    } else {
      // Server unreachable (Wi-Fi blip, server restarting): keep the token and retry.
      document.getElementById('login-error').textContent = 'Cannot reach the server, retrying...';
      setTimeout(() => location.reload(), 3000);
    }
  });
}