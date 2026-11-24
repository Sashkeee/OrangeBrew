import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { validateApiKey, validateDeviceId } from './store.js';

const COMMANDS = new Set(['setHeater', 'setCooler', 'setPump', 'setDephleg', 'emergencyStop']);

export function validateBackendUrl(value) {
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error('Backend URL must be a ws:// or wss:// URL'); }
    if (!['ws:', 'wss:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('Backend URL must use ws:// or wss:// without credentials, query or fragment');
    }
    return parsed.href;
}

function interval(value, label) {
    if (!Number.isInteger(value) || value < 10 || value > 60000) throw new Error(`${label} must be an integer from 10 to 60000 ms`);
    return value;
}

/** A virtual ESP32: it connects to the real backend as a hardware WebSocket client. */
export class SimulatedDevice extends EventEmitter {
    #apiKey;
    #pairingCode = null;

    constructor({ id, name = 'OrangeBrew virtual ESP32', backendUrl, simulation, apiKey = null, store = null, reconnectMs = 1000, telemetryMs = 1000 }) {
        super();
        this.id = validateDeviceId(id);
        if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('Device name must contain 1–100 characters');
        this.name = name.trim();
        this.backendUrl = validateBackendUrl(backendUrl);
        for (const method of ['tick', 'readings', 'applyCommand', 'snapshot', 'reset']) {
            if (typeof simulation?.[method] !== 'function') throw new Error(`Simulation must implement ${method}()`);
        }
        this.simulation = simulation;
        this.store = store;
        this.reconnectMs = interval(reconnectMs, 'Reconnect interval');
        this.telemetryMs = interval(telemetryMs, 'Telemetry interval');
        try { this.#apiKey = apiKey == null ? store?.get(id) ?? null : validateApiKey(apiKey); }
        catch { throw new Error('Unable to load device credentials'); }
        if (this.#apiKey != null) validateApiKey(this.#apiKey);
        this.status = 'disconnected';
        this.lastError = null;
        this.lastCommand = null;
        this._socket = null;
        this._reconnectTimer = null;
        this._pairTimer = null;
        this._clock = null;
        this._closed = false;
        this._desired = false;
    }

    snapshot() {
        return {
            ...this.simulation.snapshot(),
            id: this.id,
            name: this.name,
            backendUrl: this.backendUrl,
            status: this.status,
            hasCredentials: this.#apiKey !== null,
            lastError: this.lastError,
            lastCommand: this.lastCommand ? { ...this.lastCommand } : null,
        };
    }

    connect() {
        this._assertOpen();
        if (!this.#apiKey) throw new Error('Pair the device before connecting');
        this._cancelNetwork();
        this._desired = true;
        this.#pairingCode = null;
        this.lastError = null;
        this._startClock();
        this._openSocket();
        return this.snapshot();
    }

    pair(pairingCode) {
        this._assertOpen();
        if (typeof pairingCode !== 'string' || !/^[A-Za-z0-9]{6}$/.test(pairingCode)) throw new Error('Pairing code must contain six letters or digits');
        this._cancelNetwork();
        this._desired = true;
        this.#pairingCode = pairingCode.toUpperCase();
        this.lastError = null;
        this._startClock();
        this._openSocket();
        return this.snapshot();
    }

    disconnect({ durationMs = 0 } = {}) {
        this._assertOpen();
        if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > 3600000) throw new Error('Disconnect duration must be an integer from 0 to 3600000 ms');
        if (durationMs > 0 && !this.#apiKey) throw new Error('Pair the device before a temporary disconnect');
        this._desired = false;
        this.#pairingCode = null;
        this._cancelNetwork();
        this._setStatus('disconnected');
        if (durationMs > 0) {
            this._reconnectTimer = setTimeout(() => {
                this._reconnectTimer = null;
                if (!this._closed) this.connect();
            }, durationMs);
        }
        return this.snapshot();
    }

    async close() {
        if (this._closed) return;
        this._closed = true;
        this._desired = false;
        this.#pairingCode = null;
        clearInterval(this._clock);
        this._clock = null;
        const socket = this._socket;
        const closed = socket && socket.readyState !== WebSocket.CLOSED
            ? new Promise(resolve => {
                const timer = setTimeout(resolve, 1000);
                socket.once('close', () => { clearTimeout(timer); resolve(); });
            }) : Promise.resolve();
        this._cancelNetwork();
        this._setStatus('disconnected');
        await closed;
    }

    _assertOpen() {
        if (this._closed) throw new Error('Device is closed');
    }

    _setStatus(status) {
        this.status = status;
        this.emit('state', this.snapshot());
    }

    _cancelNetwork() {
        clearTimeout(this._reconnectTimer);
        clearTimeout(this._pairTimer);
        this._reconnectTimer = null;
        this._pairTimer = null;
        const socket = this._socket;
        this._socket = null; // Invalidate old callbacks before terminating.
        if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
    }

    _startClock() {
        if (this._clock) return;
        this._lastTick = performance.now();
        this._clock = setInterval(() => {
            const now = performance.now();
            const seconds = (now - this._lastTick) / 1000;
            this._lastTick = now;
            try {
                // The equipment keeps its physical state when its network connection drops.
                this.simulation.tick(Math.min(60, Math.max(0, seconds)));
                this._sendTelemetry();
            } catch {
                this.lastError = 'simulation_failed';
                this._desired = false;
                clearInterval(this._clock);
                this._clock = null;
                this._cancelNetwork();
                this._setStatus('error');
            }
        }, this.telemetryMs);
    }

    _sendTelemetry() {
        const socket = this._socket;
        if (this.status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 65536) {
            socket.terminate();
            return;
        }
        socket.send(JSON.stringify({ type: 'sensors_raw', sensors: this.simulation.readings(), timestamp: Date.now() }));
    }

    _openSocket() {
        if (!this._desired || this._closed) return;
        const pairing = this.#pairingCode !== null;
        this._setStatus(pairing ? 'pairing' : 'connecting');
        let socket;
        try {
            socket = new WebSocket(this.backendUrl, { handshakeTimeout: 10000, maxPayload: 64 * 1024, followRedirects: false });
        } catch {
            this.lastError = 'connection_failed';
            this._desired = false;
            this._setStatus('error');
            return;
        }
        this._socket = socket;

        socket.on('open', () => {
            if (this._socket !== socket) return;
            if (pairing) {
                socket.send(JSON.stringify({ type: 'pair', pairing_code: this.#pairingCode, deviceId: this.id, name: this.name }));
                this._pairTimer = setTimeout(() => {
                    if (this._socket !== socket) return;
                    this.lastError = 'pairing_timeout';
                    this.#pairingCode = null;
                    this._desired = false;
                    this._cancelNetwork();
                    this._setStatus('error');
                }, 10000);
            } else {
                socket.send(JSON.stringify({ type: 'auth', api_key: this.#apiKey, deviceId: this.id }));
                this.lastError = null;
                // The hardware protocol has no auth acknowledgement. Rejections arrive as close 4001.
                this._setStatus('connected');
                this._sendTelemetry();
            }
        });

        socket.on('message', raw => {
            if (this._socket !== socket) return;
            let message;
            try { message = JSON.parse(raw.toString()); } catch {
                this.lastError = 'invalid_backend_message';
                this.emit('state', this.snapshot());
                return;
            }
            if (!message || typeof message !== 'object' || Array.isArray(message)) return;
            if (pairing) {
                if (message.type === 'paired') {
                    try {
                        const apiKey = validateApiKey(message.api_key);
                        this.store?.set(this.id, apiKey);
                        this.#apiKey = apiKey;
                    } catch {
                        this.lastError = 'credential_save_failed';
                        this.#pairingCode = null;
                        this._desired = false;
                        this._cancelNetwork();
                        this._setStatus('error');
                        return;
                    }
                    this.#pairingCode = null;
                    this._cancelNetwork();
                    this._openSocket();
                } else if (message.type === 'error') {
                    this.lastError = 'pairing_rejected';
                    this.#pairingCode = null;
                    this._desired = false;
                    this._cancelNetwork();
                    this._setStatus('error');
                }
                return;
            }
            if (!COMMANDS.has(message.cmd)) return;
            // Do not retain arbitrary upstream fields (which may contain credentials).
            const command = { cmd: message.cmd };
            if (message.cmd !== 'emergencyStop') command.value = message.value;
            if (message.cmd === 'setDephleg' && message.mode !== undefined) command.mode = message.mode;
            try {
                if (this.simulation.applyCommand(command) === false) return;
                this.lastCommand = command;
                this.lastError = null;
                this.emit('state', this.snapshot());
            } catch {
                this.lastError = 'invalid_backend_command';
                this.emit('state', this.snapshot());
            }
        });

        socket.on('error', () => {
            if (this._socket === socket) this.lastError = 'connection_failed';
            // ws emits close after error; that single handler controls retries.
        });

        socket.on('close', code => {
            if (this._socket !== socket) return;
            this._socket = null;
            clearTimeout(this._pairTimer);
            this._pairTimer = null;
            if (!this._desired || this._closed) return;
            if (pairing || code === 4000 || code === 4001) {
                this.#pairingCode = null;
                this._desired = false;
                this.lastError = pairing ? 'pairing_failed' : 'authentication_rejected';
                this._setStatus('error');
                return;
            }
            this._setStatus('reconnecting');
            this._reconnectTimer = setTimeout(() => {
                this._reconnectTimer = null;
                this._openSocket();
            }, this.reconnectMs);
        });
    }
}
