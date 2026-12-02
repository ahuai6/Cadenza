/* The liquid field (effects/backdrops.ts: renderLiquid) on the graphics card: the same sum over the colour regions for
   every cell of its small grid, in a fragment shader on a context of its own (the lyrics' shared device keeps its
   program and state set once, so nothing else draws on it). The grid is copied into the caller's canvas at once, so a
   field that has not moved is drawn from that canvas as before. Where WebGL is not there, or its context is lost, the
   caller computes the grid itself. */

/** The most colour regions a field has (the shader's arrays). */
export const LIQUID_MAX = 8;

const VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;
// (positions in units of the frame's longer side: the sums stay well inside single precision at any size)
const FS = `#version 300 es
precision highp float;
uniform vec2 origin;
uniform vec2 step;
uniform float rows;
uniform int count;
uniform vec4 regions[${LIQUID_MAX}];
uniform vec3 colours[${LIQUID_MAX}];
out vec4 colour;
void main() {
  // (the grid's row 0 is its top: the canvas is read top down)
  vec2 cell = vec2(gl_FragCoord.x, rows - gl_FragCoord.y);
  vec2 p = origin + cell * step;
  vec3 sum = vec3(0.0);
  float total = 0.0, w1 = 0.0, w2 = 0.0;
  for (int q = 0; q < ${LIQUID_MAX}; q++) {
    if (q >= count) break;
    vec4 r = regions[q];
    vec2 d = p - r.xy;
    float f = r.z / (dot(d, d) + r.w);
    float w = f * f * f;
    sum += colours[q] * w;
    total += w;
    if (w > w1) {
      w2 = w1;
      w1 = w;
    } else if (w > w2) w2 = w;
  }
  float seam = pow(2.0 * w2 / (w1 + w2), 4.0);
  colour = vec4(min(sum * ((1.0 + 0.06 * seam) / total), vec3(255.0)) / 255.0, 1.0);
}`;

interface Field {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  u: Record<'origin' | 'step' | 'rows' | 'count' | 'regions' | 'colours', WebGLUniformLocation | null>;
}
let field: Field | null | undefined;
let off = false;

function make(): Field | null {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') return null;
  try {
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(16, 16) : document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      // (read once, at once, by the caller: nothing to keep)
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    }) as WebGL2RenderingContext | null;
    if (!gl) return null;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const prog = gl.createProgram()!,
      vs = sh(gl.VERTEX_SHADER, VS),
      fs = sh(gl.FRAGMENT_SHADER, FS);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    gl.useProgram(prog);
    gl.bindVertexArray(gl.createVertexArray());
    const u = Object.fromEntries(
      (['origin', 'step', 'rows', 'count', 'regions', 'colours'] as const).map((k) => [
        k,
        gl.getUniformLocation(prog, k),
      ]),
    ) as Field['u'];
    // (lost: the caller computes the field until the context is back, then the program is made again)
    canvas.addEventListener('webglcontextlost', (e: Event) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => (field = undefined));
    return { canvas, gl, prog, u };
  } catch (e) {
    console.warn('[liquid] shader unavailable', e);
    return null;
  }
}

/** Off: the field is computed on the page's thread (the comparison in the render tests). */
export function setLiquidGpu(on: boolean) {
  off = !on;
}

export interface LiquidGrid {
  /** cells across and down */ w: number;
  h: number;
  /** the first cell's corner and one cell's size, in frame px */ x0: number;
  y0: number;
  sx: number;
  sy: number;
  /** frame px per unit of the shader's positions (the frame's longer side) */ unit: number;
}

/** The field's grid computed on the graphics card and drawn into `into` (resized to the grid); false where it cannot
 *  be (the caller computes it). Regions: centre x, y (frame px), radius squared and its softening (frame px²), and a
 *  colour (0..255) each. */
export function liquidOnGpu(
  into: HTMLCanvasElement | OffscreenCanvas,
  g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  grid: LiquidGrid,
  bx: ArrayLike<number>,
  by: ArrayLike<number>,
  br: ArrayLike<number>,
  be: ArrayLike<number>,
  cR: ArrayLike<number>,
  cG: ArrayLike<number>,
  cB: ArrayLike<number>,
): boolean {
  if (off || bx.length > LIQUID_MAX) return false;
  if (field === undefined) field = make();
  const F = field;
  if (!F || F.gl.isContextLost()) return false;
  const { gl, u, canvas } = F,
    n = bx.length,
    k = 1 / grid.unit;
  if (canvas.width !== grid.w || canvas.height !== grid.h) {
    canvas.width = grid.w;
    canvas.height = grid.h;
  }
  gl.viewport(0, 0, grid.w, grid.h);
  // (the grid's corner: gl_FragCoord is a cell's centre, half a cell in from it)
  gl.uniform2f(u.origin, grid.x0 * k, grid.y0 * k);
  gl.uniform2f(u.step, grid.sx * k, grid.sy * k);
  gl.uniform1f(u.rows, grid.h);
  gl.uniform1i(u.count, n);
  const regions = new Float32Array(LIQUID_MAX * 4),
    colours = new Float32Array(LIQUID_MAX * 3);
  for (let i = 0; i < n; i++) {
    regions.set([bx[i] * k, by[i] * k, br[i] * k * k, be[i] * k * k], i * 4);
    colours.set([cR[i], cG[i], cB[i]], i * 3);
  }
  gl.uniform4fv(u.regions, regions);
  gl.uniform3fv(u.colours, colours);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (into.width !== grid.w || into.height !== grid.h) {
    into.width = grid.w;
    into.height = grid.h;
  }
  g.globalCompositeOperation = 'copy';
  g.drawImage(canvas, 0, 0);
  g.globalCompositeOperation = 'source-over';
  return true;
}
