/* The window's ground, the covers under it and the frosted glass over both, drawn on one WebGL2 canvas behind the
   whole interface (docs/design/new-ui.md, 一 and 二). Each frame:

     1. the covers, drawn at half the window's side from one texture array of thumbnails;
     2. a dual Kawase blur of that: one level for the glass's light frost, two for a deep one;
     3. the ground (the theme's colour and the song's colour spreading from the brand) with the blurred covers over it —
        or, while a song plays, the covers blurred deeper and melting into soft lights of its cover's colours;
     4. the glass: the whole tinted towards the theme's ground, its brightness held in a range (so the interface's text
        always reads), and a still grain — drawn to the screen.

   Nothing of the interface's own layout is known here: the app's glue (src/app/backdrop) says where each cover is, in
   CSS pixels, and what the theme is. It has its own context, apart from the effect lyrics' shared device, so neither
   waits on the other's frames. */

/** a thumbnail's side in the texture array (px): the list rows' thumbnails, a little smaller */
export const COVER_TEX = 128;
/** covers held on the GPU at once (WebGL2 guarantees 256 layers) */
export const COVER_LAYERS = 256;
/** the covers' drawing size, as a part of the window's side: half, so they read through the glass (the listener,
 *  2026-12-10: the glass clearer — the covers seen, the material still felt; a quarter was a wash of colour) */
const COVER_SCALE = 0.5;

export type Rgb = readonly [number, number, number];
export interface HomeTile {
  /** top left and side, in the window (CSS px) */
  x: number;
  y: number;
  side: number;
  /** its texture layer */
  layer: number;
  /** 0..1 */
  alpha: number;
}
export interface HomeFrame {
  /** the theme's ground */
  ground: Rgb;
  /** the song's colour spreading from the brand (null: none); its centre and radii in CSS px, its strength 0..1 */
  halo: { color: Rgb; alpha: number; x: number; y: number; rx: number; ry: number } | null;
  tiles: readonly HomeTile[];
  /** The view tilted onto the covers (the poster wall): turned about the window's middle by `pitch` (its top going
   *  away) and `yaw` (its right going away), radians, seen from `dist` CSS px — as the CSS transform
   *  `perspective(dist) rotateX(pitch) rotateY(yaw)` about the window's centre, which the wall's own pictures take. */
  tilt: { pitch: number; yaw: number; dist: number };
  /** how far the covers are blurred, 0..1 (1: as through the glass) */
  blur: number;
  /** how far they have melted into one deeper blur, 0..1 (a song starting to play) */
  deep: number;
  /** The interface's acrylic blocks lying on the glass (CSS px, with their corner's radius and how far they are seen,
   *  0..1): under each the covers are blurred deeper, as a thicker pane — drawn here rather than by the page's own
   *  backdrop filter, so the frost comes and goes with the block as one (a filter is dropped while anything over it
   *  fades, and came back at once at the fade's end). Up to MAX_BLOCKS. */
  blocks: readonly { x: number; y: number; w: number; h: number; r: number; alpha: number }[];
  /** the song's lights, up to MAX_BLOBS: centre and radius in CSS px, colour, strength 0..1 */
  blobs: readonly {
    x: number;
    y: number;
    r: number;
    color: Rgb;
    alpha: number;
    /** its shape: the long axis's angle (rad), how much longer than wide (1..), and the phase of its uneven rim */
    angle: number;
    stretch: number;
    phase: number;
  }[];
  /** how far the lights have taken the covers' place, 0..1 */
  blobMix: number;
  /** the dark rim round the covers, 0..1 */
  vignette: number;
  /** seconds, for what moves on its own: the stars' twinkle */
  time: number;
  /** the poster wall's stars over the ground, 0..1, and how far they are moved (CSS px: a far layer's parallax) */
  stars: number;
  starShift: { x: number; y: number };
  /** the lights' inner flow: how far along it is (its own clock, s — faster with the music, surging on the beats) */
  flowTime: number;
  /** the beat's pulse on the lights, 0..1 (eased): their bodies swell and their streaks flare with it */
  beat: number;
  /** the glass: the colour it leans to and how far, and the brightness its result is held between (relative luminance,
   *  linear 0..1) */
  tint: Rgb;
  tintAmount: number;
  luminance: readonly [number, number];
  /** the grain's strength (in sRGB steps, ±) */
  grain: number;
}

/** the most lights drawn */
export const MAX_BLOBS = 5;
/** the most acrylic blocks frosted deeper */
export const MAX_BLOCKS = 32;
const QUAD = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
/** a tile's numbers in the instance buffer: x, y, side, layer, alpha */
const TILE_FLOATS = 5;

const TILE_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 box;
layout(location = 2) in float alpha;
uniform vec2 view;
uniform float pad;
uniform vec3 tilt;
out vec2 uv;
flat out float layer;
out float a;
void main() {
  // (a pixel of the target wider on each side: room for the edge's own antialiased step)
  vec2 p = box.xy - pad + corner * (box.z + 2.0 * pad);
  uv = (p - box.xy) / box.z;
  layer = box.w;
  a = alpha;
  // tilted as the CSS transform perspective(d) rotateX(pitch) rotateY(yaw) about the window's centre (y down, z towards
  // the eye): its w carries the perspective, so the picture is spread over the cover truly
  vec2 q = p - view * 0.5;
  float cp = cos(tilt.x), sp = sin(tilt.x), cy = cos(tilt.y), sy = sin(tilt.y);
  vec3 r = vec3(q.x * cy, q.y * cp + q.x * sy * sp, q.y * sp - q.x * sy * cp);
  float w = (tilt.z - r.z) / tilt.z;
  gl_Position = vec4(r.x / (view.x * 0.5), -r.y / (view.y * 0.5), 0.0, w);
}`;
const TILE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray covers;
in vec2 uv;
flat in float layer;
in float a;
out vec4 o;
void main() {
  // the edge antialiased: how much of this pixel the cover covers, from its distance to the nearest side in pixels.
  // Without it a cover moving by fractions of a pixel (the drifting view) stepped a whole pixel at a time at its
  // edges, and the blur made each step a flicker along them (the listener, 2026-12-10).
  vec2 e = min(uv, 1.0 - uv) / max(fwidth(uv), vec2(1e-5));
  float cover = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
  o = texture(covers, vec3(clamp(uv, 0.0, 1.0), layer)) * (a * cover);
}`;
const FULL_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 corner;
out vec2 uv;
void main() {
  uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;
// (dual Kawase: a down pass that halves the size, an up pass that doubles it; `spread` scales the taps' distance)
const DOWN_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 texel;
uniform float spread;
in vec2 uv;
out vec4 o;
void main() {
  vec2 d = texel * spread;
  o = texture(src, uv) * 4.0;
  o += texture(src, uv - d);
  o += texture(src, uv + d);
  o += texture(src, uv + vec2(d.x, -d.y));
  o += texture(src, uv - vec2(d.x, -d.y));
  o /= 8.0;
}`;
const UP_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 texel;
uniform float spread;
in vec2 uv;
out vec4 o;
void main() {
  vec2 d = texel * spread;
  o = texture(src, uv + vec2(-d.x * 2.0, 0.0));
  o += texture(src, uv + vec2(-d.x, d.y)) * 2.0;
  o += texture(src, uv + vec2(0.0, d.y * 2.0));
  o += texture(src, uv + vec2(d.x, d.y)) * 2.0;
  o += texture(src, uv + vec2(d.x * 2.0, 0.0));
  o += texture(src, uv + vec2(d.x, -d.y)) * 2.0;
  o += texture(src, uv + vec2(0.0, -d.y * 2.0));
  o += texture(src, uv + vec2(-d.x, -d.y)) * 2.0;
  o /= 12.0;
}`;
const GLASS_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D covers;
uniform sampler2D coversDeep;
uniform float deep;
uniform vec4 blobs[${MAX_BLOBS}];
uniform vec3 blobColors[${MAX_BLOBS}];
uniform vec3 blobShapes[${MAX_BLOBS}];
uniform float blobMix;
uniform float coversOn;
uniform vec4 blocks[${MAX_BLOCKS}];
uniform vec2 blockShape[${MAX_BLOCKS}];
uniform int nBlocks;
uniform vec2 view;
uniform vec3 ground;
uniform vec4 halo;
uniform vec4 haloAt;
uniform float vignette;
uniform vec3 tint;
uniform float tintAmount;
uniform vec2 luminance;
uniform float grain;
uniform float time;
uniform float stars;
uniform vec2 starShift;
uniform float flowTime;
uniform float beat;
in vec2 uv;
out vec4 o;
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}
const float SLOPE_PX = 2.0;
// a point in a light's own frame, in its radii: turned to its long axis, that axis scaled, and the whole gently warped
// by waves of the position (their phase the light's own, slowly moving) — an uneven rim that changes, smooth
// everywhere. (The rim was a function of the angle round the centre, which creased the light into petals there; lit,
// they read as a flower opening out of the middle — the listener, 2026-12-12)
vec2 lightFrame(vec2 p, vec4 b, vec3 sh) {
  vec2 v = p - b.xy;
  vec2 q = vec2(cos(sh.x) * v.x + sin(sh.x) * v.y, -sin(sh.x) * v.x + cos(sh.x) * v.y) / b.z;
  q.x /= sh.y;
  q += vec2(sin(q.y * 2.1 + sh.z), cos(q.x * 1.7 - 0.8 * sh.z)) * 0.16
     + vec2(sin(q.y * 3.7 - 1.3 * sh.z), sin(q.x * 3.1 + 0.6 * sh.z)) * 0.06;
  return q;
}
// the lights' summed fall-off at a point (CSS px): the height of the surface they make together
float lightField(vec2 p) {
  float w = 0.0;
  for (int i = 0; i < ${MAX_BLOBS}; i++) {
    vec4 b = blobs[i];
    if (b.w <= 0.0) continue;
    vec2 q = lightFrame(p, b, blobShapes[i]);
    w += exp(-dot(q, q) * 1.6) * b.w;
  }
  return w;
}
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  // (uv from the bottom left, as the covers' target is laid out too; the window's CSS pixels from the top left)
  vec2 px = vec2(uv.x, 1.0 - uv.y) * view;
  vec3 c = ground;
  // the song's colour from the brand: the falloff the title bar's wash had (Shell.module.css, 4.0.0)
  if (halo.a > 0.0) {
    float d = length((px - haloAt.xy) / haloAt.zw);
    float h = d < 0.3 ? mix(1.0, 0.62, d / 0.3) : d < 0.62 ? mix(0.62, 0.28, (d - 0.3) / 0.32) : mix(0.28, 0.0, clamp((d - 0.62) / 0.38, 0.0, 1.0));
    c = mix(c, halo.rgb, halo.a * h);
  }
  // the poster wall's stars, on the ground under the covers: one at most in each cell of a sparse grid, each its own size
  // and pace of twinkle, the brightest with a faint cross of light; pale ink on a light ground, warm white on a dark one
  if (stars > 0.0) {
    const float CELL = 26.0;
    vec2 sp = px + starShift;
    vec2 cell = floor(sp / CELL);
    float h = hash21(cell);
    if (h > 0.9) {
      vec2 at = (cell + 0.2 + 0.6 * vec2(hash21(cell + 3.1), hash21(cell + 7.7))) * CELL;
      float r = mix(0.55, 1.4, hash21(cell + 11.3));
      float tw = 0.5 + 0.5 * sin(time * (0.7 + 2.0 * hash21(cell + 5.0)) + h * 40.0);
      vec2 dd = sp - at;
      float core = exp(-dot(dd, dd) / (r * r));
      float glint = h > 0.985 ? exp(-abs(dd.x) * 0.9 - abs(dd.y) * 0.16) + exp(-abs(dd.y) * 0.9 - abs(dd.x) * 0.16) : 0.0;
      float lumG = dot(ground, vec3(0.2126, 0.7152, 0.0722));
      vec3 starCol = lumG > 0.5 ? vec3(0.42, 0.47, 0.58) : vec3(1.0, 0.97, 0.92);
      c = mix(c, starCol, clamp((core + 0.3 * glint) * (0.35 + 0.65 * tw) * stars, 0.0, 1.0));
    }
  }
  float rim = 1.0 - vignette * smoothstep(0.3, 0.95, length((uv - 0.5) * vec2(1.0, view.y / view.x)) * 1.3);
  vec3 under = c;
  // under an acrylic block: how much of this pixel the block covers (its rounded box, antialiased), times how far the
  // block is seen
  float inBlock = 0.0;
  for (int i = 0; i < ${MAX_BLOCKS}; i++) {
    if (i >= nBlocks) break;
    vec4 r = blocks[i];
    vec2 hs = r.zw * 0.5;
    float rad = min(blockShape[i].x, min(hs.x, hs.y));
    vec2 q = abs(px - (r.xy + hs)) - hs + rad;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
    inBlock = max(inBlock, (1.0 - smoothstep(-0.5, 0.5, d)) * blockShape[i].y);
  }
  if (coversOn > 0.5) {
    vec4 cv = texture(covers, uv);
    float dk = max(deep, inBlock);
    if (dk > 0.0) cv = mix(cv, texture(coversDeep, uv), dk);
    under = c * (1.0 - cv.a) + cv.rgb * rim;
  }
  // (the lights' sheen, and its colour: some of it laid again over the dark glass's bound, below)
  float sheenOut = 0.0;
  vec3 sheenCol = vec3(1.0);
  // the song's lights: soft discs of its colours, each weighed by its own fall-off, over the ground
  if (blobMix > 0.0) {
    vec3 sum = vec3(0.0);
    float w = 0.0;
    // (where a pixel lies in the lights' own frames, weighed by each light's fall-off: the flow inside them is laid in
    // those, so it travels, turns and stretches with the light it is in — one body with it, not a pattern on the window
    // the lights pass under; the listener, 2026-12-11)
    vec2 local = vec2(0.0);
    for (int i = 0; i < ${MAX_BLOBS}; i++) {
      vec4 b = blobs[i];
      if (b.w <= 0.0) continue;
      // (not a disc: a long, turned shape with an uneven rim that slowly changes)
      vec3 sh = blobShapes[i];
      vec2 q = lightFrame(px, b, sh);
      float k = exp(-dot(q, q) * 1.6) * b.w;
      sum += blobColors[i] * k;
      w += k;
      local += (q + vec2(sh.z * 0.37, float(i) * 1.7)) * k;
    }
    vec3 lit = w > 0.0 ? mix(c, sum / w, clamp(w, 0.0, 1.0)) : c;
    // the light on them: their body a gentle swell of the colour, and a light shining on the surface they make
    if (w > 0.0) {
      float inside = clamp(w, 0.0, 1.0);
      vec2 q = local / w;
      float t = flowTime * 0.06;
      // (the body: a slow, broad swell of its colour)
      float f = fbm(q * 1.2 + vec2(t, -0.7 * t));
      lit *= 0.9 + (0.18 + 0.08 * beat) * f;
      // (the lights as one liquid surface — their summed fall-off its height (lightField) — lit by a light shining on it:
      // its sheen on the lights' shoulders and along where two of them run together, moving as they move. Patterns laid
      // over them — warped noise, caustics, beams — read as bands and rings growing out of the middle, not as light;
      // the listener, 2026-12-12. The slope taken from the height itself, a few pixels either side)
      vec2 slope = vec2(lightField(px + vec2(SLOPE_PX, 0.0)) - lightField(px - vec2(SLOPE_PX, 0.0)),
        lightField(px + vec2(0.0, SLOPE_PX)) - lightField(px - vec2(0.0, SLOPE_PX))) / (2.0 * SLOPE_PX);
      // (the surface's normal: its slope over the lights' size, so a light's shoulder leans about as much at any size — at
      // most some 35°, its sheen a broad band on the side facing the light, not a glint at one point)
      vec3 n = normalize(vec3(-slope * min(view.x, view.y) * 0.16, 1.0));
      // (the light it is lit by wanders slowly round, high over it; the eye straight above)
      float la = flowTime * 0.045 + 0.8 * sin(flowTime * 0.017);
      vec3 L = normalize(vec3(cos(la), sin(la) * 0.8 - 0.35, 0.95));
      vec3 hv = normalize(L + vec3(0.0, 0.0, 1.0));
      float nh = max(dot(n, hv), 0.0);
      // (a broad gloss and a fine, brighter core in it; a faint light at the rims where the surface turns away)
      float sheen = pow(nh, 8.0) * 0.75 + pow(nh, 48.0) * 0.7;
      float rimLight = pow(1.0 - n.z, 1.5) * 0.3;
      vec3 glow = min(mix(lit * 1.85 + 0.1, vec3(1.0), 0.14), vec3(1.0));
      float lift = smoothstep(0.08, 0.6, inside);
      // (and the surface's own shading: the side turned from the light a little deeper, the side towards it a little
      // brighter — the lights read as bodies the light falls on)
      lit *= mix(1.0, 0.72 + 0.5 * max(dot(n, L), 0.0), lift);
      float light = (sheen * (1.0 + 0.7 * beat) + rimLight) * lift;
      lit = mix(lit, glow, clamp(light, 0.0, 0.85));
      sheenOut = clamp(light, 0.0, 1.0) * blobMix;
      sheenCol = glow;
    }
    c = mix(under, lit * mix(1.0, rim, 0.5), blobMix);
  } else c = under;
  // the glass: leaning to the theme's colour, then its brightness held where the interface's text reads on it
  c = mix(c, tint, tintAmount);
  vec3 l = toLinear(clamp(c, 0.0, 1.0));
  float y = dot(l, vec3(0.2126, 0.7152, 0.0722));
  // (above, a soft shoulder rather than a hard ceiling: what is brighter still reads brighter, so the lights keep their
  // glow and their streaks on the dark glass instead of flattening at the bound)
  float knee = luminance.y * 0.6;
  if (y < luminance.x) l = mix(l, vec3(1.0), (luminance.x - y) / max(1e-4, 1.0 - y));
  else if (y > knee && luminance.y < 1.0) {
    float span = luminance.y - knee;
    l *= (knee + span * (1.0 - exp(-(y - knee) / span))) / y;
  }
  c = toSrgb(l);
  // (the dark glass holds the brightness low for the text over it, and the sheen went flat under it: a little of it laid
  // back over the bound — at most a fifth, only where it shines)
  if (luminance.y < 1.0) c = mix(c, sheenCol, clamp(sheenOut * 0.3, 0.0, 0.2));
  // a still grain: the same at a pixel every frame, so it reads as the material, not as noise
  float n = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  o = vec4(c + n * grain, 1.0);
}`;

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

export class HomeRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private progs!: {
    tile: WebGLProgram;
    down: WebGLProgram;
    up: WebGLProgram;
    glass: WebGLProgram;
  };
  private quad!: WebGLBuffer;
  private tileVao!: WebGLVertexArrayObject;
  private fullVao!: WebGLVertexArrayObject;
  private instances!: WebGLBuffer;
  private instanceData = new Float32Array(TILE_FLOATS * 64);
  private coversTex!: WebGLTexture;
  private targets: Target[] = [];
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private lost = false;
  private readonly onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };
  private readonly onRestored = () => {
    this.lost = false;
    this.init();
    this.restored?.();
  };

  constructor(
    readonly canvas: HTMLCanvasElement,
    /** called after the GPU came back from a loss: every cover has to be sent again */
    private readonly restored?: () => void,
  ) {
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.init();
  }

  /** whether it can draw (a GPU and a context that is not lost) */
  get ok() {
    return !!this.gl && !this.lost;
  }

  private init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    });
    if (!gl) {
      this.gl = null;
      return;
    }
    this.gl = gl;
    const make = (vs: string, fs: string) => program(gl, vs, fs);
    this.progs = {
      tile: make(TILE_VS, TILE_FS),
      down: make(FULL_VS, DOWN_FS),
      up: make(FULL_VS, UP_FS),
      glass: make(FULL_VS, GLASS_FS),
    };
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    this.fullVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.fullVao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.instances = gl.createBuffer()!;
    this.tileVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.tileVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, TILE_FLOATS * 4, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, TILE_FLOATS * 4, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    this.coversTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.coversTex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, COVER_TEX, COVER_TEX, COVER_LAYERS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.targets = [];
    this.fit();
  }

  /** The window's size (CSS px) and the canvas's pixel ratio. */
  resize(cssW: number, cssH: number, dpr: number) {
    if (cssW === this.cssW && cssH === this.cssH && dpr === this.dpr && this.targets.length) return;
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;
    this.fit();
  }

  private fit() {
    const gl = this.gl;
    if (!gl) return;
    this.canvas.width = Math.max(1, Math.round(this.cssW * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.cssH * this.dpr));
    for (const t of this.targets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    // the covers' size, then each blur level down (½, ¼), and one back up (½): the covers come back at the first size
    const w0 = Math.max(4, Math.ceil(this.cssW * COVER_SCALE)),
      h0 = Math.max(4, Math.ceil(this.cssH * COVER_SCALE));
    this.targets = [
      target(gl, w0, h0),
      target(gl, Math.ceil(w0 / 2), Math.ceil(h0 / 2)),
      target(gl, Math.ceil(w0 / 4), Math.ceil(h0 / 4)),
      target(gl, Math.ceil(w0 / 2), Math.ceil(h0 / 2)),
      target(gl, w0, h0),
      // (the deeper blur, the covers melting as a song starts)
      target(gl, w0, h0),
    ];
  }

  /** A cover's thumbnail into its layer (COVER_TEX square). */
  upload(layer: number, image: ImageBitmap) {
    const gl = this.gl;
    if (!gl || this.lost || layer < 0 || layer >= COVER_LAYERS) return;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.coversTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, COVER_TEX, COVER_TEX, 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }

  draw(f: HomeFrame) {
    const gl = this.gl;
    if (!gl || this.lost || !this.targets.length) return;
    const [a, d1, d2, u1, b, deepB] = this.targets;
    const coversOn = f.tiles.length > 0;
    this.tiltNow = f.tilt;
    let covers: Target = a;
    const deep = coversOn && (f.deep > 0 || f.blocks.length > 0);
    if (coversOn) {
      // 1. the covers
      gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
      gl.viewport(0, 0, a.w, a.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.tiles(f.tiles);
      gl.disable(gl.BLEND);
      // 2. the blur (nothing to do at none); the deep one first, while the covers melt — its levels are the light one's
      if (deep) {
        this.pass(this.progs.down, a, d1, 2);
        this.pass(this.progs.down, d1, d2, 2);
        this.pass(this.progs.up, d2, u1, 2);
        this.pass(this.progs.up, u1, deepB, 2);
      }
      if (f.blur > 0) {
        // (up to half: one level down and back, the covers still read; beyond, two levels, a wash of their colours)
        if (f.blur <= 0.5) {
          const spread = 0.5 + f.blur * 2;
          this.pass(this.progs.down, a, d1, spread);
          this.pass(this.progs.up, d1, b, spread);
        } else {
          const spread = 0.5 + f.blur * 1.5;
          this.pass(this.progs.down, a, d1, spread);
          this.pass(this.progs.down, d1, d2, spread);
          this.pass(this.progs.up, d2, u1, spread);
          this.pass(this.progs.up, u1, b, spread);
        }
        covers = b;
      }
    }
    // 3 and 4. the ground, the covers and the glass, to the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const p = this.progs.glass;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, covers.tex);
    gl.uniform1i(gl.getUniformLocation(p, 'covers'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, deepB.tex);
    gl.uniform1i(gl.getUniformLocation(p, 'coversDeep'), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(gl.getUniformLocation(p, 'deep'), deep ? f.deep : 0);
    const nb = Math.min(MAX_BLOCKS, f.blocks.length),
      bk = new Float32Array(MAX_BLOCKS * 4),
      bsh = new Float32Array(MAX_BLOCKS * 2);
    for (let i = 0; i < nb; i++) {
      const k = f.blocks[i];
      bk.set([k.x, k.y, k.w, k.h], i * 4);
      bsh.set([k.r, k.alpha], i * 2);
    }
    gl.uniform4fv(gl.getUniformLocation(p, 'blocks'), bk);
    gl.uniform2fv(gl.getUniformLocation(p, 'blockShape'), bsh);
    gl.uniform1i(gl.getUniformLocation(p, 'nBlocks'), nb);
    gl.uniform1f(gl.getUniformLocation(p, 'coversOn'), coversOn ? 1 : 0);
    const bl = new Float32Array(MAX_BLOBS * 4),
      bc = new Float32Array(MAX_BLOBS * 3),
      bs = new Float32Array(MAX_BLOBS * 3);
    f.blobs.slice(0, MAX_BLOBS).forEach((o, i) => {
      bl.set([o.x, o.y, Math.max(1, o.r), o.alpha], i * 4);
      bc.set(o.color, i * 3);
      bs.set([o.angle, Math.max(1, o.stretch), o.phase], i * 3);
    });
    gl.uniform3fv(gl.getUniformLocation(p, 'blobShapes'), bs);
    gl.uniform4fv(gl.getUniformLocation(p, 'blobs'), bl);
    gl.uniform3fv(gl.getUniformLocation(p, 'blobColors'), bc);
    gl.uniform1f(gl.getUniformLocation(p, 'blobMix'), f.blobMix);
    gl.uniform2f(gl.getUniformLocation(p, 'view'), this.cssW, this.cssH);
    gl.uniform3fv(gl.getUniformLocation(p, 'ground'), f.ground);
    const h = f.halo;
    gl.uniform4f(gl.getUniformLocation(p, 'halo'), h?.color[0] ?? 0, h?.color[1] ?? 0, h?.color[2] ?? 0, h?.alpha ?? 0);
    gl.uniform4f(
      gl.getUniformLocation(p, 'haloAt'),
      h?.x ?? 0,
      h?.y ?? 0,
      Math.max(1, h?.rx ?? 1),
      Math.max(1, h?.ry ?? 1),
    );
    gl.uniform1f(gl.getUniformLocation(p, 'vignette'), f.vignette);
    gl.uniform3fv(gl.getUniformLocation(p, 'tint'), f.tint);
    gl.uniform1f(gl.getUniformLocation(p, 'tintAmount'), f.tintAmount);
    gl.uniform2f(gl.getUniformLocation(p, 'luminance'), f.luminance[0], f.luminance[1]);
    gl.uniform1f(gl.getUniformLocation(p, 'grain'), f.grain);
    gl.uniform1f(gl.getUniformLocation(p, 'time'), f.time);
    gl.uniform1f(gl.getUniformLocation(p, 'stars'), f.stars);
    gl.uniform2f(gl.getUniformLocation(p, 'starShift'), f.starShift.x, f.starShift.y);
    gl.uniform1f(gl.getUniformLocation(p, 'flowTime'), f.flowTime);
    gl.uniform1f(gl.getUniformLocation(p, 'beat'), f.beat);
    gl.bindVertexArray(this.fullVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  /** the tilt of the frame being drawn (HomeFrame.tilt) */
  private tiltNow = { pitch: 0, yaw: 0, dist: 1000 };
  private tiles(tiles: readonly HomeTile[]) {
    const gl = this.gl!;
    if (this.instanceData.length < tiles.length * TILE_FLOATS)
      this.instanceData = new Float32Array(Math.ceil(tiles.length * 1.5) * TILE_FLOATS);
    const d = this.instanceData;
    tiles.forEach((t, i) => {
      const o = i * TILE_FLOATS;
      d[o] = t.x;
      d[o + 1] = t.y;
      d[o + 2] = t.side;
      d[o + 3] = t.layer;
      d[o + 4] = t.alpha;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, d.subarray(0, tiles.length * TILE_FLOATS), gl.STREAM_DRAW);
    const p = this.progs.tile;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.coversTex);
    gl.uniform1i(gl.getUniformLocation(p, 'covers'), 0);
    gl.uniform2f(gl.getUniformLocation(p, 'view'), this.cssW, this.cssH);
    gl.uniform1f(gl.getUniformLocation(p, 'pad'), 1 / COVER_SCALE);
    gl.uniform3f(
      gl.getUniformLocation(p, 'tilt'),
      this.tiltNow.pitch,
      this.tiltNow.yaw,
      Math.max(1, this.tiltNow.dist),
    );
    gl.bindVertexArray(this.tileVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tiles.length);
    gl.bindVertexArray(null);
  }

  private pass(p: WebGLProgram, from: Target, to: Target, spread: number) {
    const gl = this.gl!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.w, to.h);
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.uniform1i(gl.getUniformLocation(p, 'src'), 0);
    gl.uniform2f(gl.getUniformLocation(p, 'texel'), 1 / from.w, 1 / from.h);
    gl.uniform1f(gl.getUniformLocation(p, 'spread'), spread);
    gl.bindVertexArray(this.fullVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Everything on the GPU let go, and the canvas's listeners. */
  dispose() {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    if (!gl || this.lost) return;
    for (const t of this.targets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.targets = [];
    gl.deleteTexture(this.coversTex);
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.instances);
    gl.deleteVertexArray(this.tileVao);
    gl.deleteVertexArray(this.fullVao);
    for (const p of Object.values(this.progs)) gl.deleteProgram(p);
    // (the context itself goes with its canvas; asking for its loss frees it now rather than at the next collection)
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
      throw new Error('home backdrop shader: ' + gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram()!,
    v = shader(gl.VERTEX_SHADER, vs),
    f = shader(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
    throw new Error('home backdrop program: ' + gl.getProgramInfoLog(p));
  return p;
}

function target(gl: WebGL2RenderingContext, w: number, h: number): Target {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}
