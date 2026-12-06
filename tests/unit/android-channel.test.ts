// The Android host's line carries the page's requests as JSON (android/host/channel.cjs, and the page's end in
// android/app/src/main/assets/host/transport.js). Electron's IPC carries binary values as they are; the line must
// bring them back the same: typed arrays of each kind, ArrayBuffers and Node's Buffers, inside any structure.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const { encode, decode } = createRequire(import.meta.url)(join(ROOT, 'android/host/channel.cjs')) as {
  encode(v: unknown): string;
  decode(s: string): unknown;
};

describe("the Android host's line (android/host/channel.cjs)", () => {
  it('brings typed arrays back as the same kind with the same values', () => {
    const value = {
      spect: new Float32Array([0.5, -1.25, 3e-7]),
      pcm: new Int16Array([-32768, 0, 32767]),
      bytes: new Uint8Array([0, 255, 7]),
      wide: new Float64Array([Math.PI]),
    };
    const back = decode(encode(value)) as typeof value;
    expect(back.spect).toBeInstanceOf(Float32Array);
    expect([...back.spect]).toEqual([...value.spect]);
    expect(back.pcm).toBeInstanceOf(Int16Array);
    expect([...back.pcm]).toEqual([-32768, 0, 32767]);
    expect([...back.bytes]).toEqual([0, 255, 7]);
    expect(back.wide[0]).toBe(Math.PI);
  });

  it('reads a view into a larger buffer as only its own bytes', () => {
    const whole = new Float32Array([1, 2, 3, 4]);
    const back = decode(encode([whole.subarray(1, 3)])) as Float32Array[];
    expect([...back[0]]).toEqual([2, 3]);
  });

  it('brings a Buffer back as its bytes, and an ArrayBuffer as an ArrayBuffer', () => {
    const back = decode(encode({ b: Buffer.from('cadenza'), ab: new Uint8Array([9, 8]).buffer })) as {
      b: Uint8Array;
      ab: ArrayBuffer;
    };
    expect(Buffer.from(back.b).toString()).toBe('cadenza');
    expect(back.ab).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(back.ab)]).toEqual([9, 8]);
  });

  it('leaves ordinary values as JSON has them, one line each', () => {
    const value = { t: 'r', id: 3, ok: true, v: { title: '清晨的光\n第二行', n: null, list: [1, 'a'] } };
    const line = encode(value);
    expect(line).not.toContain('\n');
    expect(decode(line)).toEqual(value);
  });
});
