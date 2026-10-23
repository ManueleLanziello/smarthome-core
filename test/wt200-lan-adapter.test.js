import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Wt200TuyaLanAdapter,
  buildWt200LanSnapshot,
  encodeWt200WeekPattern,
  normalizeWt200HeatingActive,
  normalizeWt200WeekPattern,
  encodeWt200Schedule,
  parseWt200Schedule,
  wt200ScheduleGroups,
} from '../src/index.js';

const SCHEDULE_RAW = 'BgAAFAgAAA8LEgAPDRwADxEAABYWAAAPBgAAFBYAAA8=';
const UPDATED_SCHEDULE_RAW = 'BgAAFAgAAA8LEgAPDR4ADxEAABYWAAAPBgAAFBYAAA8=';
const DIAGNOSTIC_PREFIX = '[WT200 schedule diagnostics] ';

const parseDiagnostic = line => JSON.parse(line.slice(DIAGNOSTIC_PREFIX.length));

test('normalizza DP5 attivo, inattivo e assente senza inferenze', () => {
  assert.equal(normalizeWt200HeatingActive('1'), true);
  assert.equal(normalizeWt200HeatingActive('0'), false);
  assert.equal(normalizeWt200HeatingActive(undefined), null);
});

test('parsa il payload DP105 reale in sei fasce normali e due di riposo', () => {
  const schedule = parseWt200Schedule(SCHEDULE_RAW);
  assert.equal(schedule.normalPeriods.length, 6);
  assert.equal(schedule.restDayPeriods.length, 2);
  assert.deepEqual(schedule.normalPeriods[3], { hour: 13, minute: 28, unknownByte: 0, temperature: 1.5 });
  assert.equal(schedule.normalPeriods[0].temperature, 2);
  assert.equal(schedule.normalPeriods[1].temperature, 1.5);
  assert.equal(schedule.normalPeriods[4].temperature, 2.2);
});

test('normalizza i DPS LAN di termostato e conserva DP107 raw', () => {
  const snapshot = buildWt200LanSnapshot({
    deviceId: 'wt200-1',
    rawDps: { 2: 55, 3: 259, 4: 'home', 5: '1', 107: '1' },
    scheduleRaw: SCHEDULE_RAW,
  });
  assert.equal(normalizeWt200WeekPattern('1'), '5+2');
  assert.deepEqual(snapshot.thermostat, { currentTemperature: 25.9, setpointTemperature: 5.5, mode: 'manual' });
  assert.equal(snapshot.heatingActive, true);
  assert.equal(snapshot.schedule.weekPattern, '5+2');
  assert.equal(snapshot.schedule.weekPatternRaw, '1');
  assert.equal(snapshot.schedule.raw, SCHEDULE_RAW);
});

test('non inventa timestamp per datapoint presenti ma mai osservati', () => {
  const snapshot = buildWt200LanSnapshot({
    deviceId: 'wt200-1',
    rawDps: { 2: 220, 3: 205 },
    updatedAt: '2026-10-23T10:01:00.000Z',
    datapointUpdatedAt: { 3: '2026-10-23T10:01:00.000Z' },
  });

  assert.equal(snapshot.temperatureUpdatedAt, '2026-10-23T10:01:00.000Z');
  assert.equal(snapshot.setpointUpdatedAt, null);
});

test('mappa DP107 soltanto sulle tre modalita settimanali consentite', () => {
  assert.deepEqual(['0', '1', '2', '3'].map(normalizeWt200WeekPattern), ['Chiuso', '5+2', '6+1', '7']);
  assert.equal(encodeWt200WeekPattern('5+2'), '1');
  assert.equal(encodeWt200WeekPattern('6+1'), '2');
  assert.equal(encodeWt200WeekPattern('7'), '3');
  assert.throws(() => encodeWt200WeekPattern('Chiuso'), /non consentita/);
});

test('interpreta gli stessi otto record DP105 secondo 5+2, 6+1 e 7', () => {
  const fiveTwo = parseWt200Schedule(SCHEDULE_RAW, '1');
  const sixOne = parseWt200Schedule(SCHEDULE_RAW, '2');
  const daily = parseWt200Schedule(SCHEDULE_RAW, '3');
  assert.deepEqual(fiveTwo.groups.map((group) => group.days), [[1, 2, 3, 4, 5], [6, 0]]);
  assert.deepEqual(sixOne.groups.map((group) => group.days), [[1, 2, 3, 4, 5, 6], [0]]);
  assert.deepEqual(daily.groups.map((group) => group.days), [[1, 2, 3, 4, 5, 6, 0]]);
  assert.equal(daily.groups[0].periods.length, 6);
  assert.equal(daily.restDayPeriods.length, 2);
  assert.deepEqual(wt200ScheduleGroups('7', daily).map((group) => group.key), ['normalPeriods']);
});

test('gestisce in sicurezza un payload DP105 non valido', () => {
  assert.equal(parseWt200Schedule('not-base64'), null);
  assert.equal(buildWt200LanSnapshot({ rawDps: {}, scheduleRaw: 'not-base64' }).schedule, null);
});

test('diagnostica schedule resta disattivata e non aggiunge letture o scritture LAN', async () => {
  const logs = [];
  let reads = 0;
  let writes = 0;
  const fake = {
    on() {}, async connect() {}, async disconnect() {},
    async get() { reads += 1; return { dps: { 105: SCHEDULE_RAW, 107: '1' } }; },
    async set() { writes += 1; },
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-secret-id', ip: '127.0.0.1', localKey: 'secret-local-key',
    createDevice: () => fake, diagnosticLogger: line => logs.push(line),
  });

  const snapshot = await adapter.read();

  assert.equal(snapshot.schedule.weekPattern, '5+2');
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  assert.deepEqual(logs, []);
});

test('diagnostica schedule descrive formati e cache senza esporre payload o credenziali', async () => {
  const logs = [];
  const listeners = new Map();
  let reads = 0;
  let writes = 0;
  const fake = {
    on(event, listener) { listeners.set(event, listener); },
    async connect() {}, async disconnect() {},
    async get() { reads += 1; return { dps: { 105: SCHEDULE_RAW, 107: 3, 5: '0' } }; },
    async set() { writes += 1; },
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-secret-id', ip: '192.0.2.10', localKey: 'secret-local-key',
    createDevice: () => fake, scheduleDiagnostics: true,
    diagnosticLogger: line => logs.push(line),
    now: () => '2026-10-23T12:00:00.000Z',
  });

  await adapter.read();
  listeners.get('data')({ dps: { 105: [...Buffer.from(SCHEDULE_RAW, 'base64')] } });
  listeners.get('dp-refresh')({ dps: { 107: '2' } });
  adapter.capturePayload({ dps: { 105: Buffer.from(SCHEDULE_RAW, 'base64') } }, { eventType: 'data' });
  adapter.capturePayload({ dps: {} }, { eventType: 'data' });

  const [both, arrayValue, onlyPattern, bufferValue, cachedOnly] = logs.map(parseDiagnostic);
  assert.deepEqual(both.datapointKeys, ['5', '105', '107']);
  assert.deepEqual(both.dp105, { source: 'current', type: 'string', length: SCHEDULE_RAW.length, valid: true });
  assert.deepEqual(both.dp107, { source: 'current', type: 'number', normalized: '7', valid: true });
  assert.equal(both.eventType, 'get');
  assert.equal(both.connected, true);
  assert.equal(both.connectionSequence, 1);
  assert.deepEqual(arrayValue.dp105, { source: 'current', type: 'array', length: 32, valid: false });
  assert.equal(arrayValue.dp107.source, 'cache');
  assert.equal(onlyPattern.dp105.source, 'cache');
  assert.deepEqual(onlyPattern.dp107, { source: 'current', type: 'string', normalized: '6+1', valid: true });
  assert.deepEqual(bufferValue.dp105, { source: 'current', type: 'buffer', length: 32, valid: false });
  assert.equal(cachedOnly.dp105.source, 'cache');
  assert.equal(cachedOnly.dp107.source, 'cache');
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  const output = logs.join('\n');
  assert.doesNotMatch(output, new RegExp(SCHEDULE_RAW.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, /secret-local-key|wt200-secret-id|192\.0\.2\.10/);
});

test('diagnostica distingue datapoint mai osservati e cache conservata dopo reconnect', async () => {
  const logs = [];
  const listeners = [];
  let creations = 0;
  let reads = 0;
  const createDevice = () => {
    const ownListeners = new Map();
    listeners.push(ownListeners);
    const first = creations++ === 0;
    return {
      on(event, listener) { ownListeners.set(event, listener); },
      async connect() {}, async disconnect() {},
      async get() {
        reads += 1;
        return first ? { dps: { 105: SCHEDULE_RAW, 107: '1' } } : { dps: { 3: 205 } };
      },
    };
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice,
    scheduleDiagnostics: true, diagnosticLogger: line => logs.push(line),
  });

  adapter.capturePayload({ dps: {} }, { eventType: 'data' });
  await adapter.read();
  listeners[0].get('disconnected')();
  await adapter.read();

  const neverObserved = parseDiagnostic(logs[0]);
  const afterReconnect = parseDiagnostic(logs.at(-1));
  assert.equal(neverObserved.dp105.source, 'never');
  assert.equal(neverObserved.dp107.source, 'never');
  assert.equal(afterReconnect.connectionSequence, 2);
  assert.equal(afterReconnect.dp105.source, 'cache');
  assert.equal(afterReconnect.dp107.source, 'cache');
  assert.equal(reads, 2);
});

test('encoda DP105 preservando byte3 e record invariati', () => {
  const original = Buffer.from(SCHEDULE_RAW, 'base64');
  const parsed = parseWt200Schedule(SCHEDULE_RAW);
  const raw = encodeWt200Schedule(SCHEDULE_RAW, {
    normalPeriods: [{ ...parsed.normalPeriods[0], hour: 7, temperature: 2.5 }, ...parsed.normalPeriods.slice(1)],
    restDayPeriods: parsed.restDayPeriods,
  });
  const result = Buffer.from(raw, 'base64');
  assert.equal(result.length, 32);
  assert.equal(result[2], original[2]);
  assert.equal(result[3], 25);
  assert.deepEqual([...result.slice(4)], [...original.slice(4)]);
  assert.throws(() => encodeWt200Schedule(SCHEDULE_RAW, { normalPeriods: [], restDayPeriods: [] }));
});

test('round-trip DP105 in modalita 7 preserva i due record inattivi', () => {
  const parsed = parseWt200Schedule(SCHEDULE_RAW, '3');
  const changedNormal = [{ ...parsed.normalPeriods[0], minute: 5 }, ...parsed.normalPeriods.slice(1)];
  const encoded = encodeWt200Schedule(SCHEDULE_RAW, { weekPattern: '7', normalPeriods: changedNormal });
  const roundTrip = parseWt200Schedule(encoded, '3');
  assert.equal(roundTrip.normalPeriods[0].minute, 5);
  assert.deepEqual(roundTrip.restDayPeriods, parsed.restDayPeriods);
});

test('setWeekPattern accetta solo DP107 1/2/3 e rilegge lo stato', async () => {
  const writes = [];
  const fake = {
    on() {}, async connect() {}, async disconnect() {},
    async set(value) { writes.push(value); return { dps: { 107: value.set } }; },
    async get() { return { dps: { 107: writes.at(-1).set, 105: SCHEDULE_RAW } }; },
  };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => fake });
  for (const pattern of ['5+2', '6+1', '7']) await adapter.setWeekPattern(pattern);
  assert.deepEqual(writes, [{ dps: 107, set: '1' }, { dps: 107, set: '2' }, { dps: 107, set: '3' }]);
  await assert.rejects(adapter.setWeekPattern('Chiuso'), /non consentita/);
});

test('mantiene in memoria l ultimo DP105 ricevuto dagli eventi read-only', async () => {
  const listeners = new Map();
  const statuses = [
    { dps: { 5: '0', 107: '1' } },
    { dps: { 5: '0', 107: '1' } },
    { dps: { 5: '0', 107: '1' } },
  ];
  const fakeDevice = {
    on(event, listener) { listeners.set(event, listener); },
    async connect() {},
    async get() { return statuses.shift(); },
    async disconnect() {},
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-1',
    ip: '192.168.1.19',
    localKey: 'test-key',
    createDevice: () => fakeDevice,
  });
  await adapter.connect();

  const beforeSchedule = await adapter.read();
  assert.equal(beforeSchedule.schedule, null);

  listeners.get('dp-refresh')({ dps: { 105: SCHEDULE_RAW } });
  const cachedSchedule = await adapter.read();
  assert.equal(cachedSchedule.heatingActive, false);
  assert.equal(cachedSchedule.schedule.normalPeriods[3].minute, 28);
  assert.equal(cachedSchedule.schedule.weekPattern, '5+2');
  assert.equal(cachedSchedule.schedule.raw, SCHEDULE_RAW);

  listeners.get('data')({ dps: { 105: UPDATED_SCHEDULE_RAW } });
  const updatedSchedule = await adapter.read();
  assert.equal(updatedSchedule.schedule.normalPeriods[3].minute, 30);
  assert.equal(updatedSchedule.schedule.raw, UPDATED_SCHEDULE_RAW);
  await adapter.disconnect();
});

test('pubblica immediatamente lo stato LAN reale quando data o dp-refresh contiene DP5', async () => {
  const listeners = new Map();
  const published = [];
  const fakeDevice = {
    on(event, listener) { listeners.set(event, listener); },
    async connect() {},
    async disconnect() {},
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-1', ip: '192.168.1.19', localKey: 'test-key', createDevice: () => fakeDevice,
  });
  adapter.subscribeState((snapshot, metadata) => published.push({ snapshot, metadata }));
  await adapter.connect();

  listeners.get('data')({ dps: { 2: 220, 3: 259, 4: 'home', 5: '1' } });
  listeners.get('dp-refresh')({ dps: { 5: '0' } });

  assert.equal(published.length, 2);
  assert.equal(published[0].snapshot.heatingActive, true);
  assert.equal(published[0].snapshot.thermostat.setpointTemperature, 22);
  assert.equal(published[1].snapshot.heatingActive, false);
  assert.deepEqual(published[1].metadata.changedDps, { 5: '0' });
  assert.equal(adapter.rawDps['5'], '0');
});

test('payload parziale aggiorna soltanto i timestamp dei datapoint realmente osservati', async () => {
  const timestamps = ['2026-10-23T10:00:00.000Z', '2026-10-23T10:01:00.000Z'];
  const payloads = [
    { dps: { 2: 220, 3: 200, 4: 'home', 5: '1' } },
    { dps: { 3: 205 } },
  ];
  const fake = {
    on() {}, async connect() {}, async disconnect() {},
    async get() { return payloads.shift(); },
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test',
    createDevice: () => fake, now: () => timestamps.shift(),
  });

  const first = await adapter.read();
  const partial = await adapter.read();

  assert.equal(first.setpointUpdatedAt, '2026-10-23T10:00:00.000Z');
  assert.equal(first.heatingUpdatedAt, '2026-10-23T10:00:00.000Z');
  assert.equal(partial.temperatureUpdatedAt, '2026-10-23T10:01:00.000Z');
  assert.equal(partial.setpointUpdatedAt, '2026-10-23T10:00:00.000Z');
  assert.equal(partial.modeUpdatedAt, '2026-10-23T10:00:00.000Z');
  assert.equal(partial.heatingUpdatedAt, '2026-10-23T10:00:00.000Z');
  assert.equal(partial.thermostat.setpointTemperature, 22);
  assert.equal(partial.heatingActive, true);
});

test('payload mai osservato senza DP5 mantiene heating sconosciuto e reconnect non scrive', async () => {
  const devices = [];
  let writes = 0;
  const listeners = new Map();
  const first = {
    on(event, listener) { listeners.set(event, listener); },
    async connect() {}, async disconnect() {}, async set() { writes += 1; },
    async get() { return { dps: { 3: 200 } }; },
  };
  const second = {
    on() {}, async connect() {}, async disconnect() {}, async set() { writes += 1; },
    async get() { return { dps: { 3: 205 } }; },
  };
  const adapter = new Wt200TuyaLanAdapter({
    deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test',
    createDevice: () => devices.length ? second : (devices.push(first), first),
  });

  const initial = await adapter.read();
  listeners.get('disconnected')();
  const reconnected = await adapter.read();

  assert.equal(initial.heatingActive, null);
  assert.equal(initial.heatingUpdatedAt, null);
  assert.equal(reconnected.heatingActive, null);
  assert.equal(writes, 0);
});

test('writeSchedule invia esclusivamente DP105 serializzato', async () => {
  const writes = [];
  const fakeDevice = {
    on() {}, async connect() {}, async disconnect() {},
    async set(value) { writes.push(value); },
  };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => fakeDevice });
  const schedule = parseWt200Schedule(SCHEDULE_RAW);
  await adapter.writeSchedule({ ...schedule, raw: SCHEDULE_RAW });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].dps, 105);
  assert.equal(Object.keys(writes[0]).length, 2);
});

test('setOperatingMode scrive solo DP4 con home o auto', async () => {
  const writes = [];
  const fake = { on() {}, async connect() {}, async disconnect() {}, async set(value) { writes.push(value); } };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => fake });
  await adapter.setOperatingMode('home');
  await adapter.setOperatingMode('auto');
  assert.deepEqual(writes, [{ dps: 4, set: 'home' }, { dps: 4, set: 'auto' }]);
  assert.equal(adapter.rawDps['4'], undefined);
  await assert.rejects(adapter.setOperatingMode('temporary'), /non consentita/);
});

test('setSetpointTemperature converte x10 e scrive solo DP2', async () => {
  const writes = [];
  const fake = {
    on() {}, async connect() {}, async disconnect() {}, async set(value) { writes.push(value); },
  };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => fake });
  for (const [value, raw] of [[0, 0], [20, 200], [20.5, 205], [30, 300]]) await adapter.setSetpointTemperature(value), assert.deepEqual(writes.at(-1), { dps: 2, set: raw });
  await assert.rejects(adapter.setSetpointTemperature(20.2));
  await assert.rejects(adapter.setSetpointTemperature(30.5));
});

test('setpoint non usa il valore scritto in memoria quando il read-back non restituisce DP2', async () => {
  let reads = 0;
  const fake = {
    on() {}, async connect() {}, async disconnect() {}, async set() {},
    async get() { reads += 1; return { dps: { 3: 200, 4: 'home', 5: '1' } }; },
  };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => fake });
  await adapter.setSetpointTemperature(21);
  assert.equal(reads, 0);
  const snapshot = await adapter.read();
  assert.equal(reads, 1);
  assert.equal(snapshot.thermostat.setpointTemperature, null);
  assert.equal(snapshot.heatingActive, true);
  await assert.rejects(adapter.read({ requiredDps: [2, 3, 4, 5] }), error => error.code === 'WT200_LAN_INCOMPLETE_STATE');
});

test('dopo un write e disconnect riconnette una sola volta con un solo nuovo client', async () => {
  const devices = [];
  const listeners = new Map();
  const first = { on(event, listener) { listeners.set(event, listener); }, async connect() {}, async disconnect() {}, async set() { listeners.get('disconnected')(); } };
  const second = { on() {}, async connect() {}, async disconnect() {} };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => devices.length ? second : (devices.push(first), first) });
  const schedule = parseWt200Schedule(SCHEDULE_RAW);
  await adapter.writeSchedule({ ...schedule, raw: SCHEDULE_RAW });
  assert.equal(devices.length, 1);
  assert.equal(adapter.device, second);
});

test('reconnect fallito dopo write non crea loop o client concorrenti', async () => {
  let creations = 0;
  const listeners = new Map();
  const first = { on(event, listener) { listeners.set(event, listener); }, async connect() {}, async disconnect() {}, async set() { listeners.get('disconnected')(); } };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', createDevice: () => (++creations === 1 ? first : { on() {}, async connect() { throw new Error('offline'); } }) });
  const schedule = parseWt200Schedule(SCHEDULE_RAW);
  await assert.rejects(adapter.writeSchedule({ ...schedule, raw: SCHEDULE_RAW }), /offline/);
  assert.equal(creations, 2);
  assert.equal(adapter.device, null);
});

test('lettura LAN bloccata scade, disconnette e libera la coda per una lettura successiva', async () => {
  let creations = 0;
  const first = { on() {}, async connect() {}, async disconnect() { this.disconnected = true; }, async get() { return new Promise(() => {}); } };
  const second = { on() {}, async connect() {}, async disconnect() {}, async get() { return { dps: { 5: '1', 107: '1' } }; } };
  const adapter = new Wt200TuyaLanAdapter({ deviceId: 'wt200-1', ip: '127.0.0.1', localKey: 'test', operationTimeoutMs: 5, createDevice: () => (++creations === 1 ? first : second) });
  await assert.rejects(adapter.read(), /Timeout operazione LAN WT200/);
  const snapshot = await adapter.read();
  assert.equal(first.disconnected, true);
  assert.equal(creations, 2);
  assert.equal(snapshot.heatingActive, true);
});
