import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { SimulatedDevice } from './device.js';
import { ThermalSimulation, SCENARIOS } from './simulation.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const validObject = value => value && typeof value === 'object' && !Array.isArray(value);
const reply = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(data === undefined ? undefined : JSON.stringify(data));
};
async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 16 * 1024) throw fail(413, 'Request body is too large');
        chunks.push(chunk);
    }
    if (size === 0) return {};
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        throw fail(415, 'Content-Type must be application/json');
    }
    let value;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw fail(400, 'Invalid JSON'); }
    if (!validObject(value)) throw fail(400, 'JSON body must be an object');
    return value;
}
function fields(value, allowed) {
    if (Object.keys(value).some(key => !allowed.includes(key))) throw fail(400, 'Unknown request field');
}
function authorized(req, token) {
    if (!token) return true;
    const received = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from('Bearer ' + token);
    return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Local control API. The simulator itself connects OUT to the real backend. */
export function createSimulatorServer({
    backendUrl = 'ws://127.0.0.1:3001/ws', store = null, token = '',
    telemetryMs = 1000, reconnectMs = 1000,
} = {}) {
    const devices = new Map();
    let closing = false;
    const server = createServer(async (req, res) => {
        try {
            if (closing) throw fail(503, 'Simulator is shutting down');
            // No browser cross-origin administration; CLI requests have no Origin.
            if (req.headers.origin || req.headers['sec-fetch-site'] === 'cross-site') {
                throw fail(403, 'Use a same-host CLI request without an Origin header');
            }
            const url = new URL(req.url, 'http://localhost');
            if (url.pathname === '/health' && req.method === 'GET') return reply(res, 200, { ok: true });
            if (!authorized(req, token)) throw fail(401, 'Unauthorized');
            if (url.pathname === '/api/scenarios' && req.method === 'GET') {
                return reply(res, 200, { scenarios: SCENARIOS });
            }
            if (url.pathname === '/api/devices') {
                if (req.method === 'GET') return reply(res, 200, {
                    devices: [...devices.values()].map(device => device.snapshot()),
                });
                if (req.method !== 'POST') throw fail(405, 'Method not allowed');
                const input = await body(req);
                fields(input, ['id', 'name', 'sensors', 'speed', 'apiKey']);
                if (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(input.id)) {
                    throw fail(400, 'id must contain 1–64 letters, numbers, hyphens or underscores');
                }
                if (devices.has(input.id)) throw fail(409, 'Device already exists');
                if (devices.size >= 32) throw fail(409, 'Maximum 32 simulated devices');
                const simulation = new ThermalSimulation({ deviceId: input.id,
                    sensors: input.sensors, speed: input.speed });
                const device = new SimulatedDevice({ id: input.id, name: input.name,
                    apiKey: input.apiKey, backendUrl, simulation, store, telemetryMs, reconnectMs });
                devices.set(input.id, device);
                return reply(res, 201, device.snapshot());
            }
            const match = /^\/api\/devices\/([a-zA-Z0-9_-]{1,64})(?:\/([a-z-]+))?$/.exec(url.pathname);
            if (!match) throw fail(404, 'Not found');
            const [, id, action] = match;
            const device = devices.get(id);
            if (!device) throw fail(404, 'Device not found');
            if (!action && req.method === 'GET') return reply(res, 200, device.snapshot());
            if (!action && req.method === 'DELETE') {
                try { store?.delete(id); }
                catch { throw fail(500, 'Unable to delete device credentials'); }
                await device.close();
                devices.delete(id);
                return reply(res, 204);
            }
            if (req.method !== 'POST') throw fail(405, 'Method not allowed');
            const input = await body(req);
            switch (action) {
                case 'pair':
                    fields(input, ['pairingCode']);
                    if (typeof input.pairingCode !== 'string' || !/^[a-zA-Z0-9]{6}$/.test(input.pairingCode)) {
                        throw fail(400, 'pairingCode must contain exactly 6 letters or numbers');
                    }
                    device.pair(input.pairingCode);
                    break;
                case 'connect':
                    fields(input, []);
                    device.connect();
                    break;
                case 'disconnect':
                    fields(input, ['durationMs']);
                    if (input.durationMs !== undefined && (!Number.isInteger(input.durationMs) ||
                        input.durationMs < 0 || input.durationMs > 600000)) {
                        throw fail(400, 'durationMs must be an integer between 0 and 600000');
                    }
                    device.disconnect({ durationMs: input.durationMs });
                    break;
                case 'temperatures':
                    fields(input, ['temperatures']);
                    device.simulation.setTemperatures(input.temperatures);
                    break;
                case 'scenario':
                    fields(input, ['name', 'address', 'temperature']);
                    device.simulation.setScenario(input.name, input);
                    break;
                case 'reset':
                    fields(input, []);
                    device.simulation.reset();
                    break;
                default: throw fail(404, 'Unknown action');
            }
            reply(res, ['pair', 'connect'].includes(action) ? 202 : 200, device.snapshot());
        } catch (error) {
            // No raw upstream errors, request bodies, credentials or backend URLs in responses.
            const status = error.status ?? 400;
            reply(res, status, { error: error.status ? error.message : 'Invalid simulator operation' });
        }
    });
    server.requestTimeout = 10000;
    server.headersTimeout = 10000;
    server.devices = devices;
    server.closeAll = async () => {
        closing = true;
        await Promise.all([...devices.values()].map(device => device.close()));
        if (server.listening) {
            await new Promise((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
                server.closeIdleConnections();
            });
        }
    };
    return server;
}
