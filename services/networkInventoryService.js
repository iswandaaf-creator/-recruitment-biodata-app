/**
 * Network Inventory Service (NVR, Mesin Absen & Ruijie NAT Traversal)
 * Persists device inventory in SQLite (system_settings) seeded from docs/device_network_inventory.json,
 * and probes public NAT endpoints safely.
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const db = require('../db');
const { assertSafeDeviceHost, safeHttpUrl } = require('../utils/securityHelpers');

const INVENTORY_PATH = path.join(__dirname, '..', 'docs', 'device_network_inventory.json');
const SETTINGS_KEY = 'network_device_inventory';

function readSeedFile() {
  try {
    const raw = fs.readFileSync(INVENTORY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSeedFile(list) {
  try {
    fs.writeFileSync(INVENTORY_PATH, JSON.stringify(list, null, 2) + '\n', 'utf8');
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

function normalizeItem(item, index = 0) {
  const project = String(item?.project || '').trim();
  const device = String(item?.device || '').trim();
  const localIp = String(item?.localIp || '').trim();
  const mac = String(item?.mac || '').trim().toUpperCase();
  const id = String(item?.id || '').trim() ||
    crypto.createHash('sha1').update(`${project}|${device}|${localIp}|${mac}|${index}`).digest('hex').slice(0, 12);

  return {
    id,
    project,
    device,
    category: String(item?.category || 'NVR').trim(),
    vendor: String(item?.vendor || 'Hikvision').trim(),
    localIp,
    mac,
    status: String(item?.status || 'Online').trim(),
    ewebGateway: String(item?.ewebGateway || '').trim(),
    hikConnectSerial: String(item?.hikConnectSerial || '').trim(),
    natHost: String(item?.natHost || '').trim(),
    natPort: item?.natPort ? Number(item.natPort) : null,
    natUrl: String(item?.natUrl || '').trim(),
    notes: String(item?.notes || '').trim(),
    updatedAt: item?.updatedAt || null
  };
}

function persistInventoryToDb(list) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(list);
    db.run(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [SETTINGS_KEY, payload],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

/**
 * Load network inventory from SQLite (seeding from docs/device_network_inventory.json on first run).
 * @returns {Promise<Array<Object>>}
 */
function getNetworkInventory() {
  return new Promise((resolve) => {
    db.get('SELECT value FROM system_settings WHERE key = ?', [SETTINGS_KEY], async (err, row) => {
      if (!err && row && row.value) {
        try {
          const parsed = JSON.parse(row.value);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return resolve(parsed.map((item, idx) => normalizeItem(item, idx)));
          }
        } catch {
          // Fall through to seed file
        }
      }

      const seed = readSeedFile().map((item, idx) => normalizeItem(item, idx));
      if (seed.length > 0) {
        await persistInventoryToDb(seed).catch(() => {});
      }
      resolve(seed);
    });
  });
}

/**
 * Validate and save (create or update) a network inventory device entry.
 */
async function saveNetworkInventoryItem(payload) {
  const project = String(payload?.project || '').trim();
  const device = String(payload?.device || '').trim();
  const localIp = String(payload?.localIp || '').trim();

  if (!project || !device || !localIp) {
    throw new Error('Proyek, Nama Perangkat, dan IP Lokal wajib diisi.');
  }

  assertSafeDeviceHost(localIp);

  const natHost = String(payload?.natHost || '').trim();
  const natPortRaw = payload?.natPort;
  let natPort = null;
  if (natHost) {
    assertSafeDeviceHost(natHost);
    if (natPortRaw !== undefined && natPortRaw !== null && String(natPortRaw).trim() !== '') {
      natPort = Number(natPortRaw);
      if (!Number.isInteger(natPort) || natPort < 1 || natPort > 65535) {
        throw new Error('Port NAT tidak valid (1 - 65535).');
      }
    }
  }

  const rawNatUrl = String(payload?.natUrl || '').trim();
  const natUrl = rawNatUrl ? safeHttpUrl(rawNatUrl) : '';
  if (rawNatUrl && (!natUrl || natUrl === '#')) {
    throw new Error('URL NAT harus berupa http:// atau https:// yang valid.');
  }

  const list = await getNetworkInventory();
  const reqId = String(payload?.id || '').trim();
  const idx = reqId ? list.findIndex(item => item.id === reqId) : -1;

  const nextItem = normalizeItem({
    ...payload,
    id: reqId || crypto.randomBytes(6).toString('hex'),
    project,
    device,
    localIp,
    natHost,
    natPort,
    natUrl,
    updatedAt: new Date().toISOString()
  });

  if (idx >= 0) {
    list[idx] = nextItem;
  } else {
    list.push(nextItem);
  }

  await persistInventoryToDb(list);
  writeSeedFile(list);
  return { item: nextItem, list };
}

/**
 * Delete a network inventory device entry by ID.
 */
async function deleteNetworkInventoryItem(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('ID perangkat tidak valid.');

  const list = await getNetworkInventory();
  const filtered = list.filter(item => item.id !== cleanId);
  if (filtered.length === list.length) {
    throw new Error('Perangkat tidak ditemukan.');
  }

  await persistInventoryToDb(filtered);
  writeSeedFile(filtered);
  return filtered;
}

/**
 * Probe a single NAT host:port over TCP to verify reachability.
 * Uses assertSafeDeviceHost to prevent SSRF against loopback/metadata IPs.
 */
function probeNatEndpoint(host, port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim();
    const numPort = Number(port);
    if (!cleanHost || !Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
      return resolve({ host: cleanHost, port: numPort, reachable: false, error: 'Host/port tidak valid' });
    }

    try {
      assertSafeDeviceHost(cleanHost);
    } catch (err) {
      return resolve({ host: cleanHost, port: numPort, reachable: false, error: err.message });
    }

    const startedAt = Date.now();
    const socket = net.createConnection({ host: cleanHost, port: numPort, timeout: timeoutMs }, () => {
      const latencyMs = Date.now() - startedAt;
      socket.destroy();
      resolve({ host: cleanHost, port: numPort, reachable: true, latencyMs });
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve({ host: cleanHost, port: numPort, reachable: false, error: 'Timeout' });
    });

    socket.on('error', (err) => {
      resolve({ host: cleanHost, port: numPort, reachable: false, error: err.code || err.message });
    });
  });
}

/**
 * Probe all inventory entries that define a NAT host and port.
 */
async function probeAllNatEndpoints(timeoutMs = 4000) {
  const all = await getNetworkInventory();
  const devices = all.filter(d => d.natHost && d.natPort);
  const results = await Promise.all(
    devices.map(async (d) => {
      const probe = await probeNatEndpoint(d.natHost, d.natPort, timeoutMs);
      return {
        id: d.id,
        project: d.project,
        device: d.device,
        category: d.category,
        localIp: d.localIp,
        ...probe
      };
    })
  );
  return results;
}

module.exports = {
  getNetworkInventory,
  saveNetworkInventoryItem,
  deleteNetworkInventoryItem,
  probeNatEndpoint,
  probeAllNatEndpoints
};
