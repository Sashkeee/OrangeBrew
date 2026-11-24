// Rebuild the checked-in example from official Mockoon 9.10 defaults.
// Opening/editing orangebrew-lab.json in Mockoon does not require this script.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import commons from '@mockoon/commons';

const { EnvironmentDefault, RouteDefault, RouteResponseDefault, DataBucketDefault,
    EnvironmentSchemaNoFix } = commons;
const uuid = (label) => {
    const hex = createHash('sha256').update(label).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const rule = (target, modifier, value, operator = 'equals', invert = false) =>
    ({ target, modifier, value, operator, invert });
const scenario = (value) => rule('header', 'X-Mock-Scenario', value);
const response = (label, body, options = {}) => ({
    ...RouteResponseDefault, uuid: uuid(label), label,
    body: typeof body === 'string' ? body : JSON.stringify(body, null, 2), ...options
});
const route = (method, endpoint, responses, documentation = '', options = {}) => ({
    ...RouteDefault, uuid: uuid(`${method}:${endpoint}`), method, endpoint, responses,
    documentation, ...options
});
const authError = () => response('401 — учебный токен отсутствует / unauthorized',
    { error: 'Mock lab: use Authorization: Bearer mock-lab-token' }, {
        statusCode: 401,
        rules: [rule('header', 'Authorization', 'Bearer mock-lab-token', 'equals', true), scenario('unauthorized')]
    });
const serviceError = () => response('503 — сценарий error', { error: 'Mock equipment unavailable' },
    { statusCode: 503, rules: [scenario('error')] });
const protectedRoute = (method, endpoint, normalBody, extra = [], documentation = '') => route(method, endpoint, [
    authError(), ...extra, serviceError(),
    response(`${endpoint}: slow — задержка 1500 мс`, normalBody, { latency: 1500, rules: [scenario('slow')] }),
    response(`${endpoint}: normal`, normalBody, { default: true })
], documentation);

const user = { id: 1, username: 'mock-user', email: 'mock@example.invalid', role: 'user', subscription_tier: 'trial' };
const sensorBody = `{"boiler":{"value":65,"timestamp":{{now 'T'}} },"column":{"value":45,"timestamp":{{now 'T'}} }}`;
const controlBody = `{"heater":{{getGlobalVar 'heater' null 0}},"cooler":0,"pump":{{getGlobalVar 'pump' null false}},"dephleg":0,"dephlegMode":"manual"}`;
const heaterBody = `{{setGlobalVar 'heater' (bodyRaw 'value')}}{"ok":true,"heater":{{bodyRaw 'value'}} }`;
const pumpBody = `{{setGlobalVar 'pump' (bodyRaw 'value')}}{"ok":true,"pump":{{bodyRaw 'value'}} }`;
const heaterInvalid = response('400 — value должен быть целым числом от 0 до 100',
    { error: 'value must be an integer between 0 and 100' }, {
        statusCode: 400,
        rules: [rule('body', '', 'heaterSchema', 'valid_json_schema', true)]
    });
const pumpInvalid = response('400 — value должен быть boolean', { error: 'value must be boolean' }, {
    statusCode: 400,
    rules: [rule('body', '', 'pumpSchema', 'valid_json_schema', true)]
});
const routes = [
    route('get', 'health', [response('Учебный Mockoon работает', { ok: true, service: 'orangebrew-mockoon-lab' }, { default: true })]),
    route('post', 'auth/login', [
        response('401 — логин: mock-user / mock-password', { error: 'Invalid mock credentials' }, {
            statusCode: 401, default: true
        }),
        response('200 — учебный вход', { token: 'mock-lab-token', user }, {
            rules: [rule('body', 'username', 'mock-user'), rule('body', 'password', 'mock-password')], rulesOperator: 'AND'
        })
    ], 'Только синтетические учётные данные. Это упражнение на AND rules; реальных пользователей и JWT здесь нет.'),
    protectedRoute('get', 'auth/me', user),
    protectedRoute('get', 'api/devices', [
        { id: 'sim-lab-01', name: 'Учебная ESP32', role: 'boiler', status: 'online', user_id: 1 }
    ]),
    protectedRoute('get', 'api/sensors', sensorBody, [
        response('sensor-missing — нет показаний', {}, { rules: [scenario('sensor-missing')] })
    ], 'X-Mock-Scenario: slow, error, unauthorized, sensor-missing. Без заголовка — normal.'),
    protectedRoute('get', 'api/sensors/discovered',
        `[{"address":"28ff000000000001","temp":65,"deviceId":"sim-lab-01","lastSeen":{{now 'T'}} },{"address":"28ff000000000002","temp":45,"deviceId":"sim-lab-01","lastSeen":{{now 'T'}} }]`,
        [response('sensor-missing — датчики не обнаружены', [], { rules: [scenario('sensor-missing')] })]),
    protectedRoute('get', 'api/sensors/config', [
        { address: '28ff000000000001', name: 'Котёл', role: 'boiler', device_id: 'sim-lab-01', color: '#ff9800', offset: 0, enabled: 1 },
        { address: '28ff000000000002', name: 'Колонна', role: 'column', device_id: 'sim-lab-01', color: '#03a9f4', offset: 0, enabled: 1 }
    ]),
    protectedRoute('get', 'api/control', controlBody, [], 'Значения heater и pump живут в global variables до перезапуска Mockoon.'),
    protectedRoute('post', 'api/control/heater', heaterBody, [heaterInvalid],
        'Упражнение: JSON Schema проверяет value; setGlobalVar сохраняет мощность. Учебный endpoint строже текущего backend, который ограничивает значение диапазоном.'),
    protectedRoute('post', 'api/control/pump', pumpBody, [pumpInvalid]),
    protectedRoute('post', 'api/control/emergency-stop',
        `{{setGlobalVar 'heater' 0}}{{setGlobalVar 'pump' false}}{"ok":true,"heater":0,"pump":false}`),
    protectedRoute('get', 'api/process/status', { status: 'IDLE', mode: null, currentStepIndex: 0, targetTemp: null }),
    route('', 'lab/telemetry', [response('Поток заранее заданных показаний',
        `{"type":"sensors","data":${sensorBody},"timestamp":{{now 'T'}} }`, { default: true })],
        'Учебный WebSocket-СЕРВЕР: отправляет снимок раз в секунду. Это не ESP32-клиент и не канал настоящего backend.',
        { type: 'ws', streamingMode: 'UNICAST', streamingInterval: 1000 })
];
const data = [
    ['heaterSchema', { type: 'object', required: ['value'], properties: { value: { type: 'integer', minimum: 0, maximum: 100 } } }],
    ['pumpSchema', { type: 'object', required: ['value'], properties: { value: { type: 'boolean' } } }]
].map(([name, schema]) => ({ ...DataBucketDefault, uuid: uuid(name), id: name, name,
    documentation: 'JSON Schema для учебной валидации запросов.', value: JSON.stringify(schema, null, 2) }));
const environment = {
    ...EnvironmentDefault, uuid: uuid('orangebrew-mockoon-lab'), name: 'OrangeBrew — учебный Mockoon',
    port: 4011, hostname: '127.0.0.1', routes, data,
    headers: [{ key: 'Content-Type', value: 'application/json' }, { key: 'X-Mock-Lab', value: 'orangebrew' }],
    rootChildren: routes.map(({ uuid: id }) => ({ type: 'route', uuid: id }))
};
const { error } = EnvironmentSchemaNoFix.validate(environment, { abortEarly: false });
if (error) throw error;
await writeFile(new URL('./orangebrew-lab.json', import.meta.url), `${JSON.stringify(environment, null, 2)}\n`);
console.log(`Generated ${routes.length} routes with Mockoon ${commons.HighestMigrationId} schema migration.`);
