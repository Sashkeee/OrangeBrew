import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSimulatorServer } from './server.js';
import { JsonCredentialStore } from './store.js';
import { SimulatedDevice } from './device.js';
import { ThermalSimulation } from './simulation.js';

function number(value, fallback, min, max, label) {
    const result = value === undefined ? fallback : Number(value);
    if (!Number.isInteger(result) || result < min || result > max) throw new Error('Invalid ' + label);
    return result;
}
const log = (level, message, details = {}) => process.stdout.write(JSON.stringify({
    '@timestamp': new Date().toISOString(), 'log.level': level,
    'service.name': 'orangebrew-equipment-simulator', message, ...details,
}) + '\n');

let server;
try {
    const host = process.env.SIMULATOR_HOST ?? '127.0.0.1';
    const token = process.env.SIMULATOR_API_TOKEN ?? '';
    if (!['127.0.0.1', '::1', 'localhost'].includes(host) && token.length < 16) {
        throw new Error('SIMULATOR_API_TOKEN must contain at least 16 characters for a non-loopback host');
    }
    const port = number(process.env.SIMULATOR_PORT, 4010, 1, 65535, 'SIMULATOR_PORT');
    const telemetryMs = number(process.env.SIMULATOR_TELEMETRY_MS, 1000, 20, 60000, 'SIMULATOR_TELEMETRY_MS');
    const reconnectMs = number(process.env.SIMULATOR_RECONNECT_MS, 1000, 100, 60000, 'SIMULATOR_RECONNECT_MS');
    const backendUrl = process.env.SIMULATOR_BACKEND_WS_URL ?? 'ws://127.0.0.1:3001/ws';
    const store = new JsonCredentialStore(resolve(process.env.SIMULATOR_STATE_FILE ?? '.local/credentials.json'));
    const devicesFile = process.env.SIMULATOR_DEVICES_FILE;
    const definitions = devicesFile ? JSON.parse(readFileSync(resolve(devicesFile), 'utf8')) :
        [{ id: 'sim-esp32-1', name: 'Virtual ESP32' }];
    if (!Array.isArray(definitions) || definitions.length > 32) throw new Error('Invalid devices file');
    server = createSimulatorServer({ backendUrl, store, token, telemetryMs, reconnectMs });
    for (const definition of definitions) {
        if (!definition || typeof definition !== 'object' ||
            Object.keys(definition).some(key => !['id', 'name', 'sensors', 'speed'].includes(key))) {
            throw new Error('Invalid device definition');
        }
        if (server.devices.has(definition.id)) throw new Error('Duplicate simulator device ID');
        const simulation = new ThermalSimulation({ deviceId: definition.id,
            sensors: definition.sensors, speed: definition.speed });
        const device = new SimulatedDevice({ ...definition, backendUrl, simulation, store, telemetryMs, reconnectMs });
        server.devices.set(device.id, device);
    }
    server.on('error', () => { log('error', 'Simulator HTTP server failed'); process.exitCode = 1; });
    server.listen(port, host, () => {
        log('info', 'Simulator control API ready', { host, port, devices: server.devices.size });
        for (const device of server.devices.values()) {
            if (device.snapshot().hasCredentials) device.connect();
        }
    });
    let stopping = false;
    async function stop() {
        if (stopping) return;
        stopping = true;
        const deadline = setTimeout(() => process.exit(1), 5000);
        deadline.unref();
        try { await server.closeAll(); log('info', 'Simulator stopped'); }
        catch { process.exitCode = 1; }
        clearTimeout(deadline);
    }
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
} catch {
    // Startup failures intentionally do not print credential-store contents or env values.
    log('error', 'Simulator startup failed; check configuration and state file');
    await server?.closeAll();
    process.exitCode = 1;
}
