import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validateNotification } from './notifications.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
].map(([path, [file, type]]) => [path, { type, body: readFileSync(new URL('./public/' + file, import.meta.url)) }]));

const endpoint = '/api/notifications';
function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function post(request, response, publish, log) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(response, 415, { error: 'expected_json' });
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 65536) {
      request.resume();
      return json(response, 413, { error: 'body_too_large' });
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return json(response, 400, { error: 'invalid_json' });
  }
  const { event, reason } = validateNotification({
    eventId: 'aqa-ui-' + randomUUID(), userId: 'user-42', type: 'TRAINING', message: body?.message,
  });
  if (reason) return json(response, 400, { error: reason });
  try {
    await publish(event);
  } catch (error) {
    log('publication_unconfirmed', { eventId: event.eventId, error: error.message });
    return json(response, 503, { error: 'kafka_unconfirmed', eventId: event.eventId });
  }
  json(response, 202, { eventId: event.eventId, message: event.message });
}

export function createHandler({ store, publish, isReady, log }) {
  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const path = request.url.split('?')[0];
    try {
      if (request.method === 'GET') {
        const asset = assets.get(path);
        if (asset) {
          response.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' }).end(asset.body);
          return;
        }
        if (path === '/health') {
          const ready = isReady();
          return json(response, ready ? 200 : 503, { ready });
        }
        if (path === endpoint) return json(response, 200, store.recent());
        if (path.startsWith(endpoint + '/')) {
          let id;
          try {
            id = decodeURIComponent(path.slice(endpoint.length + 1));
          } catch {
            return json(response, 400, { error: 'invalid_event_id' });
          }
          const row = store.find(id);
          return row ? json(response, 200, row) : json(response, 404, { error: 'not_found' });
        }
      }
      if (request.method === 'POST' && path === endpoint) return await post(request, response, publish, log);
      json(response, 404, { error: 'not_found' });
    } catch (error) {
      log('http_request_failed', { error: error.message });
      json(response, 500, { error: 'request_failed' });
    }
  };
}
