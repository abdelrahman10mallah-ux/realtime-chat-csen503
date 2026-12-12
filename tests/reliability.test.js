/**
 * tests/reliability.test.js  —  Student 2
 * Both directions, no duplicates, offline sync, lost ACK, stress, sudden disconnect.
 */
const test = require('node:test');
const assert = require('node:assert');
const { startTestServer, api, connectUser, dmId, newCid, wait } = require('./helpers');

let server;
let phones = [];
test.beforeEach(async () => { server = await startTestServer(); });
test.afterEach(async () => {
  phones.forEach((p) => p.close());
  phones = [];
  await server.stop();
});

async function join(name, protocol) {
  const phone = await connectUser(server.url, name, protocol);
  phones.push(phone);
  return phone;
}

const CHAT = dmId('ahmed', 'mona');
const isMsg = (body) => (f) => f.type === 'MSG' && f.data.body === body;

test('JSON phone <-> LCP phone: messages go both ways', async () => {
  const ahmed = await join('ahmed', 'json');
  const mona = await join('mona', 'lcp');
  const first = await ahmed.send(CHAT, 'hi mona');
  await mona.waitFor(isMsg('hi mona'));
  const second = await mona.send(CHAT, 'hi ahmed');
  await ahmed.waitFor(isMsg('hi ahmed'));
  assert.ok(second.data.id > first.data.id);
});

test('the same cid sent 3 times is stored and delivered once', async () => {
  const ahmed = await join('ahmed', 'json');
  const mona = await join('mona', 'lcp');
  const cid = newCid();
  const acks = [];
  for (let i = 0; i < 3; i++) acks.push(await ahmed.send(CHAT, 'once', cid));
  assert.deepStrictEqual(acks.map((a) => a.data.dup), [false, true, true]);
  assert.strictEqual(new Set(acks.map((a) => a.data.id)).size, 1);
  await mona.sync(0); // the reply lists what the database holds
  assert.strictEqual((await mona.waitFor((f) => f.type === 'SYNC_DONE')).data.count, 1);
});

test('an offline phone gets exactly the missed messages, in order', async () => {
  const ahmed = await join('ahmed', 'json');
  const mona = await join('mona', 'lcp');
  mona.close();
  const bodies = ['1', '2', '3', '4', '5'];
  for (const body of bodies) await ahmed.send(CHAT, body);
  mona.frames = [];
  await mona.connect();
  const done = await mona.sync(0);
  assert.strictEqual(done.data.count, 5);
  assert.deepStrictEqual(mona.chatMessages().map((m) => m.body), bodies);
});

test('lost ACK: re-sending after reconnecting causes no loss and no duplicate', async () => {
  const ahmed = await join('ahmed', 'json');
  const mona = await join('mona', 'lcp');
  const cid = newCid();
  ahmed.sendFrame('SEND', { cid, conv: CHAT, body: 'did it arrive?', ts: Date.now() });
  ahmed.close(); // gone before the ACK
  await ahmed.connect();
  const ack = await ahmed.send(CHAT, 'did it arrive?', cid);
  assert.strictEqual(ack.type, 'ACK');
  await mona.waitFor(isMsg('did it arrive?'));
  await wait(200);
  assert.strictEqual(mona.chatMessages().length, 1);
});

test('stress: 4 phones x 100 messages in a group, nothing lost or doubled', async () => {
  const names = ['ahmed', 'mona', 'omar', 'sara'];
  for (let i = 0; i < names.length; i++) await join(names[i], i % 2 ? 'lcp' : 'json');
  const group = await api(server.url, 'POST', '/groups', { name: 'Team', members: names }, phones[0].token);
  await Promise.all(phones.map((phone) =>
    Promise.all(Array.from({ length: 100 }, (_, i) => phone.send(group.id, `${phone.username} ${i}`)))));
  await wait(500);
  for (const phone of phones) {
    const messages = phone.chatMessages();
    assert.strictEqual(messages.length, 300);
    assert.strictEqual(new Set(messages.map((m) => m.id)).size, 300);
  }
});

test('one connection killed: the others see it offline and keep chatting', async () => {
  const ahmed = await join('ahmed', 'json');
  const mona = await join('mona', 'lcp');
  const omar = await join('omar', 'json');
  omar.socket.io.engine.close(); // drop the transport without saying goodbye politely
  await ahmed.waitFor((f) => f.type === 'PRESENCE' && f.data.user === 'omar' && !f.data.online);
  await ahmed.send(CHAT, 'still here');
  await mona.waitFor(isMsg('still here'));
  const users = await api(server.url, 'GET', '/users', null, ahmed.token);
  assert.deepStrictEqual(users.filter((u) => u.online).map((u) => u.username), ['ahmed', 'mona']);
});
