// The cathedral (docs/SPACE.md): the building, its render chain, input, the room audio and the scene lyrics, put
// together in one closure so a second mount or a dispose leaves nothing behind. Everything it shows comes through
// bind.ts (the library, the song playing, its lyrics); the rooms that show the library (the nave, the wall of songs,
// the playlists) rebuild when it changes. The parts that stand on their own live beside it, typed: the palette,
// materials, canvases, geometry, furniture, walls and light in scene/; the song wall in scene/songWall.ts; the tint,
// the rooms in sight, the light looked into, the captions, the audio and the lyrics in the air in systems/; the
// passes in render/; the ways of seeing in rigs/.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import { InkPass, ShaftsPass, DreamPass, GlassPass, OneBlurBloomPass, programsAhead } from './render/passes';
import { RoomAudio, type SoundSource, type Feed } from './systems/audio';
import { SceneTint } from './systems/tint';
import { RoomCull, roomsInSight } from './systems/sight';
import { LightsInView } from './systems/glare';
import { CaptionBand } from './systems/captions';
import { AirLyrics, type AirSong } from './systems/lyrics';
import { bindTouch } from './systems/touch';
import { smooth, type Rig } from './rigs/rig';
import { ShotRig } from './rigs/shots';
import { WalkRig } from './rigs/walk';
import type { SpaceBind, SpaceNow, SpaceSource } from './bind';
import type { SpaceAlbum, SpacePlaylist } from './data';
import { navePage, navePages, NAVE_SLOTS, LIST_SLOTS } from './data';
import { CoverCache, CoverAtlas } from './covers';
import { ts } from './i18n';
import { tx } from '../../i18n';
import * as PL from './plan';
import { palette, roomAccents } from './scene/palette';
import { materialKit } from './scene/materials';
import { canvasKit } from './scene/canvases';
import { rnd } from './scene/hash';
import { archPts, box, rbox, cyl, extrude } from './scene/geometry';
import { buildKit } from './scene/build';
import { furnitureKit } from './scene/furniture';
import { wallKit, onArc, onFlat } from './scene/walls';
import { wallStars as makeWallStars } from './scene/stars';
import { Shafts, makeMotes } from './scene/light';
import { SongWall } from './scene/songWall';
import {
  wallShape,
  slab,
  wallPanels,
  doorTube,
  bendRound,
  alongRound,
  standFlat,
  floorShape,
  type Hole,
} from './shapes';
import AMBIENT from './ambient.ogg?url';
import { frameLoop, type FrameLoop } from '../../core/frames';

/** what is opened where you stand */
export interface SpaceShown {
  kind: 'album' | 'playlist' | 'song' | 'source';
  key: string;
  from?: string[];
}
declare global {
  interface Window {
    /** the space's test hooks (tests/space.cjs), set while a scene is up */
    __cad?: Record<string, unknown>;
  }
}
export interface SpaceUi {
  openSettings(section?: string): void;
  closeSettings(): void;
  /** the settings button: opens them, or closes them when they are open */ toggleSettings(): void;
  /** open what was clicked (an album, a playlist, a song, an online source) where you stand, or close it; a song
   *  opened from the wall plays on through `from` */
  show(d: SpaceShown | null): void;
  /** the graphics context was lost (a driver reset, memory): the shell builds the scene again */ lost(): void;
  /** what can be done with what the reticle is on, as a menu at (x, y) (the pointer is let out for it) */ menu(
    d: { kind: 'album' | 'playlist' | 'song'; key: string },
    x: number,
    y: number,
  ): void;
}
// Round things (a vase, a column, a stool) showed stripes of shadow across their curve: where the surface turns away from
// the sun, its own shadow map sampled itself in bands (acne). Their own shade there comes from the toon ramp anyway, so a
// cast shadow fades out over the last few degrees before the turn — a shadow cast on anything facing the sun at all
// (the floor, every wall that is lit) is left whole. Patched into three's shared chunk once.
function noTerminatorAcne() {
  const C = THREE.ShaderChunk as Record<string, string>,
    k = 'lights_fragment_begin',
    from =
      'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
  if (!C[k].includes(from)) return;
  C[k] = C[k].replace(
    from,
    'directLight.color *= ( directLight.visible && receiveShadow ) ? mix( 1.0, getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ), smoothstep( 0.0, 0.12, dot( geometryNormal, directLight.direction ) ) ) : 1.0;',
  );
}
export function createWorld(
  bind: SpaceBind,
  ui: SpaceUi,
): {
  /** settles once the first frame is drawn */
  drawn: Promise<void>;
  dispose(): void;
  takePointer(): void;
  closed(): void;
  pause(on: boolean): void;
} {
  const ac = new AbortController();
  let alive = true;
  let loop: FrameLoop | null = null;
  // (every listener is let go with the scene: the abort signal goes with each)
  type ListenOpts = boolean | AddEventListenerOptions | undefined;
  const opt = (o: ListenOpts): AddEventListenerOptions => ({
    ...(typeof o === 'object' ? o : { capture: !!o }),
    signal: ac.signal,
  });
  const onW = <K extends keyof WindowEventMap>(t: K, f: (e: WindowEventMap[K]) => void, o?: ListenOpts) =>
      window.addEventListener(t, f, opt(o)),
    onD = <K extends keyof DocumentEventMap>(t: K, f: (e: DocumentEventMap[K]) => void, o?: ListenOpts) =>
      document.addEventListener(t, f, opt(o));
  // (the shell's elements: SpaceShell renders every one of them before the scene is made)
  const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
  const V2 = THREE.Vector2,
    V3 = THREE.Vector3;
  const EYE = 1.7;

  /* ---------- settings: Cadenza's own (the space's fields, the picture-quality mode), followed as they change ---------- */
  let S = bind.prefs();
  const RM = () => S.motion === 'reduced';

  /* ---------- the library, through bind.ts: songs by title (the crossing), albums sixteen to a page (the nave), playlists ---------- */
  let LIB = bind.library(),
    SONGS = LIB.songs,
    navePg = 0,
    ALBUMS = navePage(LIB, 0),
    listPg = 0,
    PLAYLISTS = LIB.playlists.slice(0, LIST_SLOTS);
  let songById = new Map(SONGS.map((s, i) => [s.id, i]));
  const covers = new CoverCache(512, 48),
    thumbs = new CoverCache(256, 96),
    atlas = new CoverAtlas(128);
  // the song playing, read from bind once a frame
  let NOW: SpaceNow = bind.now(),
    nowId: string | null | undefined = undefined,
    nowGeneration: number | undefined,
    curLine = -1;

  /* ---------- palette: paper and shade make the space, ink makes the line, accents stay under 10% ---------- */
  const NIGHT = !!S.night;
  const C = palette(NIGHT);
  const ROOM_COL = roomAccents(C);

  /* ---------- renderer: no tone mapping, so a flat colour stays the colour it was chosen as ---------- */
  const canvas = $<HTMLCanvasElement>('world');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    logarithmicDepthBuffer: true,
  });
  renderer.toneMapping = THREE.NoToneMapping;
  // (a compile error is looked for only while developing, as three.js advises: each program's log is a question the page
  // waits on. The scene's programs are built in the background before its first frame — render/passes.ts programsAhead —
  // and the first frame used to wait on every link in turn; see docs/records/ROADMAP-4.0.md, section 3)
  renderer.debug.checkShaderErrors = !!import.meta.env.DEV;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // soft edges on every cast shadow
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(NIGHT ? '#151a2b' : C.wheat);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 160);

  /* ---------- light: a cool ambient paints the shade colour, one warm sun paints the light ---------- */
  // the one sun (at midnight, the moon): the shadows, every shaft of light through a window or a well and the patch it
  // lights on the floor all come from this one direction — no second, mirrored sun for the windows on the shaded side
  const SUN_DIR = new V3(0.42, 1, 0.18).normalize();
  const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b);
  const ambLight = new THREE.AmbientLight(NIGHT ? lin(0.5, 0.52, 0.66) : lin(0.72, 0.68, 0.64), Math.PI);
  scene.add(ambLight); // a little lower: the room was too bright
  // (at dusk a low warm sun; at midnight the moon: cool and faint)
  const sun = new THREE.DirectionalLight(NIGHT ? lin(0.16, 0.19, 0.27) : lin(0.38, 0.31, 0.2), Math.PI);
  sun.castShadow = true;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.09;
  noTerminatorAcne();
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(NIGHT ? lin(0.06, 0.07, 0.1) : lin(0.12, 0.11, 0.1), Math.PI);
  // (the sky's own light, from the side away from the sun: the shade of round things turns toward it, never a second sun)
  fill.position.set(-SUN_DIR.x, 0.75, -SUN_DIR.z);
  scene.add(fill); // no shadow: gives round things a second tone

  const { toon, flat, WASH_TOP, SC, SC_N, BAKED, baked, MAT, biasDepth, decal, WALL, wallMat } = materialKit(C, NIGHT);

  /* ---------- canvases: covers, text, glass compositions (scene/canvases.ts) ---------- */
  const { textTex, labelTex, lyricTex, titleTex, DUSK_COL, DUSK, BLOB } = canvasKit(C, () => air.face);
  const world = new THREE.Group();
  scene.add(world);
  const { noLine, mesh, soft, label } = buildKit(world, { flat, biasDepth });

  /* ---------- the plan (plan.ts): a round atrium open to the sky, a ring gallery round it, three rooms off the ring;
     every wall drawn flat and stood up or bent round (shapes.ts), every doorway round ---------- */
  const T = PL.T;
  const v3 = (p: PL.P2, y = 0) => new V3(p.x, y, p.z);
  const CROSS = { c: v3(PL.A), r: PL.ATRIUM.r, h: PL.ATRIUM.h };
  const LISTS = { c: v3(PL.centre('lists')), ...PL.ROOMS.lists };
  const SETS = { c: v3(PL.centre('settings')), ...PL.ROOMS.settings };
  const SANCT = { c: v3(PL.centre('listening')), ...PL.ROOMS.listening };
  // (where each round wall's flat drawing begins: a way with no doorway or window on it)
  const SEAM = 0.3;
  const MAT_CEIL = baked(C.ceil0, C.ceil1, 0, 12, { side: THREE.DoubleSide });
  {
    const b = PL.bounds(8),
      f = mesh(new THREE.PlaneGeometry(b.x1 - b.x0, b.z1 - b.z0), MAT.floor, world, false);
    f.rotation.x = -Math.PI / 2;
    f.position.set((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
  }
  // a round wall about c: its doorways and windows at compass ways
  /* ---------- the rims of doorways and round windows, drawn as lines of their own ----------
     The ink pass finds edges in the picture, a pixel or two apart; seen at a slant, a doorway's rim and the step to
     its lining are slivers thinner than a pixel and their outline broke into dashes or went. So each rim is also a
     line in the world, the same width on screen at any angle (widened in the vertex shader, like the ink's own width)
     and faded with distance as the ink is: on both faces of the wall, and where a passage's lining starts inside it. */
  /** each rim a run of points in the world */
  const RIMS: THREE.Vector3[][] = [];
  function rims(doors: number[], wins: Hole[], lined: boolean, place: (geo: THREE.BufferGeometry) => void) {
    const lines: number[][] = [],
      arc = (u: number, cy: number, r: number, z: number, a0: number, a1: number, n: number) => {
        const pts: number[] = [];
        for (let k = 0; k <= n; k++) {
          const a = a0 + ((a1 - a0) * k) / n;
          pts.push(u + r * Math.cos(a), cy + r * Math.sin(a), z);
        }
        return pts;
      },
      door = (u: number, r: number, z: number) => {
        const f = Math.asin(Math.min(1, PL.DOOR.cy / r));
        return arc(u, PL.DOOR.cy, r, z, Math.PI + f, -f, 48);
      };
    for (const u of doors) {
      lines.push(door(u, PL.DOOR.r, 0), door(u, PL.DOOR.r, T));
      if (lined) lines.push(door(u, PL.DOOR.r - 0.12, T / 2));
    }
    for (const w of wins)
      lines.push(arc(w.u, w.y, w.r, 0, 0, Math.PI * 2, 64), arc(w.u, w.y, w.r, T, 0, Math.PI * 2, 64));
    if (!lines.length) return;
    // (placed exactly as the wall is: one geometry, bent or stood up, then cut back into its lines)
    const all = lines.flat(),
      geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(all.length).fill(0), 3));
    place(geo);
    const P = geo.attributes.position;
    let i = 0;
    for (const l of lines) {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < l.length / 3; k++, i++) pts.push(new V3(P.getX(i), P.getY(i), P.getZ(i)));
      RIMS.push(pts);
    }
    geo.dispose();
  }
  const rimMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, // (which way a strip winds on screen depends on which way it runs)
    transparent: true,
    depthWrite: false,
    uniforms: { res: { value: new V2(1, 1) }, wpx: { value: 2 }, col: { value: new THREE.Color(C.ink) } },
    vertexShader: `#include <common>\n#include <logdepthbuf_pars_vertex>\nuniform vec2 res; uniform float wpx; attribute vec3 nb; attribute float side; varying float vD;
      void main(){ mat4 VP = projectionMatrix*viewMatrix*modelMatrix;
        // (lifted a little toward the eye, off the surfaces it lies on — the log depth ignores a polygon offset)
        vec3 w = (modelMatrix*vec4(position, 1.)).xyz, e = normalize(cameraPosition - w)*.025;
        vec4 a = projectionMatrix*viewMatrix*vec4(w + e, 1.), b = projectionMatrix*viewMatrix*vec4((modelMatrix*vec4(nb, 1.)).xyz + e, 1.);
        vec2 d = b.xy/max(b.w, 1e-3) - a.xy/max(a.w, 1e-3); d = length(d*res) > 1e-6 ? normalize(d*res) : vec2(1., 0.);
        a.xy += vec2(-d.y, d.x)*side*wpx/res*a.w; vD = a.w; gl_Position = a;\n#include <logdepthbuf_vertex>\n}`,
    fragmentShader: `#include <common>\n#include <logdepthbuf_pars_fragment>\nuniform vec3 col; varying float vD; void main(){\n#include <logdepthbuf_fragment>\n
      gl_FragColor = vec4(col, .92*(1. - smoothstep(14., 40., vD)*.85)); }`,
  });
  function buildRims() {
    const pos: number[] = [],
      nb: number[] = [],
      side: number[] = [],
      idx: number[] = [];
    let base = 0;
    for (const pts of RIMS) {
      pts.forEach((p, k) => {
        const q =
          pts[k + 1] ||
          p
            .clone()
            .multiplyScalar(2)
            .sub(pts[k - 1]);
        for (const sd of [-1, 1]) {
          pos.push(p.x, p.y, p.z);
          nb.push(q.x, q.y, q.z);
          side.push(sd);
        }
        if (k) idx.push(base - 2, base - 1, base, base - 1, base + 1, base);
        base += 2;
      });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('nb', new THREE.Float32BufferAttribute(nb, 3));
    g.setAttribute('side', new THREE.Float32BufferAttribute(side, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, rimMat);
    m.frustumCulled = false;
    m.renderOrder = 2;
    m.userData.noCull = true;
    world.add(m);
    noLine.push(m);
  }
  /** a round window in a round wall: at compass way th, its middle y high, r across */
  interface RoundWin {
    th: number;
    y: number;
    r: number;
    sun?: boolean;
    dusk?: boolean;
  }
  function roundWall(
    c: THREE.Vector3,
    r: number,
    h: number,
    doors: number[],
    wins: RoundWin[] = [],
    mat: THREE.Material = MAT.paper,
    lined = false,
  ) {
    const U = (th: number) => alongRound(th, r, SEAM),
      // (drawn in panels: a doorway's arc never joined to corners metres away — see wallPanels)
      g = wallPanels(
        Math.PI * 2 * r,
        h,
        doors.map(U),
        wins.map((w) => ({ u: U(w.th), y: w.y, r: w.r })),
        T,
        1.1,
      );
    bendRound(g, r, c.x, c.z, SEAM);
    rims(
      doors.map(U),
      wins.map((w) => ({ u: U(w.th), y: w.y, r: w.r })),
      lined,
      (geo: THREE.BufferGeometry) => bendRound(geo, r, c.x, c.z, SEAM),
    );
    const m = mesh(g, mat);
    // (what rays in the room test against instead: a plain cylinder of the wall's middle, a few hundred triangles — the
    // wall itself is tens of thousands, and placing one line of lyrics in the air casts hundreds of rays)
    const proxy = new THREE.Mesh(
      new THREE.CylinderGeometry(r + T / 2, r + T / 2, h, 96, 1, true),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    proxy.position.set(c.x, h / 2, c.z);
    proxy.updateMatrixWorld(true);
    m.userData.proxy = proxy;
    return m;
  }
  // a flat ring (or a disc with a round hole) under a ceiling
  function ringRoof(c: THREE.Vector3, r0: number, r1: number, y: number) {
    const s = new THREE.Shape();
    s.absarc(c.x, c.z, r1, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(c.x, c.z, r0, 0, Math.PI * 2, true);
    s.holes.push(hole);
    return mesh(floorShape(s, y), MAT_CEIL);
  }
  // the sky over every open roof: a dome far out, its colour from the horizon up
  const skyMat = baked(C.sky0, C.sky1, 0, 60, { side: THREE.BackSide, fog: false });
  skyMat.userData.sky = true;
  {
    const s = new THREE.Mesh(new THREE.SphereGeometry(110, 48, 24), skyMat);
    s.position.set(CROSS.c.x, 0, CROSS.c.z);
    world.add(s);
    noLine.push(s);
  }
  const domes: { c: THREE.Vector3; r: number; y: number }[] = [];
  const deg = Math.PI / 180;
  const RING_WINS: RoundWin[] = [
    { th: Math.PI, y: 2.85, r: 2.55 },
    { th: 22.5 * deg, y: 5.3, r: 0.8 },
    { th: 67.5 * deg, y: 5.3, r: 0.8 },
    { th: 112.5 * deg, y: 5.3, r: 0.8, sun: true },
    { th: 157.5 * deg, y: 5.3, r: 0.8, sun: true },
    { th: 256 * deg, y: 3.0, r: 0.85, dusk: true },
    { th: 284 * deg, y: 3.0, r: 0.85, dusk: true },
  ];
  // an open circle in a roof: a round shaft up through the roof's thickness, the far sky beyond it — seen through a
  // well, as the windows are seen through their walls, never a picture of sky laid just above the hole (its edge showed
  // as a circle)
  const skylight = (c: THREE.Vector3, r: number, y: number) => {
    const depth = r > 4 ? 2.4 : 1.2,
      shaft = mesh(new THREE.CylinderGeometry(r, r, depth, r > 4 ? 72 : 36, 1, true), MAT_CEIL);
    shaft.position.set(c.x, y + depth / 2, c.z);
    // (the shaft's rim on the roof, seen from inside the well: a ring as wide as the roof is thick)
    {
      const s = new THREE.Shape();
      s.absarc(c.x, c.z, r + 0.6, 0, Math.PI * 2, false);
      const hole = new THREE.Path();
      hole.absarc(c.x, c.z, r, 0, Math.PI * 2, true);
      s.holes.push(hole);
      mesh(floorShape(s, y + depth, false), MAT_CEIL);
    }
    domes.push({ c: c.clone(), r, y });
  };
  // far out in the sky: the sun (high, where the light through the windows and the wells comes from) — at midnight, the
  // moon — and, low in the west, a setting sun seen only through the ring's two western windows (dusk only)
  {
    // (one soft light: a bright core easing out into its glow, added onto the sky — never a solid disc laid over its own
    // glow, which showed as a darker circle in a bright ring, like a mask)
    const ORB = textTex(256, 256, (g, w, h) => {
      const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      r.addColorStop(0, 'rgba(255,255,255,1)');
      r.addColorStop(0.1, 'rgba(255,255,255,.95)');
      r.addColorStop(0.16, 'rgba(255,255,255,.45)');
      r.addColorStop(0.4, 'rgba(255,255,255,.12)');
      r.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = r;
      g.fillRect(0, 0, w, h);
    });
    const disc = (dir: THREE.Vector3, dist: number, col: THREE.ColorRepresentation, glowSize: number) => {
      const p = new V3(CROSS.c.x, 0, CROSS.c.z).addScaledVector(dir, dist),
        m = new THREE.Mesh(
          new THREE.PlaneGeometry(glowSize, glowSize),
          flat(col, {
            map: ORB,
            fog: false,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
      m.position.copy(p);
      m.lookAt(CROSS.c.x, p.y * 0.2, CROSS.c.z);
      world.add(m);
      noLine.push(m);
      return m;
    };
    const sun = SUN_DIR.clone();
    disc(sun, 96, NIGHT ? '#E9E6DA' : '#FFF4DE', NIGHT ? 26 : 40);
    if (!NIGHT) {
      const west = new V3(-1, Math.tan((4 * Math.PI) / 180), 0).normalize();
      disc(west, 96, '#FFB067', 70);
    }
    // far hills all round, two ranges in the haze: what the windows look out on (the sky alone gave them no distance)
    const RANGES: [number, number, number, string, number][] = [
      [72, 2.5, 7, NIGHT ? '#1C2340' : '#B8A7B4', 3.1],
      [94, 4, 11, NIGHT ? '#242C4C' : '#CDBDC4', 7.7],
    ];
    for (const [R, h0, hv, col, seed] of RANGES) {
      const N = 180,
        pos: number[] = [];
      const hAt = (a: number) =>
        h0 +
        hv *
          (0.5 +
            0.3 * Math.sin(a * 3 + seed) +
            0.15 * Math.sin(a * 7.3 + seed * 2) +
            0.08 * Math.sin(a * 17.1 + seed * 5));
      for (let k = 0; k < N; k++) {
        const a0 = (k / N) * Math.PI * 2,
          a1 = ((k + 1) / N) * Math.PI * 2,
          p = (a: number, y: number) => [CROSS.c.x + Math.sin(a) * R, y, CROSS.c.z - Math.cos(a) * R];
        pos.push(...p(a0, -3), ...p(a1, -3), ...p(a1, hAt(a1)), ...p(a0, -3), ...p(a1, hAt(a1)), ...p(a0, hAt(a0)));
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const m = new THREE.Mesh(g, flat(col, { fog: false, side: THREE.DoubleSide }));
      world.add(m);
      noLine.push(m);
    }
    if (NIGHT) {
      // (the night sky's stars, far out over the roof: what the wells and the windows look into)
      const pts: number[] = [];
      for (let k = 0; k < 500; k++) {
        const az = rnd(k * 1.31) * Math.PI * 2,
          el = 0.08 + rnd(k * 2.77) * 1.4,
          R = 100;
        pts.push(
          CROSS.c.x + Math.cos(el) * Math.sin(az) * R,
          Math.sin(el) * R,
          CROSS.c.z - Math.cos(el) * Math.cos(az) * R,
        );
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const st = new THREE.Points(
        g,
        new THREE.PointsMaterial({
          color: '#FFF6E2',
          size: 0.5,
          sizeAttenuation: true,
          fog: false,
          transparent: true,
          opacity: 0.85,
        }),
      );
      world.add(st);
      noLine.push(st);
    }
  }
  // the atrium: one round wall, a doorway each way, round windows between them onto the ring; open to the sky
  {
    const wins: RoundWin[] = [];
    for (let q = 1; q < 8; q += 2)
      for (const o of [-0.27, 0, 0.27]) wins.push({ th: (q * Math.PI) / 4 + o, y: 4.3, r: 0.95 });
    roundWall(CROSS.c, PL.ATRIUM.r, PL.ATRIUM.h, PL.ATRIUM_DOORS, wins, wallMat('atrium'));
    ringRoof(CROSS.c, PL.ATRIUM.oculus, PL.ATRIUM.r + T, PL.ATRIUM.h);
    skylight(CROSS.c, PL.ATRIUM.oculus, PL.ATRIUM.h);
  }
  // the ring: its outer wall (a doorway to each room, a great round window to the south), its low ceiling
  // (the great window to the south looks away from the sun; high over the albums, two windows face the sun and pour it
  // in, two more just let the sky in; low, either side of the studio's door, two look west at the setting sun)
  roundWall(CROSS.c, PL.RING.r1, PL.RING.h, PL.RING_DOORS, RING_WINS, wallMat('gallery'), true);
  ringRoof(CROSS.c, PL.ATRIUM.r + T / 2, PL.RING.r1 + T, PL.RING.h);
  // the rooms off the ring, each through a short round passage: only its lining, a little narrower than the doorways it
  // joins, from the middle of the ring's wall to the middle of the room's — the two ends cut to each wall's own curve.
  // (It was a block with the doorway through it, its ends inside both walls: its lining and theirs lay on each other and
  // flickered, and against a round room's wall its flat end's corners came through.)
  for (const id of ['lists', 'settings', 'listening'] as const) {
    const R: (typeof PL.ROOMS)[PL.SideRoom] = PL.ROOMS[id],
      P = (al: number, la: number) => v3(PL.at(R.th, al, la));
    {
      const ringMid = (la: number) => Math.sqrt((PL.RING.r1 + T / 2) ** 2 - la * la),
        alC = PL.ROOM_IN + (R.kind === 'rect' ? 0 : R.r),
        roomMid = (la: number) =>
          R.kind === 'rect' ? PL.ROOM_IN - T / 2 : alC - Math.sqrt(Math.max(0, (R.r + T / 2) ** 2 - la * la));
      const b0 = roomMid(0),
        g = doorTube(1);
      // (z 0 → the room's wall, 1 → the ring's: each end moved onto its wall's middle at its own distance across)
      const Pp = g.attributes.position;
      for (let i = 0; i < Pp.count; i++) {
        const x = Pp.getX(i),
          z = Pp.getZ(i);
        Pp.setZ(i, b0 - (z < 0.5 ? roomMid(x) : ringMid(x)));
      }
      Pp.needsUpdate = true;
      mesh(standFlat(g, P(b0, 0), P(b0, 1)), wallMat('gallery'));
    }
    const c = v3(PL.centre(id));
    if (R.kind === 'rect') {
      const n0 = PL.ROOM_IN,
        n1 = n0 + R.d,
        hw = R.w / 2,
        wall = (p0: THREE.Vector3, p1: THREE.Vector3, len: number, doors: number[]) => {
          rims(doors, [], true, (geo) => standFlat(geo, p0, p1));
          return mesh(standFlat(slab(wallShape(len, R.h, doors), T), p0, p1), wallMat(id));
        };
      // (each wall runs on past its corner by its thickness, so the corners are solid)
      wall(P(n0, -hw), P(n0, hw), R.w + T, [hw]);
      wall(P(n0, hw), P(n1, hw), R.d + T, []);
      wall(P(n1, hw), P(n1, -hw), R.w + T, []);
      wall(P(n1, -hw), P(n0, -hw), R.d + T, []);
      const cs = new THREE.Shape(
        [P(n0 - T, -hw - T), P(n1 + T, -hw - T), P(n1 + T, hw + T), P(n0 - T, hw + T)].map((p) => new V2(p.x, p.z)),
      );
      const hole = new THREE.Path();
      hole.absarc(c.x, c.z, 1.6, 0, Math.PI * 2, true);
      cs.holes.push(hole);
      mesh(floorShape(cs, R.h), MAT_CEIL);
    } else {
      roundWall(c, R.r, R.h, [PL.norm(R.th + Math.PI)], [], wallMat(id), true);
      ringRoof(c, 1.6, R.r + T, R.h);
    }
    skylight(c, 1.6, R.h);
  }
  const albumSlots = PL.ALBUM_SLOTS.map((s) => ({ x: s.x, z: s.z, ry: s.ry, side: 1 }));

  /* ---------- furniture, vases and their branches, rugs and ornaments (scene/furniture.ts) ---------- */
  const {
    leafGeo,
    leafMats,
    sofas,
    blob,
    furniture,
    sofa,
    armchair,
    ringSofa,
    table,
    VASES,
    swaying,
    vase,
    rugRound,
    ornament,
  } = furnitureKit(world, C, { MAT, toon, decal }, { mesh, soft }, { BLOB });

  // a point in a room off the ring, in its own frame: `al` out from the atrium's centre, `la` to the right
  const inRoom = (id: PL.SideRoom, al: number, la = 0) => PL.at(PL.ROOMS[id].th, al, la);
  // the ring: a single chair in each quarter by the atrium wall, turned to the albums, a vase either side of it
  [MAT.clay, MAT.olive, MAT.mist, MAT.kraft].forEach((m, k) => {
    const th = ((2 * k + 1) * Math.PI) / 4,
      p = PL.at(th, PL.RING.r0 + 1.4);
    armchair(m, p.x, p.z, Math.PI - th);
    for (const s of [-1, 1]) {
      const q = PL.at(th + s * 0.17, PL.RING.r0 + 0.9);
      vase(k % 3, s < 0 ? MAT.ivory : MAT.kraft, q.x, q.z, 0, 2 + (k % 2), 0.8);
    }
  });
  // either side of the great window to the south: an ornament on the floor
  {
    const a = PL.at(Math.PI - 0.16, PL.RING.r1 - 1.3),
      b = PL.at(Math.PI + 0.16, PL.RING.r1 - 1.3);
    ornament('sphereCube', a.x, a.z, 0.3, MAT.kraft, MAT.clay);
    ornament('halfArch', b.x, b.z, -0.4, MAT.mist);
    // the viewing window: a long seat square to it, a few steps back, facing out (sit, and look at the hills)
    const c = PL.at(Math.PI, PL.RING.r1 - 2.7);
    sofa(2.8, MAT.kraft, c.x, c.z, 0);
  }
  // the atrium: a shallow round pool at the centre with the sky in it, a ring sofa round its rim, ornaments by the
  // doorways
  rugRound(CROSS.c.x, CROSS.c.z, [
    [3.6, MAT.oat],
    [3.05, MAT.ivory],
    [2.15, toon('#AFC6D0')],
    [1.2, toon('#BFD3DB')],
  ]);
  ringSofa(CROSS.c.x, CROSS.c.z, 2.45);
  for (const [a, m] of [
    [Math.PI / 4, MAT.clay],
    [(Math.PI * 5) / 4, MAT.mist],
  ] as const) {
    const dx = -Math.sin(a),
      dz = -Math.cos(a);
    sofa(2.6, m, CROSS.c.x + dx * 5.6, CROSS.c.z + dz * 5.6, Math.atan2(dx, dz));
  }
  table(CROSS.c.x - Math.sin((Math.PI * 3) / 4) * 5.4, CROSS.c.z - Math.cos((Math.PI * 3) / 4) * 5.4);
  // a single chair turned to the middle: sit and watch the pool and the light coming down the well
  {
    const a = (Math.PI * 7) / 4,
      dx = -Math.sin(a),
      dz = -Math.cos(a);
    armchair(MAT.olive, CROSS.c.x + dx * 6.2, CROSS.c.z + dz * 6.2, Math.atan2(-dx, -dz));
  }
  vase(
    1,
    MAT.ivory,
    CROSS.c.x - Math.sin((Math.PI * 3) / 4) * 5.4,
    CROSS.c.z - Math.cos((Math.PI * 3) / 4) * 5.4,
    0.6,
    2,
    0.55,
  );
  const ripples = [0, 1, 2].map((k) => {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(0.97, 1, 96),
      flat(C.ivory, { transparent: true, opacity: 0, depthWrite: false }),
    );
    biasDepth(m.material, 9);
    m.rotation.x = -Math.PI / 2;
    m.position.set(CROSS.c.x, 0.004, CROSS.c.z);
    m.renderOrder = 2;
    world.add(m);
    noLine.push(m);
    return m;
  });
  // the beat rings: the light under the dome sends a ring across the floor on every event of the rhythm, as the effect
  // lyrics' beat rings do (the same events, weights and travel: bigger on downbeats, warmer and wider on strong accents)
  const RINGS = Array.from({ length: 8 }, () => new THREE.Vector4());
  const beatFloor = (() => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(28, 28),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          R: { value: RINGS },
          n: { value: 0 },
          col: { value: new THREE.Color(C.clay) },
          hot: { value: new THREE.Color(C.apricot) },
          glow: { value: 0 },
        },
        vertexShader: `#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.);\n#include <logdepthbuf_vertex>\n}`,
        fragmentShader: `#include <common>\n#include <logdepthbuf_pars_fragment>\nuniform vec4 R[8]; uniform int n; uniform vec3 col, hot; uniform float glow; varying vec2 vP;
        void main(){\n#include <logdepthbuf_fragment>\n gl_FragDepth -= 1.8e-4; float d = length(vP); vec3 c = vec3(0.); float a = 0.;
          for (int i = 0; i < 8; i++) { if (i >= n) break; vec4 r = R[i]; float x = d - r.x, w = r.y, k = r.z;
            // a wide faint falloff, a tighter glow and a fine core, as the effect lyrics' rings are drawn
            float v = .16*exp(-x*x/(w*w*30.)) + .34*exp(-x*x/(w*w*4.)) + .75*exp(-x*x/(w*w*.35)); vec3 cc = mix(col, hot, r.w*.6); c += cc*v*k; a += v*k; }
          // the light's own swell on a strong beat
          a += glow * .5 * exp(-d*d/5.); c += mix(col, hot, .7) * glow * .5 * exp(-d*d/5.);
          a = clamp(a, 0., .9); gl_FragColor = vec4(c / max(a, .001), a); }`,
      }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(CROSS.c.x, 0.006, CROSS.c.z);
    m.renderOrder = 2;
    world.add(m);
    noLine.push(m);
    return m;
  })();
  // (no pools of light laid straight under the wells any more: each well's light lands where the sun puts it — see
  // buildBeams — and a second, centred pool beating with the music made two patches of light under every skylight)
  const focusLight = new THREE.PointLight(lin(1, 0.86, 0.62), 9, 9, 1.4);
  focusLight.position.set(CROSS.c.x, 0.9, CROSS.c.z);
  scene.add(focusLight);
  for (let k = 0; k < 9; k++) {
    const a = rnd(k * 3.1) * Math.PI * 2,
      r = 3.5 + rnd(k * 7.7) * 1.4,
      x = CROSS.c.x + Math.cos(a) * r,
      z = CROSS.c.z + Math.sin(a) * r,
      lf = mesh(leafGeo, decal(leafMats[k % leafMats.length], 4), world, false);
    lf.rotation.set(-Math.PI / 2, 0, rnd(k) * 6.3);
    lf.scale.setScalar(0.9 + rnd(k * 2) * 0.6);
    lf.position.set(x, 0.004, z);
    soft(world, BLOB, 0.3, 0.3, x + 0.03, 0.005, z, -Math.PI / 2, 0, 0.22, false);
  }
  {
    const p = mesh(new THREE.PlaneGeometry(0.42, 0.58), decal(MAT.ivory, 5), world, false);
    p.rotation.set(-Math.PI / 2, 0, 0.5);
    p.position.set(CROSS.c.x + 3.3, 0.005, CROSS.c.z + 2.1);
    const q = mesh(new THREE.PlaneGeometry(0.42, 0.58), decal(MAT.ivory, 6), world, false);
    q.rotation.set(-Math.PI / 2, 0, 0.9);
    q.position.set(CROSS.c.x + 3.45, 0.006, CROSS.c.z + 2.25);
    soft(world, BLOB, 1.2, 1.2, CROSS.c.x + 3.4, 0.005, CROSS.c.z + 2.2, -Math.PI / 2, 0, 0.3, false);
  }
  // ornaments flank the two doors on the main axis, just inside the room, out of the song wall's way
  (
    [
      ['ring', MAT.clay, Math.PI - 0.3],
      ['discs', MAT.olive, Math.PI + 0.3, MAT.ivory],
      ['quarter', MAT.mist, -0.3],
      ['sphereCube', MAT.ivory, 0.3, MAT.kraft],
    ] as const
  ).forEach(([k, m1, a, m2]) =>
    ornament(k, CROSS.c.x - Math.sin(a) * 12.2, CROSS.c.z - Math.cos(a) * 12.2, a + Math.PI, m1, m2),
  );
  // the collection room: a reading corner under its skylight
  {
    const r = inRoom('lists', PL.ROOM_IN + 5, 1.6);
    rugRound(r.x, r.z, [
      [2.8, MAT.mist],
      [2.2, MAT.oat],
    ]);
    const ch = inRoom('lists', PL.ROOM_IN + 4.2, 2.8),
      tb = inRoom('lists', PL.ROOM_IN + 5, 1.6);
    armchair(MAT.mist, ch.x, ch.z, Math.PI * 0.75);
    table(tb.x, tb.z);
    vase(0, MAT.clay, tb.x, tb.z, 0.6, 2, 0.55);
    const v = inRoom('lists', PL.ROOM_IN + 1.2, -5.2),
      o = inRoom('lists', PL.ROOM_IN + 1.2, 5.2);
    vase(1, MAT.ivory, v.x, v.z, 0, 3);
    ornament('cone', o.x, o.z, 0, MAT.kraft);
  }
  // the studio: a rug inside the arc of plinths, a vase and an ornament by the door
  {
    const r = inRoom('settings', PL.ROOM_IN + 5.6);
    rugRound(r.x, r.z, [
      [2.6, MAT.kraft],
      [2.0, MAT.oat],
    ]);
    const v = inRoom('settings', PL.ROOM_IN + 1.2, -5.2),
      o = inRoom('settings', PL.ROOM_IN + 1.2, 5.2);
    vase(2, MAT.olive, v.x, v.z, 0, 3, 1.1);
    ornament('halfArch', o.x, o.z, 1.2, MAT.clay);
  }
  // the listening room: a round sunken floor and, in its middle, one long sofa square to the front — the way the sound
  // field faces (its centre sculpture straight ahead, the two surrounds behind the shoulders) — a low table before it
  // and a single chair either side, turned in a little: a living room, not a stage
  {
    const c = SANCT.c,
      th = PL.ROOMS.listening.th,
      f = { x: Math.sin(th), z: -Math.cos(th) },
      at = (fwd: number, side: number) => ({ x: c.x + f.x * fwd - f.z * side, z: c.z + f.z * fwd + f.x * side });
    rugRound(c.x, c.z, [
      [4.7, MAT.oat],
      [4.4, MAT.clay],
      [3.9, MAT.ivory],
    ]);
    {
      const p = at(-0.9, 0);
      sofa(3.4, MAT.olive, p.x, p.z, Math.atan2(f.x, f.z));
    }
    for (const [side, m] of [
      [-1, MAT.mist],
      [1, MAT.kraft],
    ] as const) {
      const p = at(0.5, side * 2.9),
        // (facing across the sofa's front, turned a little toward the front of the room)
        a = Math.atan2(c.x + f.x * 1.6 - p.x, c.z + f.z * 1.6 - p.z);
      armchair(m, p.x, p.z, a);
    }
    {
      const p = at(0.8, 0);
      table(p.x, p.z);
    }
    // (between the sound field's sculptures)
    for (const [a, k] of [
      [1.25, 0],
      [-1.5, 2],
    ]) {
      const x = c.x + Math.sin(a + Math.PI / 2) * 5.8,
        z = c.z - Math.cos(a + Math.PI / 2) * 5.8;
      vase(k, MAT.kraft, x, z, 0, 3, 1.15);
    }
  }

  /* ---------- on the walls: sconces that glow (and swell with the beat), hangings, prints and shelves, so no wall is bare ---------- */
  // (what hangs on the walls, and where: scene/walls.ts)
  const { sconce, sconceTick, print, shelf } = wallKit(
    world,
    { MAT, flat, SC, SC_N },
    { mesh, noLine },
    { textTex },
    VASES[0],
  );
  // the ring: a sconce between every two albums, and either side of each doorway
  for (let q = 1; q < 8; q += 2)
    for (const o of [-15, 0, 15]) sconce(onArc(CROSS.c, PL.RING.r1, (q * Math.PI) / 4 + (o * Math.PI) / 180, 3.2));
  // the atrium: sconces high on its wall, above the songs, between the round windows
  for (let q = 1; q < 8; q += 2)
    for (const o of [-0.135, 0.135]) sconce(onArc(CROSS.c, PL.ATRIUM.r, (q * Math.PI) / 4 + o, 7.4));
  // the rooms: sconces on their walls; prints and shelves on the free ones
  // (in the collection room clear of the playlists' arches: two on each side wall, near its ends)
  for (const w of ['left', 'right'] as const) for (const a of [-4.3, 4.3]) sconce(onFlat('lists', w, a, 3.3));
  for (const w of ['left', 'right'] as const) for (const a of [-2.6, 2.6]) sconce(onFlat('settings', w, a, 3.3));
  for (const a of [-4.6, 4.6]) sconce(onFlat('settings', 'far', a, 3.3));
  // (the listening room's round wall: never on the far side, where the song's picture is, nor by the doorway)
  for (const a of [-135, -90, -45, 45, 90, 135])
    sconce(onArc(SANCT.c, SANCT.r, PL.ROOMS.listening.th + (a * Math.PI) / 180, 3.3));
  print(onFlat('settings', 'left', 0, 2.5), 1.5, 1.2, [C.kraft, C.clay, C.olive], 11);
  print(onFlat('settings', 'right', 0, 2.5), 1.5, 1.2, [C.olive, C.mist, C.clay], 13);
  {
    const back = PL.ROOMS.listening.th + Math.PI;
    print(onArc(SANCT.c, SANCT.r, back + 0.45, 2.7), 1.3, 1.7, [C.clay, C.olive, C.mist, C.kraft], 3);
    print(onArc(SANCT.c, SANCT.r, back - 0.45, 2.7), 1.3, 1.7, [C.mist, C.kraft, C.clay, C.olive], 7);
    shelf(onArc(SANCT.c, SANCT.r, back + 1.35, 1.5), 1.9, 2);
    shelf(onArc(SANCT.c, SANCT.r, back - 1.35, 1.5), 1.9, 5);
  }

  // midnight: small stars on the walls (scene/stars.ts)
  let wallStars: ReturnType<typeof makeWallStars> | null = null;
  if (NIGHT) {
    wallStars = makeWallStars(CROSS.c, SANCT.c, RING_WINS);
    scene.add(wallStars);
    noLine.push(wallStars);
  }

  /* ---------- baked occlusion: walls meet the floor in a soft shade; small things sit in their own ---------- */
  // wall-to-floor shade from the true distance to the nearest wall, one map for the whole floor: corners come out round, never as triangles
  // (each wall segment shades only the floor within a couple of metres of it: the map is filled segment by segment)
  {
    const B = PL.bounds(8),
      W = B.x1 - B.x0,
      H = B.z1 - B.z0,
      X0 = B.x0,
      Z0 = B.z1,
      RES = 0.15,
      nx = Math.round(W / RES),
      nz = Math.round(H / RES),
      REACH = 2.6;
    const dist = new Float32Array(nx * nz).fill(1e9);
    for (const [ax, az, bx, bz] of PL.wallSegments(Math.PI / 64)) {
      const vx = bx - ax,
        vz = bz - az,
        L2 = vx * vx + vz * vz || 1e-9,
        i0 = Math.max(0, Math.floor((Math.min(ax, bx) - REACH - X0) / RES)),
        i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + REACH - X0) / RES)),
        j0 = Math.max(0, Math.floor((Z0 - Math.max(az, bz) - REACH) / RES)),
        j1 = Math.min(nz - 1, Math.ceil((Z0 - Math.min(az, bz) + REACH) / RES));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = X0 + (i + 0.5) * RES,
            z = Z0 - (j + 0.5) * RES,
            t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L2)),
            dx = x - ax - vx * t,
            dz = z - az - vz * t,
            q = dx * dx + dz * dz,
            o = j * nx + i;
          if (q < dist[o]) dist[o] = q;
        }
    }
    const data = new Uint8Array(nx * nz * 4);
    for (let o = 0; o < nx * nz; o++) {
      const v = Math.round(255 * (1 - 0.3 * Math.exp(-Math.sqrt(dist[o]) / 0.55)));
      data[o * 4] = data[o * 4 + 1] = data[o * 4 + 2] = v;
      data[o * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, nx, nz);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    MAT.floor.onBeforeCompile = (sh) => {
      sh.uniforms.aoFloor = { value: tex };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFloor;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvec4 fw = modelMatrix * vec4(transformed, 1.); vFloor = vec2((fw.x - (' +
            X0.toFixed(3) +
            ')) / ' +
            W.toFixed(3) +
            ', (' +
            Z0.toFixed(3) +
            ' - fw.z) / ' +
            H.toFixed(3) +
            ');',
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFloor; uniform sampler2D aoFloor;')
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\ndiffuseColor.rgb *= texture2D(aoFloor, vFloor).r;',
        );
    };
    MAT.floor.customProgramCacheKey = () => 'floorAO';
  }
  // albums in the nave
  /* ---------- albums in the gallery: one even row, thin ink frames ---------- */
  let renderErrors = 0;
  // the line's captions under the room (systems/captions.ts)
  const captions = new CaptionBand(() => $('subs'), bind);
  // (tests: a song without the player; a steady beat without an analysis)
  let fakeNow: (SpaceNow & { t0: number; rate?: number }) | null = null,
    fakeBeats: { bl: number } | null = null,
    paused = false,
    barW = '';
  let shadowDirty = true; // the shadow map is redrawn only when something that casts a shadow has changed
  const isMesh = (o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, THREE.Material> =>
    (o as THREE.Mesh).isMesh === true;
  /** what the pointer can pick (its userData says what it is) */
  const pickables: THREE.Object3D[] = [];
  interface AlbumFrame {
    g: THREE.Group;
    art: THREE.Mesh;
    pl: THREE.Mesh;
    s: { x: number; z: number; ry: number };
  }
  const albumMeshes: AlbumFrame[] = [];
  const unpick = (objs: THREE.Object3D[]) => {
    for (const o of objs) {
      const k = pickables.indexOf(o);
      if (k >= 0) pickables.splice(k, 1);
    }
  };
  // a room's part rebuilt: its geometry is its own; materials only when made for it (the shared MAT ones stay), their
  // textures only when drawn for it (covers belong to the cover caches)
  const freeGroup = (g: THREE.Object3D) => {
    g.parent?.remove(g);
    g.traverse((o) => {
      if (!isMesh(o)) return;
      o.geometry.dispose();
      const k = noLine.indexOf(o);
      if (k >= 0) noLine.splice(k, 1);
      const m = o.material as THREE.MeshBasicMaterial;
      if (m.userData.own) {
        if (m.userData.ownMap) m.map?.dispose();
        m.dispose();
      }
    });
  };
  /** a mesh whose material (and, with `map`, its texture) is its own: let go with it */
  const own = <T extends THREE.Mesh<THREE.BufferGeometry, THREE.Material>>(m: T, map = false) => {
    m.material.userData.own = true;
    m.material.userData.ownMap = map;
    return m;
  };
  const albumSub = (a: SpaceAlbum) => [a.artist, a.year].filter(Boolean).join(', ');
  function buildNave() {
    shadowDirty = true;
    albumMeshes.forEach((m) => {
      unpick([m.art]);
      freeGroup(m.g);
    });
    albumMeshes.length = 0;
    albumSlots.forEach((s, i) => {
      const a = ALBUMS[i];
      if (!a) return;
      const g = new THREE.Group();
      g.position.set(s.x, EYE + 0.45, s.z);
      g.rotation.y = s.ry;
      world.add(g);
      mesh(box(2.1, 2.1, 0.06), MAT.ink, g).position.z = 0.03;
      // (the mount's back inside the frame's, not on the same plane: seen from behind as a page turns, the two backs
      // fought over the same depth and flickered — 2026-12-08)
      mesh(box(1.98, 1.98, 0.05), MAT.ivory, g).position.z = 0.045;
      const art = new THREE.Mesh(
        new THREE.PlaneGeometry(1.6, 1.6),
        flat('#fff', { map: thumbs.get(bind.cover(a.cover), a.key) }),
      );
      own(art);
      art.position.z = 0.075;
      g.add(art);
      const pl = own(label(g, labelTex(a.title, albumSub(a)), 1.6, 0.44, 0, -1.4, 0.02), true);
      art.userData = { kind: 'album', i };
      pickables.push(art);
      albumMeshes.push({ g, art, pl, s });
    });
  }
  // a page turned: each frame swings in about its upright axis, one after another along the wall — stood out from the
  // wall by as much as its turned half would reach behind it, so no part of it passes through the wall (that crossing
  // drew ink lines that came and went, 2026-12-08)
  /** half a frame's width (m), what its edge reaches behind its middle when it is turned a quarter */
  const FLIP_REACH = 1.08;
  const flips: { o: THREE.Object3D; base: number; at: THREE.Vector3; from: number; t0: number }[] = [];
  function flipIn(objs: THREE.Object3D[], dir: number) {
    const t0 = performance.now();
    objs.forEach((o, k) => {
      flips.push({
        o,
        base: o.rotation.y,
        at: o.position.clone(),
        from: (dir >= 0 ? 1 : -1) * Math.PI * 0.5,
        t0: t0 + k * 45,
      });
      flipPose(flips[flips.length - 1], 0);
    });
  }
  function flipPose(f: (typeof flips)[number], e: number) {
    const a = f.from * (1 - e),
      out = FLIP_REACH * Math.abs(Math.sin(a));
    f.o.rotation.y = f.base + a;
    // (out along the wall's normal: the frame's own +z as it hangs)
    f.o.position.set(f.at.x + Math.sin(f.base) * out, f.at.y, f.at.z + Math.cos(f.base) * out);
  }
  function flipStep(now: number) {
    for (let k = flips.length - 1; k >= 0; k--) {
      const f = flips[k],
        u = Math.max(0, Math.min(1, (now - f.t0) / 420)),
        e = 1 - Math.pow(1 - u, 3);
      flipPose(f, e);
      if (u >= 1) flips.splice(k, 1);
    }
  }
  function setNavePage(pg: number) {
    const n = navePages(LIB),
      dir = Math.sign(pg - navePg) || 1;
    pg = ((pg % n) + n) % n;
    if (pg === navePg && albumMeshes.length) return;
    navePg = pg;
    ALBUMS = navePage(LIB, pg);
    buildNave();
    if (!RM())
      flipIn(
        albumMeshes.map((m) => m.g),
        dir,
      );
  }
  buildNave();
  sofas.forEach((s) =>
    s.g.traverse((o) => {
      if (isMesh(o)) pickables.push(o);
    }),
  );

  /* ---------- the wall of all songs: covers ride a fixed rail; size never changes, only opacity (scene/songWall.ts) ---------- */
  const wall = new SongWall({
    world,
    camera,
    bind,
    C,
    atlas,
    centre: CROSS.c,
    eye: EYE,
    noLine,
    pickables,
    unpick,
    flat,
    textTex,
    reducedMotion: RM,
  });
  wall.build(SONGS);

  /* ---------- north chapel: one large playlist arch faces the door, the rest are smaller ---------- */
  const listMeshes: { grp: THREE.Group; plq: THREE.Mesh; im: THREE.Mesh; panel: number }[] = [];
  // a playlist's collage is its first four songs' covers
  const collageOf = (pl: SpacePlaylist) =>
    thumbs.collage(
      pl.ids
        .slice(0, 4)
        .map((id) => SONGS[songById.get(id) ?? -1])
        .filter(Boolean)
        .map((sg) => ({ url: bind.cover(sg.cover), key: sg.albumKey || sg.id })),
      pl.id,
    );
  function buildLists() {
    shadowDirty = true;
    listMeshes.forEach((L) => {
      unpick([L.im]);
      freeGroup(L.grp);
    });
    listMeshes.length = 0;
    // the large one on the far wall facing the door, two either side of it, two on each side wall
    const spots = [
      onFlat('lists', 'far', 0, 0, 0.02),
      onFlat('lists', 'far', -3.9, 0, 0.02),
      onFlat('lists', 'far', 3.9, 0, 0.02),
      onFlat('lists', 'left', 2.3, 0, 0.02),
      onFlat('lists', 'right', 2.3, 0, 0.02),
      onFlat('lists', 'left', -2.3, 0, 0.02),
      onFlat('lists', 'right', -2.3, 0, 0.02),
    ];
    spots.forEach((w, k) => {
      const pl = PLAYLISTS[k];
      if (!pl) return;
      const big = k === 0,
        aw = big ? 3.8 : 2.5,
        ah = big ? 5.4 : 3.7,
        art = big ? 2.5 : 1.6;
      const grp = new THREE.Group();
      grp.position.set(w.x, 0, w.z);
      grp.rotation.y = w.ry;
      world.add(grp);
      mesh(
        extrude(new THREE.Shape(archPts(aw, ah)), 0.08),
        big ? MAT.mist : k % 2 ? listTone[0] : listTone[1],
        grp,
      ).position.y = 0.35;
      const im = own(new THREE.Mesh(new THREE.PlaneGeometry(art, art), flat('#fff', { map: collageOf(pl) })));
      im.position.set(0, 0.35 + ah * 0.5, 0.1);
      grp.add(im);
      mesh(box(art + 0.1, art + 0.1, 0.04), MAT.ink, grp).position.set(0, 0.35 + ah * 0.5, 0.07);
      const plq = own(
        label(
          grp,
          labelTex(pl.name, pl.note),
          big ? 2.2 : 1.7,
          big ? 0.6 : 0.46,
          0,
          0.35 + ah * 0.5 - art / 2 - 0.5,
          0.1,
        ),
        true,
      );
      im.userData = { kind: 'playlist', i: k };
      pickables.push(im);
      listMeshes.push({ grp, plq, im, panel: k });
    });
  }
  const listTone = [toon('#B2C0CF'), toon('#C9D2DA')];
  const listPages = () => Math.max(1, Math.ceil(LIB.playlists.length / LIST_SLOTS));
  function setListPage(pg: number) {
    const n = listPages(),
      dir = Math.sign(pg - listPg) || 1;
    pg = ((pg % n) + n) % n;
    if (pg === listPg && listMeshes.length) return;
    listPg = pg;
    PLAYLISTS = LIB.playlists.slice(pg * LIST_SLOTS, (pg + 1) * LIST_SLOTS);
    buildLists();
    if (!RM())
      flipIn(
        listMeshes.map((L) => L.im),
        dir,
      );
  }
  buildLists();

  /* ---------- south chapel: each kind of setting is a small geometric sculpture on a plinth ---------- */
  type SectionKey = 'look' | 'light' | 'motion' | 'lyrics' | 'audio';
  const SECTIONS: [SectionKey, string, string][] = [
    ['look', ts('g.look'), 'Appearance'],
    ['light', ts('g.light'), 'Light & Picture'],
    ['motion', ts('g.guide'), 'Moving around'],
    ['lyrics', ts('g.lyrics'), 'Lyrics'],
    ['audio', ts('g.audio'), 'Sound · Hi-Fi'],
  ];
  // which part of the settings page each sculpture opens
  const SECTION_OF: Record<SectionKey, string> = {
    look: 'look',
    light: 'light',
    motion: 'guide',
    lyrics: 'lyrics',
    audio: 'audio',
  };
  function sculpture(key: SectionKey) {
    const g = new THREE.Group();
    if (key === 'look')
      (
        [
          [C.clay, -0.22, 0],
          [C.olive, 0.2, 0.08],
          [C.mist, 0, 0.34],
        ] as const
      ).forEach(([c, x, y], i) => {
        const d = mesh(cyl(0.3, 0.3, 0.06, 40), toon(c), g);
        d.rotation.x = Math.PI / 2;
        d.position.set(x, 0.45 + y, i * 0.07);
      });
    if (key === 'light') {
      const d = mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.08, 40, 1, false, -Math.PI / 2, Math.PI), MAT.kraft, g);
      d.rotation.x = Math.PI / 2;
      d.position.y = 0.1;
      for (let k = 0; k < 5; k++) {
        const a = ((k + 0.5) / 5) * Math.PI,
          r = mesh(box(0.04, 0.3, 0.04), MAT.ink, g);
        r.position.set(Math.cos(a) * 0.62, 0.1 + Math.sin(a) * 0.62, 0);
        r.rotation.z = a - Math.PI / 2;
      }
    }
    if (key === 'motion')
      (
        [
          [C.clay, 0],
          [C.mist, 0.2],
        ] as const
      ).forEach(([c, x], i) => {
        const t = mesh(new THREE.TorusGeometry(0.38 - i * 0.1, 0.05, 10, 40, Math.PI), toon(c), g);
        t.position.set(x - 0.1, 0.1, i * 0.1);
      });
    if (key === 'lyrics')
      (
        [
          [0.9, C.ink],
          [0.6, C.clay],
          [0.75, C.ink],
        ] as const
      ).forEach(([w, c], i) =>
        mesh(box(w, 0.12, 0.12), c === C.ink ? MAT.ink : toon(c), g).position.set((w - 0.9) / 2, 0.15 + i * 0.26, 0),
      );
    if (key === 'audio')
      [0.18, 0.32, 0.46].forEach((r, i) => {
        const t = mesh(new THREE.TorusGeometry(r, 0.04, 10, 48), i === 1 ? MAT.olive : MAT.ink, g);
        t.position.y = 0.55;
      });
    return g;
  }
  const stations: { key: SectionKey; grp: THREE.Group; sc: THREE.Group; title: ReturnType<typeof label> }[] = [];
  // five plinths on an arc in the middle of the chapel, all turned to the door
  SECTIONS.forEach(([key, zh, en], k) => {
    // (in the room's own frame: out from the atrium is deeper in, the arc bulging away from the door)
    const th = (k - 2) * 0.52,
      R = 2.7,
      mid = PL.ROOM_IN + PL.ROOMS.settings.d / 2,
      p = inRoom('settings', mid + 0.6 + Math.cos(th) * R, Math.sin(th) * R),
      door = inRoom('settings', mid - 3.4),
      x = p.x,
      z = p.z;
    const grp = new THREE.Group();
    grp.position.set(x, 0, z);
    grp.rotation.y = Math.atan2(door.x - x, door.z - z);
    world.add(grp); // each turned to where you stand coming in
    mesh(cyl(0.5, 0.5, 1.0, 40), MAT.ivory, grp).position.y = 0.5;
    blob(x, z, 1.5, 1.5);
    const sc = sculpture(key);
    sc.position.y = 1.0;
    grp.add(sc);
    const title = label(grp, titleTex(zh, en), 1.7, 0.44, 0, 2.55, 0);
    grp.traverse((o) => {
      if (isMesh(o) && !noLine.includes(o)) {
        o.userData = { kind: 'setting', key };
        pickables.push(o);
      }
    });
    stations.push({ key, grp, sc, title });
  });

  /* ---------- the online sources (docs/records/ONLINE.md section 7, 4.0.0-alpha.36): a record stand for each source
     turned on, in a row before the great window to the south (far records, the window's view); and a card for each on
     a small desk in the studio. Either opens the source where you stand (SpaceOnline.tsx): connecting it, its account,
     a search, its playlists. Built again when the sources or their accounts change. ---------- */
  let SOURCES = bind.sources();
  const sourceParts: THREE.Group[] = [],
    /** where each stand and card stands (`source:id`, `card:id`): an opened source closes when you walk away from it */
    sourceAt = new Map<string, THREE.Vector3>();
  /** how far apart the stands are, round the window (radians), and how far in from the outer wall (metres): behind the
   *  window's long seat (2.7 m in), on the atrium's side, so the window stays clear — 4.0.0-alpha.37, the listener's
   *  wish (before the seat, they stood in the view) */
  const STAND_GAP = 0.085,
    STAND_IN = 4.4;
  const SLEEVES = [MAT.clay, MAT.olive, MAT.mist, MAT.kraft, MAT.taupe];
  const sourceSub = (s: SpaceSource) => (s.connected ? s.who || tx('s.ol.status.connected') : ts('src.connect'));
  function buildSources() {
    shadowDirty = true;
    sourceParts.forEach((g) => {
      const picks: THREE.Object3D[] = [];
      g.traverse((o) => isMesh(o) && picks.push(o));
      unpick(picks);
      freeGroup(g);
    });
    sourceParts.length = 0;
    sourceAt.clear();
    const pickable = (g: THREE.Object3D, key: string, kind: 'source' | 'card') =>
      g.traverse((o) => {
        if (isMesh(o) && !noLine.includes(o)) {
          o.userData = { kind, key };
          pickables.push(o);
        }
      });
    // the stands: a low crate of record sleeves each, turned to the atrium, its name over it
    SOURCES.forEach((src, k) => {
      const th = Math.PI + (k - (SOURCES.length - 1) / 2) * STAND_GAP,
        p = PL.at(th, PL.RING.r1 - STAND_IN),
        g = new THREE.Group();
      g.position.set(p.x, 0, p.z);
      g.rotation.y = Math.atan2(CROSS.c.x - p.x, CROSS.c.z - p.z);
      world.add(g);
      mesh(rbox(0.86, 0.5, 0.52, 0.04), MAT.ivory, g).position.y = 0.25;
      for (let i = 0; i < 5; i++) {
        const sl = mesh(box(0.74, 0.62, 0.02), SLEEVES[(i + k) % SLEEVES.length], g);
        sl.position.set(0, 0.52, -0.16 + i * 0.08);
        sl.rotation.x = -0.18 + i * 0.03;
      }
      own(label(g, labelTex(src.name, sourceSub(src)), 1.2, 0.33, 0, 1.25, 0), true);
      blob(p.x, p.z, 1.1, 0.8);
      pickable(g, src.id, 'source');
      sourceAt.set('source:' + src.id, new V3(p.x, 1, p.z));
      sourceParts.push(g);
    });
    // the desk in the studio, by its right wall, the cards standing in a rack on it
    if (!SOURCES.length) return;
    const mid = PL.ROOM_IN + PL.ROOMS.settings.d / 2,
      d = inRoom('settings', mid - 1.6, 4.1),
      desk = new THREE.Group();
    desk.position.set(d.x, 0, d.z);
    desk.rotation.y = PL.ROOMS.settings.th + Math.PI / 2;
    world.add(desk);
    mesh(rbox(1.5, 0.05, 0.7, 0.02), MAT.kraft, desk).position.y = 0.76;
    for (const [x, z] of [
      [-0.68, -0.28],
      [0.68, -0.28],
      [-0.68, 0.28],
      [0.68, 0.28],
    ])
      mesh(box(0.05, 0.74, 0.05), MAT.ink, desk).position.set(x, 0.37, z);
    blob(d.x, d.z, 1.7, 0.9);
    sourceParts.push(desk);
    const n = SOURCES.length;
    SOURCES.forEach((src, k) => {
      const c = new THREE.Group();
      c.position.set((k - (n - 1) / 2) * Math.min(0.34, 1.3 / n), 0.79, 0.05);
      c.rotation.x = -0.22;
      desk.add(c);
      mesh(box(0.28, 0.4, 0.012), src.connected ? MAT.ivory : MAT.oat, c).position.y = 0.2;
      mesh(box(0.28, 0.06, 0.014), SLEEVES[k % SLEEVES.length], c).position.y = 0.36;
      own(label(c, labelTex(src.name, sourceSub(src), 384), 0.26, 0.1, 0, 0.2, 0.008), true);
      pickable(c, src.id, 'card');
      desk.updateMatrixWorld(true);
      sourceAt.set('card:' + src.id, c.getWorldPosition(new V3()));
    });
  }
  buildSources();
  /** the source a stand or a card is for, opened where you stand */
  function openSource(key: string, kind: 'source' | 'card') {
    wall.chosen = -1;
    show({ kind: 'source', key }, sourceAt.get(kind + ':' + key));
  }

  /* ---------- the sanctuary: a clay arch, the cover on it, the words in ink on paper ---------- */
  const altarArt = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), flat('#fff', { map: covers.get(null, 'none') }));
  /** the wall's cards of lines: which line each shows (-1: none), where it is and how clear, and its scale (the
   *  lyrics' size setting) */
  const lyricMeshes: {
    m: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    y: number;
    o: number;
    idx: number;
    base?: number;
  }[] = [];
  {
    // (on the far wall, at the height of a person sitting: the song's picture is a window in the wall, not a thing raised up)
    // (stood off the round wall: flat things laid on a curved wall had their ends buried in it, the wall cutting their
    // edges into a ragged line — the lines' board read as torn paper)
    const w = onArc(SANCT.c, SANCT.r, PL.ROOMS.listening.th, 0, 0.42),
      rer = new THREE.Group();
    rer.position.set(w.x, 0, w.z);
    rer.rotation.y = w.ry;
    // (drawn as before, at seven tenths: the room is low)
    rer.scale.setScalar(0.7);
    world.add(rer);
    {
      // (the arch deep enough to reach back into the wall)
      const arch = mesh(extrude(new THREE.Shape(archPts(6.2, 10)), 0.7), MAT.clay, rer);
      arch.position.set(0, 0.4, -0.6);
    }
    mesh(box(3.3, 3.3, 0.05), MAT.ink, rer).position.set(0, 7.3, 0.14);
    altarArt.position.set(0, 7.3, 0.17);
    rer.add(altarArt);
    // the lines' board: a plain rounded panel, wider than the lines on it (not a sheet of paper with ragged ink edges)
    {
      const W = 6.0,
        H = 3.8,
        r = 0.32,
        sh = new THREE.Shape();
      sh.moveTo(-W / 2 + r, -H / 2);
      sh.lineTo(W / 2 - r, -H / 2);
      sh.absarc(W / 2 - r, -H / 2 + r, r, -Math.PI / 2, 0, false);
      sh.lineTo(W / 2, H / 2 - r);
      sh.absarc(W / 2 - r, H / 2 - r, r, 0, Math.PI / 2, false);
      sh.lineTo(-W / 2 + r, H / 2);
      sh.absarc(-W / 2 + r, H / 2 - r, r, Math.PI / 2, Math.PI, false);
      sh.lineTo(-W / 2, -H / 2 + r);
      sh.absarc(-W / 2 + r, -H / 2 + r, r, Math.PI, Math.PI * 1.5, false);
      const board = mesh(extrude(sh, 0.05), MAT.ivory, rer);
      board.position.set(0, 3.2, 0.12);
      // (no ink round it: the hand-drawn line wavered along its edge and made it read as torn paper)
      noLine.push(board);
    }
    for (let k = 0; k < 9; k++) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(5.4, 0.6),
        flat('#fff', { transparent: true, depthWrite: false, opacity: 0 }),
      );
      m.visible = false;
      m.position.set(0, 3.2, 0.2);
      m.renderOrder = 6;
      rer.add(m);
      noLine.push(m);
      lyricMeshes.push({ m, y: 3.2, o: 0, idx: -1 });
    }
  }
  // the song's lines as textures, drawn once each while the song lasts
  const lineTex = new Map<number, THREE.Texture>();
  const lineTexOf = (i: number) => {
    let t = lineTex.get(i);
    if (!t) {
      t = lyricTex(NOW.lines[i]?.text || '');
      lineTex.set(i, t);
    }
    return t;
  };
  // the wall shows the line being sung and three either side; a card leaving fades before it takes a new line
  function wallTick(dt: number) {
    const n = NOW.lines.length,
      cur = curLine,
      want = new Set<number>();
    for (let d = -3; d <= 3; d++) {
      const i = cur + d;
      if (cur >= 0 && i >= 0 && i < n) want.add(i);
    }
    lyricMeshes.forEach((L) => {
      if (L.idx >= 0 && !want.has(L.idx) && L.o < 0.01) {
        L.idx = -1;
        L.m.visible = false;
      }
    });
    for (const i of want)
      if (!lyricMeshes.some((L) => L.idx === i)) {
        const L = lyricMeshes.find((x) => x.idx < 0);
        if (!L) break;
        L.idx = i;
        L.m.material.map = lineTexOf(i);
        L.m.material.needsUpdate = true;
        L.o = 0;
        L.y = 3.2 - (i - cur) * 0.78 * (L.base || 1) - 0.3;
      }
    lyricMeshes.forEach((L) => {
      if (L.idx < 0) return;
      const d = L.idx - cur,
        b = L.base || 1,
        inWin = want.has(L.idx);
      const ty = 3.2 - d * 0.78 * b,
        to = !inWin ? 0 : d === 0 ? 1 : Math.max(0, 0.4 - Math.abs(d) * 0.16),
        q = Math.min(1, dt * 5);
      L.y += (ty - L.y) * q;
      L.o += (to - L.o) * q;
      L.m.position.y = L.y;
      L.m.scale.setScalar((d === 0 ? 1 : 0.8) * b);
      L.m.material.opacity = L.o * (1 - sstep(0.95, 1.4, Math.abs(L.y - 3.2))) * air.wallFade;
      L.m.visible = L.m.material.opacity > 0.003 && Math.abs(L.y - 3.2) < 1.7;
    });
  }
  // the line being sung at t (shown a moment early, as the lyrics fly off the wall ahead of the voice)
  const lineAt = (t: number) => {
    const L = NOW.lines;
    let k = -1;
    for (let i = 0; i < L.length; i++) {
      if (L[i].t <= t + 0.35) k = i;
      else break;
    }
    return k;
  };

  /* ---------- light beams: soft volumes, no sheets. Each beam is an axis with two radii (plus a strength);
     a post pass integrates every beam along each pixel's view ray, stopping at the scene's depth ---------- */
  const beams = new THREE.Group();
  scene.add(beams);
  const segs = new Shafts();
  // a pool of light on the floor: soft all through, no solid middle (it is light, not paint), fading to nothing well
  // inside its square
  const POOL = textTex(256, 256, (g, w, h) => {
    const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    r.addColorStop(0, 'rgba(255,255,255,.62)');
    r.addColorStop(0.35, 'rgba(255,255,255,.42)');
    r.addColorStop(0.7, 'rgba(255,255,255,.12)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, w, h);
  });
  const sunPools: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
  /** A shaft of light from an opening (`pts0`, its outline) to where `toFloor` carries each point. `col`: the light's own
   *  colour as a multiple of the beams' (the sun's 1, 1, 1; the setting sun warmer) — the shaft and its pool both. */
  function prism(
    pts0: THREE.Vector3[],
    toFloor: (p: THREE.Vector3) => THREE.Vector3,
    sunlit: boolean,
    k = 1,
    col: readonly number[] = [1, 1, 1],
  ) {
    const c = pts0.reduce((a, p) => a.add(p), new V3()).multiplyScalar(1 / pts0.length),
      q = pts0.map(toFloor),
      qc = q.reduce((a, p) => a.add(p), new V3()).multiplyScalar(1 / q.length);
    const ra = Math.max(...pts0.map((p) => p.distanceTo(c))),
      rb = Math.max(...q.map((p) => p.distanceTo(qc)));
    // (as wide as the opening it comes through, and as wide as the patch it lands on)
    segs.push([c.clone(), qc, ra, Math.max(0.4, rb * 0.95), k, 0, col]);
    if (sunlit) {
      // the pool: the patch the opening casts — an oval drawn out the way the light slants, its own colour
      const hz = new V3(SUN_DIR.x, 0, SUN_DIR.z).normalize(),
        pz = new V3(-hz.z, 0, hz.x);
      let a0 = Infinity,
        a1 = -Infinity,
        b0 = Infinity,
        b1 = -Infinity;
      for (const p of q) {
        const d = p.clone().sub(qc);
        a0 = Math.min(a0, d.dot(hz));
        a1 = Math.max(a1, d.dot(hz));
        b0 = Math.min(b0, d.dot(pz));
        b1 = Math.max(b1, d.dot(pz));
      }
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry((a1 - a0) * 1.5 + 0.6, (b1 - b0) * 1.5 + 0.6).rotateX(-Math.PI / 2),
        flat('#fff', {
          map: POOL,
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          alphaTest: 0.01,
          blending: THREE.AdditiveBlending,
        }),
      );
      biasDepth(m.material, 8);
      m.position.set(qc.x + hz.x * (a0 + a1) * 0.5, 0.02, qc.z + hz.z * (a0 + a1) * 0.5);
      m.rotation.y = Math.atan2(-hz.z, hz.x);
      m.renderOrder = 3;
      m.userData.col = new THREE.Color(C.beam).multiply(new THREE.Color(col[0], col[1], col[2]));
      m.material.color.copy(m.userData.col);
      beams.add(m);
      noLine.push(m);
      sunPools.push(m);
    }
  }
  function buildBeams() {
    world.updateMatrixWorld(true);
    // the ring's sunlit windows: a shaft of sun through each, down onto the floor
    for (const w of RING_WINS.filter((x) => x.sun)) {
      const r = PL.RING.r1,
        pts = Array.from({ length: 20 }, (_, k) => {
          const a = (k / 20) * Math.PI * 2,
            th = w.th + (Math.cos(a) * w.r) / r;
          return new V3(CROSS.c.x + Math.sin(th) * r, w.y + Math.sin(a) * w.r, CROSS.c.z - Math.cos(th) * r);
        });
      prism(pts, (p) => p.clone().addScaledVector(SUN_DIR, -p.y / SUN_DIR.y), true);
    }
    // each well in a roof: the sun through it, slanting as the shadows do, onto the patch of floor the sun really lights
    // (what is seen through both the well's mouth and its top: the mouth's circle carried down the sun's way, drawn in by
    // half the shift the well's depth makes). It once fell straight down onto the middle of the room, wherever the sun was.
    domes.forEach((d) => {
      const depth = d.r > 4 ? 2.4 : 1.2,
        k = SUN_DIR.x / SUN_DIR.y,
        q = SUN_DIR.z / SUN_DIR.y,
        shift = depth * Math.hypot(k, q),
        rr = Math.max(0.3, d.r - shift / 2),
        top = new V3(d.c.x - k * depth * 0.5, d.y, d.c.z - q * depth * 0.5);
      const pts = Array.from(
        { length: 28 },
        (_, j) =>
          new V3(top.x + Math.cos((j / 28) * Math.PI * 2) * rr, d.y, top.z + Math.sin((j / 28) * Math.PI * 2) * rr),
      );
      prism(pts, (p) => p.clone().addScaledVector(SUN_DIR, -p.y / SUN_DIR.y), true, d.r > 4 ? 0.8 : 0.6);
    });
    // dusk: the setting sun low through the two western windows, across the ring onto its inner wall, warm
    if (!NIGHT)
      for (const w of RING_WINS.filter((x) => x.dusk)) {
        const r = PL.RING.r1,
          c = new V3(CROSS.c.x + Math.sin(w.th) * r, w.y, CROSS.c.z - Math.cos(w.th) * r),
          dir = new V3(1, -Math.tan((4 * Math.PI) / 180), 0).normalize();
        // (where the ray meets the inner wall: the first crossing of the circle r0 ahead of it)
        const ox = c.x - CROSS.c.x,
          oz = c.z - CROSS.c.z,
          bq = ox * dir.x + oz * dir.z,
          cq = ox * ox + oz * oz - PL.RING.r0 ** 2,
          disc = bq * bq - cq;
        if (disc < 0) continue;
        const t = -bq - Math.sqrt(disc);
        if (t <= 0) continue;
        const hit = c.clone().addScaledVector(dir, t),
          n = new V3(hit.x - CROSS.c.x, 0, hit.z - CROSS.c.z).normalize();
        segs.push([c.clone(), hit.clone(), w.r, w.r * 1.6, 0.5, 0, DUSK_COL]);
        const glow = soft(
          world,
          DUSK,
          w.r * 6.4,
          w.r * 4.6,
          hit.x + n.x * 0.05,
          hit.y,
          hit.z + n.z * 0.05,
          0,
          0,
          0.6,
          true,
        );
        glow.rotation.set(0, Math.atan2(n.x, n.z), 0);
      }
    buildMotes();
  }

  /* ---------- motes: always there, barely visible; lit up when they drift through a beam; kicked by accents ---------- */
  let motes: ReturnType<typeof makeMotes> | null = null;
  function buildMotes() {
    // (boxes: centre x, z, half-widths, floor, top — the ring as the box round it, the atrium inside it counted twice)
    const vols = [
      [CROSS.c.x, CROSS.c.z, PL.RING.r1, PL.RING.r1, 0, PL.RING.h],
      [CROSS.c.x, CROSS.c.z, 12.5, 12.5, 0, 18],
      [SETS.c.x, SETS.c.z, 5.4, 5.4, 0, 7.4],
      [LISTS.c.x, LISTS.c.z, 5.4, 5.4, 0, 7.4],
      [SANCT.c.x, SANCT.c.z, 6.2, 6.2, 0, 7.4],
    ];
    motes = makeMotes(vols, segs, C.beam);
    scene.add(motes);
    noLine.push(motes);
  }

  /* ---------- ink: edges from depth and normals, drawn over the flat colour ---------- */
  /* ---------- the dream: the eye adjusts to the light, the edges darken, distance softens into wheat ---------- */
  // how much light you are looking straight into: the skylights in sight (systems/glare.ts)
  const inView = new LightsInView({ camera, domes, solids: () => solids(), eye: EYE });
  const lightInView = () => inView.measure();
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }),
  );
  composer.addPass(new RenderPass(scene, camera));
  const ink = new InkPass(scene, camera, () => noLine, C.ink);
  composer.addPass(ink);
  const shafts = new ShaftsPass(
    camera,
    () => ink.rt.depthTexture!,
    () => ({ tex: segs.tex(), count: segs.length }),
    C.beam,
  );
  composer.addPass(shafts);
  const dream = new DreamPass(camera, () => ink.rt.depthTexture!, lightInView, C.wheat);
  composer.addPass(dream);
  const glow = new OneBlurBloomPass(new V2(4, 4), 0.32, 0.7, 1.1);
  composer.addPass(glow);
  composer.addPass(new OutputPass());
  const fxaa = new ShaderPass(FXAAShader);
  composer.addPass(fxaa);
  const uiGlass = new GlassPass(() => renderer.getPixelRatio());
  composer.addPass(uiGlass);

  function fitSun(size: number) {
    const B = PL.bounds(2),
      center = new V3((B.x0 + B.x1) / 2, 8, (B.z0 + B.z1) / 2);
    sun.target.position.copy(center);
    sun.position.copy(center).addScaledVector(SUN_DIR, 140);
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    const cam = sun.shadow.camera;
    cam.position.copy(sun.position);
    cam.lookAt(center);
    cam.updateMatrixWorld();
    const inv = cam.matrixWorldInverse,
      mn = new V3(1e9, 1e9, 1e9),
      mx = new V3(-1e9, -1e9, -1e9);
    for (const x of [B.x0, B.x1])
      for (const y of [-1, 16])
        for (const z of [B.z1, B.z0]) {
          const p = new V3(x, y, z).applyMatrix4(inv);
          mn.min(p);
          mx.max(p);
        }
    Object.assign(cam, { left: mn.x, right: mx.x, bottom: mn.y, top: mx.y, near: -mx.z - 2, far: -mn.z + 2 });
    cam.updateProjectionMatrix();
    sun.shadow.mapSize.set(size, size);
    if (sun.shadow.map) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
    renderer.shadowMap.needsUpdate = true;
    shadowDirty = true;
  }
  /* ---------- rooms, doors and routes (plan.ts) ---------- */
  const regionAt = (p: PL.P2) => PL.regionAt({ x: p.x, z: p.z });
  const SIGNS: Record<PL.RoomId, [string, string]> = {
    gallery: ['The Gallery', `${ts('room.gallery')} · ${ts('room.gallery.sub')}`],
    atrium: ['The Atrium', `${ts('room.atrium')} · ${ts('room.atrium.sub')}`],
    lists: ['The Collection', `${ts('room.lists')} · ${ts('room.lists.sub')}`],
    listening: ['The Listening Room', `${ts('room.listening')} · ${ts('room.listening.sub')}`],
    settings: ['The Studio', `${ts('room.settings')} · ${ts('room.settings.sub')}`],
  };
  const PLACES = Object.fromEntries(
    (Object.keys(PL.PLACES) as PL.RoomId[]).map((k) => {
      const P = PL.PLACES[k];
      return [k, { pos: v3(P.at, EYE), yaw: P.yaw, pitch: P.pitch, sign: SIGNS[k] }];
    }),
  ) as Record<PL.RoomId, { pos: THREE.Vector3; yaw: number; pitch: number; sign: [string, string] }>;
  // the way through the building, as plan.ts lays it: out through the doorways and round the ring
  const route = (from: PL.RoomId, to: PL.RoomId, target?: PL.P2) =>
    PL.route(from, to, { x: me.pos.x, z: me.pos.z }, target && { x: target.x, z: target.z }).map((p) => v3(p, EYE));
  // (each room's own doorway, and the doorway of the room it opens from, at ear height: where sound comes through)
  const doorOf = (r: PL.RoomId) =>
    r === 'gallery' || r === 'atrium'
      ? v3(PL.at(Math.PI, PL.ATRIUM.r + T / 2), EYE)
      : v3(PL.at(PL.ROOMS[r].th, PL.ROOM_IN - T / 2), EYE);
  const crossDoorOf = (r: PL.RoomId) =>
    r === 'gallery' || r === 'atrium'
      ? v3(PL.at(Math.PI, PL.ATRIUM.r + T / 2), EYE)
      : v3(PL.at(PL.ROOMS[r].th, PL.RING.r1 + T / 2), EYE);
  const inAtrium = (p: PL.P2, m = 0) => Math.hypot(p.x - CROSS.c.x, p.z - CROSS.c.z) < PL.ATRIUM.r - m;

  /* ---------- walking, looking, flying ---------- */
  // (rigs/walk.ts walks; this scene's part is where one may stand, the way through its doorways, and the veil that
  // stands in for a flight under reduced motion)
  const walk = new WalkRig({
    start: { pos: PLACES.gallery.pos, yaw: 0, pitch: 0.05 },
    eye: EYE,
    region: regionAt,
    route: (to) => route(room, regionAt(to)?.room || room, to),
    speed: () => S.walk,
    sensitivity: () => S.look,
    onWalk: () => hideCards(),
  });
  const veiled = (arrive: () => void) => {
    $('veil').style.opacity = '1';
    setTimeout(() => {
      arrive();
      $('veil').style.opacity = '0';
    }, 360);
  };
  const me = walk.pose;
  // the view is the rig's in use: walking, unless a set of shots has it (the rooms, one framing each)
  const shots = new ShotRig({ shots: Object.values(PLACES), reduced: () => RM() });
  let rig: Rig = walk;
  const keys = new Set<string>();
  let looking = false,
    locked = false,
    room: PL.RoomId = 'gallery';
  const sstep = smooth;
  function fly(pos: THREE.Vector3, yaw: number, pitch: number, dur?: number, out = false) {
    if (RM()) veiled(() => walk.put(pos, yaw, pitch));
    else walk.fly(pos, yaw, pitch, dur, out);
  }
  let signIn = 0,
    signOut = 0;
  function setPlace(p: PL.RoomId, go = true) {
    Object.keys(PLACES).forEach((k) => $('go-' + k).setAttribute('aria-pressed', String(k === p)));
    const P = PLACES[p];
    if (go) {
      fly(P.pos, P.yaw, P.pitch);
      return;
    } // the sign changes on arrival, not on departure
    // the room's name only as you come in: it fades in, stays a moment, and fades away
    const s = $('sign');
    s.style.opacity = '0';
    clearTimeout(signIn);
    clearTimeout(signOut);
    signIn = window.setTimeout(() => {
      s.innerHTML = `<i>${P.sign[0]}</i><b>${P.sign[1]}</b><u style="background:${ROOM_COL[p]}"></u>`;
      s.style.opacity = '1';
      signOut = window.setTimeout(() => {
        s.style.opacity = '0';
      }, 2800);
    }, 300);
  }
  function onRoom(r: PL.RoomId) {
    room = r;
    setPlace(r, false);
    if (r !== 'settings') ui.closeSettings();
  }

  function sit(i: number) {
    const s = sofas[i];
    if (!s) return;
    if (s.ring) {
      const a = Math.atan2(me.pos.x - s.ring.x, me.pos.z - s.ring.z);
      s.seat.set(s.ring.x + Math.sin(a) * s.ring.r, 1.15, s.ring.z + Math.cos(a) * s.ring.r);
      s.yaw = a + Math.PI;
    }
    /* the nearest point of the ring, facing out */ hideCards();
    ui.closeSettings();
    if (RM()) fly(s.seat.clone(), s.yaw, -0.04);
    else walk.sit(s.seat, s.yaw);
    walk.seated = true;
  }
  function hideCards() {
    $('focus').hidden = true;
    $('f-list').hidden = true;
  }
  // what you click opens where you stand: the view never moves for it (the card closes when you walk away from it)
  let shownAt: THREE.Vector3 | null = null;
  function show(d: SpaceShown, at: THREE.Vector3 | null | undefined) {
    hideCards();
    ui.closeSettings();
    ui.show(d);
    shownAt = at && me.pos.distanceTo(at) <= REACH + 3 ? at.clone() : null;
    setTimeout(freePointer, 0);
  } // (one found by search, far off: open until closed)
  function focusAlbum(i: number) {
    const m = albumMeshes[i];
    if (!m) return;
    wall.chosen = -1;
    show({ kind: 'album', key: ALBUMS[i].key }, m.g.getWorldPosition(new V3()));
  }
  function focusSong(i: number) {
    const at = new V3();
    wall.choose(i, at);
    // (played from here, the song plays on through the whole wall, in its order)
    show({ kind: 'song', key: SONGS[i].id, from: SONGS.map((x) => x.id) }, room === 'atrium' ? at : null);
  }
  function focusList(k: number) {
    const L = listMeshes[k],
      pl = PLAYLISTS[k];
    if (!L || !pl) return;
    wall.chosen = -1;
    show({ kind: 'playlist', key: pl.id }, L.grp.getWorldPosition(new V3()));
  }
  let onPlay: (() => void) | null = null;
  function showFocus(eye: string, title: string, meta: string, fn: () => void) {
    setTimeout(freePointer, 0);
    $('f-play').textContent = tx('s.play');
    $('f-eye').textContent = eye;
    $('f-title').textContent = title;
    $('f-meta').textContent = meta;
    onPlay = fn;
    $('f-list').hidden = true;
    $('focus').hidden = false;
  }
  // Cadenza plays; the scene follows (the card, the cover, the lyrics change when the player says so, in frame())
  let playing = false,
    shownIntent = false;

  /* ---------- the settings: the sculptures open the settings page at their part (the page is SpaceShell's) ---------- */
  function openLedger(key: SectionKey) {
    hideCards();
    ui.show(null);
    freePointer();
    ui.openSettings(SECTION_OF[key]);
  }
  let shadowSize = 0;
  /** the most picture pixels to a CSS pixel: a computer's, and a phone's (2026-12-08) */
  const DESK_PIXELS = 1.5,
    PHONE_PIXELS = 1;
  // Cadenza's picture-quality modes: as designed; optimised (no second ink scale, half the motes, softer bloom);
  // lite (no beams' volumes or bloom, four samples per mosaic block, a quarter of the motes, at most 75 % resolution)
  function quality() {
    const q = S.gfx,
      lite = q === 'lite',
      opt = q === 'optimized';
    shafts.enabled = !lite;
    glow.enabled = !lite && S.dream !== false;
    uiGlass.setLite(lite);
    ink.mat.uniforms.two && (ink.mat.uniforms.two.value = lite || opt ? 0 : 1);
    glow.resolution?.set(innerWidth * (opt ? 0.5 : 1), innerHeight * (opt ? 0.5 : 1));
    if (motes) motes.material.uniforms.keep.value = lite ? 0.25 : opt ? 0.5 : 1;
  }
  function apply() {
    quality();
    if (!S.immersive && document.pointerLockElement === canvas && !looking) document.exitPointerLock?.();
    beams.visible = !!S.beams;
    updateAmbient();
    dream.enabled = S.dream !== false;
    glow.enabled = S.dream !== false && S.gfx !== 'lite';
    const size = { high: 4096, mid: 2048, low: 1024 }[S.shadow] || 4096;
    if (size !== shadowSize) {
      shadowSize = size;
      fitSun(size);
    }
    // (a phone draws the rooms at fewer pixels than a computer: its frames are dearer and its screen small enough that
    // the difference is not seen — the listener, 2026-12-08; html[data-form] is set only on a phone, form.ts)
    const phone = !!document.documentElement.dataset.form,
      pr =
        Math.min(phone ? PHONE_PIXELS : DESK_PIXELS, devicePixelRatio || 1) *
        (+S.res || 1) *
        (S.gfx === 'lite' ? 0.75 : 1);
    // (the ink's width is in the picture's pixels: at fewer of them it is drawn as thin on the screen as at the
    // computer's ratio, rather than wider with each larger pixel)
    ink.mat.uniforms.w.value =
      ({ thin: 0.8, mid: 1.2, bold: 1.8 }[S.line] || 1.2) * (phone ? Math.min(1, pr / DESK_PIXELS) : 1);
    if (Math.abs(renderer.getPixelRatio() - pr) > 0.001) {
      renderer.setPixelRatio(pr);
      composer.setPixelRatio(pr);
      resize();
    }
    // (a line as wide as the ink's: its edges are found that far either side of a pixel)
    rimMat.uniforms.wpx.value = 1.7 * ink.mat.uniforms.w.value * renderer.getPixelRatio();
    const ls = { s: 0.8, m: 1, l: 1.2 }[S.lyric] || 1;
    lyricMeshes.forEach((L) => (L.base = ls));
  }

  /* ---------- input ---------- */
  /** what the pointer is on (from its mesh's userData), and whether it is out of reach */
  type Picked = { far: boolean } & (
    | { kind: 'album' | 'song' | 'playlist' | 'sofa'; i: number }
    | { kind: 'setting'; key: SectionKey }
    | { kind: 'source' | 'card'; key: string }
    | { kind: 'radio' }
  );
  const ray = new THREE.Raycaster(),
    ndc = new V2();
  function pickAt(x: number, y: number): Picked | null {
    const r = canvas.getBoundingClientRect();
    ndc.set(((x - r.left) / r.width) * 2 - 1, (-(y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const h = ray.intersectObjects([...pickables, ...occluders], false)[0];
    if (!h || !h.object.userData.kind) return null;
    const back = h.point.clone().addScaledVector(ray.ray.direction, -0.6),
      rr = regionAt(back);
    if (!rr || rr.room !== room) return null; // only what is in your own room
    // one reach for everything, as in a game: within it a thing lights up and answers; further, it tells you to come closer
    const far = h.distance > REACH;
    if (h.object.userData.kind === 'bowl') return { kind: 'song', i: h.object.userData.ids[h.instanceId ?? 0], far };
    return { ...(h.object.userData as Omit<Picked, 'far'>), far } as Picked;
  }
  /** one reach for everything (m) */
  const REACH = 6;
  const occluders: THREE.Object3D[] = [];
  world.traverse((o) => {
    if (isMesh(o) && !(o as THREE.InstancedMesh).isInstancedMesh && o.castShadow && !o.userData.kind) occluders.push(o);
  }); // walls stop the pointer like they stop the eye
  const immersive = () => !!S.immersive;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    // (a finger is systems/touch.ts's: a stick, a turn, a tap or a long press)
    if (e.pointerType === 'touch') return;
    if (e.button === 2 && !immersive()) {
      looking = true;
      canvas.setPointerCapture(e.pointerId);
      canvas.requestPointerLock?.();
      $('tip').hidden = true;
      return;
    }
    if (e.button === 0 && immersive() && !locked) {
      canvas.requestPointerLock?.();
      return;
    }
    // immersive, the view held: the right button opens what can be done with what the reticle is on, where it is
    if (e.button === 2 && locked) {
      menuAt(innerWidth / 2, innerHeight / 2);
      return;
    }
    if (e.button === 0) {
      if (locked) useAt(innerWidth / 2, innerHeight / 2);
      else useAt(e.clientX, e.clientY);
    }
  });
  /** Use what is at (x, y): the left button's click, a finger's tap. */
  function useAt(x: number, y: number) {
    const h = pickAt(x, y);
    if (!h) return;
    if (h.far) {
      reachHint(x, y);
      return;
    }
    if (h.kind === 'album') focusAlbum(h.i);
    else if (h.kind === 'song') focusSong(h.i);
    else if (h.kind === 'playlist') focusList(h.i);
    else if (h.kind === 'setting') openLedger(h.key);
    else if (h.kind === 'sofa') sit(h.i);
    else if (h.kind === 'radio') radioTake();
    else if (h.kind === 'source' || h.kind === 'card') openSource(h.key, h.kind);
  }
  // what can be done with the thing at (x, y), as a menu there: the library's own commands (an album, a song, a playlist)
  function menuAt(x: number, y: number) {
    const h = pickAt(x, y);
    if (!h) return false;
    if (h.far) {
      reachHint(x, y);
      return false;
    }
    const d: { kind: 'album' | 'song' | 'playlist'; key: string } | null =
      h.kind === 'album'
        ? ALBUMS[h.i] && { kind: 'album', key: ALBUMS[h.i].key }
        : h.kind === 'song'
          ? SONGS[h.i] && { kind: 'song', key: SONGS[h.i].id }
          : h.kind === 'playlist'
            ? PLAYLISTS[h.i] && { kind: 'playlist', key: PLAYLISTS[h.i].id }
            : null;
    if (!d) return false;
    $('tip').hidden = true;
    freePointer();
    ui.menu(d, x, y);
    return true;
  }
  // by touch: a stick on the left half, the view turned on the right, a tap uses, a long press opens the menu
  const touchWalk = bindTouch({
    canvas,
    host: canvas.parentElement || document.body,
    look: (dx, dy) => rig.look(dx, dy),
    tap: (x, y) => useAt(x, y),
    hold: (x, y) => menuAt(x, y),
    scroll: (d) => wheelBy(d),
    signal: ac.signal,
  });
  onW('pointerup', (e) => {
    if (e.button === 2 && looking) {
      looking = false;
      if (!immersive()) document.exitPointerLock?.();
    }
  });
  let lockAt = 0,
    relock = false;
  // cards with buttons need the pointer: let it out, and take it back when the card is done
  function freePointer() {
    if (locked && immersive()) {
      relock = true;
      document.exitPointerLock?.();
    }
  }
  function takePointer() {
    if (relock) {
      relock = false;
      canvas.requestPointerLock?.();
    }
  }
  // another program over the window (a screen grab drawn over everything, a switch away): the lock is let go cleanly,
  // and taken back as soon as the window has the focus again — the pointer hidden as before. (Left to the system, the
  // view stayed "locked" with the pointer showing, or the lock was gone with nothing to bring it back.)
  let relockOnFocus = false;
  const awayFrom = () => {
    if (locked && immersive()) {
      relockOnFocus = true;
      document.exitPointerLock?.();
    }
  };
  const backTo = () => {
    if (!relockOnFocus || !immersive() || document.hidden) return;
    relockOnFocus = false;
    // (a lock asked for the moment the focus comes back can be refused: tried again shortly, and a click takes it too)
    const tryLock = (n: number) => {
      if (locked || !immersive() || n <= 0) return;
      Promise.resolve(canvas.requestPointerLock?.()).catch(() => {});
      setTimeout(() => tryLock(n - 1), 250);
    };
    tryLock(4);
  };
  onW('blur', awayFrom);
  onD('visibilitychange', () => (document.hidden ? awayFrom() : backTo()));
  onW('focus', backTo);
  onD('pointerlockchange', () => {
    locked = document.pointerLockElement === canvas;
    lockAt = performance.now();
    $('reticle').hidden = !(locked && immersive());
    if (!locked) {
      $('tip').hidden = true;
      $('reticle').classList.remove('hot');
    }
  });
  // too far to reach: the tip says so, briefly
  let reachOff = 0;
  function reachHint(x: number, y: number) {
    const tip = $('tip');
    const text = ts('reach');
    tip.innerHTML = text;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
    tip.hidden = false;
    tip.classList.add('far');
    clearTimeout(reachOff);
    reachOff = window.setTimeout(() => {
      tip.classList.remove('far');
      // (and gone, unless a hover has written the tip since: a finger has no hover to take it away — 5.0.3, the
      // listener: on a phone it stayed for good)
      if (tip.innerHTML === text) tip.hidden = true;
    }, 900);
  }
  // with the view locked, the reticle is the pointer: it lights up over anything you can use and names it
  function reticleHover() {
    if (!locked) return;
    const h = pickAt(innerWidth / 2, innerHeight / 2),
      r = $('reticle'),
      tip = $('tip');
    r.classList.toggle('hot', !!h && !h.far);
    r.classList.toggle('far', !!h && h.far);
    wall.hover = h && h.kind === 'song' && !h.far ? h.i : -1;
    if (h) {
      const t = tipText(h);
      tip.innerHTML = `${t[0]}<small>${h.far ? ts('reach') : t[1]}</small>`;
      tip.style.left = innerWidth / 2 + 'px';
      tip.style.top = innerHeight / 2 + 'px';
      tip.hidden = false;
    } else tip.hidden = true;
  }
  // (where there is more than one page, the tip says which, and how to turn it)
  const withPage = (sub: string, pg: number, n: number) =>
    n > 1 ? `${sub ? sub + ' · ' : ''}${ts('tip.page', { p: pg + 1, n })}` : sub;
  const sourceTip = (key: string): [string, string] => {
    const src = SOURCES.find((s) => s.id === key);
    return src ? [src.name, src.connected ? ts('tip.source') : ts('src.connect')] : ['', ''];
  };
  const tipText = (h: Picked): [string, string] =>
    h.kind === 'radio'
      ? [
          station ? ts('radio.on', { name: station.name }) : ts('radio'),
          [ts(radio.held ? 'radio.drop' : 'radio.take'), SOURCES.some((s) => s.connected) && ts('radio.tune')]
            .filter(Boolean)
            .join(' · '),
        ]
      : h.kind === 'source' || h.kind === 'card'
        ? sourceTip(h.key)
        : h.kind === 'sofa'
          ? [ts('tip.sit'), ts('tip.sitSub')]
          : h.kind === 'song'
            ? [SONGS[h.i]?.title || '', SONGS[h.i]?.artist || '']
            : h.kind === 'album'
              ? [ALBUMS[h.i]?.title || '', withPage(ALBUMS[h.i]?.artist || '', navePg, navePages(LIB))]
              : h.kind === 'playlist'
                ? [PLAYLISTS[h.i]?.name || '', withPage(PLAYLISTS[h.i]?.note || '', listPg, listPages())]
                : h.kind === 'setting'
                  ? [SECTIONS.find((s) => s[0] === h.key)?.[1] ?? '', tx('s.openSettings')]
                  : ['', ''];
  canvas.addEventListener('pointermove', (e) => {
    // (no hover under a finger: what it is on shows when it taps)
    if (e.pointerType === 'touch') return;
    if (looking || locked) {
      // pointer lock sometimes reports one huge jump (on lock, unlock or focus): drop those, they are what 'reset' the view
      if (performance.now() - lockAt < 120 || Math.abs(e.movementX) > 160 || Math.abs(e.movementY) > 160) return;
      rig.look(e.movementX, e.movementY);
      return;
    }
    hoverAt = [e.clientX, e.clientY]; // (looked up once a frame, not on every move: a fast mouse sends hundreds)
  });
  let hoverAt: [number, number] | null = null;
  function hoverTick() {
    if (!hoverAt) return;
    const [x, y] = hoverAt;
    hoverAt = null;
    const h = pickAt(x, y);
    canvas.classList.toggle('hot', !!h && !h.far);
    wall.hover = h && h.kind === 'song' && !h.far ? h.i : -1;
    const tip = $('tip');
    if (h) {
      const t = tipText(h);
      tip.innerHTML = `${t[0]}<small>${h.far ? ts('reach') : t[1]}</small>`;
      tip.classList.toggle('far', !!h.far);
      tip.style.left = x + 'px';
      tip.style.top = y + 'px';
      tip.hidden = false;
    } else tip.hidden = true;
  }
  let pageWheel = 0,
    pageWheelAt = 0,
    pageTurnAt = 0;
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      wheelBy(e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1));
    },
    { passive: false },
  );
  /** The wheel's turn (px down): the atrium's wall rolls, the gallery's and the collection room's pages turn, elsewhere
   *  one walks. Two fingers drawn up and down on a phone are the same (systems/touch.ts). */
  function wheelBy(d: number) {
    if (room === 'atrium' && inAtrium(me.pos, 1)) {
      wall.wheel(d);
      return;
    }
    // the gallery's albums and the collection room's playlists turn their pages as the atrium's songs do: there the wheel
    // is theirs anywhere in the room (a notch or a swipe's worth a page, at most a page every half second) and never
    // moves the view; elsewhere it walks
    if (room === 'gallery' || room === 'lists') {
      const now = performance.now();
      pageWheel = now - pageWheelAt > 400 ? d : pageWheel + d;
      pageWheelAt = now;
      if (Math.abs(pageWheel) >= 60 && now - pageTurnAt > 500) {
        pageTurnAt = now;
        const step = pageWheel > 0 ? 1 : -1;
        pageWheel = 0;
        turnPage(step);
      }
      return;
    }
    walk.push(-d * 0.02);
  }
  /** The room's pages by one (1 on, -1 back): the gallery's albums, the collection room's playlists, a tier of the
   *  atrium's wall. */
  function turnPage(step: number) {
    if (room === 'atrium') {
      wall.page(step);
      return;
    }
    if (room !== 'gallery' && room !== 'lists') return;
    if (room === 'gallery' ? navePages(LIB) < 2 : listPages() < 2) return;
    hideCards();
    if (room === 'gallery') setNavePage(navePg + step);
    else setListPage(listPg + step);
  }
  /** Where the room stands in its pages, [page, of] from 1 — none where it has none, or only one. */
  function pagesHere(): [number, number] | null {
    const at: [number, number] | null =
      room === 'gallery'
        ? [navePg + 1, navePages(LIB)]
        : room === 'lists'
          ? [listPg + 1, listPages()]
          : room === 'atrium'
            ? [Math.max(0, Math.round(wall.goal)) + 1, wall.tiers]
            : null;
    return at && at[1] > 1 ? at : null;
  }
  // the pages by touch (a phone has no wheel and no PageUp): a pager under the top row where the room has pages —
  // the turn of the wheel stays the two fingers' (space.css hides it where there is a wheel)
  const pager = $('pager'),
    pagerN = $('pg-n');
  $('pg-prev').addEventListener('click', () => turnPage(-1), { signal: ac.signal });
  $('radio-tune').addEventListener('click', () => tuneRadio(), { signal: ac.signal });
  $('radio-drop').addEventListener('click', () => radioTake(false), { signal: ac.signal });
  $('pg-next').addEventListener('click', () => turnPage(1), { signal: ac.signal });
  let pagerWas = '';
  function pagerTick() {
    const at = pagesHere(),
      now = at ? `${room}:${at[0]}/${at[1]}` : '';
    if (now === pagerWas) return;
    pagerWas = now;
    pager.hidden = !at;
    if (at) {
      pagerN.textContent = `${at[0]} / ${at[1]}`;
      // (the gallery's and the collection room's pages go round, as the wheel turns them; the atrium's wall stops at its ends)
      const ends = room === 'atrium';
      ($('pg-prev') as HTMLButtonElement).disabled = ends && at[0] <= 1;
      ($('pg-next') as HTMLButtonElement).disabled = ends && at[0] >= at[1];
    }
  }
  const typing = () => {
    const a = document.activeElement;
    return !!a && /INPUT|TEXTAREA/.test(a.tagName) && !['checkbox', 'range'].includes((a as HTMLInputElement).type);
  };
  onW('keydown', (e) => {
    if (e.key === '/' && !typing()) {
      e.preventDefault();
      $('q').focus();
      return;
    }
    if (typing()) {
      if (e.key === 'Escape') {
        $('q').blur();
        $('results').hidden = true;
      }
      return;
    }
    if (e.key === 'Escape') {
      hideCards();
      ui.closeSettings();
    }
    if (e.key === ',') {
      e.preventDefault();
      hideCards();
      freePointer();
      ui.openSettings();
      return;
    }
    // Alt, immersive: the pointer out for a moment, for the HUD — once. Closing what it opened, a click on the scene or
    // Alt again takes the view back (relock: takePointer)
    if (e.key === 'Alt' && immersive()) {
      e.preventDefault();
      if (locked) {
        relock = true;
        document.exitPointerLock?.();
      } else if (!e.repeat) {
        relock = false;
        canvas.requestPointerLock?.();
      }
      return;
    }
    if (e.code === 'KeyR') {
      walk.stand();
      return;
    }
    if (e.code === 'KeyG' && radio.held) {
      radioTake(false);
      return;
    }
    if (e.code === 'KeyT' && !e.repeat && (radio.held || hoverKind() === 'radio')) {
      tuneRadio();
      return;
    }
    if ((e.code === 'PageUp' || e.code === 'PageDown') && room === 'gallery') {
      e.preventDefault();
      hideCards();
      setNavePage(navePg + (e.code === 'PageDown' ? 1 : -1));
      return;
    }
    if ((e.code === 'PageUp' || e.code === 'PageDown') && room === 'lists') {
      e.preventDefault();
      hideCards();
      setListPage(listPg + (e.code === 'PageDown' ? 1 : -1));
      return;
    }
    if ((e.code === 'PageUp' || e.code === 'PageDown') && room === 'atrium') {
      e.preventDefault();
      wall.page(e.code === 'PageDown' ? 1 : -1);
      return;
    }
    if (e.code === 'Space' && !(locked && immersive())) {
      e.preventDefault();
      togglePlay();
      return;
    }
    keys.add(e.code);
    if (['Space', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
  });
  onW('keyup', (e) => keys.delete(e.code));
  onW('blur', () => keys.clear());
  function togglePlay() {
    bind.toggle();
  }

  $('mini').onclick = () => bind.mini();
  $('rest').onclick = () => bind.rest();
  // the progress line: press or drag to move through the song (the song follows when let go; the line follows the hand)
  let seeking: number | null = null;
  {
    const bar = $('p-seek'),
      at = (e: PointerEvent) => {
        const r = bar.getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      };
    bar.addEventListener('pointerdown', (e) => {
      if (!NOW.dur) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('drag');
      seeking = at(e);
    });
    bar.addEventListener('pointermove', (e) => {
      if (seeking != null) seeking = at(e);
    });
    const up = (e: PointerEvent) => {
      if (seeking == null) return;
      const u = seeking;
      seeking = null;
      bar.classList.remove('drag');
      if (e.type === 'pointerup') bind.seek(u * NOW.dur);
    };
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        bind.seek((NOW.fileTime ?? NOW.t) + (e.key === 'ArrowRight' ? 5 : -5));
      }
    });
  }
  $('pp').onclick = togglePlay;
  (Object.keys(PLACES) as PL.RoomId[]).forEach(
    (k) =>
      ($('go-' + k).onclick = () => {
        hideCards();
        setPlace(k);
      }),
  );
  $('f-close').onclick = () => {
    hideCards();
    takePointer();
  };
  // (the card goes away, kept as it was, when the pointer is pressed anywhere outside it)
  addEventListener(
    'pointerdown',
    (e) => {
      const f = $('focus');
      if (f.hidden || e.button !== 0 || (e.target instanceof Element && e.target.closest('#focus'))) return;
      hideCards();
    },
    { capture: true, signal: ac.signal },
  );
  $('f-play').onclick = () => {
    onPlay && onPlay();
    takePointer();
  };
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      alive = false;
      setTimeout(() => ui.lost(), 0);
    },
    { signal: ac.signal },
  );
  $('cfg').onclick = () => {
    hideCards();
    freePointer();
    ui.toggleSettings();
  };
  const search = $<HTMLInputElement>('q');
  search.addEventListener('input', () => {
    const q = search.value.trim(),
      ul = $('results');
    ul.innerHTML = '';
    if (!q) {
      ul.hidden = true;
      return;
    }
    const ql = q.toLowerCase(),
      has = (x: { t: string; s: string }) => x.t.toLowerCase().includes(ql) || x.s.toLowerCase().includes(ql);
    const hits = [
      ...LIB.playlists.map((p, j) => ({
        t: p.name,
        s: `${ts('kind.list')} · ${p.note}`,
        go: () => {
          setListPage(Math.floor(j / LIST_SLOTS));
          focusList(j % LIST_SLOTS);
        },
      })),
      ...LIB.albums.map((a, j) => ({
        t: a.title,
        s: `${ts('kind.album')} · ${a.artist}`,
        go: () => {
          setNavePage(Math.floor(j / NAVE_SLOTS));
          focusAlbum(j % NAVE_SLOTS);
        },
      })),
      ...SONGS.map((s, i) => ({ t: s.title, s: `${ts('kind.song')} · ${s.artist}`, go: () => focusSong(i) })),
    ]
      .filter(has)
      .slice(0, 8);
    hits.forEach((h) => {
      const li = document.createElement('li'),
        b = document.createElement('button');
      b.textContent = h.t;
      const sm = document.createElement('small');
      sm.textContent = h.s;
      b.append(sm);
      b.onclick = () => {
        ul.hidden = true;
        search.value = '';
        search.blur();
        h.go();
      };
      li.append(b);
      ul.append(li);
    });
    ul.hidden = !hits.length;
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const b = $('results').querySelector('button');
      if (b) b.click();
    }
  });

  /* ---------- speakers: one per room, the crossing's is the pool of light itself ---------- */
  // (each speaker turned to the middle of its room)
  /** a source of the song as this scene stands it: turned to `ry`, its lamp (`led`) lit while it sounds; the crossing's
   *  is the pool of light itself (`pool`) and the radio moves (`radio`) */
  type Speaker = SoundSource & { ry?: number; led?: THREE.Object3D; pool?: boolean; radio?: boolean };
  const speakerAt = (room: PL.RoomId, p: PL.P2, c: PL.P2): Speaker => ({
    room,
    pos: v3(p, 1.1),
    ry: Math.atan2(c.x - p.x, c.z - p.z),
  });
  const SPEAKERS: Speaker[] = [
    speakerAt('gallery', PL.at(Math.PI + 0.26, PL.RING.r1 - 1.3), CROSS.c),
    { room: 'atrium', pos: new V3(CROSS.c.x, 0.6, CROSS.c.z), pool: true },
    speakerAt('lists', inRoom('lists', PL.ROOM_IN + PL.ROOMS.lists.d - 1.2, -4.8), LISTS.c),
    speakerAt('settings', inRoom('settings', PL.ROOM_IN + PL.ROOMS.settings.d - 1.2, 4.8), SETS.c),
  ];
  // the listening room's sound field (docs/SPACE.md, 六聲道): six sculptures round the chairs, as a 5.1 room is laid
  // out about a listener facing the song's picture — the centre ahead, left and right a little either side, the two
  // surrounds behind the shoulders, the low notes on the floor to one side. Each plays its own part of the song.
  const FIELD_AT: [Feed, number][] = [
    ['C', 0],
    ['L', -30],
    ['R', 30],
    ['SL', -110],
    ['SR', 110],
    ['LFE', -62],
  ];
  const FIELD = FIELD_AT.map(([feed, deg]): Speaker & { ry: number } => {
    const th = PL.ROOMS.listening.th + (deg * Math.PI) / 180,
      r = feed === 'LFE' ? 4.9 : 5.5,
      p = { x: SANCT.c.x + Math.sin(th) * r, z: SANCT.c.z - Math.cos(th) * r };
    return {
      room: 'listening',
      pos: v3(p, feed === 'LFE' ? 0.4 : 1.35),
      ry: Math.atan2(SANCT.c.x - p.x, SANCT.c.z - p.z),
      feed,
      field: true,
      level: feed === 'LFE' ? 0.6 : 0.45,
    };
  });
  SPEAKERS.push(...FIELD);
  // (each sculpture: a slender stem and a sphere for the five; a low wide drum for the lowest notes; a ring of light
  // round its middle that shows while it sounds)
  FIELD.forEach((s) => {
    const g = new THREE.Group();
    g.position.set(s.pos.x, 0, s.pos.z);
    g.rotation.y = s.ry;
    world.add(g);
    furniture.push(g);
    const lo = s.feed === 'LFE';
    if (lo) {
      mesh(rbox(0.9, 0.62, 0.9, 0.3), MAT.taupe, g).position.y = 0.31;
      mesh(new THREE.CircleGeometry(0.26, 32), MAT.ink, g, false).position.set(0, 0.34, 0.452);
    } else {
      mesh(cyl(0.05, 0.08, 1.1, 16), MAT.ink, g).position.y = 0.55;
      mesh(cyl(0.22, 0.26, 0.05, 32), MAT.ink, g).position.y = 0.025;
      mesh(new THREE.SphereGeometry(0.27, 32, 20), MAT.ivory, g).position.y = 1.35;
      mesh(new THREE.CircleGeometry(0.13, 28), MAT.taupe, g, false).position.set(0, 1.35, 0.272);
    }
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(lo ? 0.47 : 0.29, 0.012, 8, 48),
      flat(new THREE.Color(2.0, 1.45, 0.85)),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = lo ? 0.64 : 1.35;
    g.add(ring);
    noLine.push(ring);
    s.led = ring;
    blob(s.pos.x, s.pos.z, lo ? 1.3 : 0.8, lo ? 1.3 : 0.8);
  });
  SPEAKERS.forEach((s) => {
    if (s.pool || s.field || s.ry == null) return;
    const g = new THREE.Group();
    g.position.set(s.pos.x, 0, s.pos.z);
    g.rotation.y = s.ry;
    world.add(g);
    furniture.push(g);
    mesh(cyl(0.05, 0.07, 0.7, 12), MAT.ink, g).position.y = 0.35;
    mesh(cyl(0.28, 0.32, 0.04, 24), MAT.ink, g).position.y = 0.02;
    mesh(rbox(0.62, 0.9, 0.5, 0.12), MAT.oat, g).position.y = 1.15;
    for (const [y, r] of [
      [1.35, 0.17],
      [0.98, 0.1],
    ]) {
      const ring = mesh(new THREE.TorusGeometry(r, 0.025, 8, 32), MAT.ink, g);
      ring.position.set(0, y, 0.26);
      const cone = mesh(new THREE.CircleGeometry(r - 0.02, 32), MAT.taupe, g, false);
      cone.position.set(0, y, 0.252);
    }
    s.led = new THREE.Mesh(new THREE.CircleGeometry(0.025, 12), flat(new THREE.Color(2.2, 1.4, 0.7)));
    s.led.position.set(0.2, 1.52, 0.252);
    g.add(s.led);
    noLine.push(s.led);
    blob(s.pos.x, s.pos.z, 1.1, 1.1);
  });

  /* ---------- the radio (docs/SPACE.md, 收音機): by the atrium's pool; picked up, the song comes from your hand; put
     down, it plays where it was left. It is one more source of the song, moving with whoever holds it ---------- */
  const radio = (() => {
    const g = new THREE.Group(),
      m = MAT.mist;
    mesh(rbox(0.46, 0.27, 0.15, 0.05), m, g).position.y = 0.135;
    // (the grille: a disc of fine rings; the dial: a small knob; the handle: a half ring over the top)
    const grille = mesh(new THREE.CircleGeometry(0.085, 32), MAT.taupe, g, false);
    grille.position.set(-0.1, 0.14, 0.077);
    const rim = mesh(new THREE.TorusGeometry(0.088, 0.012, 8, 32), MAT.ink, g);
    rim.position.set(-0.1, 0.14, 0.078);
    const dial = mesh(cyl(0.035, 0.035, 0.03, 20), MAT.ivory, g);
    dial.rotation.x = Math.PI / 2;
    dial.position.set(0.12, 0.15, 0.08);
    const handle = mesh(new THREE.TorusGeometry(0.15, 0.016, 8, 24, Math.PI), MAT.ink, g);
    handle.position.set(0, 0.27, 0);
    const led = new THREE.Mesh(new THREE.CircleGeometry(0.012, 12), flat(new THREE.Color(2.2, 1.4, 0.7)));
    led.position.set(0.12, 0.07, 0.077);
    g.add(led);
    noLine.push(led);
    const home = PL.at(Math.PI * 0.82, 4.4);
    g.position.set(home.x, 0, home.z);
    g.rotation.y = Math.atan2(CROSS.c.x - home.x, CROSS.c.z - home.z);
    world.add(g);
    g.traverse((o) => {
      if (isMesh(o)) {
        o.userData = { kind: 'radio' };
        pickables.push(o);
      }
    });
    const blobAt = soft(world, BLOB, 0.7, 0.45, home.x, 0.012, home.z, -Math.PI / 2, 0, 0.3, false);
    const src: Speaker = { room: 'atrium', pos: new V3(home.x, 0.2, home.z), radio: true };
    return { g, led, blobAt, held: false, src };
  })();
  SPEAKERS.push(radio.src);
  const _rf = new V3(),
    _rr = new V3();
  // held: low in the right of the view, turned with it; put down: on the floor a step ahead (or at your feet, if a wall
  // is in the way)
  function radioTick() {
    const R = radio;
    if (R.held) {
      // (from the camera's own turn this frame, not its last drawn matrix: the radio never trails the view)
      _rf.set(0, 0, -1).applyQuaternion(camera.quaternion);
      _rr.set(1, 0, 0).applyQuaternion(camera.quaternion);
      // (a little smaller in the hand than on the floor, its face to you, clear of the player card; held further off
      // on a screen narrower than it is tall, whose view is narrow across — near, it filled half a phone held upright)
      const away = Math.sqrt(Math.max(1, 1 / camera.aspect));
      R.g.position
        .copy(camera.position)
        .addScaledVector(_rf, 0.72 * away)
        .addScaledVector(_rr, 0.2 * away)
        .add(new V3(0, -0.26 * away, 0));
      R.g.rotation.set(0.25, me.yaw, 0, 'YXZ');
      R.g.scale.setScalar(0.78);
      R.src.pos.copy(R.g.position);
      R.src.room = room;
    }
    R.led.visible = !!R.src.lit;
  }
  // the radio's stations (bind.tune): each online source connected, its liked songs shuffled, in place of the queue;
  // the station tuned shows in the radio's tip
  let station: { source: string; name: string } | null = null,
    tuning = false;
  function tuneRadio() {
    if (tuning) return;
    tuning = true;
    bind
      .tune(station ? station.source : null)
      .then((r) => {
        if (r === 'off') station = null;
        else if (r) station = r;
      })
      .finally(() => (tuning = false));
  }
  /** what the reticle is on now (for a key that acts on it) */
  const hoverKind = () => pickAt(innerWidth / 2, innerHeight / 2)?.kind;
  function radioTake(on = !radio.held) {
    const R = radio;
    if (on === R.held) return;
    R.held = on;
    R.blobAt.visible = !on;
    // (by touch there are no keys: while it is in the hand two buttons put it down and change the station — shown on a
    // phone only, space.css; 2026-12-08)
    $('radio-keys').hidden = !on;
    ($('radio-tune') as HTMLButtonElement).hidden = !SOURCES.some((s) => s.connected);
    // (in the hand it is out of the reticle, and its tip with it: how to put it down, and to tune it, said once — with
    // the keys, which a phone has not)
    if (on && !document.documentElement.dataset.form)
      bind.say([ts('radio.held'), SOURCES.some((s) => s.connected) && ts('radio.tune')].filter(Boolean).join(' · '));
    if (!on) {
      const ahead = new V3(-Math.sin(me.yaw), 0, -Math.cos(me.yaw)),
        p = me.pos.clone().addScaledVector(ahead, 1.1).setY(0),
        at = regionAt(p) ? p : me.pos.clone().addScaledVector(ahead, 0.35).setY(0);
      R.g.position.copy(at);
      R.g.rotation.set(0, me.yaw, 0);
      R.g.scale.setScalar(1);
      R.blobAt.position.set(at.x, 0.012, at.z);
      R.src.pos.set(at.x, 0.2, at.z);
      R.src.room = regionAt(at)?.room || room;
      shadowDirty = true;
    }
  }

  /* ---------- the song in the rooms, and the rooms' own music (systems/audio.ts): this scene's part is its speakers,
     its rooms' reverb times, and the way sound walks through its doorways ---------- */
  // (sound leaves a room by its doorway onto the ring — the atrium by its doorway nearest the other end — and comes
  // into the other the same way)
  const exitsOf = (r: PL.RoomId, toward: THREE.Vector3) => {
    if (r === 'gallery') return [];
    if (r === 'atrium') {
      const th = PL.polar({ x: toward.x, z: toward.z }).th,
        d = PL.ATRIUM_DOORS.reduce((m, x) => (Math.abs(PL.turn(th, x)) < Math.abs(PL.turn(th, m)) ? x : m));
      return [v3(PL.at(d, PL.ATRIUM.r + T / 2), EYE)];
    }
    return [doorOf(r), crossDoorOf(r)];
  };
  function soundPath(L: THREE.Vector3, Lroom: string, S: THREE.Vector3, Sroom: string) {
    if (Lroom === Sroom) return [L, S];
    return [L, ...exitsOf(Lroom as PL.RoomId, S), ...exitsOf(Sroom as PL.RoomId, L).reverse(), S];
  }
  const sound = new RoomAudio({
    audio: () => bind.audio(),
    sources: SPEAKERS,
    ambientFrom: SPEAKERS[1],
    // (a room's speaker, the next one through a doorway, and the radio)
    voices: 3,
    ambientUrl: AMBIENT,
    reverb: { gallery: 3.2, atrium: 4.5, lists: 1.8, settings: 1.8, listening: 2.4 },
    path: soundPath,
    onPhones: (on) => {
      const b = $('hp');
      b.setAttribute('aria-pressed', String(on));
      b.textContent = ts(on ? 'phones.on' : 'phones.off');
      b.title = ts(on ? 'phones.onHelp' : 'phones.offHelp');
    },
  });
  function initAudio() {
    sound.start();
  }
  function updateAmbient() {
    sound.setAmbient(S.music !== false, +(S.musicVol ?? 0.6));
  }
  $('hp').onclick = () => {
    initAudio();
    if (sound.phones && bind.audio().hifi) {
      showFocus(ts('hifi.eye'), ts('hifi.title'), ts('hifi.body'), async () => {
        hideCards();
        await bind.audio().useStandard();
      });
      $('f-play').textContent = ts('hifi.use');
      return;
    }
    sound.setPhones(!sound.phones);
  };
  onW('pointerdown', initAudio);
  onW('keydown', initAudio);
  const _listener = { pos: camera.position, quat: camera.quaternion, room: 'gallery' };
  function audioTick(dt: number) {
    _listener.room = room;
    radioTick();
    sound.tick(dt, _listener, playing);
    SPEAKERS.forEach((s) => {
      if (s.led) s.led.visible = !!s.lit;
    });
  }

  /* ---------- the lyrics in the air (systems/lyrics.ts): this scene's part is what is solid here, the HUD's free band,
     the first line peeling off the sanctuary's paper, and the view turning to follow a line ---------- */
  // everything solid in the building: what blocks a sight line and what a falling glyph lands on (gathered once, on first use)
  let landables: THREE.Object3D[] | null = null;
  function solids() {
    if (!landables) {
      const found: THREE.Object3D[] = [];
      world.traverse((o) => {
        if (isMesh(o) && !(o as THREE.InstancedMesh).isInstancedMesh && !o.userData.thin && !noLine.includes(o))
          found.push(o.userData.proxy || o);
      });
      landables = found;
    }
    return landables;
  }
  // the band of the screen the HUD leaves free (in NDC): under the places and the room's sign, over the subtitles and the player
  function freeBand() {
    const H = innerHeight || 1;
    let top = innerHeight * 0.1,
      bot = innerHeight * 0.86;
    for (const el of document.querySelectorAll('.hud.top, #sign')) {
      const r = el.getBoundingClientRect();
      if (r.height > 1 && r.bottom < H * 0.5) top = Math.max(top, r.bottom + 14);
    }
    const sub = document.querySelector('.hud.subs');
    if (sub) {
      const r = sub.getBoundingClientRect();
      if (r.bottom > 1) bot = Math.min(bot, r.bottom - 74);
    } // (the subtitles sit near the foot of the window)
    // (a card open at the right — an album, an online source, the settings, the queue: the lines keep left of it)
    const W = innerWidth || 1;
    let right = W;
    for (const el of document.querySelectorAll('[data-ledger], [data-test="space-queue"]')) {
      const r = el.getBoundingClientRect();
      if (r.width > 1 && r.left > W * 0.4) right = Math.min(right, r.left - 16);
    }
    return { yTop: 1 - (2 * top) / H, yBot: 1 - (2 * bot) / H, xRight: (2 * right) / W - 1 };
  }
  const air = new AirLyrics({
    scene,
    camera,
    face: (sample) => bind.face(sample),
    loadFace: (sample) => bind.loadFace(sample),
    faceKey: () => S.font,
    // (the sanctuary's paper is drawn in the same face: its lines are redrawn)
    onFace: () => {
      lineTex.forEach((t) => t.dispose());
      lineTex.clear();
      lyricMeshes.forEach((L) => {
        L.idx = -1;
        L.m.visible = false;
      });
    },
    // (what a falling glyph lands on; the lines in the air pass through walls and things — 4.0.0-alpha.37)
    solids,
    freeBand,
    reduced: RM,
    origin: () => (room === 'listening' ? lyricMeshes[0].m.getWorldPosition(new V3()) : null),
    onSpawn: (pos) => {
      // (the view turns to follow a line, if asked to)
      if (S.follow) walk.follow(Math.atan2(-(pos.x - camera.position.x), -(pos.z - camera.position.z)));
    },
    unlisted: {
      add: (o) => noLine.push(o),
      remove: (gone) => {
        for (let i = noLine.length - 1; i >= 0; i--) if (gone.has(noLine[i])) noLine.splice(i, 1);
      },
    },
    colours: { ink: C.ink, faded: C.ivory, edge: C.clay },
  });
  const _song: AirSong = { playing: false, t: 0, lines: [] };
  function lyricsTick(now: number, dt: number) {
    _song.playing = playing;
    _song.t = NOW.t;
    _song.lines = NOW.lines;
    air.tick(now, dt, _song, curLine);
  }

  /* ---------- the frame ---------- */
  function resize() {
    const w = innerWidth,
      h = innerHeight,
      pr = renderer.getPixelRatio();
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    fxaa.material.uniforms.resolution.value.set(1 / (w * pr), 1 / (h * pr));
    rimMat.uniforms.res.value.set(w * pr, h * pr);
    if (motes) motes.material.uniforms.px.value = (pr * h) / 800;
    if (wallStars) wallStars.material.uniforms.px.value = (pr * h) / 800;
  }
  onW('resize', resize);
  let frameN = 0,
    last = performance.now(),
    accent = 0,
    motion = 0,
    swell = 0,
    lastClock: number | null = null,
    beatPush = 0,
    ringsOn = 0;
  // the scene's colour, the cover's (systems/tint.ts)
  const tint = new SceneTint({
    C,
    night: NIGHT,
    surfaces: () => [MAT.paper, MAT.floor, MAT.oat, MAT.ivory, MAT.taupe, ...Object.values(WALL)],
    baked: BAKED,
    washTop: WASH_TOP,
    ambient: ambLight,
    haze: dream.mat.uniforms.haze,
    background: scene.background,
    beam: shafts.mat.uniforms.col,
    motes: () => (motes ? motes.material.uniforms.col : null),
    sunPools,
    air: air.tint,
    rings: { col: beatFloor.material.uniforms.col, hot: beatFloor.material.uniforms.hot },
  });
  function frame(now: number) {
    if (!alive) return;
    if (flips.length) flipStep(now);
    frameN++;
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now; // (the first frame can be stamped before the loop began)
    NOW = fakeNow ? { ...fakeNow, t: ((performance.now() - fakeNow.t0) / 1000) * (fakeNow.rate || 1) } : bind.now();
    {
      const u = seeking != null ? seeking : NOW.dur ? Math.min(1, (NOW.fileTime ?? NOW.t) / NOW.dur) : 0,
        w = (u * 100).toFixed(2);
      if (w !== barW) {
        barW = w;
        $('p-bar').style.width = w + '%';
        $('p-seek').setAttribute('aria-valuenow', String(Math.round(u * 100)));
      }
    }
    playing = NOW.playing;
    const intent = NOW.intent ?? NOW.playing;
    if (intent !== shownIntent) {
      shownIntent = intent;
      $('pp').textContent = intent ? '❚❚' : '▶';
      $('pp').setAttribute('aria-label', tx(intent ? 's.pause' : 's.play'));
    }
    sound.ambientTick(now, !!NOW.busy);
    if (paused) return; // (the small window, or the window down in the taskbar: nothing of the scene is worked out or drawn)
    if (NOW.id !== nowId || NOW.generation !== nowGeneration) {
      nowId = NOW.id;
      nowGeneration = NOW.generation;
      $('p-title').textContent = NOW.title || ts('nothing');
      $('p-sub').textContent = [NOW.artist, NOW.album].filter(Boolean).join(' · ');
      altarArt.material.map = covers.get(NOW.coverFull, NOW.id || 'none');
      altarArt.material.needsUpdate = true;
      lineTex.forEach((t) => t.dispose());
      lineTex.clear();
      lyricMeshes.forEach((L) => {
        L.idx = -1;
        L.m.visible = false;
      });
      air.reset();
    }
    curLine = lineAt(NOW.t);
    captions.tick(NOW.lines, NOW.t, nowId);
    const afloat = locked && immersive();
    // (the keys and a finger's stick together, as far as either asks)
    const toOne = (v: number) => Math.max(-1, Math.min(1, v));
    walk.steer({
      forward: toOne(
        (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
          (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) +
          touchWalk.move.forward,
      ),
      right: toOne(
        (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
          (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) +
          touchWalk.move.right,
      ),
      up:
        (keys.has('KeyE') || (afloat && keys.has('Space')) ? 1 : 0) -
        (keys.has('KeyQ') || (afloat && (keys.has('ShiftLeft') || keys.has('ShiftRight'))) ? 1 : 0),
    });
    rig.step(now, dt);
    const reg = regionAt(me.pos);
    if (reg && !reg.door && reg.room !== room) onRoom(reg.room);
    if (shownAt && me.pos.distanceTo(shownAt) > REACH + 3) {
      shownAt = null;
      wall.chosen = -1;
      ui.show(null);
    }
    const bob = RM() ? 0 : Math.sin((now / 1000) * 0.7) * 0.02;
    const view = rig.pose;
    camera.position.set(view.pos.x, view.pos.y + bob, view.pos.z);
    camera.rotation.set(view.pitch, view.yaw, 0, 'YXZ');
    wall.tick(dt, now, frameN % 15 === 0 && room === 'atrium');
    // only the living things move with the music: branches sway, the beams breathe
    // everything stays still; only the motes answer the music
    const R = playing && NOW.id ? bind.rhythm(NOW.t) : null,
      P = bind.prefs();
    // the beams: always lit; an accent lifts them (up within ~80 ms, back over ~half a second), nothing else moves them
    const swellIn = R && P.beatBeams && !RM() ? R.dip * S.fxBeat : 0;
    swell = swellIn > swell ? swell + (swellIn - swell) * Math.min(1, dt / 0.03) : swell * Math.exp(-dt / 0.22);
    // the scene breathes with every event: at most 4 % brighter, deeper on the heavy ones (well under a flash's 10 %)
    // the beat itself (as the effect lyrics' woofer pushes): a quick push on every event, its weight from the rhythm
    let push = 0,
      nR = 0;
    const live = (!!R || !!fakeBeats) && !RM();
    if (live) {
      const bl = fakeBeats ? fakeBeats.bl : bind.beatLen(NOW.t),
        Lr = 1.6 * bl;
      const evs = fakeBeats
        ? Array.from({ length: 4 }, (_, k) => {
            const t = (Math.floor(NOW.t / bl) - k) * bl,
              n = Math.round(t / bl);
            return { t, w: n % 4 ? 0.5 : 1.2, strong: n % 8 === 0 };
          })
        : bind.beats(NOW.t - Lr, NOW.t);
      for (const e of evs) {
        const dtE = NOW.t - e.t;
        if (dtE < 0) continue;
        push = Math.max(push, e.w * Math.min(1, dtE / 0.03) * Math.exp(-dtE / 0.16));
        const u = dtE / Lr;
        if (u >= 1 || nR >= 8) continue;
        const r = 1 - Math.pow(1 - u, 2.5),
          al = Math.pow(1 - u, 1.25) * Math.min(1, u * 20) * e.w;
        RINGS[nR++].set(
          2.3 + r * 9.6 * (0.8 + 0.2 * e.w),
          (0.05 + 0.07 * e.w) * (1 - 0.35 * u) * (e.strong ? 1.5 : 1),
          al * 0.7 * S.fxBeat,
          e.strong ? 1 : 0,
        );
      }
      push *= S.fxBeat;
    }
    beatFloor.material.uniforms.n.value = nR;
    beatFloor.material.uniforms.glow.value = live ? push * 0.8 : 0;
    beatFloor.visible = nR > 0 || push > 0.01;
    // the scene breathes with every beat: brighter on each push, deeper on the accents (the scene pulse setting)
    dream.pulse = live && P.pulse ? Math.min(0.15, 0.1 * push + 0.05 * swell) * S.fxPulse : 0;
    beatPush = live ? push : 0;
    tint.tick(dt, bind.tint(), S.fxTint);
    shafts.mat.uniforms.gain.value =
      0.38 * (S.beams ? 1 : 0) * S.fxBeams * (1 + 0.9 * swell + (P.beatBeams ? 0.35 * beatPush : 0));
    focusLight.intensity = 9 * (1 + 1.2 * beatPush + 0.6 * swell);
    // with no rhythm (nothing playing) the slow ripples every 8 s; with the music, its beat rings instead
    ripples.forEach((m, k) => {
      const u = (now / 1000 / 8 + k / 3) % 1;
      m.scale.setScalar(3.1 + u * 2.6);
      m.material.opacity = Math.sin(Math.PI * u) * 0.55 * (1 - Math.min(1, ringsOn));
    });
    ringsOn += ((live ? 1 : 0) - ringsOn) * Math.min(1, dt * 2);
    sconceTick(now, beatPush, swell);
    // accents slow the dust down (like the effect lyrics' slow-motion on heavy beats), then it eases back to speed
    if (R) {
      const step = lastClock == null ? 0 : R.clock - lastClock;
      lastClock = R.clock;
      motion += Math.max(0, Math.min(dt * 1.5, step));
      accent = RM() ? 0 : R.dip;
    } else {
      lastClock = null;
      if (!playing && sound.hearAccent(now)) accent = 1;
      accent = RM() ? 0 : accent * Math.exp(-dt / 1.1);
      motion += dt * (1 - 0.85 * accent);
    }
    if (motes) {
      const u = motes.material.uniforms;
      u.time.value = motion;
      u.accent.value = accent;
      u.still.value = RM() ? 1 : 0;
    }
    // (the branches sway, a hair either way, each on its own slow phase)
    if (!RM()) {
      const tt = now / 1000;
      for (const b of swaying)
        b.o.rotation.x = b.x0 + 0.025 * Math.sin(tt * 0.5 + b.ph) * Math.sin(tt * 0.23 + b.ph * 2);
    }
    // (the wall stars twinkle on their own clock; held still under reduced motion)
    if (wallStars && !RM()) wallStars.material.uniforms.time.value = now / 1000;
    hoverTick();
    pagerTick();
    dream.step(dt);
    audioTick(dt);
    lyricsTick(now, dt);
    if (locked && immersive() && frameN % 4 === 0) reticleHover();
    wallTick(dt);
    if (shadowDirty) {
      shadowDirty = false;
      renderer.shadowMap.needsUpdate = true;
    }
    atlas.flush(now);
    // one bad frame (a texture the GPU refuses, say) must not stop the picture: it is reported, the next frame tries again
    try {
      renderer.info.reset();
      cull.hide(camera.getWorldPosition(_cv), renderer.shadowMap.needsUpdate);
      uiGlass.setFrameTime(now);
      composer.render();
      renderErrors = 0;
    } catch (e) {
      if (renderErrors++ < 3) console.error('[space] frame', e);
    } finally {
      cull.show();
    }
  }
  // the hooks the space's tests drive the scene by (tests/space.cjs)
  window.__cad = {
    menuAt: (x: number, y: number) => menuAt(x, y),
    fakeNow: (o: (SpaceNow & { rate?: number }) | null) => {
      fakeNow = o ? { ...o, t0: performance.now() } : null;
    },
    fakeBeats: (bl: number | null) => {
      fakeBeats = bl ? { bl } : null;
    },
    tint: () => [tint.amount, tint.now.getHexString(), MAT.paper.color.getHexString(), JSON.stringify(bind.tint())],
    scene: () => scene,
    // (the programs built so far, by what they were built for: the count is the first entry's wait)
    programs: () => (renderer.info.programs || []).map((p) => p.name + ' ' + p.cacheKey),
    lights: () => {
      return inView.lights.map((L) => [
        L.room,
        +L.p.x.toFixed(1),
        +L.p.y.toFixed(1),
        +L.p.z.toFixed(1),
        +L.size.toFixed(1),
      ]);
    },
    faceLight: (k: number) => {
      const L = inView.lights[k],
        d = L.p.clone().sub(me.pos);
      me.yaw = Math.atan2(-d.x, -d.z);
      me.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    },
    exp: () => [dream.exposure, dream.lum],
    overlaps: () => {
      world.updateMatrixWorld(true);
      const bx = furniture.map((g) => {
          const b = new THREE.Box3();
          g.traverse((o) => {
            if (isMesh(o) && !o.userData.thin && !noLine.includes(o)) b.expandByObject(o);
          });
          return b.expandByScalar(-0.04);
        }),
        out: [number, number, number[], number[]][] = [];
      for (let i = 0; i < bx.length; i++)
        for (let j = i + 1; j < bx.length; j++)
          if (bx[i].max.y > 0.05 && bx[j].max.y > 0.05 && bx[i].intersectsBox(bx[j]))
            out.push([
              i,
              j,
              bx[i]
                .getCenter(new V3())
                .toArray()
                .map((v) => +v.toFixed(1)),
              bx[j]
                .getCenter(new V3())
                .toArray()
                .map((v) => +v.toFixed(1)),
            ]);
      return out;
    },
    rest: (x: number, y: number, z: number) => air.restAt(x, y, z),
    hits: (x: number, y: number) => {
      const r = canvas.getBoundingClientRect();
      ndc.set(((x - r.left) / r.width) * 2 - 1, (-(y - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      return ray
        .intersectObjects(scene.children, true)
        .slice(0, 6)
        .map((h) => {
          const o = h.object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
          return [
            o.type,
            o.geometry?.type,
            o.material?.type,
            o.material?.color?.getHexString?.() || '',
            +h.distance.toFixed(2),
            h.point
              .toArray()
              .map((v) => +v.toFixed(2))
              .join(','),
            o.material?.transparent ? 'T' : '',
            o.material?.blending,
          ];
        });
    },
    pick: (x: number, y: number) => {
      const r = canvas.getBoundingClientRect();
      ndc.set(((x - r.left) / r.width) * 2 - 1, (-(y - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const h = ray.intersectObjects([...pickables, ...occluders], false)[0];
      return h ? [h.object.userData.kind || '-', +h.distance.toFixed(2), JSON.stringify(pickAt(x, y))] : null;
    },
    C: () => [SANCT.c.x, SANCT.c.z, CROSS.c.x, CROSS.c.z],
    camera: () => camera,
    // (for the tests: what the GPU was asked to draw last frame, and the rooms drawn from here)
    drawn: () => ({
      calls: renderer.info.render.calls,
      tris: renderer.info.render.triangles,
      seen: [...roomsInSight(camera.getWorldPosition(_cv))],
      filed: cull.filed.reduce<Record<string, number>>((m, f) => ((m[f.r] = (m[f.r] || 0) + 1), m), {}),
      kids: world.children.length,
    }),
    // (for the tests: soft shades on the floor with nothing standing over them — a shade left behind)
    orphans: () => {
      world.updateMatrixWorld(true);
      const shades: THREE.Object3D[] = [],
        things: THREE.Box3[] = [],
        bb = new THREE.Box3();
      world.traverse((o) => {
        if (!isMesh(o) || !o.visible) return;
        if ((o.material as THREE.MeshBasicMaterial).map === BLOB) shades.push(o);
        else if (!(o as THREE.InstancedMesh).isInstancedMesh && !ARCH_MATS().has(o.material)) {
          bb.setFromObject(o);
          if (!bb.isEmpty() && bb.min.y < 2.2 && bb.max.x - bb.min.x < 8 && bb.max.z - bb.min.z < 8)
            things.push(bb.clone());
        }
      });
      return shades
        .map((o) => o.getWorldPosition(new V3()))
        .filter(
          (p) =>
            !things.some(
              (b) => p.x > b.min.x - 0.3 && p.x < b.max.x + 0.3 && p.z > b.min.z - 0.3 && p.z < b.max.z + 0.3,
            ),
        )
        .map((p) => [+p.x.toFixed(2), +p.z.toFixed(2), regionAt(p)?.room || '-']);
    },
    // (for the tests: the beams the shaft pass is given — how many, and each one's strength as the pass reads it)
    beamInfo: () => {
      const d = segs.tex().image.data!;
      return {
        count: segs.length,
        k: segs.list.map((x) => +x[4].toFixed(3)),
        texK: segs.list.map((_, i) => +d[(128 + i) * 4].toFixed(3)),
        r: segs.list.map((x) => [+x[2].toFixed(2), +x[3].toFixed(2)]),
        gain: shafts.mat.uniforms.gain.value,
        on: shafts.enabled,
      };
    },
    cullOff: (off: boolean) => {
      if (off) cull.clear();
      else if (!cull.filed.length) fileRooms();
    },
    sitAt: () => {
      const s = sofas.find((x) => Math.hypot(x.seat.x - SANCT.c.x, x.seat.z - SANCT.c.z) < 4);
      if (s) {
        me.pos.copy(s.seat);
        me.yaw = s.yaw;
        me.pitch = -0.04;
        walk.seated = true;
        walk.halt();
      }
    },
    sound: () => sound,
    // (the view: 'walk', or the rooms as a set of shots — `shot` goes to one)
    rig: (name: 'walk' | 'shots', shot?: number) => {
      rig = name === 'shots' ? shots : walk;
      if (shot != null) shots.go(shot);
      return rig;
    },
    lyr: () => air,
    room: () => room,
    regionAt: (x: number, y: number, z: number) => regionAt(new V3(x, y, z)),
    CROSS,
    radio: () => ({ held: radio.held, room: radio.src.room, x: radio.src.pos.x, z: radio.src.pos.z }),
    field: () => FIELD.map((s) => s.feed),
    radioTake: (on?: boolean) => radioTake(on),
    // (where to stand to face album place i, d metres in front of it)
    albumStand: (i: number, d = 3) => {
      const a = PL.ALBUM_SLOTS[i],
        p = PL.at(a.th, PL.RING.r1 - d);
      me.pos.set(p.x, EYE, p.z);
      me.yaw = -a.th;
      me.pitch = 0;
      walk.halt();
    },
    wheel: (d: number) => {
      wall.wheel(d);
    },
    rail: () => [wall.at, wall.goal],
    setRail: (v: number) => {
      wall.set(v);
    },
    // (an online source's stand at the great window, or its card on the studio's desk: stood `d` metres before it, on
    // the room's side, the view on it)
    sourceStand: (kind: 'source' | 'card', key: string, d = kind === 'card' ? 2.2 : 1.9) => {
      const at = sourceAt.get(kind + ':' + key);
      if (!at) return false;
      // (a card: from the studio's middle; a stand: along the ring, as one walking round comes to it)
      const pa = PL.polar({ x: at.x, z: at.z }),
        from = kind === 'card' ? PL.centre('settings') : PL.at(pa.th - 0.4, pa.rho),
        u = new V2(from.x - at.x, from.z - at.z).normalize(),
        x = at.x + u.x * d,
        z = at.z + u.y * d;
      me.pos.set(x, EYE, z);
      me.yaw = Math.atan2(-(at.x - x), -(at.z - z));
      me.pitch = Math.atan2((kind === 'card' ? 1.0 : 0.55) - EYE, d);
      walk.halt();
      return true;
    },
    sources: () => SOURCES.map((s) => s.id),
    station: () => station && station.source,
    tune: () => tuneRadio(),
    // (where one stands and faces now: x, z, yaw)
    pose: () => [me.pos.x, me.pos.z, me.yaw],
    stand: (x: number, z: number, yaw: number, pitch = 0) => {
      me.pos.set(x, EYE, z);
      me.yaw = yaw;
      me.pitch = pitch;
      walk.halt();
    },
    go: (k: PL.RoomId) => {
      const P = PLACES[k];
      me.pos.copy(P.pos);
      me.yaw = P.yaw;
      me.pitch = P.pitch;
      walk.halt();
    },
    fly: (k: PL.RoomId) => setPlace(k),
    look: (y: number, p: number) => {
      me.yaw = y;
      me.pitch = p;
    },
    set: <K extends keyof typeof S>(k: K, v: (typeof S)[K]) => {
      S = { ...S, [k]: v };
      apply();
    },
  };
  /* ---------- rooms out of sight are not drawn (systems/sight.ts) ---------- */
  const cull = new RoomCull();
  // the building's own materials: walls, floors, ceilings
  const ARCH_MATS = () => new Set<THREE.Material>([MAT_CEIL, MAT.floor, ...Object.values(WALL)]);
  const _cv = new V3();
  function fileRooms() {
    // (the building itself is never hidden: a passage's lining or a room's wall is seen through doorways at angles a
    // room's contents are not, and a lining whose middle lay on the room's side of the passage went missing from the ring)
    const ARCH = ARCH_MATS();
    const arch = (o: THREE.Object3D) => {
      let a = false;
      o.traverse((c) => {
        if (isMesh(c) && ARCH.has(c.material)) a = true;
      });
      return a;
    };
    cull.file(world, (o) => o === radio.g || o.userData.noCull || arch(o));
  }
  // (settles once the first frame is drawn: the classic pages stand over the rooms until then)
  let firstDrawn: (() => void) | null = null;
  const drawn = new Promise<void>((resolve) => (firstDrawn = resolve));
  const start = async () => {
    renderer.info.autoReset = false; // (counted over the whole frame, every pass)
    apply();
    buildBeams();
    buildRims();
    fileRooms();
    resize();
    wall.layout();
    setPlace(room, false);
    // (every program the first frame draws with, built in the background first: render/passes.ts programsAhead)
    await programsAhead(renderer, scene, camera, composer, ink, () => alive).catch(() => {});
    if (!alive) return;
    $('loading').style.opacity = '0';
    setTimeout(() => ($('loading').hidden = true), 800);
    // (drawn on even when the browser stops giving frames while the window is shown — a screen recorder over it)
    loop = frameLoop((now) => {
      frame(now);
      firstDrawn?.();
      firstDrawn = null;
    });
  };
  stations.forEach((s) => {
    const sec = SECTIONS.find((x) => x[0] === s.key);
    if (!sec) return;
    s.title.material.map = titleTex(sec[1], sec[2]);
    s.title.material.needsUpdate = true;
  });
  void start();
  const offPrefs = bind.onPrefs((p) => {
    S = p;
    apply();
  });
  // a changed library rebuilds the rooms that show it (gathered by bind.ts)
  const offSources = bind.onSources((s) => {
    SOURCES = s;
    buildSources();
  });
  const offLibrary = bind.onLibrary((l) => {
    LIB = l;
    SONGS = l.songs;
    songById = new Map(SONGS.map((sg, i) => [sg.id, i]));
    listPg = Math.min(listPg, Math.max(1, Math.ceil(l.playlists.length / LIST_SLOTS)) - 1);
    PLAYLISTS = l.playlists.slice(listPg * LIST_SLOTS, (listPg + 1) * LIST_SLOTS);
    navePg = Math.min(navePg, navePages(l) - 1);
    ALBUMS = navePage(l, navePg);
    hideCards();
    buildNave();
    wall.build(SONGS);
    buildLists();
    wall.layout();
  });

  return {
    /** settles once the first frame is drawn */
    drawn,
    pause: (on) => {
      paused = on;
    },
    takePointer: () => takePointer(),
    closed: () => {
      shownAt = null;
      wall.chosen = -1;
      takePointer();
    },
    dispose() {
      alive = false;
      loop?.stop();
      ac.abort();
      offLibrary();
      offPrefs();
      offSources();
      covers.dispose();
      thumbs.dispose();
      wall.dispose();
      atlas.dispose();
      sound.dispose();
      air.dispose();
      composer.dispose?.();
      renderer.dispose();
      // (the space left for good: its graphics context goes now, not when the collector finds the canvas)
      renderer.forceContextLoss();
      delete window.__cad;
    },
  };
}
