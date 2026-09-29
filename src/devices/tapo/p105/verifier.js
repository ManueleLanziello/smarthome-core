import { TpapClient } from './client.js';

function decodeAlias(value) {
  if (!value) return null;
  try {
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    return Buffer.from(decoded).toString('base64').replace(/=+$/, '') === String(value).replace(/=+$/, '') ? decoded : value;
  } catch { return value; }
}

// This transport-only verifier deliberately leaves model/MAC policy to the caller.
export async function verifyTapoP105(configured, { username, password, timeout = 5000, debug, createClient = options => new TpapClient(options) } = {}) {
  const client = createClient({ ip: configured.ip, username, password, timeout, debug });
  try {
    const protocol = await client.discoverProtocol();
    const info = await client.getDeviceInfo();
    return {
      model: info.model || null,
      alias: decodeAlias(info.nickname || info.alias),
      mac: info.mac || info.mac_address || null,
      protocol: `TPAP/SPAKE2+ (pake ${protocol.pake.join(',')})`,
      online: true,
      rssi: typeof info.rssi === 'number' ? info.rssi : null,
      state: typeof info.device_on === 'boolean' ? (info.device_on ? 'ON' : 'OFF') : null,
    };
  } finally {
    client.close();
  }
}
