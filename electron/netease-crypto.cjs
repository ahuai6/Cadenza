// NetEase Cloud Music's two request encodings, as its own web and desktop clients send them. Taken from the open-source
// client that Folia's NetEase module uses (NeteaseCloudMusicApiEnhanced/api-enhanced 4.41.1, MIT,
// util/crypto.js `weapi` and `eapi`), written with Node's own crypto instead of crypto-js and node-forge. These encode
// requests only; nothing here touches audio.
const crypto = require('node:crypto');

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

module.exports = { weapi, eapi, readEapi, readWeapi };
