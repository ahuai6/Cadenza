// The glyphs of Folia's scenes made ahead (4.0.0). A style builds the scene of the next paragraph a while before it
// shows (engines/*.ts, upstream's pre-roll), but Pixi makes a text's picture only the first time it is drawn: on the
// frame a scene came in, every one of its glyphs — and each glyph's shadow and echoes — was drawn into a canvas and
// uploaded at once, tens of milliseconds in that frame. Built scenes now hand their texts here, and each frame makes a
// few of their pictures, within WARM_BUDGET_MS, until the scene has none left to make.
//
// It works through the text pipe's own step for a text whose style changed (_updateGpuText: the picture taken from the
// text system's shared cache, its reference counted as a draw's is), then uploads that picture: when the text is drawn,
// the pipe finds it current and does nothing more. Pixi is pinned (8.21.0); where that step is not there, nothing is
// made ahead and the texts are made as they are drawn, as before.
import { Text, type Container, type Renderer, type Texture, type TextureSource } from 'pixi.js';

/** the most of a frame spent making glyphs ahead (ms) */
export const WARM_BUDGET_MS = 1.5;

interface TextPipeSteps {
  _getGpuText?(text: Text): { currentKey: string; texture?: Texture };
  _updateGpuText?(text: Text): void;
}

export class TextWarmer {
  private readonly queued = new WeakSet<Container>();
  private readonly texts: Text[] = [];

  /** The texts of a scene, queued once (a scene seen again adds nothing). */
  add(scene: Container) {
    if (this.queued.has(scene)) return;
    this.queued.add(scene);
    const walk = (node: Container) => {
      if (node instanceof Text) this.texts.push(node);
      for (const child of node.children) walk(child);
    };
    walk(scene);
  }

  /** Make the pictures of queued texts on `renderer` for at most `budget` ms. */
  run(renderer: Renderer | null, budget = WARM_BUDGET_MS) {
    if (!renderer || !this.texts.length) return;
    const pipe = (renderer.renderPipes as unknown as { text?: TextPipeSteps }).text;
    if (typeof pipe?._getGpuText !== 'function' || typeof pipe._updateGpuText !== 'function') {
      this.texts.length = 0;
      return;
    }
    const upload = (renderer.texture as unknown as { initSource?(source: TextureSource): void }).initSource;
    const t0 = performance.now();
    while (this.texts.length && performance.now() - t0 < budget) {
      const text = this.texts.pop()!;
      if (text.destroyed) continue;
      const gpu = pipe._getGpuText(text);
      if (gpu.currentKey === text.styleKey) continue;
      pipe._updateGpuText(text);
      if (gpu.texture && upload) upload.call(renderer.texture, gpu.texture.source);
    }
  }

  /** Forget what is queued (the scenes are gone). */
  clear() {
    this.texts.length = 0;
  }
}
