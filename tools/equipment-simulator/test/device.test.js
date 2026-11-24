import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { SimulatedDevice } from '../src/device.js';
import { JsonCredentialStore } from '../src/store.js';
import { ThermalSimulation } from '../src/simulation.js';
import { createBackendPeer, waitFor } from './helpers.js';

function createDevice(backendUrl, options = {}) {
    return new SimulatedDevice({
        id: 'sim-test', name: 'Test equipment', backendUrl,
        simulation: new ThermalSimulation({ deviceId: 'sim-test' }),
        telemetryMs: 20, reconnectMs: 30,
        ...options,
    });
}

test('pairing saves credentials and authenticates on a new connection without an auth acknowledgement', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'orangebrew-sim-pairing-'));
    const statePath = join(directory, 'credentials.json');
    const secret = 'synthetic-device-secret';
    const peer = await createBackendPeer({
        onMessage(message, { socket }) {
            if (message.type === 'pair') {
                socket.send(JSON.stringify({ type: 'paired', api_key: secret }));
                socket.close(1000, 'Paired — reconnect with api_key');
            }
        },
    });
    const store = new JsonCredentialStore(statePath);
    const device = createDevice(peer.url, { store });
    let restarted;
    t.after(async () => {
        await device.close();
        await restarted?.close();
        await peer.close();
        await rm(directory, { recursive: true, force: true });
    });

    device.pair('ABC123');
    const telemetry = await waitFor(() => peer.messages.find(({ message }) => message.type === 'sensors_raw'));
    assert.deepEqual(peer.connections[0].messages[0], {
        type: 'pair', pairing_code: 'ABC123', deviceId: 'sim-test', name: 'Test equipment',
    });
    assert.ok(telemetry.index > 0, 'Telemetry must use a new connection after pairing');
    assert.equal(peer.connections[telemetry.index].messages[0].type, 'auth');
    assert.equal(peer.connections[telemetry.index].messages[0].api_key, secret);
    assert.ok(telemetry.message.sensors.every(sensor => typeof sensor.address === 'string' && Number.isFinite(sensor.temp)));
    assert.equal(new JsonCredentialStore(statePath).get('sim-test'), secret);
    assert.equal(device.snapshot().hasCredentials, true);
    assert.ok(!JSON.stringify(device.snapshot()).includes(secret));
    assert.ok(!JSON.stringify(device.snapshot()).includes('ABC123'));

    await device.close();
    const previousConnections = peer.connections.length;
    restarted = createDevice(peer.url, { store: new JsonCredentialStore(statePath) });
    restarted.connect();
    await waitFor(() => peer.connections[previousConnections]?.messages.some(message => message.type === 'sensors_raw'));
    assert.equal(peer.connections[previousConnections].messages[0].type, 'auth');
    assert.equal(peer.connections[previousConnections].messages[0].api_key, secret);
});

test('the real WebSocket receives commands, sends pong, and exposes heater changes in telemetry', async t => {
    const peer = await createBackendPeer();
    const simulation = new ThermalSimulation({
        sensors: [{ address: '28-test-boiler', role: 'boiler', temp: 20 }], speed: 60,
    });
    const device = createDevice(peer.url, { simulation, apiKey: 'synthetic-key' });
    t.after(async () => { await device.close(); await peer.close(); });
    device.connect();
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw'));
    const connection = peer.connections[0];
    connection.socket.ping('test-ping');
    await waitFor(() => connection.pongs.includes('test-ping'), 'Device must respond to WebSocket ping');

    connection.socket.send(JSON.stringify({ cmd: 'unknown' }));
    connection.socket.send(JSON.stringify({ cmd: 'setHeater', value: 100 }));
    connection.socket.send(JSON.stringify({ cmd: 'setPump', value: true }));
    await waitFor(() => simulation.snapshot().controls.pump === true);
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw' && message.sensors[0].temp > 20));

    connection.socket.send(JSON.stringify({ cmd: 'emergencyStop' }));
    await waitFor(() => simulation.snapshot().controls.heater === 0 && simulation.snapshot().controls.pump === false);
    assert.equal(device.snapshot().hasCredentials, true);
});

test('network loss reconnects; explicit disconnect and close stop retries', async t => {
    const peer = await createBackendPeer();
    const device = createDevice(peer.url, { apiKey: 'synthetic-key' });
    t.after(async () => { await device.close(); await peer.close(); });
    device.connect();
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw'));
    peer.connections[0].socket.terminate();
    await waitFor(() => peer.connections[1]?.messages.some(message => message.type === 'sensors_raw'), 'Reconnect must restore authenticated telemetry');

    device.disconnect();
    await waitFor(() => peer.connections.every(({ socket }) => socket.readyState === 3));
    const connectionCount = peer.connections.length;
    await delay(120);
    assert.equal(peer.connections.length, connectionCount);

    device.connect();
    await waitFor(() => peer.connections.length > connectionCount);
    await device.close();
    const finalCount = peer.connections.length;
    await delay(120);
    assert.equal(peer.connections.length, finalCount);
});

test('invalid credentials do not cause retry loops or leak the server close reason', async t => {
    const secret = 'synthetic-invalid-device-key';
    const peer = await createBackendPeer({
        onMessage(message, { socket }) {
            if (message.type === 'auth') socket.close(4001, `Rejected ${secret}`);
        },
    });
    const device = createDevice(peer.url, { apiKey: secret });
    t.after(async () => { await device.close(); await peer.close(); });
    device.connect();
    await waitFor(() => device.snapshot().status === 'error');
    await delay(120);
    assert.equal(peer.connections.length, 1);
    assert.ok(!JSON.stringify(device.snapshot()).includes(secret));
});

test('temporary disconnect restores telemetry while an explicit disconnect cancels its deadline', async t => {
    const peer = await createBackendPeer();
    const device = createDevice(peer.url, { apiKey: 'synthetic-key' });
    t.after(async () => { await device.close(); await peer.close(); });
    device.connect();
    await waitFor(() => peer.messages.some(({ message }) => message.type === 'sensors_raw'));
    device.disconnect({ durationMs: 80 });
    await waitFor(() => peer.connections[1]?.messages.some(message => message.type === 'sensors_raw'));
    assert.equal(peer.connections[1].messages[0].type, 'auth');

    device.disconnect({ durationMs: 80 });
    device.disconnect();
    const connectionsBeforeDeadline = peer.connections.length;
    await delay(140);
    assert.equal(peer.connections.length, connectionsBeforeDeadline);
});

test('separate simulated devices keep commands and telemetry independent', async t => {
    const peer = await createBackendPeer();
    const first = createDevice(peer.url, {
        id: 'first', apiKey: 'first-key',
        simulation: new ThermalSimulation({ sensors: [{ address: '28-first', role: 'boiler', temp: 20 }] }),
    });
    const second = createDevice(peer.url, {
        id: 'second', apiKey: 'second-key',
        simulation: new ThermalSimulation({ sensors: [{ address: '28-second', role: 'boiler', temp: 20 }] }),
    });
    t.after(async () => { await first.close(); await second.close(); await peer.close(); });
    first.connect();
    second.connect();
    await waitFor(() => peer.connections.length === 2 && peer.connections.every(({ messages }) => messages.some(message => message.type === 'sensors_raw')));
    const firstConnection = peer.connections.find(({ messages }) => messages[0].api_key === 'first-key');
    firstConnection.socket.send(JSON.stringify({ cmd: 'setHeater', value: 80 }));
    await waitFor(() => first.snapshot().controls.heater === 80);
    assert.equal(second.snapshot().controls.heater, 0);
    assert.ok(peer.connections.find(({ messages }) => messages[0].api_key === 'second-key')
        .messages.filter(message => message.type === 'sensors_raw')
        .every(message => message.sensors[0].address === '28-second'));
});
