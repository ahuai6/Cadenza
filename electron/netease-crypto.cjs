// NetEase Cloud Music's two request encodings, as its own web and desktop clients send them. Taken from the open-source
// client that Folia's NetEase module uses (NeteaseCloudMusicApiEnhanced/api-enhanced 4.41.1, MIT,
// util/crypto.js `weapi` and `eapi`), written with Node's own crypto instead of crypto-js and node-forge. These encode
// requests only; nothing here touches audio.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const IV = Buffer.from('0102030405060708');
const PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud');
const EAPI_KEY = Buffer.from('e82ckenh8dichen8');
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
// the web client's RSA key (1024-bit, exponent 65537)
const WEAPI_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`;

const cbc = (text, key) => {
  const cipher = crypto.createCipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([cipher.update(text), cipher.final()]).toString('base64');
};

/** The web client's encoding: AES-CBC twice (a fixed key, then a random one), the random key RSA-encrypted without
 *  padding. `publicKey` is replaceable so a test service can hold the matching private key. */
function weapi(object, publicKey = WEAPI_PUBLIC_KEY) {
  const text = JSON.stringify(object);
  let secret = '';
  for (const byte of crypto.randomBytes(16)) secret += BASE62[byte % 62];
  const key = crypto.createPublicKey(publicKey);
  const size = key.asymmetricKeyDetails.modulusLength / 8;
  // (no padding: the reversed key as a big-endian number, zero-filled to the modulus length)
  const plain = Buffer.alloc(size);
  Buffer.from(secret.split('').reverse().join('')).copy(plain, size - 16);
  const encSecKey = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, plain).toString('hex');
  return { params: cbc(cbc(text, PRESET_KEY), Buffer.from(secret)), encSecKey };
}

/** The desktop client's encoding: the path, the JSON and their MD5 joined by a fixed separator, AES-ECB, hex. */
function eapi(uri, object) {
  const text = JSON.stringify(object);
  const digest = crypto.createHash('md5').update(`nobody${uri}use${text}md5forencrypt`).digest('hex');
  const cipher = crypto.createCipheriv('aes-128-ecb', EAPI_KEY, null);
  const data = `${uri}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  return {
    params: Buffer.concat([cipher.update(data), cipher.final()])
      .toString('hex')
      .toUpperCase(),
  };
}

/** An eapi request read back (the test service uses it): its path and its object, or null when it does not check out. */
function readEapi(params) {
  try {
    const decipher = crypto.createDecipheriv('aes-128-ecb', EAPI_KEY, null);
    const data = Buffer.concat([decipher.update(Buffer.from(params, 'hex')), decipher.final()]).toString();
    const [uri, text, digest] = data.split('-36cd479b6b5-');
    const expected = crypto.createHash('md5').update(`nobody${uri}use${text}md5forencrypt`).digest('hex');
    return digest === expected ? { uri, data: JSON.parse(text) } : null;
  } catch {
    return null;
  }
}

/** A weapi request read back with the private key matching the public key it was made with (tests only). */
function readWeapi(params, encSecKey, privateKey) {
  try {
    const plain = crypto.privateDecrypt(
      { key: privateKey, padding: crypto.constants.RSA_NO_PADDING },
      Buffer.from(encSecKey, 'hex'),
    );
    const secret = Buffer.from(
      plain
        .subarray(plain.length - 16)
        .toString()
        .split('')
        .reverse()
        .join(''),
    );
    const open = (text, key) => {
      const decipher = crypto.createDecipheriv('aes-128-cbc', key, IV);
      return Buffer.concat([decipher.update(Buffer.from(text, 'base64')), decipher.final()]).toString();
    };
    return JSON.parse(open(open(params, secret), PRESET_KEY));
  } catch {
    return null;
  }
}

/* ---------- xeapi: the Android client's encoding (upstream util/crypto.js `xeapi`, 2026-05) ---------- */
// The platform now answers a song's address only to this encoding (eapi drew -460, 4.0.0-alpha.26.2). A server key
// (X25519, with its version and `sk`) is asked for first (`/api/bsr/sk/get`, signed); each request's own AES key is
// sealed to it, and the body is AES-ECB'd twice around a scramble.
const XEAPI_STATIC_KEY = Buffer.from('ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84', 'hex');
const XEAPI_SIGN_KEY = 'mUHCwVNWJbunMqAHf5MImuirT6plvs6VSFW62MGHstFQxhBGdEoIhLItH3djc4+FB/OKty3+lL2rGeoFBpVe5g==';
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

const ecb = (key, data) => {
  const cipher = crypto.createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};
const unecb = (key, data) => {
  const decipher = crypto.createDecipheriv(`aes-${key.length * 8}-ecb`, key, null);
  return Buffer.concat([decipher.update(data), decipher.final()]);
};
/** the signature of the key request and of its answer */
const xeapiSign = (timestamp, nonce) =>
  crypto
    .createHmac('sha256', XEAPI_SIGN_KEY)
    .update(String(timestamp) + nonce)
    .digest('base64');
/** the server key's record, from its answer */
const openXeapiKey = (encryptedData) =>
  JSON.parse(unecb(XEAPI_STATIC_KEY, Buffer.from(encryptedData, 'base64')).toString());
const x25519Public = (raw) =>
  crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
function deriveKey(shared, ephemeral) {
  const prk = crypto
    .createHmac('sha256', Buffer.alloc(32))
    .update(shared.length ? shared : Buffer.alloc(32))
    .digest();
  return crypto
    .createHmac('sha256', prk)
    .update(Buffer.concat([ephemeral, Buffer.from([1])]))
    .digest()
    .subarray(0, 16);
}
/** XOR with 16 random bytes, rotated, the random bytes in front */
function scramble(data) {
  const random = crypto.randomBytes(16);
  const x = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) x[i] = data[i] ^ random[i & 0x0f];
  const rot = x.length ? (random[0] & 0x0f) % x.length : 0;
  return Buffer.concat([random, x.subarray(rot), x.subarray(0, rot)]);
}
function unscramble(data) {
  const random = data.subarray(0, 16);
  const tail = data.subarray(16);
  const rot = tail.length ? (random[0] & 0x0f) % tail.length : 0;
  const x = Buffer.concat([tail.subarray(tail.length - rot), tail.subarray(0, tail.length - rot)]);
  for (let i = 0; i < x.length; i++) x[i] ^= random[i & 0x0f];
  return x;
}
/**
 * One xeapi request body (C, S, R). `state`: the server key record ({ publicKey, version, sk }); `session`: the
 * session id and key the server set on an earlier answer (x-encr-ssid, x-encr-sskey), if any.
 */
function xeapi(data, state, session = {}, os = 'android') {
  const body = new URLSearchParams(data).toString();
  const fields = { content: body, queryString: 'e_r=true' };
  if (!body) delete fields.content;
  const plain = Buffer.from(JSON.stringify(fields));
  const own = session.key ? Buffer.from(String(session.key)) : crypto.randomBytes(16);
  const c = ecb(own, scramble(ecb(XEAPI_STATIC_KEY, plain)));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const ephemeral = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32);
  const shared = crypto.diffieHellman({ privateKey, publicKey: x25519Public(Buffer.from(state.publicKey, 'base64')) });
  const iv = crypto.randomBytes(12);
  const gcm = crypto.createCipheriv('aes-128-gcm', deriveKey(shared, ephemeral), iv);
  const sealed = Buffer.concat([gcm.update(`${own.toString('base64')}|${os}|${state.sk || ''}`), gcm.final()]);
  const s = Buffer.concat([ephemeral, iv, sealed, gcm.getAuthTag()]);
  const r = ecb(XEAPI_STATIC_KEY, Buffer.from(`${state.version}|${session.key ? session.id || '' : ''}`));
  return { C: c.toString('base64url'), S: s.toString('base64'), R: r.toString('base64') };
}
/** an xeapi answer: AES-ECB with the eapi key, gzipped or not, JSON (a plain JSON answer is taken as it is) */
function readXeapiAnswer(buf) {
  const text = buf.toString('utf8').trimStart();
  if (text.startsWith('{')) return JSON.parse(text);
  const open = unecb(EAPI_KEY, buf);
  return JSON.parse((open[0] === 0x1f && open[1] === 0x8b ? zlib.gunzipSync(open) : open).toString());
}
/** (the stand-in service) read an xeapi request back with the server key pair it handed out */
function readXeapi({ C, S }, serverPrivate) {
  const s = Buffer.from(S, 'base64');
  const ephemeral = s.subarray(0, 32),
    iv = s.subarray(32, 44),
    tag = s.subarray(s.length - 16),
    sealed = s.subarray(44, s.length - 16);
  const shared = crypto.diffieHellman({ privateKey: serverPrivate, publicKey: x25519Public(ephemeral) });
  const gcm = crypto.createDecipheriv('aes-128-gcm', deriveKey(shared, ephemeral), iv);
  gcm.setAuthTag(tag);
  const [own] = Buffer.concat([gcm.update(sealed), gcm.final()])
    .toString()
    .split('|');
  const plain = unecb(XEAPI_STATIC_KEY, unscramble(unecb(Buffer.from(own, 'base64'), Buffer.from(C, 'base64url'))));
  const fields = JSON.parse(plain.toString());
  return Object.fromEntries(new URLSearchParams(fields.content || ''));
}
/** (the stand-in service) its answers, as the platform seals them */
const sealXeapiAnswer = (object) => ecb(EAPI_KEY, Buffer.from(JSON.stringify(object)));
const sealXeapiKey = (record) => ecb(XEAPI_STATIC_KEY, Buffer.from(JSON.stringify(record))).toString('base64');

module.exports = {
  weapi,
  eapi,
  readEapi,
  readWeapi,
  xeapi,
  xeapiSign,
  openXeapiKey,
  readXeapiAnswer,
  readXeapi,
  sealXeapiAnswer,
  sealXeapiKey,
};
