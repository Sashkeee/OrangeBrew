import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { TOPIC, handleMessage, openNotificationStore, parseNotification } from './notifications.js';
import { createHandler } from './http.js';

const sample = { eventId: 'aqa-1', userId: 'user-42', type: 'TRAINING', message: 'Уведомление ☕' };
const context = (value) => ({ topic: TOPIC, partition: 0, message: { value, offset: '9007199254740993' } });
const encode = (event) => Buffer.from(JSON.stringify(event));

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'orangebrew-aqa-'));
  const path = join(directory, 'notifications.db');
  const store = openNotificationStore(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => {
    reader.close();
    store.close();
    rmSync(directory, { recursive: true });
  });
  return { path, store, reader };
}

test('writes a notification to SQLite before committing the next offset', async (t) => {
  const { store, reader } = fixture(t);
  let committed = false;
  await handleMessage(context(encode(sample)), store, async (offsets) => {
    assert.deepEqual(offsets, [{ topic: TOPIC, partition: 0, offset: '9007199254740994' }]);
    const row = reader.prepare('SELECT * FROM notifications').get();
    assert.deepEqual({ ...row }, {
      event_id: sample.eventId, user_id: sample.userId, type: sample.type,
      message: sample.message, processed_at: new Date(row.processed_at).toISOString(),
    });
    committed = true;
  }, () => {});
  assert.ok(committed);
});

test('keeps the first row and commits a duplicate even after a failed Kafka commit', async (t) => {
  const { store, reader } = fixture(t);
  const select = reader.prepare('SELECT * FROM notifications');
  await assert.rejects(handleMessage(context(encode(sample)), store, async () => {
    throw new Error('Kafka commit failed');
  }, () => {}), /Kafka commit failed/);
  const first = select.get();
  assert.equal(first.message, sample.message);

  let committed = false;
  await handleMessage(context(encode({ ...sample, message: 'Changed' })), store, async () => {
    assert.deepEqual(select.all(), [first]);
    committed = true;
  }, () => {});
  assert.ok(committed);
});

test('logs and commits malformed JSON without writing a row', async (t) => {
  const { store, reader } = fixture(t);
  const logs = [];
  const offsets = [];
  await handleMessage(context(Buffer.from('{"eventId":')), store, async (batch) => offsets.push(...batch),
    (event, details) => logs.push({ event, ...details }));
  assert.equal(reader.prepare('SELECT count(*) AS count FROM notifications').get().count, 0);
  assert.deepEqual(logs, [{ event: 'notification_skipped', topic: TOPIC, partition: 0,
    offset: '9007199254740993', reason: 'invalid_json' }]);
  assert.equal(offsets.length, 1);
});

test('rejects invalid UTF-8, tombstones and events outside the JSON contract', () => {
  assert.equal(parseNotification(Buffer.from([0xff])).reason, 'invalid_json');
  assert.equal(parseNotification(null).reason, 'invalid_json');
  for (const event of [[], null, { ...sample, extra: true }, { ...sample, eventId: 18 },
    { ...sample, userId: '   ' }, { ...sample, type: 'x'.repeat(129) },
    { ...sample, message: '\u0000' }, { ...sample, message: '\ud800' },
    { ...sample, message: 'x'.repeat(4097) }]) {
    assert.ok(parseNotification(encode(event)).reason);
  }
  assert.deepEqual(parseNotification(encode(sample)).event, sample);
});

test('does not commit an offset when SQLite rejects the write', async (t) => {
  const { path, store } = fixture(t);
  const writer = new DatabaseSync(path);
  try {
    writer.exec('DROP TABLE notifications');
  } finally {
    writer.close();
  }
  let committed = false;
  await assert.rejects(handleMessage(context(encode(sample)), store, async () => {
    committed = true;
  }, () => {}), /no such table/);
  assert.equal(committed, false);
});

test('HTTP publication needs a broker acknowledgement and only the consumer writes the row', async (t) => {
  const { store } = fixture(t);
  let published;
  const ack = Promise.withResolvers();
  const received = Promise.withResolvers();
  const server = createServer(createHandler({
    store, isReady: () => true, log: () => {},
    async publish(event) {
      if (event.message === 'offline') throw new Error('broker offline');
      published = event;
      received.resolve();
      await ack.promise;
    },
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/notifications`;
  const post = (message) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }),
  });
  for (const invalid of [' ', '😀'.repeat(2048) + 'x', '\u0000', 42]) {
    const response = await post(invalid);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_message');
  }
  assert.equal(published, undefined);
  const failed = await post('offline');
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error, 'kafka_unconfirmed');

  const message = '😀'.repeat(2048);
  const pending = post(message);
  await received.promise;
  assert.deepEqual(await (await fetch(url)).json(), []);
  ack.resolve();
  const response = await pending;
  assert.equal(response.status, 202);
  const { eventId, message: acceptedMessage } = await response.json();
  assert.equal(acceptedMessage, message);
  assert.match(eventId, /^aqa-ui-[a-f0-9-]{36}$/);
  assert.deepEqual(published, { eventId, userId: 'user-42', type: 'TRAINING', message });
  assert.equal((await fetch(url + '/' + eventId)).status, 404);
  await handleMessage(context(encode(published)), store, async () => {}, () => {});
  for (let i = 0; i < 25; i++) store.save({ ...sample, eventId: 'new-' + i });
  const recent = await (await fetch(url)).json();
  assert.deepEqual(recent.map((row) => row.eventId), Array.from({ length: 25 }, (_, i) => 'new-' + (24 - i)));
  const record = await (await fetch(url + '/' + eventId)).json();
  assert.deepEqual(record, { ...published, processed_at: new Date(record.processed_at).toISOString() });
});
