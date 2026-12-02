// The director's plan for every camera style: what the camera must never do, where words go, transitions, entrances.
import { describe, it, expect } from 'vitest';
import { Signals } from '../../src/rhythm/signals';
import { cameraAt, basePose, project, corners, NO_FX, transK } from '../../src/director';
import { rawPose } from '../../src/director/camera';
import { LRC, make, styles, singing } from './director-kit';

describe.each(styles)('director (%s)', (cut) => {
  const P = make(cut),
    P0 = P;
  // (in every frame shape the picture can have: 16:9, 16:10, 1:1, 9:16)
  it.each([16 / 9, 16 / 10, 1, 9 / 16])('keeps the character being sung inside the frame (aspect %f)', (aspect) => {
    const P = aspect === 16 / 9 ? P0 : make(cut, LRC, { aspect }),
      sig = new Signals(P.map);
    let n = 0,
      bad = 0;
    const worst: string[] = [];
    for (let t = P.words[0].show; t < P.musicEnd; t += 0.05) {
      if (transK(P.passages, t) > 0.02) continue;
      const f = cameraAt(P, sig, t, 0); // without the handheld layer: the plan itself
      for (const S of P.words) {
        if (t < S.w.t + 0.05 || t > S.end - (cut === 'punch' || cut === 'close' ? 0.25 : 0.1) || t >= S.line.secEnd)
          continue;
        n++; // a word's last moment is its sustain (close up the camera is on to the next by then)
        const out = singing(S, t).some(([x, y]) => {
          const q = project(x, y, S.d, f.cam, NO_FX, P.W, P.H);
          return Math.abs(q.sx) > P.W / 2 || Math.abs(q.sy) > P.H / 2;
        });
        if (out) {
          bad++;
          if (worst.length < 5) worst.push(`${t.toFixed(2)} "${S.w.text}"`);
        }
      }
    }
    expect(bad / n, worst.join(', ')).toBeLessThan(cut === 'close' ? 0.03 : 0.02); // (close up the frame is tight: a held last character may leave a moment early)
  });
  it('never moves backwards along a move, and never pans further than the limit in one move', () => {
    for (const m of P.camera.moves) {
      if (m.ease === 'cut' || m.ease === 'roll' || m.a - m.s < 0.05) continue; // (a roll's spring swings past on purpose)
      const L = Math.hypot(m.dx, m.dy);
      if (L < 5) continue;
      const ux = m.dx / L,
        uy = m.dy / L;
      let prev = -Infinity;
      for (let t = m.s; t <= m.a; t += (m.a - m.s) / 40) {
        const b = rawPose(P.camera, t),
          v = b.x * ux + b.y * uy;
        expect(v).toBeGreaterThanOrEqual(prev - 0.5);
        prev = v;
      } // the plan; the smoothed path only rounds its junctions
      // how far the picture actually slides on screen during the move
      let D = 0,
        p0 = basePose(P.camera, m.s);
      for (let k = 1; k <= 40; k++) {
        const p1 = basePose(P.camera, m.s + ((m.a - m.s) * k) / 40);
        D += (Math.hypot(p1.x - p0.x, p1.y - p0.y) * Math.sqrt(p0.z * p1.z)) / P.W;
        p0 = p1;
      }
      const st = P.camera.stops.find((x) => Math.abs(x.arrive - m.a) < 1e-6),
        i = st ? P.camera.stops.indexOf(st) : -1,
        A = i > 0 ? P.camera.stops[i - 1] : null;
      const canCut = !!st && !!A && st.words[0]?.k === 0 && st.words[0].show - A.sungEnd >= 0.55;
      expect(D).toBeLessThan(canCut ? 1.4 : 2.8); // beyond about a screen, a transition where one fits; a longer move only where none does
    }
  });
  it('follows the singing along the words, never backwards, a little behind it', () => {
    const stops = P.camera.stops.filter((s) => !s.over && !s.hov && !s.words.some((w) => w.frame) && s.fax); // (a line heading back is hovered over: below)
    // the character being sung sits just right of the middle on arrival (the camera follows the voice, never ahead)…
    // (hovering, the words are framed whole instead)
    const lead = stops.filter((s) => {
      const U = singing(s.words[0], s.words[0].w.t, true),
        cx = (U[0][0] + U[2][0]) / 2,
        cy = (U[0][1] + U[2][1]) / 2,
        c = rawPose(P.camera, s.arrive + 1e-3);
      return (c.x - cx) * s.fax![0] + (c.y - cy) * s.fax![1] < 1;
    });
    if (cut !== 'hover') expect(lead.length / stops.length).toBeGreaterThan(0.6);
    // …and every step of a follow goes forward along the words
    for (const [, , dx, dy] of P.camera.drifts) expect(Math.hypot(dx, dy)).toBeGreaterThan(0);
  });
  it('cuts on the beat during a transition, and is clear again before the next line shows', () => {
    for (const p of P.passages) {
      const first = P.lines[p.line].words[0];
      expect(p.t + p.out).toBeLessThanOrEqual(first.show + 0.001);
      const pos = P.map.beatAt(p.t);
      expect(Math.min(pos.phase, 1 - pos.phase, Math.abs(pos.phase - 0.5))).toBeLessThan(0.02);
    }
  });
});

describe.each(styles)('directions (%s)', (cut) => {
  const P = make(cut);
  // where each passage's lines go: their centres from the first to the last, along the reading direction
  const secs = [...new Set(P.lines.map((L) => L.sec))].map((sec) =>
    P.lines.filter((L) => L.sec === sec && L.words.length),
  );
  it('the lines go both ways: rightward, and — after transitions — leftward, in more than one passage', () => {
    let right = 0;
    const leftSecs = new Set<number>();
    for (const ls of secs)
      for (let k = 1; k < ls.length; k++) {
        if (ls[k].west && ls[k].ax < ls[k - 1].ax) leftSecs.add(ls[k].sec);
        else if (ls[k].ax > ls[k - 1].ax) right++;
      }
    expect(right).toBeGreaterThan(3);
    expect(leftSecs.size).toBeGreaterThanOrEqual(2);
  });
  it('passages set off rightward: a transition does not turn the lines back to the left', () => {
    if (cut === 'close' || cut === 'hover') return; // (close up most moves are crossed by quick transitions of the camera's own; hovering, no follow to turn)
    // (how a passage sets off: its first step along among its first lines — steps up or down, or of columns, passed
    // over; a passage with none says no way and is passed over)
    const way = (ls: (typeof secs)[0]) => {
      for (let k = 1; k < Math.min(ls.length, 4); k++) {
        const A = ls[k - 1],
          B = ls[k];
        if (A.vert || B.vert || Math.abs(B.ay - A.ay) > Math.abs(B.ax - A.ax)) continue;
        return B.ax > A.ax ? 1 : -1;
      }
      return 0;
    };
    const ways = secs.map(way);
    let pairs = 0,
      turns = 0;
    for (let k = 1; k < ways.length; k++)
      if (ways[k] && ways[k - 1]) {
        pairs++;
        if (ways[k] !== ways[k - 1]) turns++;
      }
    // (3.1.2: every passage sets off rightward now — a passage going leftward put line after line far to the left of the
    // one before. Before: three rightward for every two leftward, so at least half the changes were turns)
    expect(pairs).toBeGreaterThanOrEqual(2);
    expect(turns / pairs).toBeLessThanOrEqual(0.5);
    expect(ways.filter((w) => w < 0).length).toBeLessThanOrEqual(ways.filter((w) => w > 0).length);
  });
  it('a passage keeps near where it began: no long run one way — it goes on above and below instead', () => {
    if (cut === 'close') return; // (close up, every line is a long way across the frame)
    let n = 0,
      near = 0;
    for (const ls of secs) {
      const O = ls[0];
      if (!O) continue;
      // (measured against the passage's first line: a frame at its closeness, or its width if wider)
      const ref = Math.max(P.W / (P.camera.stops.find((s) => s.words.includes(O.words[0]))?.z ?? 1), O.bw);
      for (const L of ls.slice(1)) {
        if (L.scene === 'dash') continue;
        n++;
        if (Math.abs(L.ax - O.ax) <= 2.4 * Math.max(ref, L.bw * 0.5)) near++;
      }
    }
    // (a song sung without a breath leaves no time for a transition: a line or two then go a little further)
    expect(near / n).toBeGreaterThan(0.85);
  });
  it('a line heading leftward is hovered over (as the hover style does), never followed character by character', () => {
    const west = P.lines.filter(
      (L) =>
        L.west &&
        !L.vert &&
        !L.scene &&
        L.words.length &&
        !L.words.some((S) => S.vert || S.roll || S.frame || S.unframed),
    );
    expect(west.length).toBeGreaterThan(0);
    for (const L of west) {
      const st = P.camera.stops.filter((s) => s.words[0].line === L && !s.over);
      if (cut === 'hover') continue;
      for (const s of st) {
        expect(s.hov).toBe(true);
        expect(s.follow ?? []).toEqual([]);
        // (over the middle of its words, leaning and drifting leftward — the way the lines go)
        expect(s.fax![0]).toBeLessThan(0);
      }
    }
  });
});

describe.each(styles)('transitions (%s)', (cut) => {
  const P = make(cut),
    sig = new Signals(P.map);
  it("the backdrop's camera never jumps where the camera cuts", () => {
    for (const k of P.camera.cuts) {
      const a = cameraAt(P, sig, k.t - 1e-4, 1).cont,
        b = cameraAt(P, sig, k.t + 1e-4, 1).cont;
      expect(Math.hypot(b.x - a.x, b.y - a.y) * b.z, `cut at ${k.t.toFixed(2)}`).toBeLessThan(2);
      expect(Math.abs(Math.log(b.z / a.z))).toBeLessThan(0.005);
      expect(Math.abs(b.r - a.r)).toBeLessThan(0.1);
    }
  });
  it('the frame keeps its motion through a blur, a little stronger under it', async () => {
    const { holdAt } = await import('../../src/director/evaluate');
    for (const q of P.passages) {
      expect(holdAt(P, q.t)).toBeGreaterThan(1.3);
      expect(holdAt(P, q.t - q.inn - 1)).toBe(1);
    }
  });
  it('after a cut the picture settles in without a lurch: once the blur is nearly gone the settle only slows down', async () => {
    const { settleAt } = await import('../../src/director/evaluate');
    for (const q of P.passages) {
      let prev = Infinity;
      for (let t = q.t + 0.001; t < q.t + q.out + 1; t += 1 / 60) {
        const v = Math.abs(Math.log(settleAt(P, t + 1 / 60) / settleAt(P, t))) * 60;
        if (transK(P.passages, t) < 0.1) {
          expect(v, `${q.reason} at ${(t - q.t).toFixed(2)} after the cut`).toBeLessThanOrEqual(prev + 1e-9);
          prev = v;
        }
      }
      expect(settleAt(P, q.t + q.out + 0.6)).toBe(1);
    }
  });
  it('a blur begins only once the line before is sung to its end', () => {
    for (const q of P.passages) {
      const A = P.lines[q.line - 1],
        end = Math.min(A.L.sung, A.L.end, ...A.words.map((S) => S.end));
      expect(end, `${q.reason} at ${q.t.toFixed(2)}: line ${A.i}`).toBeLessThanOrEqual(q.t - q.inn + 0.01);
    }
  });
  it('a clear without a blur takes away only lines the camera does not see', () => {
    let n = 0;
    for (const L of P.lines) {
      if (L.secIn !== 0.01) continue;
      n++;
      const t = L.secEnd - 0.005,
        cam = cameraAt(P, sig, t, 0).cam;
      for (const S of L.words) {
        const p = project(S.x, S.y, S.d, cam, NO_FX, P.W, P.H),
          half = Math.hypot(S.lw, S.lh) * 0.5 * p.k;
        expect(
          Math.abs(p.sx) - half > P.W * 0.5 || Math.abs(p.sy) - half > P.H * 0.5,
          `line ${L.i} at ${t.toFixed(2)}`,
        ).toBe(true);
      }
    }
    if (cut === 'close') expect(n).toBeGreaterThan(0);
  });
  it('a lyric frame always has its full time on screen', () => {
    for (const P1 of P.lines)
      for (const S of P1.words) {
        const F = S.frame;
        if (!F || F.words[F.words.length - 1] !== S) continue;
        const end = Math.min(P1.L.end, isFinite(P1.secEnd) ? P1.secEnd - P1.secIn : Infinity);
        expect(end - 0.8 - F.ts, `frame on line ${P1.i}`).toBeGreaterThanOrEqual(1.3 - 0.41);
      }
  });
});

describe.each(styles)('entrances (%s)', (cut) => {
  const P = make(cut);
  it('a word never appears cut off on an edge the camera is not heading for', () => {
    let bad = 0,
      n = 0;
    const worst: string[] = [];
    // (a line timed only as a whole comes in whole: its later words arrive with its first and the camera goes along to
    // them — the words that come in on their own are the ones that must not be cut off)
    for (const S of P.words) {
      const t = S.show + 0.03;
      if (transK(P.passages, t) > 0.02 || (!S.w.timed && S.k > 0)) continue;
      n++;
      const b = basePose(P.camera, t),
        cam = { x: b.x, y: b.y, z: b.z, r: b.r, d: b.d, yaw: 0, pitch: 0 },
        b2 = basePose(P.camera, t + 0.25),
        cam2 = { ...cam, x: b2.x, y: b2.y, z: b2.z, r: b2.r };
      const ek =
        S.entry && t > S.entry.t0
          ? 1 - ((u: number) => u * u * (3 - 2 * u))(Math.min(1, (t - S.entry.t0) / (S.entry.t1 - S.entry.t0)))
          : S.entry
            ? 1
            : 0;
      const X = S.x + (S.entry ? S.entry.dx * ek : 0),
        Y = S.y + (S.entry ? S.entry.dy * ek : 0),
        sh = { ...S, x: X, y: Y };
      const pts = corners(sh).map(([x, y]) => project(x, y, S.d, cam, NO_FX, P.W, P.H)),
        c0 = project(S.x, S.y, S.d, cam, NO_FX, P.W, P.H),
        c1 = project(S.x, S.y, S.d, cam2, NO_FX, P.W, P.H);
      const vx = c1.sx - c0.sx,
        vy = c1.sy - c0.sy,
        lim = 0.5 * 1.02;
      const out = pts.some(
        (q) =>
          (q.sx > P.W * lim && !(vx < -0.015 * P.W)) ||
          (q.sx < -P.W * lim && !(vx > 0.015 * P.W)) ||
          (q.sy > P.H * lim && !(vy < -0.015 * P.W)) ||
          (q.sy < -P.H * lim && !(vy > 0.015 * P.W)),
      );
      if (out) {
        bad++;
        if (worst.length < 4) worst.push(`${S.show.toFixed(2)} "${S.w.text}"`);
      }
    }
    expect(bad, worst.join(', ')).toBeLessThanOrEqual(Math.max(1, Math.floor(n * 0.02)));
  });
});
