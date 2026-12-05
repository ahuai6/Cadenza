/* The Pixi host (docs/records/WORLD-LAYERS.md): Folia's styles draw with real Pixi 8, as upstream does, on renderers Cadenza
   keeps — never on the page, no ticker or events of their own, driven by Cadenza's frame. A renderer is made for each
   purpose (the screen, an offline render) and each set of context attributes a style asks for (upstream's: a back
   buffer for Tempera's difference filter; antialiasing unless post-processing replaces it), and shared by every
   runtime that asks for the same: the screen's runtimes — the song shown, the next one made ahead — take turns on it,
   each picture copied into the frame as soon as it is drawn. A renderer goes when its last user lets it go.
   Upstream's own helpers make the context ahead of Pixi and link the programs off the page's thread
   (pixiWebGLContext.ts, pixiProgramLinks.ts). */
import * as pixi from 'pixi.js';
// (Cadenza's pages forbid eval (their content security policy): Pixi's own module for that case puts its shader and
// uniform code in place without it, before any renderer is made)
import 'pixi.js/unsafe-eval';
import { makePixiContext } from './vendor/components/visualizer/pixi/pixiWebGLContext';
import { linkPixiPrograms } from './vendor/components/visualizer/pixi/pixiProgramLinks';
import type { LayerPurpose, WorldLayer } from '../core/layer';

/** The context attributes a style's renderer is made with (fixed for the context's life). */
export interface HostOptions {
  /** a back buffer (filters that read what is under them: Tempera's difference) */
  backBuffer: boolean;
  antialias: boolean;
}

interface Host {
  key: string;
  renderer: pixi.Renderer | null;
  made: Promise<pixi.Renderer | null>;
  users: number;
}
const hosts = new Map<string, Host>();
const keyOf = (purpose: LayerPurpose, o: HostOptions) => `${purpose}|${+o.backBuffer}|${+o.antialias}`;

async function make(o: HostOptions): Promise<pixi.Renderer | null> {
  const contextOptions = {
    backgroundAlpha: 0,
    antialias: o.antialias,
    powerPreference: 'high-performance',
    useBackBuffer: o.backBuffer,
  } as const;
  try {
    const context = await makePixiContext(pixi, contextOptions);
    return await pixi.autoDetectRenderer({
      width: 16,
      height: 16,
      ...contextOptions,
      ...context,
      resolution: 1,
      autoDensity: false,
      preference: 'webgl',
    });
  } catch (e) {
    console.warn('[folia] renderer', e);
    return null;
  }
}

/* Pixi 8.21's FilterSystem.getBackTexture asks the texture pool for ceil(size × resolution − 1e-6) pixels but copies
   ceil(size × resolution) into them: content bounds that come out a hair above a whole pixel at a fractional resolution
   (1024.0000002) copy one row more than the texture has — the copy fails (GL_INVALID_VALUE) and Tempera's difference
   filter reads a stale back buffer for that frame. Upstream's resolutions, snapped to the pool's, happen not to land
   there; Cadenza's frame resolution does. The copy is given the pool's own rounding, for this Pixi version only (as
   upstream's own reaches into 8.21's internals: pixiWebGLContext.ts). */
export function backTextureSize(size: number, resolution: number) {
  return Math.ceil(size * resolution - 1e-6);
}
if ((pixi.VERSION as string) === '8.21.0') {
  pixi.FilterSystem.prototype.getBackTexture = function (
    this: pixi.FilterSystem,
    lastRenderSurface: pixi.RenderTarget,
    bounds: pixi.Bounds,
    previousBounds?: pixi.Bounds,
  ) {
    const resolution = lastRenderSurface.colorTexture.source._resolution;
    const backTexture = pixi.TexturePool.getOptimalTexture({
      width: bounds.width,
      height: bounds.height,
      resolution,
    });
    let x = bounds.minX,
      y = bounds.minY;
    if (previousBounds) {
      x -= previousBounds.minX;
      y -= previousBounds.minY;
    }
    this.renderer.renderTarget.copyToTexture(
      lastRenderSurface,
      backTexture,
      { x: Math.floor(x * resolution), y: Math.floor(y * resolution) },
      { width: backTextureSize(bounds.width, resolution), height: backTextureSize(bounds.height, resolution) },
      { x: 0, y: 0 },
    );
    return backTexture;
  };
  /* Pixi 8.21's FilterSystem.push looks up a resolution in the stack entry it has just taken for reuse, whose
     inputTexture is still the one a previous pop returned to the texture pool. The pool is shared by every renderer
     and pruned when any renderer goes (TexturePool.removeScreen): once that texture is destroyed its source is null and
     every later filtered render throws, so the world stops drawing. The value only fills a field nothing reads
     (filterData.globalFrame); Pixi 8.23 drops the lookup. Here a destroyed texture gives the root resolution. */
  const filters = pixi.FilterSystem.prototype as unknown as {
    _filterStack: { skip: boolean; inputTexture: pixi.Texture | null }[];
    _filterStackIndex: number;
    _findFilterResolution(rootResolution: number): number;
  };
  filters._findFilterResolution = function (this: typeof filters, rootResolution: number) {
    let i = this._filterStackIndex - 1;
    while (i > 0 && this._filterStack[i].skip) --i;
    const source = i > 0 ? this._filterStack[i].inputTexture?.source : null;
    return source ? source._resolution : rootResolution;
  };
}

/* Pixi 8.21's FilterSystem keeps the last filter's input — a texture from the shared pool — bound in a bind group of its
   own after the filter has run, and lets go of it on no destroy. A renderer that goes prunes the pool's screen-sized
   textures (TexturePool.removeScreen), and each one still bound so warns that it "was destroyed while still bound to a
   shader" — at the end of every export and every Folia world retired. Before a renderer goes, every renderer's filter
   inputs are unbound, as Pixi itself does with a resource destroyed under it; the next filter binds its own again. */
type FilterBinding = {
  resources: Record<number, { off?(e: string, fn: unknown, ctx: unknown): void } | null>;
  onResourceChange: unknown;
  _dirty: boolean;
};
function destroyRenderer(renderer: pixi.Renderer) {
  for (const r of [renderer, ...[...hosts.values()].map((h) => h.renderer)]) {
    const g = (r?.filter as unknown as { _globalFilterBindGroup?: FilterBinding } | undefined)?._globalFilterBindGroup;
    if (!g?.resources) continue;
    // (1-3: the input texture, its sampler and the back texture; 0 is the filter's uniforms, which are not pooled)
    for (const i of [1, 2, 3]) {
      g.resources[i]?.off?.('change', g.onResourceChange, g);
      if (g.resources[i]) g.resources[i] = null;
    }
    g._dirty = true;
  }
  renderer.destroy();
}

/** A handle on a renderer for `purpose` with `options`: made on first use, gone when its last handle is released. */
export class HostHandle {
  private host: Host;
  private released = false;
  constructor(
    readonly purpose: LayerPurpose,
    readonly options: HostOptions,
  ) {
    const key = keyOf(purpose, options);
    let host = hosts.get(key);
    if (!host) {
      const made: Host = { key, renderer: null, made: Promise.resolve(null), users: 0 };
      made.made = make(options).then((renderer) => {
        // (let go before it was made: it goes at once)
        if (!made.users) {
          if (renderer) destroyRenderer(renderer);
          return null;
        }
        made.renderer = renderer;
        return renderer;
      });
      hosts.set(key, made);
      host = made;
    }
    host.users++;
    this.host = host;
  }
  /** The renderer, once made (null before, or where WebGL is not there). */
  get renderer() {
    return this.host.renderer;
  }
  ready() {
    return this.host.made;
  }
  /** Whether it can draw now (made, its context not lost). */
  get usable() {
    const r = this.host.renderer as pixi.WebGLRenderer | null;
    return !!r && !r.gl.isContextLost();
  }
  /** Links the programs `stage` will draw with off the page's thread, as upstream does before its first frame. */
  async link(stage: pixi.Container, label: string, signal?: AbortSignal) {
    const r = await this.host.made;
    if (r && !this.released) await linkPixiPrograms(pixi, r, stage, label, signal);
  }
  /** The renderer at the frame's size, before scenes are built or posed: upstream builds them on an Application that
   *  has its size (Tempera's depth bakes textures with the renderer as it builds). */
  size(W: number, H: number, px: number) {
    const r = this.host.renderer;
    if (!r) return;
    if (r.width !== W || r.height !== H || r.resolution !== px) r.resize(W, H, px);
  }
  /** `stage` drawn on the renderer at the frame's size: its picture, to be copied into the frame at once (the next
   *  runtime to draw on this renderer draws over it). */
  render(stage: pixi.Container, W: number, H: number, px: number): WorldLayer | null {
    const r = this.host.renderer;
    if (!r || !this.usable) return null;
    this.size(W, H, px);
    // (with a back buffer Pixi draws into a texture and lays it over the canvas without clearing the canvas: a page's
    // canvas is cleared by the browser each time it is shown, this one never is — it is only read — so whatever the
    // picture leaves transparent would keep the frames before it, a trail that grows the fewer frames are drawn)
    if (this.options.backBuffer) r.clear({ target: r.view.renderTarget });
    r.render({ container: stage, clear: true });
    const canvas = r.canvas as HTMLCanvasElement;
    return { source: canvas, width: canvas.width, height: canvas.height };
  }
  /** `source` (a whole frame, device px) through `filters` on the renderer — the frame's own size, as Pixi runs a
   *  filter over a sprite of it: the filtered picture, to be copied back at once. */
  filter(source: HTMLCanvasElement | OffscreenCanvas, filters: pixi.Filter[], W: number, H: number, px: number) {
    const r = this.host.renderer;
    if (!r || !this.usable) return null;
    let input = this.inputs.get(source);
    if (!input || input.source.pixelWidth !== source.width || input.source.pixelHeight !== source.height) {
      input?.destroy(true);
      input = pixi.Texture.from(source as HTMLCanvasElement);
      this.inputs.set(source, input);
    } else input.source.update();
    const sprite = (this.sprite ??= new pixi.Sprite());
    sprite.texture = input;
    sprite.width = W;
    sprite.height = H;
    sprite.filters = filters;
    const layer = this.render(sprite, W, H, px);
    sprite.filters = null;
    return layer;
  }
  private readonly inputs = new Map<object, pixi.Texture>();
  private sprite: pixi.Sprite | null = null;

  release() {
    if (this.released) return;
    for (const input of this.inputs.values()) input.destroy(true);
    this.inputs.clear();
    this.sprite?.destroy();
    this.sprite = null;
    this.released = true;
    const host = this.host;
    if (--host.users > 0) return;
    hosts.delete(host.key);
    if (host.renderer) destroyRenderer(host.renderer);
    host.renderer = null;
  }
}

/** The handles the screen effects draw with (render/effects/folia.ts), one for each purpose, kept while used. */
const shared = new Map<LayerPurpose, HostHandle>();
/** A handle for Folia's parts used as screen effects (Sonnet's finishing filters and frame marks). */
export function effectHost(purpose: LayerPurpose): HostHandle {
  let h = shared.get(purpose);
  if (!h) shared.set(purpose, (h = new HostHandle(purpose, { backBuffer: false, antialias: true })));
  return h;
}
/** Lets the effects' handle for `purpose` go (an export ends: the offline renderer is not kept). */
export function releaseEffectHost(purpose: LayerPurpose) {
  shared.get(purpose)?.release();
  shared.delete(purpose);
}

/** Every renderer asked for so far, made (or failed): an offline render waits for these after drawing its first frame
 *  once, so its frames never leave out what draws on a renderer still being made (engine/export.ts). */
export function hostsReady(): Promise<unknown> {
  return Promise.all([...hosts.values()].map((h) => h.made));
}
