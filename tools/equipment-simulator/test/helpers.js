import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';

export async function waitFor(predicate, message = 'Expected condition was not reached', timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = predicate();
        if (result) return result;
        await delay(10);
    }
    assert.fail(message);
}

// This peer implements the actual OrangeBrew wire contract: auth has no reply,
// and successful pairing closes the connection before the device authenticates.
export async function createBackendPeer({ onMessage = () => {} } = {}) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws' });
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    const connections = [];
    const messages = [];
    server.on('connection', socket => {
        const connection = { socket, index: connections.length, messages: [], pongs: [] };
        connections.push(connection);
        socket.on('pong', value => connection.pongs.push(value.toString()));
        socket.on('message', raw => {
            const message = JSON.parse(raw.toString());
            const entry = { ...connection, message };
            connection.messages.push(message);
            messages.push(entry);
            onMessage(message, connection);
        });
    });
    return {
        url: `ws://127.0.0.1:${server.address().port}/ws`,
        connections,
        messages,
        async close() {
            for (const socket of server.clients) socket.terminate();
            await new Promise(resolve => server.close(resolve));
        },
    };
}
