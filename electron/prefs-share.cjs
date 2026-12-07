// What a backup file is (src/app/backup.ts writes and applies one), and the pieces the devices kept in step share with
// it (device-sync.cjs): how a device is found on the local network, how a code a device shows is proved without
// crossing the network, and the key two devices derive from it.
const os = require('node:os');
const crypto = require('node:crypto');

/** the UDP port a device showing a code answers "who is there" on, and the devices kept in step say they are here on */
const DISCOVERY_PORT = 47231;
const ASK = 'cadenza-share/1?';
const ANSWER = 'cadenza-share/1';
/** the most a backup may weigh (bytes): the settings, and the saved looks and motion styles (4 MB each, kept.cjs) */
const MAX_BYTES = 9 * 1024 * 1024;

/** Proof the asking device was given the code: an HMAC of its key under the code. */
const proofOf = (code, key) => crypto.createHmac('sha256', String(code)).update(String(key)).digest();
/** The key two devices derive when one is added to the other: X25519 between a key each made for it, salted with the
 *  code (so what crossed the network opens only with both). */
const pairKey = (privateKey, publicKey, code) =>
  Buffer.from(
    crypto.hkdfSync('sha256', crypto.diffieHellman({ privateKey, publicKey }), String(code), 'cadenza-pair/1', 32),
  );

/** Is `v` a backup's envelope (what the page writes: src/app/backup.ts). */
function isBackup(v) {
  return !!v && typeof v === 'object' && v.cadenza === 'backup' && Number.isInteger(v.format) && !!v.settings;
}

/** A backup file's text, read back (null: not one). */
function parseBackup(text) {
  try {
    const v = JSON.parse(text);
    return isBackup(v) ? v : null;
  } catch {
    return null;
  }
}

/** This device's IPv4 addresses on its networks, with their prefix lengths (the desktop's own; a phone's host asks the
 *  app, as Android refuses an app the system call behind os.networkInterfaces). */
function osAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || [])
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal)
        out.push({ address: a.address, prefix: Number(String(a.cidr || '').split('/')[1]) || 24 });
  return out;
}

/** The broadcast address of an IPv4 network. */
function broadcastOf({ address, prefix }) {
  const n = address.split('.').reduce((a, b) => (a << 8) | (Number(b) & 255), 0) >>> 0;
  const mask = prefix <= 0 ? 0 : (0xffffffff << (32 - Math.min(32, prefix))) >>> 0;
  const b = (n | (~mask >>> 0)) >>> 0;
  return [b >>> 24, (b >>> 16) & 255, (b >>> 8) & 255, b & 255].join('.');
}

/** "host:port" → its parts, or null. Only an IPv4 address or a plain host name of the local network. */
function parseAddress(text) {
  const m = /^\s*([A-Za-z0-9.-]{1,253}):(\d{1,5})\s*$/.exec(String(text || ''));
  if (!m) return null;
  const port = Number(m[2]);
  return port > 0 && port < 65536 ? { host: m[1], port } : null;
}

module.exports = {
  parseBackup,
  isBackup,
  osAddresses,
  broadcastOf,
  parseAddress,
  proofOf,
  pairKey,
  DISCOVERY_PORT,
  ASK,
  ANSWER,
  MAX_BYTES,
};
