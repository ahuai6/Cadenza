/* What a visual world hands the frame (docs/records/WORLD-LAYERS.md): its picture of the lyrics for one frame, drawn on a
   surface it owns — the whole frame, in device px, premultiplied alpha. The renderer sets it into the frame with one
   plain copy, between the shared layers under and over it; nothing a world draws reaches the backdrop below. */
export interface WorldLayer {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** What a frame is for: the screen, or an offline render (an export). Each has its own world runtimes, so one never
 *  changes the other's size. */
export type LayerPurpose = 'screen' | 'offline';
