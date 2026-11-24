// Exercises the checked-in environment using the actual pinned Mockoon CLI.
// No backend, Kafka, account, or equipment is contacted.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const directory = dirname(fileURLToPath(import.meta.url));
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
const cli = join(dirname(require.resolve('@mockoon/cli/package.json')), 'bin/run.js');
const child = spawn(process.execPath, [cli, 'start', '--data', join(directory, 'orangebrew-lab.json'),
    '--port', String(port), '--hostname', '127.0.0.1', '--disable-admin-api', '--disable-log-to-file'],
    { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let output = '';
let spawnError;
child.on('error', (error) => { spawnError = error; });
for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => { output = (output + chunk).slice(-6000); });
}
const hasExited = () => child.exitCode !== null || child.signalCode !== null;
const waitForExit = (timeoutMs) => new Promise((resolve) => {
    const onExit = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { child.off('exit', onExit); resolve(false); }, timeoutMs);
    child.once('exit', onExit);
    if (hasExited()) {
        child.off('exit', onExit);
        onExit();
    }
});
const base = `http://127.0.0.1:${port}`;
const auth = { Authorization: 'Bearer mock-lab-token' };
let checks = 0;
const request = async (path, { body, scenario, authenticated = true, method = 'GET' } = {}) => {
    const result = await fetch(`${base}${path}`, {
        method, signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', ...(authenticated ? auth : {}),
            ...(scenario ? { 'X-Mock-Scenario': scenario } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await result.text();
    let json;
    try { json = JSON.parse(text); }
    catch { throw new Error(`${method} ${path} returned non-JSON (${result.status}): ${text}`); }
    return { status: result.status, body: json };
};
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
try {
    const deadline = Date.now() + 12000;
    while (true) {
        if (spawnError) throw spawnError;
        if (hasExited()) throw new Error(`Mockoon exited (${child.exitCode ?? child.signalCode}): ${output}`);
        try {
            if ((await fetch(`${base}/health`, { signal: AbortSignal.timeout(500) })).ok) break;
        } catch { /* Wait for the CLI to start listening. */ }
        if (Date.now() > deadline) throw new Error(`Mockoon did not start: ${output}`);
        await delay(100);
    }
    check((await request('/api/sensors', { authenticated: false })).status === 401, 'Missing auth returns 401');
    check((await request('/auth/login', { method: 'POST', authenticated: false,
        body: { username: 'mock-user', password: 'wrong' } })).status === 401, 'Invalid login rejected');
    const login = await request('/auth/login', { method: 'POST', authenticated: false,
        body: { username: 'mock-user', password: 'mock-password' } });
    check(login.body.token === 'mock-lab-token', 'Synthetic login accepted');
    for (const path of ['/auth/me', '/api/devices', '/api/sensors/discovered', '/api/sensors/config', '/api/process/status']) {
        check((await request(path)).status === 200, `${path} returns valid JSON`);
    }
    const sensors = await request('/api/sensors');
    check(sensors.body.boiler.value === 65 && Number.isFinite(sensors.body.boiler.timestamp), 'Normal telemetry is valid JSON');
    check((await request('/api/sensors', { scenario: 'error' })).status === 503, 'Error scenario returns 503');
    check((await request('/api/sensors', { scenario: 'unauthorized' })).status === 401, 'Unauthorized scenario returns 401');
    check(Object.keys((await request('/api/sensors', { scenario: 'sensor-missing' })).body).length === 0, 'Missing sensors scenario');
    const started = Date.now();
    check((await request('/api/sensors', { scenario: 'slow' })).status === 200 && Date.now() - started >= 1400, 'Slow scenario delays response');
    for (const body of [{}, { value: 101 }, { value: -1 }, { value: '50' }, { value: 2.5 }]) {
        check((await request('/api/control/heater', { method: 'POST', body })).status === 400,
            `JSON Schema rejects invalid heater request ${JSON.stringify(body)}`);
    }
    check((await request('/api/control/heater', { method: 'POST', body: { value: 72 } })).body.heater === 72, 'Heater command accepted');
    check((await request('/api/control')).body.heater === 72, 'Global variable stores heater');
    check((await request('/api/control/heater', { method: 'POST', body: { value: 100 }, scenario: 'error' })).status === 503,
        'Failed command returns 503');
    check((await request('/api/control')).body.heater === 72, 'Failed command did not mutate state');
    check((await request('/api/control/pump', { method: 'POST', body: { value: true } })).body.pump === true, 'Pump command accepted');
    check((await request('/api/control/pump', { method: 'POST', body: { value: 'true' } })).status === 400, 'String pump value rejected');
    await request('/api/control/emergency-stop', { method: 'POST' });
    const stopped = (await request('/api/control')).body;
    check(stopped.heater === 0 && stopped.pump === false, 'Emergency stop clears state');
    const socket = new WebSocket(`ws://127.0.0.1:${port}/lab/telemetry`);
    try {
        const message = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('WebSocket telemetry timed out')), 4000);
            socket.addEventListener('message', (event) => { clearTimeout(timeout); resolve(JSON.parse(event.data)); }, { once: true });
            socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('WebSocket failed')); }, { once: true });
        });
        check(message.type === 'sensors' && message.data.boiler.value === 65 && Number.isFinite(message.timestamp), 'WebSocket server streams telemetry');
    } finally {
        socket.close();
    }
    console.log(`Mockoon CLI smoke passed: ${checks} checks (HTTP, rules, state, latency, WebSocket).`);
} finally {
    if (!hasExited() && child.pid) {
        const exited = waitForExit(2000);
        child.kill('SIGTERM');
        if (!await exited) {
            const killed = waitForExit(2000);
            child.kill('SIGKILL');
            if (!await killed) throw new Error(`Mockoon CLI did not terminate (pid ${child.pid})`);
        }
    }
}
