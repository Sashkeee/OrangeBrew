import { createServer } from 'node:http';
import { Kafka, Partitioners } from 'kafkajs';
import { createHandler } from './http.js';
import { GROUP_ID, TOPIC, handleMessage, openNotificationStore } from './notifications.js';

const port = Number(process.env.PORT ?? 4020);
const store = openNotificationStore(process.env.DB_PATH ?? '/data/notifications.db');
const kafka = new Kafka({
  clientId: 'orangebrew-aqa-notifications',
  brokers: [process.env.KAFKA_BROKER ?? 'kafka:9092'],
  requestTimeout: 5000,
});
const consumer = kafka.consumer({
  groupId: GROUP_ID,
  allowAutoTopicCreation: false,
  sessionTimeout: 15000,
  heartbeatInterval: 3000,
});

let assigned = false;
let lastHeartbeat = 0;
let stopping = false;

function log(event, details = {}) {
  console.log(JSON.stringify({ event, ...details }));
}

const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
  retry: { retries: 0 },
});
let connection;
async function publish(event) {
  connection ??= producer.connect().catch((error) => {
    connection = undefined;
    throw error;
  });
  await connection;
  await producer.send({
    topic: TOPIC,
    acks: -1,
    messages: [{ key: event.eventId, value: JSON.stringify(event) }],
  });
}

const server = createServer(createHandler({
  store, publish, log,
  isReady: () => !stopping && assigned && performance.now() - lastHeartbeat < 10000,
}));

async function shutdown(exitCode) {
  if (stopping) return;
  stopping = true;
  const drained = new Promise((resolve) => server.close(resolve));
  process.exitCode = exitCode;
  try {
    await drained;
    await Promise.all([consumer.disconnect(), producer.disconnect()]);
  } catch (error) {
    log('disconnect_failed', { error: error.message });
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

const { GROUP_JOIN, HEARTBEAT, REBALANCING, STOP, DISCONNECT, CRASH } = consumer.events;
consumer.on(GROUP_JOIN, ({ payload }) => {
  assigned = Boolean(payload.memberAssignment[TOPIC]?.length);
  lastHeartbeat = performance.now();
  log('consumer_joined', { topic: TOPIC, assigned });
});
consumer.on(HEARTBEAT, () => { lastHeartbeat = performance.now(); });
for (const event of [REBALANCING, STOP, DISCONNECT]) {
  consumer.on(event, () => { assigned = false; });
}
consumer.on(CRASH, ({ payload }) => {
  assigned = false;
  log('consumer_crashed', { error: payload.error.message, restart: payload.restart });
  if (!payload.restart) void shutdown(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void shutdown(0));
}
server.on('error', (error) => {
  log('health_server_failed', { error: error.message });
  void shutdown(1);
});

server.listen(port, '0.0.0.0');
try {
  await consumer.connect();
  if (!stopping) await consumer.subscribe({ topics: [TOPIC], fromBeginning: true });
  if (!stopping) {
    await consumer.run({
      autoCommit: false,
      eachMessage: (context) => handleMessage(context, store, (offsets) => consumer.commitOffsets(offsets), log),
    });
  }
} catch (error) {
  log('startup_failed', { error: error.message });
  await shutdown(1);
}
