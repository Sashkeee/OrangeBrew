import { DatabaseSync } from 'node:sqlite';

export const TOPIC = 'orangebrew.test.aqa.notifications.v1';
export const GROUP_ID = 'orangebrew-local-aqa-notifications-v1';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const fieldLimits = { eventId: 128, userId: 128, type: 128, message: 4096 };

export function parseNotification(value) {
  let event;
  try {
    event = JSON.parse(decoder.decode(value ?? undefined));
  } catch {
    return { reason: 'invalid_json' };
  }

  return validateNotification(event);
}

export function validateNotification(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).length !== 4) {
    return { reason: 'invalid_fields' };
  }
  for (const [field, limit] of Object.entries(fieldLimits)) {
    const text = event[field];
    if (typeof text !== 'string' || text.length > limit || !text.trim() || text.includes('\0') || !text.isWellFormed()) {
      return { reason: `invalid_${field}` };
    }
  }
  return { event };
}

export function openNotificationStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS notifications (
        event_id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        processed_at TEXT NOT NULL
      );
    `);
    const insert = db.prepare(`
      INSERT INTO notifications (event_id, user_id, type, message, processed_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `);

    const columns = 'event_id AS eventId, user_id AS userId, type, message, processed_at';
    const recent = db.prepare(`SELECT ${columns} FROM notifications ORDER BY processed_at DESC, rowid DESC LIMIT 25`);
    const byId = db.prepare(`SELECT ${columns} FROM notifications WHERE event_id = ?`);

    return {
      recent: () => recent.all(),
      find: (eventId) => byId.get(eventId),
      save({ eventId, userId, type, message }) {
        return insert.run(eventId, userId, type, message, new Date().toISOString()).changes === 1;
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function handleMessage({ topic, partition, message }, store, commitOffsets, log) {
  const { event, reason } = parseNotification(message.value);
  const position = { topic, partition, offset: message.offset };

  if (reason) {
    log('notification_skipped', { ...position, reason });
  } else {
    const inserted = store.save(event);
    log(inserted ? 'notification_saved' : 'notification_duplicate', position);
  }

  const nextOffset = (BigInt(message.offset) + 1n).toString();
  await commitOffsets([{ ...position, offset: nextOffset }]);
}
