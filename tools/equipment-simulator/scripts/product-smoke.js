import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createSimulatorServer } from '../src/server.js';
import { JsonCredentialStore } from '../src/store.js';

const simulatorDirectory = fileURLToPath(new URL('../', import.meta.url));
const backendEntry = fileURLToPath(new URL('../../../backend/server.js', import.meta.url));
const backendRequire = createRequire(backendEntry);
await mkdir(join(simulatorDirectory, '.local'), { recursive: true });
const workDirectory = await mkdtemp(join(simulatorDirectory, '.local/product-smoke-'));
const envPath = join(workDirectory, 'empty.env');
await writeFile(envPath, '');
const databasePath = join(workDirectory, 'smoke.db');
const logPath = join(workDirectory, 'backend.log');
const logs = createWriteStream(logPath);
let child;
let api;
let backend;
const backendRunning = () => child && child.exitCode === null && child.signalCode === null;

async function freePort() {
    const socket = createServer();
    await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    return port;
}
async function until(read, check, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (!backendRunning()) throw new Error('Backend exited; see ' + logPath);
        try {
            const result = await read();
            if (check(result)) return result;
        } catch (error) {
            if (!backendRunning()) throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out: ' + label + '; backend log: ' + logPath);
}
async function request(base, path, { method = 'GET', body, token } = {}) {
    const response = await fetch(base + path, {
        method, signal: AbortSignal.timeout(3000),
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + path);
    return response.status === 204 ? null : response.json();
}

try {
    const port = await freePort();
    backend = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, [backendEntry], {
        cwd: dirname(backendEntry),
        env: { ...process.env, DOTENV_CONFIG_PATH: envPath,
            PORT: String(port), DB_PATH: databasePath, JWT_SECRET: randomUUID(),
            NODE_ENV: 'test', APP_ENV: 'test', CONNECTION_TYPE: 'wifi',
            LOG_FORMAT: 'json', LOG_LEVEL: 'warn', SWAGGER_ENABLED: 'false',
            KAFKA_PUBLISH_ENABLED: 'false', EVENTS_CAPTURE_ENABLED: 'true',
            KAFKA_BROKERS: '', NOTIFICATIONS_TRANSPORT: 'direct',
            TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '', TELEGRAM_OWNER_USER_ID: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let spawnError;
    child.on('error', error => { spawnError = error; });
    child.stdout.pipe(logs, { end: false });
    child.stderr.pipe(logs, { end: false });
    await until(() => request(backend, '/health'), value => value.status === 'ok', 'backend ready');
    if (spawnError) throw spawnError;
    const login = await request(backend, '/auth/login', {
        method: 'POST', body: { username: 'admin', password: 'admin123' },
    });
    const backendRequest = (path, options = {}) => request(backend, path, { ...options, token: login.token });
    api = createSimulatorServer({ backendUrl: 'ws://127.0.0.1:' + port + '/ws',
        store: new JsonCredentialStore(join(workDirectory, 'credentials.json')), telemetryMs: 100, reconnectMs: 100 });
    await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
    const apiBase = 'http://127.0.0.1:' + api.address().port;
    const simulatorRequest = (path, body) => request(apiBase, '/api/devices/smoke-esp32' + path,
        body === undefined ? {} : { method: 'POST', body });
    const virtualDevice = await request(apiBase, '/api/devices', { method: 'POST',
        body: { id: 'smoke-esp32', name: 'Smoke ESP32', speed: 20 } });
    const pairing = await backendRequest('/api/devices/pair/init', { method: 'POST', body: {} });
    await simulatorRequest('/pair', { pairingCode: pairing.pairing_code });
    await until(() => backendRequest('/api/devices'), devices =>
        devices.some(device => device.id === 'smoke-esp32' && device.status === 'online'), 'paired device online');
    await until(() => backendRequest('/api/sensors/discovered'), sensors => sensors.length === 4, 'four sensors discovered');
    await backendRequest('/api/sensors/config', { method: 'PUT', body: {
        sensors: virtualDevice.sensors.map(sensor => ({
            address: sensor.address, name: sensor.role, role: sensor.role, enabled: true,
        })),
    } });
    const boiler = virtualDevice.sensors.find(sensor => sensor.role === 'boiler');
    await until(() => backendRequest('/api/sensors'), value => typeof value.boiler?.value === 'number', 'role mapping');
    // Creating the ProcessManager installs the real per-user command sender.
    await backendRequest('/api/process/status');
    await backendRequest('/api/control/heater', { method: 'POST', body: { value: 100 } });
    await until(() => simulatorRequest(''), state => state.controls.heater === 100, 'heater command on hardware socket');
    await until(() => backendRequest('/api/sensors'), value => value.boiler?.value > 21, 'temperature rises in real backend');
    await backendRequest('/api/control/heater', { method: 'POST', body: { value: 0 } });
    await simulatorRequest('/reset', {});
    await until(() => backendRequest('/api/sensors'), value => value.boiler?.value < 21, 'reset telemetry');
    const started = await backendRequest('/api/process/start', { method: 'POST', body: {
        recipe: { name: 'Simulator smoke', mash_steps: [{ name: 'Warm', temp: 24, duration: 1 }] },
        mode: 'mash', deviceId: 'smoke-esp32', sensorAddress: boiler.address,
    } });
    assert.equal(started.state.status, 'HEATING');
    await until(() => backendRequest('/api/process/status'), value => value.status === 'HOLDING', 'PID reaches target', 30000);
    await backendRequest('/api/process/pause', { method: 'POST', body: {} });
    await until(() => simulatorRequest(''), value => value.controls.heater === 0, 'pause stops heat');
    await simulatorRequest('/scenario', { name: 'frozen', address: boiler.address });
    const frozen = (await simulatorRequest('')).sensors.find(sensor => sensor.role === 'boiler').reportedTemp;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await simulatorRequest('')).sensors.find(sensor => sensor.role === 'boiler').reportedTemp, frozen);
    await simulatorRequest('/scenario', { name: 'sensor-missing', address: boiler.address });
    assert.equal((await simulatorRequest('')).sensors.find(sensor => sensor.role === 'boiler').reportedTemp, null);
    await simulatorRequest('/scenario', { name: 'normal' });
    await simulatorRequest('/disconnect', {});
    await until(() => backendRequest('/api/devices'), devices =>
        devices.some(device => device.id === 'smoke-esp32' && device.status === 'offline'), 'disconnect detected');
    await simulatorRequest('/connect', {});
    await until(() => backendRequest('/api/devices'), devices =>
        devices.some(device => device.id === 'smoke-esp32' && device.status === 'online'), 'reconnect detected');
    await backendRequest('/api/process/stop', { method: 'POST', body: {} });
    const Database = backendRequire('better-sqlite3');
    const db = new Database(databasePath, { readonly: true });
    try {
        const events = db.prepare('SELECT payload FROM event_outbox ORDER BY id').all()
            .map(row => JSON.parse(row.payload).eventType);
        for (const eventType of ['process.start_requested', 'process.started', 'process.paused', 'process.stopped']) {
            assert.ok(events.includes(eventType), 'Missing durable process event: ' + eventType);
        }
        console.log('Product smoke passed: pairing, sensors, heater, PID hold, pause, faults, disconnect/reconnect, Kafka outbox.');
    } finally { db.close(); }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} finally {
    await api?.closeAll();
    if (backendRunning()) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        const force = setTimeout(() => child.kill('SIGKILL'), 6000);
        force.unref();
        await exited;
        clearTimeout(force);
    }
    await new Promise(resolve => logs.end(resolve));
}
