import { createHash } from 'node:crypto';

export const SCENARIOS = Object.freeze([
    { name: 'normal', description: 'Normal temperature readings and thermal response' },
    { name: 'frozen', description: 'Sensor readings freeze while the equipment continues heating' },
    { name: 'sensor-missing', description: 'One sensor disappears from telemetry' },
    { name: 'overheat', description: 'One sensor reports a fixed excessive temperature' },
]);

const ROLES = ['boiler', 'column', 'dephleg', 'output', 'ambient'];
const finite = (value, min, max, label) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label} must be a number between ${min} and ${max}`);
    }
    return value;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = value => Math.round(value * 100) / 100;

/** A deterministic model for product tests; time is in simulated seconds. */
export class ThermalSimulation {
    constructor({ deviceId = 'sim-esp32-1', sensors, ambient = 20, speed = 1 } = {}) {
        this.ambient = finite(ambient, -20, 50, 'ambient');
        this.speed = finite(speed, 0.1, 100, 'speed');
        const definitions = sensors ?? ROLES.slice(0, 4).map(role => ({
            role,
            address: '28-' + createHash('sha256').update(`${deviceId}:${role}`).digest('hex').slice(0, 12),
            temp: ambient,
        }));
        if (!Array.isArray(definitions) || definitions.length < 1 || definitions.length > 5) {
            throw new Error('sensors must contain between 1 and 5 sensors');
        }
        const addresses = new Set();
        const roles = new Set();
        this.sensors = definitions.map(sensor => {
            if (!sensor || !ROLES.includes(sensor.role) || roles.has(sensor.role)) {
                throw new Error('Each sensor must have a unique supported role');
            }
            if (typeof sensor.address !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(sensor.address) ||
                addresses.has(sensor.address)) {
                throw new Error('Each sensor must have a unique address');
            }
            addresses.add(sensor.address);
            roles.add(sensor.role);
            return { address: sensor.address, role: sensor.role,
                temp: finite(sensor.temp ?? ambient, -55, 125, 'temperature') };
        });
        this.initialSensors = structuredClone(this.sensors);
        this.reset();
    }

    reset() {
        this.sensors = structuredClone(this.initialSensors);
        this.controls = { heater: 0, cooler: 0, pump: false, dephleg: 0, dephlegMode: 'manual' };
        this.scenario = 'normal';
        this.fault = null;
    }

    applyCommand(message) {
        if (!message || typeof message !== 'object') return false;
        const commands = { setHeater: 'heater', setCooler: 'cooler', setDephleg: 'dephleg' };
        if (Object.hasOwn(commands, message.cmd)) {
            const value = finite(message.value, 0, 100, 'power');
            if (message.cmd === 'setDephleg' && message.mode !== undefined &&
                !['manual', 'auto'].includes(message.mode)) throw new Error('Unsupported dephleg mode');
            this.controls[commands[message.cmd]] = value;
            if (message.cmd === 'setDephleg' && message.mode) this.controls.dephlegMode = message.mode;
        } else if (message.cmd === 'setPump') {
            if (typeof message.value !== 'boolean') throw new Error('pump value must be boolean');
            this.controls.pump = message.value;
        } else if (message.cmd === 'emergencyStop') {
            Object.assign(this.controls, { heater: 0, cooler: 0, pump: false, dephleg: 0 });
        } else return false;
        return true;
    }

    tick(seconds) {
        finite(seconds, 0, 60, 'tick seconds');
        let remaining = seconds * this.speed;
        const temps = Object.fromEntries(this.sensors.map(s => [s.role, s.temp]));
        while (remaining > 0) {
            const dt = Math.min(remaining, 0.25);
            const boiler = temps.boiler ?? this.ambient;
            const column = temps.column ?? boiler;
            const dephleg = temps.dephleg ?? column;
            const output = temps.output ?? dephleg;
            temps.boiler = clamp(boiler + dt * (this.controls.heater / 100 * 0.4 -
                (boiler - this.ambient) * 0.003), -55, 125);
            temps.column = clamp(column + dt * ((boiler - column) * 0.05 -
                (column - this.ambient) * 0.005 - this.controls.dephleg / 100 * 1.5), -55, 125);
            temps.dephleg = clamp(dephleg + dt * ((column - dephleg) * 0.1 -
                this.controls.dephleg / 100 * 2), -55, 125);
            temps.output = clamp(output + dt * ((dephleg - output) * 0.05 -
                this.controls.cooler / 100), -55, 125);
            temps.ambient = this.ambient;
            remaining -= dt;
        }
        for (const sensor of this.sensors) sensor.temp = temps[sensor.role];
    }

    setTemperatures(temperatures) {
        if (!temperatures || typeof temperatures !== 'object' || Array.isArray(temperatures) ||
            Object.keys(temperatures).length === 0) throw new Error('temperatures must be a nonempty object');
        const updates = Object.entries(temperatures).map(([key, temp]) => {
            const sensor = this.sensors.find(s => s.address === key || s.role === key);
            if (!sensor) throw new Error('Unknown sensor address or role');
            return { sensor, temp: finite(temp, -55, 125, 'temperature') };
        });
        for (const { sensor, temp } of updates) sensor.temp = temp;
    }

    setScenario(name, { address, temperature = 110 } = {}) {
        if (!SCENARIOS.some(s => s.name === name)) throw new Error('Unknown scenario');
        const selected = address ? this.sensors.find(s => s.address === address) : this.sensors[0];
        if (!selected) throw new Error('Unknown sensor address');
        let fault = null;
        if (name === 'frozen') {
            const targets = address ? [selected] : this.sensors;
            fault = { frozen: Object.fromEntries(targets.map(s => [s.address, round(s.temp)])) };
        }
        if (name === 'sensor-missing') fault = { address: selected.address };
        if (name === 'overheat') fault = { address: selected.address,
            temperature: finite(temperature, 0, 125, 'overheat temperature') };
        this.scenario = name;
        this.fault = fault;
    }

    readings() {
        return this.sensors.filter(s => this.scenario !== 'sensor-missing' || s.address !== this.fault.address)
            .map(s => ({ address: s.address,
                temp: this.scenario === 'overheat' && s.address === this.fault.address ? this.fault.temperature :
                    this.scenario === 'frozen' && Object.hasOwn(this.fault.frozen, s.address) ?
                        this.fault.frozen[s.address] : round(s.temp) }));
    }

    snapshot() {
        const readings = new Map(this.readings().map(s => [s.address, s.temp]));
        return { controls: { ...this.controls }, scenario: this.scenario, speed: this.speed,
            sensors: this.sensors.map(s => ({ ...s, temp: round(s.temp),
                reportedTemp: readings.get(s.address) ?? null })) };
    }
}
