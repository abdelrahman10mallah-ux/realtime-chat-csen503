/**
 * tests/protocols.test.js — unit tests for both application-layer protocols.
 * Run: npm test
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const MT = require('../shared/messageTypes');
const JsonProtocol = require('../shared/jsonProtocol');
const CmpProtocol = require('../shared/cmpProtocol');
const { crc32 } = require('../shared/crc32');
const { startTestServer, api, connectUser, dmId } = require('./helpers');

const SAMPLES = [
  { type: 'SEND', data: { cid: 'a1b2c3d4e5f6', conv: 'dm:alice:bob', body: 'Hello Bob!', ts: 1764600000000 } },
  { type: 'SEND', data: { cid: 'unicode-0001', conv: 'g:abcdef123456', body: 'مرحبا 👋 — ñ ü 中文\nsecond line', ts: 1764600000001 } },
  { type: 'SYNC', data: { last: 42 } },
  { type: 'PING', data: { ts: 1764600000000 } },
  { type: 'PING', data: { ts: 1764600000000, rtt: 12.5 } },
  { type: 'TYPING', data: { conv: 'dm:alice:bob' } },
  { type: 'TYPING', data: { conv: 'dm:alice:bob', user: 'alice' } },
  { type: 'ACK', data: { cid: 'a1b2c3d4e5f6', id: 7, conv: 'dm:alice:bob', sts: 1764600000005, dup: false } },
  { type: 'MSG', data: { id: 7, cid: 'a1b2c3d4e5f6', conv: 'dm:alice:bob', from: 'alice', body: 'Hello Bob!', ts: 1764600000000, sts: 1764600000005 } },
  { type: 'SYNC_BATCH', data: { msgs: [], last: 0 } },
  {
    type: 'SYNC_BATCH',
    data: {
      msgs: [
        { id: 1, cid: 'c1c1c1c1c1', conv: 'dm:a:b', from: 'a', body: 'one', ts: 1, sts: 2 },
        { id: 2, cid: 'c2c2c2c2c2', conv: 'dm:a:b', from: 'b', body: 'two', ts: 3, sts: 4 },
      ],
      last: 2,
      more: true,
    },
  },
  { type: 'PONG', data: { ts: 1, sts: 2 } },
  { type: 'PRESENCE', data: { user: 'bob', online: true } },
  { type: 'PRESENCE', data: { user: 'bob', online: false } },
  { type: 'ONLINE_LIST', data: { members: ['alice', 'bob', 'carol'] } },
  { type: 'ONLINE_LIST', data: { members: [] } },
  { type: 'GROUP', data: { conv: 'g:abcdef123456', name: 'Team ⚡', members: ['alice', 'bob'] } },
  { type: 'ERROR', data: { code: 'NOT_MEMBER', text: 'nope', cid: 'a1b2c3d4e5f6' } },
];

for (const codec of [JsonProtocol, CmpProtocol]) {
  test(`${codec.name}: every message type survives encode → decode unchanged`, () => {
    for (const msg of SAMPLES) {
      const decoded = codec.decode(codec.encode(msg));
      assert.deepEqual(decoded, msg, `${msg.type} round-trip`);
    }
  });

  test(`${codec.name}: refuses to encode invalid messages`, () => {
    assert.throws(() => codec.encode({ type: 'SEND', data: { cid: 'abcdefgh', conv: 'x', ts: 1 } }), /missing field "body"/);
    assert.throws(() => codec.encode({ type: 'NOPE', data: {} }), /Unknown message type/);
    assert.throws(() => codec.encode({ type: 'SYNC', data: { last: 'x' } }), /must be a finite number/);
    assert.throws(() => codec.encode({ type: 'SYNC', data: { last: 1, extra: 2 } }), /does not allow field "extra"/);
    assert.throws(() => codec.encode({ type: 'SEND', data: { cid: 'abcdefgh', conv: 'x', body: '   ', ts: 1 } }), /empty/);
    assert.throws(() => codec.encode({ type: 'SEND', data: { cid: 'abcdefgh', conv: 'x', body: 'x'.repeat(MT.MAX_BODY_LENGTH + 1), ts: 1 } }), /exceeds/);
  });
}

test('json: rejects malformed frames with a ProtocolError', () => {
  const bad = ['not json', '{"v":2,"type":"SYNC","data":{"last":1}}', '{"v":1,"type":"SYNC"}', '[1,2]', '{"v":1,"type":"SYNC","data":{"last":1},"x":1}'];
  for (const raw of bad) {
    assert.throws(() => JsonProtocol.decode(raw), (e) => e instanceof MT.ProtocolError, raw);
  }
  assert.throws(() => JsonProtocol.decode(Buffer.from('{}')), /expects a text frame/);
});

test('cmp: header layout is exactly as documented', () => {
  const frame = CmpProtocol.encode({ type: 'SYNC', data: { last: 5 } });
  assert.equal(frame[0], 0x43); // 'C'
  assert.equal(frame[1], 0x4d); // 'M'
  assert.equal(frame[2], 1); // version
  assert.equal(frame[3], MT.TYPES.SYNC);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const len = view.getUint32(4);
  assert.equal(len, frame.length - 12);
  assert.equal(view.getUint32(8), crc32(frame.subarray(12)));
  // payload: tag 8 (last), length 8, float64 5
  assert.equal(frame[12], 8);
  assert.equal(view.getUint16(13), 8);
  assert.equal(view.getFloat64(15), 5);
  assert.equal(frame.length, 12 + 3 + 8);
});

test('cmp: detects every kind of corruption', () => {
  const good = Buffer.from(CmpProtocol.encode(SAMPLES[0]));
  const mutate = (fn) => { const b = Buffer.from(good); fn(b); return b; };
  const cases = {
    BAD_MAGIC: mutate((b) => { b[0] = 0x00; }),
    BAD_VERSION: mutate((b) => { b[2] = 9; }),
    UNKNOWN_TYPE: mutate((b) => { b[3] = 200; }),
    BAD_LENGTH: good.subarray(0, good.length - 1),
    BAD_CHECKSUM: mutate((b) => { b[b.length - 1] ^= 0xff; }),
  };
  for (const [code, frame] of Object.entries(cases)) {
    assert.throws(() => CmpProtocol.decode(frame), (e) => e.code === code, code);
  }
  assert.throws(() => CmpProtocol.decode(Buffer.from([1, 2, 3])), (e) => e.code === 'BAD_FRAME');
  assert.throws(() => CmpProtocol.decode('text'), /expects a binary frame/);
});

test('cmp: TLV parser rejects overruns, unknown tags and bad UTF-8 even with a valid CRC', () => {
  const build = (type, payload) => {
    const p = Uint8Array.from(payload);
    const f = new Uint8Array(12 + p.length);
    const v = new DataView(f.buffer);
    f.set([0x43, 0x4d, 1, MT.TYPES[type]]);
    v.setUint32(4, p.length);
    v.setUint32(8, crc32(p));
    f.set(p, 12);
    return f;
  };
  assert.throws(() => CmpProtocol.decode(build('SYNC', [8, 0, 50, 1, 2])), /overruns/);
  assert.throws(() => CmpProtocol.decode(build('SYNC', [99, 0, 1, 0])), /Unknown TLV tag/);
  assert.throws(() => CmpProtocol.decode(build('TYPING', [3, 0, 2, 0xff, 0xfe])), /Invalid UTF-8/);
  assert.throws(() => CmpProtocol.decode(build('SYNC', [8, 0, 2, 0, 0])), /must be 8 bytes/);
});

test('cmp frames are smaller than json frames for every sample', () => {
  for (const msg of SAMPLES) {
    const j = Buffer.byteLength(JsonProtocol.encode(msg));
    const c = CmpProtocol.encode(msg).length;
    assert.ok(c < j, `${msg.type}: cmp ${c} B should be < json ${j} B`);
  }
});

test('crc32 matches the standard check value', () => {
  // The CRC-32/ISO-HDLC check value for "123456789" is 0xCBF43926.
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

// ------------------------------------------------------------------------
// Integration: the server must reject malformed frames without dropping the
// connection (grading item: "correct message encapsulation with no errors").
// ------------------------------------------------------------------------
test.describe('server-side encapsulation checks', () => {
  let ctx;
  test.beforeEach(async () => { ctx = await startTestServer(); });
  test.afterEach(async () => { await ctx.stop(); });

  test('[Encapsulation] malformed frames get an ERROR reply and the connection keeps working', async () => {
    const j = await connectUser(ctx.url, 'jay', 'json');
    const k = await connectUser(ctx.url, 'kay', 'cmp');

    j.sendRaw('{this is not json');
    const e1 = await j.waitFor((f) => f.type === 'ERROR');
    assert.equal(e1.data.code, 'BAD_FRAME');

    k.sendRaw(Buffer.from([0x43, 0x4d, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 9])); // length mismatch
    const e2 = await k.waitFor((f) => f.type === 'ERROR');
    assert.equal(e2.data.code, 'BAD_LENGTH');

    j.sendRaw(JSON.stringify({ v: 1, type: 'MSG', data: { id: 1, cid: 'xxxxxxxx', conv: 'dm:jay:kay', from: 'kay', body: 'spoof', ts: 1, sts: 1 } }));
    const e3 = await j.waitFor((f) => f.type === 'ERROR' && f.data.code === 'FORBIDDEN_TYPE');
    assert.ok(e3, 'clients cannot inject server-only message types');

    const ack = await j.send(dmId('jay', 'kay'), 'recovered');
    assert.equal(ack.type, 'ACK');
    await k.waitFor((f) => f.type === 'MSG' && f.data.body === 'recovered');
    const stats = await api(ctx.url, 'GET', '/stats');
    assert.equal(stats.totals.decodeErrors, 3);
    j.close(); k.close();
  });
});
