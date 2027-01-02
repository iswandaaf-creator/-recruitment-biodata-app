/**
 * WireGuard VPN Status & Outlet Client Config Service
 * Reads wg0 peer runtime status on VPS and serves outlet .conf profiles strictly to Superadmin/IT.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const WG_INTERFACE = process.env.WG_INTERFACE || 'wg0';
const WG_CLIENTS_DIR = process.env.WG_CLIENTS_DIR || '/etc/wireguard/clients';

const OUTLET_WG_PEERS = [
  {
    id: 'rajiman_solo',
    project: 'KOV_YARD_RAJIMAN_SOLO',
    label: 'Rajiman Solo (EG Router)',
    tunnelIp: '10.99.0.11',
    nvrIps: ['192.168.20.7'],
    nvrModels: ['DS-7632NXI-K2(E)'],
    endpoint: '191.222.33.169:51820'
  },
  {
    id: 'whims_solo',
    project: 'Whims_solo',
    label: 'Whims Solo (EG310GH-P-E)',
    tunnelIp: '10.99.0.12',
    nvrIps: ['192.168.20.31'],
    nvrModels: ['DS-7616NI-Q1(E)'],
    endpoint: '191.222.33.169:51820'
  },
  {
    id: 'lab_ngaliyan',
    project: 'KOV_LAB_SMG',
    label: 'KOV Lab Ngaliyan (EG1510XS)',
    tunnelIp: '10.99.0.13',
    nvrIps: ['192.168.20.23', '192.168.20.251'],
    nvrModels: ['DS-7616NI-Q1(E)', 'DS-7732NXI-K4(E)'],
    endpoint: '191.222.33.169:51820'
  },
  {
    id: 'factory_rinjani',
    project: 'KOV_FACTORY_SMG',
    label: 'KOV Factory Rinjani (EG1510XS)',
    tunnelIp: '10.99.0.14',
    nvrIps: ['192.168.20.90'],
    nvrModels: ['DS-7632NXI-K2(E)'],
    endpoint: '191.222.33.169:51820'
  },
  {
    id: 'motion_smg',
    project: 'KOV_MOTION_SMG',
    label: 'KOV Motion Semarang (EG1510XS)',
    tunnelIp: '10.99.0.15',
    nvrIps: ['192.168.20.222'],
    nvrModels: ['DS-7616NXI-K2(E)'],
    endpoint: '191.222.33.169:51820'
  }
];

function execWgDump(iface = WG_INTERFACE) {
  return new Promise((resolve) => {
    execFile('wg', ['show', iface, 'dump'], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      resolve(stdout);
    });
  });
}

function readPeerPublicKey(peerId) {
  try {
    const pubPath = path.join(WG_CLIENTS_DIR, `${peerId}_public.key`);
    if (fs.existsSync(pubPath)) {
      return fs.readFileSync(pubPath, 'utf8').trim();
    }
  } catch {}
  return '';
}

/**
 * Parse `wg show wg0 dump` output and join against known outlet peers without exposing private keys.
 */
function parseWgDump(dumpText) {
  const lines = String(dumpText || '').trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return { interfaceReady: false, peersByPubKey: new Map(), peersByIp: new Map() };

  const peersByPubKey = new Map();
  const peersByIp = new Map();
  const nowSec = Math.floor(Date.now() / 1000);

  // Line 0 is interface line: private-key, public-key, listen-port, fwmark
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 7) continue;
    const [publicKey, _psk, endpoint, allowedIps, latestHandshakeRaw, rxRaw, txRaw] = cols;
    const latestHandshake = parseInt(latestHandshakeRaw, 10) || 0;
    const ageSec = latestHandshake > 0 ? Math.max(0, nowSec - latestHandshake) : null;
    const connected = ageSec !== null && ageSec <= 180;
    const entry = {
      publicKey,
      endpoint: endpoint === '(none)' ? '' : endpoint,
      allowedIps,
      latestHandshake,
      handshakeIso: latestHandshake > 0 ? new Date(latestHandshake * 1000).toISOString() : null,
      ageSec,
      connected,
      rxBytes: parseInt(rxRaw, 10) || 0,
      txBytes: parseInt(txRaw, 10) || 0
    };
    peersByPubKey.set(publicKey, entry);
    for (const cidr of String(allowedIps || '').split(',')) {
      const ip = cidr.trim().split('/')[0];
      if (ip) peersByIp.set(ip, entry);
    }
  }
  return { interfaceReady: true, peersByPubKey, peersByIp };
}

async function getWireGuardStatus() {
  const dump = await execWgDump();
  const parsed = parseWgDump(dump);
  const peers = OUTLET_WG_PEERS.map((p) => {
    const pub = readPeerPublicKey(p.id);
    const live = (pub && parsed.peersByPubKey.get(pub)) || parsed.peersByIp.get(p.tunnelIp) || null;
    const configExists = fs.existsSync(path.join(WG_CLIENTS_DIR, `${p.id}.conf`));
    return {
      ...p,
      publicKey: pub,
      configReady: configExists,
      connected: Boolean(live && live.connected),
      endpoint: live?.endpoint || '',
      handshakeIso: live?.handshakeIso || null,
      ageSec: live?.ageSec ?? null,
      rxBytes: live?.rxBytes || 0,
      txBytes: live?.txBytes || 0
    };
  });
  return {
    available: parsed.interfaceReady,
    interfaceName: WG_INTERFACE,
    connectedCount: peers.filter((p) => p.connected).length,
    totalCount: peers.length,
    peers
  };
}

function getClientConfig(peerId) {
  const cleanId = String(peerId || '').trim();
  const peer = OUTLET_WG_PEERS.find((p) => p.id === cleanId);
  if (!peer) {
    throw new Error('Peer WireGuard outlet tidak ditemukan.');
  }
  const confPath = path.join(WG_CLIENTS_DIR, `${peer.id}.conf`);
  if (!fs.existsSync(confPath)) {
    throw new Error(`File konfigurasi ${peer.id}.conf belum tersedia di server.`);
  }
  const config = fs.readFileSync(confPath, 'utf8');
  return { peer, config };
}

module.exports = {
  OUTLET_WG_PEERS,
  parseWgDump,
  getWireGuardStatus,
  getClientConfig
};
