// The host's line to the Android app: one loopback socket the app listens on, opened with the app's token, carrying
// newline-separated JSON frames both ways.
//
//   app → here   the page's frames as the page sent them ({t:'h'}, {t:'i', id, ch, a}, {t:'s', ch, a}), and the app's
//                answers to this side's requests ({t:'a', id, ok, v | e})
//   here → app   answers and messages for the page ({t:'r', …}, {t:'e', ch, d}), requests for what only the app can do
//                ({t:'q', id, op, a}: a folder picked, a picture decoded…), and {t:'ready', media} once the library
//                answers, with the port its files are served on
//
// Binary values travel as {"\u0001": kind, b: base64}, as on the page's side (assets/host/transport.js).
const net = require('node:net');

const MARK = '\u0001';
const KINDS = {
  u8: Uint8Array,
  i8: Int8Array,
  u16: Uint16Array,
  i16: Int16Array,
  u32: Uint32Array,
  i32: Int32Array,
  f32: Float32Array,
  f64: Float64Array,
};
const kindOf = (v) => Object.keys(KINDS).find((k) => v instanceof KINDS[k]) || 'u8';

/** A value as a frame's JSON, binary parts in base64. */
function encode(value) {
  return JSON.stringify(value, function (key, v) {
    // (JSON.stringify has already turned a Buffer into {type:'Buffer', data}: the original is on the holder)
    const raw = this[key];
    if (raw instanceof ArrayBuffer) return { [MARK]: 'ab', b: Buffer.from(raw).toString('base64') };
    if (ArrayBuffer.isView(raw))
      return { [MARK]: kindOf(raw), b: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') };
    return v;
  });
}
/** A frame's JSON back into values. */
function decode(text) {
  return JSON.parse(text, (_key, v) => {
    if (!v || typeof v !== 'object' || !(MARK in v)) return v;
    const bytes = Buffer.from(v.b, 'base64');
    if (v[MARK] === 'ab') return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const Kind = KINDS[v[MARK]] || Uint8Array;
    // (a copy aligned for the kind: a Buffer's bytes may start anywhere in its pool)
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Kind(copy.buffer, 0, copy.byteLength / Kind.BYTES_PER_ELEMENT);
  });
}

/**
 * Open the line. `onFrame(frame)` hears the page's frames; requests to the app are made with `request(op, ...a)`.
 */
function connect({ port, token, onFrame }) {
  const socket = net.connect({ host: '127.0.0.1', port });
  socket.setNoDelay(true);
  let nextId = 1,
    buffered = '';
  const waiting = new Map();
  const write = (frame) => socket.write(encode(frame) + '\n');
  socket.on('connect', () => socket.write(token + '\n'));
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffered += chunk;
    let at;
    while ((at = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      if (!line) continue;
      let frame;
      try {
        frame = decode(line);
      } catch (error) {
        console.error('[channel] unreadable frame', error.message);
        continue;
      }
      if (frame.t === 'a') {
        const w = waiting.get(frame.id);
        if (!w) continue;
        waiting.delete(frame.id);
        if (frame.ok) w.resolve(frame.v);
        else w.reject(Object.assign(new Error(frame.e || 'host request failed'), { code: frame.code }));
      } else onFrame(frame);
    }
  });
  // (without its line there is nothing to answer; but Node ending would end the app's process with it — exit runs the
  // process's own teardown under the app's threads — so it stays, idle)
  socket.on('close', () => console.error('[channel] the line to the app closed'));
  socket.on('error', (error) => console.error('[channel]', error.message));
  return {
    write,
    request(op, ...a) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        write({ t: 'q', id, op, a });
      });
    },
  };
}

module.exports = { connect, encode, decode };
