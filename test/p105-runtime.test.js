import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceManager, LOGIN_BACKOFF_MS, verifyTapoP105 } from '../src/index.js';

const plugs = [
  { id: 'plug-a', fallbackName: 'Fixture A', model: 'P105', ip: '192.0.2.10', protocolLabel: 'TPAP/SPAKE2+' },
  { id: 'plug-b', fallbackName: 'Fixture B', model: 'P105', ip: '192.0.2.11', protocolLabel: 'TPAP/SPAKE2+' },
];

test('switch runtime read-back, invalidation and backoff stay local to fake clients', async () => {
  let now = 0; let creates = 0; let fail = true; let state = false; let closes = 0;
  const manager = new DeviceManager({ deviceList: plugs, now: () => now, createClient: () => {
    creates += 1;
    return {
      async getDeviceInfo() { if (fail) throw new Error('offline'); return { device_on: state }; },
      async setDeviceOn(value) { state = value; }, close() { closes += 1; },
    };
  } });
  await assert.rejects(manager.read('plug-a'));
  await assert.rejects(manager.read('plug-a'));
  await assert.rejects(manager.read('plug-a'), error => error.code === 'DEVICE_BACKOFF');
  now += LOGIN_BACKOFF_MS[1]; fail = false;
  await manager.setDeviceOn('plug-a', true);
  assert.equal(manager.snapshot('plug-a').state, 'ON');
  assert.equal(creates, 3); assert.equal(closes, 2);
});

test('switch runtime locks a multi-plug operation in deterministic ID order', async () => {
  const order = [];
  const manager = new DeviceManager({ deviceList: plugs, createClient: device => ({
    async getDeviceInfo() { order.push(device.id); return { device_on: false }; }, close() {},
  }) });
  await manager.withDevices(['plug-b', 'plug-a'], async managed => {
    await managed.read('plug-a'); await managed.read('plug-b');
  });
  assert.deepEqual(order, ['plug-a', 'plug-b']);
});

test('P105 verification is read-only and returns transport facts to the consumer policy', async () => {
  const calls = [];
  const detected = await verifyTapoP105({ ip: '192.0.2.12' }, { createClient: () => ({
    async discoverProtocol() { calls.push('discover'); return { pake: [2] }; },
    async getDeviceInfo() { calls.push('read'); return { model: 'P105', nickname: Buffer.from('Fixture').toString('base64'), mac: 'AA:BB:CC:DD:EE:FF', device_on: false }; },
    close() { calls.push('close'); },
  }) });
  assert.deepEqual(calls, ['discover', 'read', 'close']);
  assert.equal(detected.state, 'OFF'); assert.equal(detected.alias, 'Fixture');
});
