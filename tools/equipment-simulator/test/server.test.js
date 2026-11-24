import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulatorServer } from '../src/server.js';
import { createBackendPeer, waitFor } from './helpers.js';

async function startApi(t, options = {}) {
    const server = createSimulatorServer(options);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(async () => {
        await server.closeAll();
        if (server.listening) await new Promise(resolve => server.close(resolve));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        server, base,
        async request(path, { method = 'GET', body, headers = {} } = {}) {
            const response = await fetch(`${base}${path}`, {
                method,
                headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
            return { status: response.status, body: response.status === 204 ? null : await response.json() };
        },
    };
}

test('HTTP API creates a device, connects through the real protocol and changes sensor scenarios', async t => {
    const peer = await createBackendPeer();
    t.after(() => peer.close());
    const api = await startApi(t, { backendUrl: peer.url, telemetryMs: 20, reconnectMs: 30 });
    assert.equal((await api.request('/health')).body.ok, true);

    const created = await api.request('/api/devices', {
        method: 'POST',
        body: {
            id: 'api-device', name: 'API test device', apiKey: 'synthetic-private-key',
            sensors: [{ address: '28-api-boiler', role: 'boiler', temp: 20 }],
        },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.id, 'api-device');
    assert.equal(peer.connections.length, 0, 'Adding a device must not silently open a hardware connection');
    assert.ok(!JSON.stringify(created.body).includes('synthetic-private-key'));
    assert.equal((await api.request('/api/devices')).body.devices.length, 1);

    const connect = await api.request('/api/devices/api-device/connect', { method: 'POST', body: {} });
    assert.ok([200, 202].includes(connect.status));
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw'));

    const temperatures = await api.request('/api/devices/api-device/temperatures', {
        method: 'POST', body: { temperatures: { boiler: 42 } },
    });
    assert.equal(temperatures.status, 200);
    assert.equal(temperatures.body.sensors[0].temp, 42);
    const fault = await api.request('/api/devices/api-device/scenario', {
        method: 'POST', body: { name: 'frozen', address: '28-api-boiler' },
    });
    assert.equal(fault.status, 200);
    const frozenTemperature = fault.body.sensors[0].reportedTemp;
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw' && message.sensors[0]?.temp === frozenTemperature));

    assert.equal((await api.request('/api/devices/api-device/scenario', {
        method: 'POST', body: { name: 'sensor-missing', address: '28-api-boiler' },
    })).status, 200);
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw' && message.sensors.length === 0));
    const reset = await api.request('/api/devices/api-device/reset', { method: 'POST', body: {} });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.scenario, 'normal');

    const disconnected = await api.request('/api/devices/api-device/disconnect', { method: 'POST', body: {} });
    assert.ok([200, 202].includes(disconnected.status));
    assert.equal((await api.request('/api/devices/api-device', { method: 'DELETE' })).status, 204);
    assert.equal((await api.request('/api/devices/api-device')).status, 404);
});

test('API rejects malformed requests before creating or changing a device', async t => {
    const api = await startApi(t);
    for (const body of [null, [], {}, { id: '../bad' }, { id: 'bad-speed', speed: 0 }, {
        id: 'bad-sensors', sensors: [{ address: 'duplicate', role: 'boiler', temp: 20 }, { address: 'duplicate', role: 'column', temp: 20 }],
    }]) {
        const result = await api.request('/api/devices', { method: 'POST', body });
        assert.equal(result.status, 400, `Unexpected acceptance of ${JSON.stringify(body)}`);
    }
    assert.equal((await api.request('/api/devices')).body.devices.length, 0);
    assert.equal((await api.request('/api/devices', { method: 'POST', body: { id: 'valid' } })).status, 201);
    const duplicate = await api.request('/api/devices', { method: 'POST', body: { id: 'valid' } });
    assert.ok([400, 409].includes(duplicate.status));
    for (const [action, body] of [
        ['temperatures', { temperatures: { unknown: 20 } }],
        ['scenario', { name: 'unknown' }],
        ['scenario', { name: 'frozen', address: 'unknown' }],
        ['pair', { pairingCode: '' }],
        ['disconnect', { durationMs: -1 }],
    ]) {
        const result = await api.request(`/api/devices/valid/${action}`, { method: 'POST', body });
        assert.equal(result.status, 400, `Unexpected acceptance of ${action} ${JSON.stringify(body)}`);
    }

    const malformed = await fetch(`${api.base}/api/devices`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{broken',
    });
    assert.equal(malformed.status, 400);
    await malformed.arrayBuffer();
    const oversized = await api.request('/api/devices', { method: 'POST', body: { id: 'oversized', padding: 'x'.repeat(200_000) } });
    assert.equal(oversized.status, 413);
    assert.equal((await api.request('/api/devices')).body.devices.length, 1);
});

test('optional API token and browser origin checks protect scenario controls', async t => {
    const token = 'synthetic-management-secret';
    const api = await startApi(t, { token });
    assert.equal((await api.request('/health')).status, 200);
    assert.equal((await api.request('/api/devices')).status, 401);
    assert.equal((await api.request('/api/devices', { headers: { authorization: 'Bearer wrong' } })).status, 401);
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await api.request('/api/devices', { headers })).status, 200);
    assert.equal((await api.request('/api/devices', {
        method: 'POST', headers: { ...headers, origin: 'https://unrelated.example' }, body: { id: 'cross-origin' },
    })).status, 403);
    const listing = await api.request('/api/devices', { headers });
    assert.deepEqual(listing.body.devices, []);
    assert.ok(!JSON.stringify(listing.body).includes(token));
});

test('credential deletion failure keeps the device usable and hides storage error details', async t => {
    const secret = 'synthetic-private-storage-detail';
    const peer = await createBackendPeer();
    t.after(() => peer.close());
    const store = {
        get() { return null; },
        delete() { throw new Error(`Storage failed with ${secret}`); },
    };
    const api = await startApi(t, { backendUrl: peer.url, store, telemetryMs: 20, reconnectMs: 30 });
    assert.equal((await api.request('/api/devices', {
        method: 'POST', body: { id: 'keep-device', apiKey: 'synthetic-device-key' },
    })).status, 201);

    const deletion = await api.request('/api/devices/keep-device', { method: 'DELETE' });
    assert.equal(deletion.status, 500);
    assert.ok(!JSON.stringify(deletion.body).includes(secret));
    assert.equal((await api.request('/api/devices/keep-device')).status, 200);
    const connection = await api.request('/api/devices/keep-device/connect', { method: 'POST', body: {} });
    assert.equal(connection.status, 202);
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw'),
        'The retained device must still authenticate and send telemetry after failed deletion');
});
