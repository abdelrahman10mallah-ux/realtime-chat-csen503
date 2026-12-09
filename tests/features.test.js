/**
 * tests/features.test.js  —  Student 4
 * Additional feature 1: accounts + saved history.
 * Additional feature 2: group chat.
 */
const test = require('node:test');
const assert = require('node:assert');
const { startTestServer, api, createUser, connectUser, TestClient, dmId } = require('./helpers');

let server;
test.beforeEach(async () => { server = await startTestServer(); });
test.afterEach(async () => { await server.stop(); });

test('register and log in: wrong inputs are refused', async () => {
  await createUser(server.url, 'dina', 'secret1');
  await assert.rejects(createUser(server.url, 'dina', 'other1'), /already taken/);
  await assert.rejects(createUser(server.url, 'x', 'secret1'), /Username must be/);
  await assert.rejects(createUser(server.url, 'karim', '12'), /at least 4/);
  await assert.rejects(api(server.url, 'POST', '/login', { username: 'dina', password: 'wrong' }), /Wrong username or password/);
  const login = await api(server.url, 'POST', '/login', { username: 'DINA', password: 'secret1' });
  assert.strictEqual(login.username, 'dina');
  const me = await api(server.url, 'GET', '/me', null, login.token);
  assert.strictEqual(me.username, 'dina');
});

test('a phone without a valid login cannot connect', async () => {
  const phone = new TestClient(server.url, 'nobody', 'not-a-real-token', 'json');
  await assert.rejects(phone.connect(), /NOT_LOGGED_IN/);
});

test('history is saved: logging in on a second device shows all old messages', async () => {
  const eve = await connectUser(server.url, 'eve', 'json');
  const dina = await connectUser(server.url, 'dina', 'lcp');
  for (let i = 1; i <= 3; i++) await dina.send(dmId('dina', 'eve'), 'history ' + i);
  dina.close();

  // Dina logs in on a new device. A new device has nothing yet, so it syncs from id 0.
  const login = await api(server.url, 'POST', '/login', { username: 'dina', password: 'pass1234' });
  const laptop = new TestClient(server.url, 'dina', login.token, 'json');
  await laptop.connect();
  await laptop.sync(0);
  assert.deepStrictEqual(laptop.chatMessages().map((m) => m.body), ['history 1', 'history 2', 'history 3']);
  eve.close();
  laptop.close();
});

test('group chat: members are told about the group and all receive messages', async () => {
  const names = ['ahmed', 'mona', 'omar', 'sara'];
  const phones = [];
  for (let i = 0; i < names.length; i++) phones.push(await connectUser(server.url, names[i], i % 2 ? 'lcp' : 'json'));

  const group = await api(server.url, 'POST', '/groups', { name: 'CSEN 503 Team', members: ['mona', 'omar', 'sara'] }, phones[0].token);
  assert.strictEqual(group.id, 'group:1');
  assert.deepStrictEqual(group.members, names.slice().sort());

  // Every member's phone is told about the new group right away.
  for (const phone of phones) await phone.waitFor((m) => m.type === 'GROUP' && m.data.conv === group.id);

  const ack = await phones[2].send(group.id, 'hello team');
  for (const phone of [phones[0], phones[1], phones[3]]) {
    const got = await phone.waitFor((m) => m.type === 'MSG' && m.data.id === ack.data.id);
    assert.strictEqual(got.data.body, 'hello team');
  }

  // The group list is available through the REST API.
  const groups = await api(server.url, 'GET', '/groups', null, phones[1].token);
  assert.strictEqual(groups[0].name, 'CSEN 503 Team');
  phones.forEach((p) => p.close());
});

test('people cannot write where they do not belong', async () => {
  const ahmed = await connectUser(server.url, 'ahmed', 'json');
  const mona = await connectUser(server.url, 'mona', 'json');
  const omar = await connectUser(server.url, 'omar', 'lcp');
  const group = await api(server.url, 'POST', '/groups', { name: 'Private', members: ['mona'] }, ahmed.token);

  const answer1 = await omar.send(group.id, 'let me in');
  assert.strictEqual(answer1.type, 'ERROR');
  assert.strictEqual(answer1.data.code, 'NOT_MEMBER');

  const answer2 = await omar.send('dm:ahmed:mona', 'reading your chat');
  assert.strictEqual(answer2.data.code, 'NOT_MEMBER');

  const answer3 = await omar.send(dmId('omar', 'ghost'), 'anyone?');
  assert.strictEqual(answer3.data.code, 'UNKNOWN_USER');

  await assert.rejects(api(server.url, 'POST', '/groups', { name: 'Alone', members: [] }, ahmed.token), /at least one other member/);
  ahmed.close();
  mona.close();
  omar.close();
});
