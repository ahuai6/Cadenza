// Folia's vocal envelope (the singing's level and where each syllable starts, off the separated vocal stem) for 雾笺's
// rain. Cadenza's rhythm reading has the voice's level but not its onsets, so no envelope is given: 雾笺 then drops its
// rain on the live vocal band, as upstream does while its own envelope is not ready.
export const VOCAL_FPS = 50;

export interface VocalEnvelope {
  fps: number;
  /** level per frame, dB */
  db: Float32Array;
  /** the track's loud singing, dB */
  top: number;
  /** frames where a sung syllable starts, ascending */
  onsets: Uint32Array;
  from?: number;
}

/** The envelope of a track: none in Cadenza (see the header). */
export function getVocalEnvelope(_key: string | null): VocalEnvelope | null {
  return null;
}
