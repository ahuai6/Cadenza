// Distance fields off the page's thread: the bake of a song's glyphs ahead of the effect lyrics (glyphs.ts,
// prewarmSdf) sends each character's coverage mask here and takes the field back. A field drawn while a frame needs it
// is still made on the page, at once.
import { distanceField } from './sdf';

export interface SdfRequest {
  id: number;
  a: Uint8ClampedArray;
  w: number;
  h: number;
  spread: number;
  ss: number;
}
export interface SdfReply {
  id: number;
  sdf: Uint8Array;
}

self.onmessage = (ev: MessageEvent<SdfRequest>) => {
  const { id, a, w, h, spread, ss } = ev.data;
  const sdf = distanceField(a, w, h, spread, ss);
  (self as unknown as { postMessage(m: SdfReply, t: Transferable[]): void }).postMessage({ id, sdf }, [sdf.buffer]);
};
