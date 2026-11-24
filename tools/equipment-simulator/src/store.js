import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const API_KEY = /^[A-Za-z0-9._:-]{1,256}$/;

export function validateDeviceId(id) {
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) {
        throw new Error('Device id must contain 1–64 letters, digits, underscores or hyphens');
    }
    return id;
}

export function validateApiKey(apiKey) {
    if (typeof apiKey !== 'string' || !API_KEY.test(apiKey)) {
        throw new Error('Invalid device API key');
    }
    return apiKey;
}

/** Local equivalent of the ESP32 credential storage. Never expose this file over HTTP. */
export class JsonCredentialStore {
    constructor(filePath) {
        if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('Credential file path is required');
        this.filePath = resolve(filePath);
    }

    get(id) {
        validateDeviceId(id);
        return this.#read().devices[id] ?? null;
    }

    set(id, apiKey) {
        validateDeviceId(id);
        validateApiKey(apiKey);
        const data = this.#read();
        data.devices[id] = apiKey;
        this.#write(data);
    }

    delete(id) {
        validateDeviceId(id);
        const data = this.#read();
        if (!Object.hasOwn(data.devices, id)) return;
        delete data.devices[id];
        this.#write(data);
    }

    #read() {
        try {
            if (!existsSync(this.filePath)) return { version: 1, devices: Object.create(null) };
            const stat = statSync(this.filePath);
            if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid file');
            const data = JSON.parse(readFileSync(this.filePath, 'utf8'));
            if (data?.version !== 1 || !data.devices || typeof data.devices !== 'object' || Array.isArray(data.devices)) {
                throw new Error('Invalid format');
            }
            const devices = Object.create(null);
            for (const [id, apiKey] of Object.entries(data.devices)) {
                validateDeviceId(id);
                devices[id] = validateApiKey(apiKey);
            }
            return { version: 1, devices };
        } catch {
            // JSON parse errors can include source text, which contains device credentials.
            throw new Error('Unable to read simulator credential store');
        }
    }

    #write(data) {
        const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
        let descriptor;
        try {
            mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
            descriptor = openSync(temporaryPath, 'wx', 0o600);
            writeFileSync(descriptor, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
            fsyncSync(descriptor);
            closeSync(descriptor);
            descriptor = undefined;
            renameSync(temporaryPath, this.filePath);
        } catch {
            throw new Error('Unable to save simulator credential store');
        } finally {
            if (descriptor !== undefined) closeSync(descriptor);
            if (existsSync(temporaryPath)) {
                try { unlinkSync(temporaryPath); } catch { /* Keep the original error. */ }
            }
        }
    }
}
