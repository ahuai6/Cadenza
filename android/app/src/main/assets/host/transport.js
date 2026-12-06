// The page's end of the Android host's transport, put on the page before anything else runs (with bridge.js after it,
// which the contract writes). Requests and messages go to the app through `cadenzaHost`, the object the app's WebView
// gives this origin (androidx.webkit addWebMessageListener); the app passes them on to the host's Node process and
// brings back its answers and what it tells the page.
//
// Frames are JSON strings, one per message:
//   page → host  {t:'h'} the page has started · {t:'i', id, ch, a} a request · {t:'s', ch, a} a message
//   host → page  {t:'r', id, ok, v | e} an answer · {t:'e', ch, d} something the host tells the page
// Binary values (typed arrays, ArrayBuffers) travel as {"\u0001": kind, b: base64}, as Electron's IPC carries them as
// they are.
(() => {
  const host = window.cadenzaHost;
  if (!host || window.cadenzaTransport) return;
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
  const kindOf = (v) => Object.keys(KINDS).find((k) => v instanceof KINDS[k]);
  // (base64 in slices: String.fromCharCode takes its arguments on the stack)
  const toBase64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromBase64 = (b) => {
    const s = atob(b),
      out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  };
  const encode = (value) =>
    JSON.stringify(value, (_key, v) => {
      if (v instanceof ArrayBuffer) return { [MARK]: 'ab', b: toBase64(new Uint8Array(v)) };
      if (ArrayBuffer.isView(v)) {
        const kind = kindOf(v) || 'u8';
        return { [MARK]: kind, b: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
      }
      return v;
    });
  const decode = (text) =>
    JSON.parse(text, (_key, v) => {
      if (!v || typeof v !== 'object' || !(MARK in v)) return v;
      const bytes = fromBase64(v.b);
      if (v[MARK] === 'ab') return bytes.buffer;
      const Kind = KINDS[v[MARK]] || Uint8Array;
      return new Kind(bytes.buffer, 0, bytes.byteLength / Kind.BYTES_PER_ELEMENT);
    });

  let nextId = 1;
  const waiting = new Map();
  const listeners = new Map();
  host.addEventListener('message', (event) => {
    const m = decode(event.data);
    if (m.t === 'r') {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.ok) w.resolve(m.v);
      else w.reject(new Error(`Error invoking remote method '${w.ch}': ${m.e}`));
    } else if (m.t === 'e') {
      for (const f of [...(listeners.get(m.ch) || [])]) {
        try {
          f(m.d);
        } catch (error) {
          console.error(error);
        }
      }
    }
  });
  window.cadenzaTransport = Object.freeze({
    invoke(ch, ...a) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject, ch });
        host.postMessage(encode({ t: 'i', id, ch, a }));
      });
    },
    send(ch, ...a) {
      host.postMessage(encode({ t: 's', ch, a }));
    },
    on(ch, f) {
      if (!listeners.has(ch)) listeners.set(ch, new Set());
      listeners.get(ch).add(f);
      return () => listeners.get(ch)?.delete(f);
    },
  });
  host.postMessage(JSON.stringify({ t: 'h' }));
})();
