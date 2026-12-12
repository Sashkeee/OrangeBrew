import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Kafka, Partitioners } from 'kafkajs';
import { GROUP_ID, TOPIC } from './notifications.js';

const health = 'http://127.0.0.1:4020/health';
const database = fileURLToPath(new URL('../../.local/aqa-data/notifications.db', import.meta.url));

async function waitFor(description, check) {
  const deadline = performance.now() + 20000;
  do {
    if (await check()) return;
    await delay(250);
  } while (performance.now() < deadline);
  assert.fail(`Timed out waiting for ${description}`);
}

test('Windows Kafka listener → notifications consumer → bind-mounted SQLite', async (t) => {
  await waitFor('consumer readiness', async () => {
    const response = await fetch(health, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    return response?.ok && (await response.json()).ready === true;
  });

  const kafka = new Kafka({ clientId: 'orangebrew-aqa-smoke', brokers: ['localhost:19092'], requestTimeout: 5000 });
  const producer = kafka.producer({ allowAutoTopicCreation: false, createPartitioner: Partitioners.DefaultPartitioner });
  const admin = kafka.admin();
  t.after(async () => { await Promise.all([producer.disconnect(), admin.disconnect()]); });
  await producer.connect();
  await admin.connect();

  const db = new DatabaseSync(database, { readOnly: true });
  t.after(() => db.close());
  db.exec('PRAGMA busy_timeout = 2000');
  const rows = db.prepare('SELECT * FROM notifications WHERE event_id = ?');
  const prefix = `aqa-smoke-${randomUUID()}`;
  const first = { eventId: `${prefix}-first`, userId: 'user-42', type: 'TRAINING', message: 'Уведомление ☕' };
  const invalid = { ...first, eventId: `${prefix}-invalid`, userId: 42 };
  const barrier = { ...first, eventId: `${prefix}-after-invalid` };
  t.diagnostic(`event ID prefix: ${prefix}`);

  async function send(key, value) {
    const [result] = await producer.send({ topic: TOPIC, acks: -1, messages: [{ key, value }] });
    assert.equal(result.partition, 0);
    return BigInt(result.baseOffset) + 1n;
  }

  async function waitForCommit(nextOffset) {
    await waitFor(`group offset ${nextOffset}`, async () => {
      const [topic] = await admin.fetchOffsets({ groupId: GROUP_ID, topics: [TOPIC] });
      return BigInt(topic.partitions[0].offset) >= nextOffset;
    });
  }

  await waitForCommit(await send(first.eventId, JSON.stringify(first)));
  const row = rows.get(first.eventId);
  assert.deepEqual({ ...row }, {
    event_id: first.eventId, user_id: first.userId, type: first.type,
    message: first.message, processed_at: new Date(row.processed_at).toISOString(),
  });

  await waitForCommit(await send(first.eventId, JSON.stringify({ ...first, message: 'Duplicate content' })));
  assert.deepEqual(rows.all(first.eventId), [row]);

  const malformedId = `${prefix}-malformed`;
  await waitForCommit(await send(malformedId, `{"eventId":"${malformedId}",`));
  await waitForCommit(await send(invalid.eventId, JSON.stringify(invalid)));
  await waitForCommit(await send(barrier.eventId, JSON.stringify(barrier)));
  assert.deepEqual(rows.all(malformedId), []);
  assert.deepEqual(rows.all(invalid.eventId), []);
  assert.equal(rows.get(barrier.eventId).message, barrier.message);
  assert.equal((await fetch(health)).status, 200);
});
