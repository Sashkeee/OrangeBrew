import test from 'node:test';
import assert from 'node:assert/strict';
import { ThermalSimulation } from '../src/simulation.js';

function reading(simulation, address) {
    return simulation.readings().find(sensor => sensor.address === address)?.temp;
}

const sensors = [
    { address: '28-boiler', role: 'boiler', temp: 20 },
    { address: '28-column', role: 'column', temp: 20 },
];

test('heater changes temperature; emergency stop clears every output', () => {
    const simulation = new ThermalSimulation({ sensors });
    simulation.applyCommand({ cmd: 'setHeater', value: 100 });
    simulation.applyCommand({ cmd: 'setPump', value: true });
    simulation.applyCommand({ cmd: 'setCooler', value: 50 });
    simulation.applyCommand({ cmd: 'setDephleg', value: 40, mode: 'manual' });
    simulation.tick(30);
    assert.ok(reading(simulation, '28-boiler') > 20);

    simulation.applyCommand({ cmd: 'emergencyStop' });
    const { controls } = simulation.snapshot();
    assert.equal(controls.heater, 0);
    assert.equal(controls.cooler, 0);
    assert.equal(controls.dephleg, 0);
    assert.equal(controls.pump, false);
});

test('frozen sensor keeps reporting its value; missing sensor is omitted until reset', () => {
    const simulation = new ThermalSimulation({ sensors });
    simulation.setTemperatures({ boiler: 45, '28-column': 30 });
    simulation.setScenario('frozen', { address: '28-boiler' });
    simulation.applyCommand({ cmd: 'setHeater', value: 100 });
    simulation.tick(60);
    assert.equal(reading(simulation, '28-boiler'), 45);

    simulation.setScenario('sensor-missing', { address: '28-boiler' });
    assert.equal(reading(simulation, '28-boiler'), undefined);
    assert.equal(simulation.readings().length, 1);

    simulation.reset();
    assert.equal(simulation.readings().length, 2);
    assert.equal(simulation.snapshot().scenario, 'normal');
    assert.equal(simulation.snapshot().controls.heater, 0);
});

test('overheat scenario overrides telemetry and returning to normal restores the model', () => {
    const simulation = new ThermalSimulation({ sensors });
    simulation.setScenario('overheat', { address: '28-boiler', temperature: 115 });
    assert.equal(reading(simulation, '28-boiler'), 115);
    simulation.setScenario('normal');
    assert.notEqual(reading(simulation, '28-boiler'), 115);
});

test('invalid commands and temperatures cannot poison simulation with NaN or infinity', () => {
    const simulation = new ThermalSimulation({ sensors });
    simulation.applyCommand({ cmd: 'setHeater', value: 25 });
    for (const value of [NaN, Infinity, -1, 101]) {
        assert.throws(() => simulation.applyCommand({ cmd: 'setHeater', value }));
        assert.equal(simulation.snapshot().controls.heater, 25);
    }
    assert.throws(() => simulation.setTemperatures({ boiler: NaN }));
    assert.throws(() => simulation.setTemperatures({ nonexistent: 30 }));
    assert.throws(() => simulation.setScenario('not-a-scenario'));
    assert.throws(() => simulation.setScenario('sensor-missing', { address: 'unknown' }));
    assert.equal(simulation.applyCommand({ cmd: 'unknown' }), false);
    assert.ok(simulation.readings().every(sensor => Number.isFinite(sensor.temp)));
});

test('two virtual devices own their temperatures, controls and fault state independently', () => {
    const first = new ThermalSimulation({ deviceId: 'first', sensors });
    const second = new ThermalSimulation({ deviceId: 'second', sensors });
    first.applyCommand({ cmd: 'setHeater', value: 100 });
    first.setTemperatures({ boiler: 60 });
    first.setScenario('sensor-missing', { address: '28-column' });
    assert.equal(second.snapshot().controls.heater, 0);
    assert.equal(reading(second, '28-boiler'), 20);
    assert.equal(second.readings().length, 2);
    assert.equal(sensors[0].temp, 20, 'The caller-owned sensor configuration must not be mutated');
});
